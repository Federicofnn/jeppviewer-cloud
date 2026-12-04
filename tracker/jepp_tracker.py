#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
JeppViewer Tracker - invia la posizione di MSFS al tuo account JeppViewer Cloud.

Come funziona
-------------
1. La prima volta fai il login con l'account JeppViewer (email + password):
   il programma crea un token del tracker e lo salva in
   %APPDATA%\\JeppViewer\\tracker.json - non dovrai più reinserirlo.
2. Ogni 2 secondi legge da MSFS (SimConnect) posizione, quota, velocità,
   rotta e stato e la manda al server (internet, non serve la stessa Wi-Fi).
3. Se associ lo username SimBrief, il piano di volo (partenza/arrivo,
   callsign, aeromobile, registrazione) viene letto da SimBrief e allegato
   al volo: nell'app e sul sito compaiono le chart giuste.

Uso
---
  tracker Fede.exe                 avvio normale
  tracker Fede.exe --setup         riconfigura account/server
  tracker Fede.exe --simulate      prova senza MSFS (posizione finta)
  tracker Fede.exe --diag          diagnostica SimConnect
  tracker Fede.exe --server URL    cambia server
"""
import argparse
import json
import math
import os
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path

import requests

CONFIG_DIR = Path(os.environ.get("APPDATA", Path.home())) / "JeppViewer"
CONFIG_FILE = CONFIG_DIR / "tracker.json"
DEFAULT_SERVER = "https://jeppviewer-cloud-xqeo6v.freebuff.site"
UA = "JeppViewerTracker/3.0 (+https://jeppviewer.app/contact)"
INTERVAL = 2.0
PLAN_REFRESH = 600  # secondi


# ------------------------------- configurazione ------------------------------

def load_config():
    if CONFIG_FILE.exists():
        try:
            return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {}


def save_config(cfg):
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    try:
        os.chmod(CONFIG_FILE, 0o600)
    except Exception:
        pass


def ask(text, default=""):
    v = input(f"{text}{f' [{default}]' if default else ''}: ").strip()
    return v or default


def api(server, path, payload=None, token=None, method=None):
    headers = {"user-agent": UA}
    if token:
        headers["authorization"] = "Bearer " + token
    url = server.rstrip("/") + path
    if payload is not None:
        r = requests.post(url, json=payload, headers=headers, timeout=20)
    else:
        r = requests.request(method or "GET", url, headers=headers, timeout=20)
    try:
        data = r.json()
    except Exception:
        data = {}
    if not r.ok or data.get("ok") is False:
        raise RuntimeError(data.get("error") or f"HTTP {r.status_code}")
    return data


def setup(cfg):
    print()
    print("=" * 64)
    print("  JeppViewer Tracker - configurazione")
    print("=" * 64)
    server = ask("Server JeppViewer", cfg.get("server") or DEFAULT_SERVER)
    print()
    print("Accedi con l'account creato nell'app JeppViewer / sul sito.")
    email = ask("Email", cfg.get("email", ""))
    import getpass

    password = getpass.getpass("Password: ")
    r = api(server, "/api/login", {"email": email, "password": password})
    token = api(server, "/api/tracker/token", {}, token=r["token"])["token"]
    cfg.update({"server": server.rstrip("/"), "email": email, "token": token})
    sb = ask("Username SimBrief (invio per saltare)", cfg.get("simbrief") or "")
    if sb:
        cfg["simbrief"] = sb
    save_config(cfg)
    print(f"\n[OK] Configurazione salvata in {CONFIG_FILE}")
    return cfg


# --------------------------------- SimBrief ----------------------------------

def fetch_plan(username):
    if not username:
        return None
    try:
        r = requests.get(
            "https://www.simbrief.com/api/xml.fetcher.php",
            params={"username": username, "json": 1},
            headers={"user-agent": UA},
            timeout=25,
        )
        if not r.ok:
            return None
        o = r.json()
        g = o.get("general", {})
        ac = o.get("aircraft", {})
        atc = o.get("atc", {})
        origin = (o.get("origin") or {}).get("icao_code", "")
        dest = (o.get("destination") or {}).get("icao_code", "")
        if not origin or not dest:
            return None
        return {
            "dep": origin.upper(),
            "arr": dest.upper(),
            "callsign": (atc.get("callsign") or "").upper().strip(),
            "aircraft": (ac.get("icao_code") or ac.get("name") or "").upper().strip(),
            "reg": (ac.get("reg") or "").upper().strip(),
            "route": (g.get("route") or "")[:400],
            "distance": g.get("route_distance"),
        }
    except Exception:
        return None


# ---------------------------------- MSFS -------------------------------------

MSFS_PROCESSES = ("flightsimulator2024.exe", "flightsimulator.exe")
CREATE_NO_WINDOW = 0x08000000


def msfs_running():
    """True/False se il simulatore è avviato, None se non riesco a saperlo."""
    try:
        out = subprocess.run(
            ["tasklist", "/fo", "csv", "/nh"],
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=CREATE_NO_WINDOW,
        )
        low = (out.stdout or "").lower()
        return any(name in low for name in MSFS_PROCESSES)
    except Exception:
        return None


def simconnect_dlls():
    """Le SimConnect.dll da provare, dalla più adatta (MSFS 2024) alla meno."""
    frozen = getattr(sys, "frozen", False)
    here = Path(sys.executable).resolve().parent if frozen else Path(__file__).resolve().parent
    paths = []
    bundle = getattr(sys, "_MEIPASS", None)
    if bundle:  # DLL inclusa dentro l'eseguibile
        paths += [Path(bundle) / "SimConnectDll" / "SimConnect.dll",
                  Path(bundle) / "SimConnect" / "SimConnect.dll"]
    paths += [
        here / "SimConnect.dll",
        here / "SimConnect" / "SimConnect.dll",
        here / "simconnect" / "SimConnect.dll",
        Path.cwd() / "SimConnect.dll",
        Path(r"C:\MSFS 2024 SDK\SimConnect\SimConnect.dll"),
        Path(r"C:\MSFS 2020 SDK\SimConnect\SimConnect.dll"),
        Path(r"C:\Program Files\Microsoft Flight Simulator 2024 SDK\SimConnect\SimConnect.dll"),
        Path(r"C:\Program Files (x86)\Microsoft Games\Microsoft Flight Simulator X\SDK\Core Utilities Kit\SimConnect SDK\lib\SimConnect.dll"),
    ]
    try:  # ultima spiaggia: la DLL del pacchetto pysimconnect
        import SimConnect as _pkg

        paths.append(Path(_pkg.__file__).with_name("SimConnect.dll"))
    except Exception:
        pass

    out, seen = [], set()
    for p in paths:
        try:
            if p.is_file():
                key = str(p).lower()
                if key not in seen:
                    seen.add(key)
                    out.append(p)
        except OSError:
            continue
    return out


def _hr_text(hr):
    if hr == 0:
        return "SimConnect ha aperto la connessione ma il simulatore non ha risposto"
    if isinstance(hr, int):
        return "SimConnect_Open ha restituito 0x%08X (MSFS non avviato o ancora in caricamento)" % (hr & 0xFFFFFFFF)
    return "SimConnect non ha risposto (MSFS non avviato o ancora in caricamento)"


SIM_VARS = (
    ("lat", b"PLANE LATITUDE", b"degrees"),
    ("lon", b"PLANE LONGITUDE", b"degrees"),
    ("alt", b"PLANE ALTITUDE", b"feet"),
    ("ias", b"AIRSPEED INDICATED", b"knots"),
    ("gs", b"GPS GROUND SPEED", b"knots"),
    ("hdg", b"PLANE HEADING DEGREES TRUE", b"degrees"),
    ("vsi", b"VERTICAL SPEED", b"feet per minute"),
    ("ground", b"SIM ON GROUND", b"bool"),
)


def _hr(hr):
    if isinstance(hr, int):
        return "0x%08X" % (hr & 0xFFFFFFFF)
    return str(hr)


class SimNative:
    """Legge i dati da MSFS chiamando direttamente le funzioni di SimConnect.

    Non usa librerie di terzi: apre la connessione, definisce le variabili,
    chiede un campione e legge la risposta che arriva a SimConnect_CallDispatch.
    """

    OBJECT_ID_USER = 0
    PERIOD_ONCE = 2
    DATATYPE_FLOAT64 = 4
    DEFINITION_ID = 1
    REQUEST_ID = 1
    RECV_EXCEPTION = 1
    RECV_SIMOBJECT_DATA = 8
    RECV_SIMOBJECT_DATA_BYTYPE = 9

    def __init__(self, dll_path):
        import ctypes
        from ctypes import wintypes

        ct = ctypes
        DWORD, HANDLE, HWND = wintypes.DWORD, wintypes.HANDLE, wintypes.HWND
        HRESULT = ct.c_long

        class RECV(ct.Structure):
            _fields_ = [("dwSize", DWORD), ("dwVersion", DWORD), ("dwID", DWORD)]

        class RECV_OBJ(ct.Structure):
            _fields_ = [
                ("dwSize", DWORD), ("dwVersion", DWORD), ("dwID", DWORD),
                ("dwRequestID", DWORD), ("dwObjectID", DWORD), ("dwDefineID", DWORD),
                ("dwFlags", DWORD), ("dwEntryNumber", DWORD), ("dwOutOf", DWORD),
                ("dwDefineCount", DWORD), ("dwData", DWORD),
            ]

        class RECV_EXC(ct.Structure):
            _fields_ = [
                ("dwSize", DWORD), ("dwVersion", DWORD), ("dwID", DWORD),
                ("dwException", DWORD), ("dwSendID", DWORD), ("dwIndex", DWORD),
            ]

        self.ct = ct
        self.RECV, self.RECV_OBJ, self.RECV_EXC = RECV, RECV_OBJ, RECV_EXC
        self.PROTO = ct.WINFUNCTYPE(None, ct.POINTER(RECV), DWORD, ct.c_void_p)
        self.dll = ct.WinDLL(str(dll_path))
        self.h = HANDLE()
        self._sample = None
        self._exception = None
        self.vars = []
        self.skipped = []
        self._proc = self.PROTO(self._dispatch)

        self._open = self.dll.SimConnect_Open
        self._open.restype = HRESULT
        self._open.argtypes = [ct.POINTER(HANDLE), ct.c_char_p, HWND, DWORD, HANDLE, DWORD]

        self._close = self.dll.SimConnect_Close
        self._close.restype = HRESULT
        self._close.argtypes = [HANDLE]

        self._add = self.dll.SimConnect_AddToDataDefinition
        self._add.restype = HRESULT
        self._add.argtypes = [HANDLE, DWORD, ct.c_char_p, ct.c_char_p, ct.c_int, ct.c_float, DWORD]

        self._request = self.dll.SimConnect_RequestDataOnSimObject
        self._request.restype = HRESULT
        self._request.argtypes = [HANDLE, DWORD, DWORD, DWORD, ct.c_int, DWORD, DWORD, DWORD, DWORD]

        self._call_dispatch = self.dll.SimConnect_CallDispatch
        self._call_dispatch.restype = HRESULT
        self._call_dispatch.argtypes = [HANDLE, self.PROTO, ct.c_void_p]

    # ------------------------------- callback --------------------------------

    def _dispatch(self, pdata, cbdata, pctx):
        ct = self.ct
        try:
            rid = int(ct.cast(pdata, ct.POINTER(self.RECV)).contents.dwID)
        except Exception:
            return
        addr = ct.cast(pdata, ct.c_void_p).value
        if not addr:
            return
        if rid in (self.RECV_SIMOBJECT_DATA, self.RECV_SIMOBJECT_DATA_BYTYPE):
            try:
                count = int(ct.cast(addr, ct.POINTER(self.RECV_OBJ)).contents.dwDefineCount)
            except Exception:
                count = len(SIM_VARS)
            total = len(self.vars) or len(SIM_VARS)
            count = max(1, min(count, total))
            data = ct.cast(addr + 40, ct.POINTER(ct.c_double))
            self._sample = [data[i] for i in range(count)]
        elif rid == self.RECV_EXCEPTION:
            try:
                self._exception = int(ct.cast(addr, ct.POINTER(self.RECV_EXC)).contents.dwException)
            except Exception:
                self._exception = -1

    # ---------------------------------- API ----------------------------------

    def open(self):
        hr = self._open(self.ct.byref(self.h), b"JeppViewer Tracker", None, 0, None, 0)
        if hr != 0:
            raise ConnectionError("SimConnect_Open ha restituito %s" % _hr(hr))
        for var in SIM_VARS:
            key, name, units = var
            hr = self._add(
                self.h, self.DEFINITION_ID, name, units, self.DATATYPE_FLOAT64, 0.0, 0xFFFFFFFF
            )
            if hr == 0:
                self.vars.append(var)
            else:
                self.skipped.append("%s (%s)" % (name.decode(errors="ignore"), _hr(hr)))
        if not any(v[0] in ("lat", "lon") for v in self.vars):
            raise ConnectionError("il simulatore rifiuta le variabili di posizione")

    def read(self, timeout=2.0):
        self._sample = None
        self._exception = None
        hr = self._request(
            self.h, self.REQUEST_ID, self.DEFINITION_ID, self.OBJECT_ID_USER,
            self.PERIOD_ONCE, 0, 0, 0, 0,
        )
        if hr != 0:
            raise ConnectionError(
                "SimConnect_RequestDataOnSimObject ha restituito %s" % _hr(hr)
            )
        deadline = time.time() + timeout
        while time.time() < deadline:
            self._call_dispatch(self.h, self._proc, None)
            if self._sample:
                break
            time.sleep(0.02)
        if not self._sample:
            if self._exception is not None:
                raise ConnectionError(
                    "il simulatore ha rifiutato la richiesta (SimConnect %s)" % self._exception
                )
            raise ConnectionError("nessun dato dal simulatore: carica un volo, il menu non basta")
        values = self._sample + [None] * (len(self.vars) - len(self._sample))
        out = {key: value for (key, _, _), value in zip(self.vars, values)}
        out["ground"] = bool(out.get("ground") or 0)
        if out.get("lat") is None or out.get("lon") is None:
            raise ConnectionError("il simulatore non fornisce la posizione dell'aereo")
        return out

    def close(self):
        try:
            self._close(self.h)
        except Exception:
            pass


class SimReader:
    """Trova una SimConnect.dll che funzioni e legge i dati del volo.

    Il costruttore riesce solo se arriva un campione vero dal simulatore, così
    "MSFS collegato" viene scritto solo quando i dati ci sono davvero.
    """

    errors = []

    def __init__(self, preferred=None):
        candidates = simconnect_dlls()
        if preferred:
            pref = Path(preferred)
            candidates = [c for c in candidates if str(c).lower() != str(pref).lower()]
            candidates.insert(0, pref)
        SimReader.errors = []
        self._first = None
        for dll in candidates:
            native = None
            try:
                native = SimNative(dll)
                native.open()
                self._first = native.read(1.5)
            except Exception as e:
                if native is not None:
                    native.close()
                SimReader.errors.append("%s (%s): %s" % (Path(dll).name, Path(dll).parent, e))
                continue
            self.native = native
            self.dll_path = Path(dll)
            self.skipped = list(native.skipped)
            return
        if not SimReader.errors:
            SimReader.errors.append("nessuna SimConnect.dll trovata sul PC")
        raise ConnectionError("SimConnect non risponde")

    def read(self):
        if self._first is not None:
            sample, self._first = self._first, None
            return sample
        return self.native.read()

    def close(self):
        try:
            self.native.close()
        except Exception:
            pass

class Simulator:
    """Modalità --simulate: volo finto LIMC → LIRF per provare il collegamento."""

    def __init__(self, dep="LIMC", arr="LIRF"):
        self.dep, self.arr = dep, arr
        self.t0 = time.time()
        self.p0 = (45.630, 8.723)
        self.p1 = (41.800, 12.250)

    def read(self):
        t = (time.time() - self.t0) % 900 / 900
        ease = t * t * (3 - 2 * t)
        lat = self.p0[0] + (self.p1[0] - self.p0[0]) * ease
        lon = self.p0[1] + (self.p1[1] - self.p0[1]) * ease
        climb = min(1.0, t / 0.2)
        alt = 0 if t < 0.02 or t > 0.96 else 35000 * climb
        hdg = math.degrees(math.atan2(self.p1[1] - self.p0[1], self.p1[0] - self.p0[0])) % 360
        return {
            "lat": lat,
            "lon": lon,
            "alt": alt,
            "gs": 0 if t < 0.02 else 300 + 30 * math.sin(t * 12),
            "hdg": 120 + hdg * 0.3,
            "vsi": 1800 if t < 0.2 else (-1500 if t > 0.9 else 0),
            "ground": t < 0.02 or t > 0.96,
            "title": "SIMULAZIONE",
        }


# ----------------------------------- main ------------------------------------

def main():
    try:
        sys.stdout.reconfigure(line_buffering=True, errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--setup", action="store_true", help="riconfigura account e server")
    ap.add_argument("--server", help="URL del server JeppViewer")
    ap.add_argument("--simulate", action="store_true", help="modalità prova senza MSFS")
    ap.add_argument("--once", action="store_true", help="invia un solo campione ed esce")
    ap.add_argument("--diag", action="store_true", help="mostra lo stato di SimConnect ed esce")
    args = ap.parse_args()

    if args.diag:
        print()
        print("=" * 64)
        print("  JeppViewer Tracker - diagnostica SimConnect")
        print("=" * 64)
        running = msfs_running()
        state = "si" if running else ("no" if running is False else "non verificabile")
        print(f"  Simulatore avviato: {state}")
        dlls = simconnect_dlls()
        print(f"  SimConnect.dll trovate: {len(dlls)}")
        for d in dlls:
            print(f"    - {d}")
        try:
            r = SimReader()
            d = r.read()
            print(f"  [OK] dati ricevuti usando {r.dll_path}")
            print(f"  lat {d['lat']} lon {d['lon']} quota {d['alt']} velocita {d['gs']}")
            for line in getattr(r, "skipped", []):
                print(f"  variabile non disponibile: {line}")
            r.close()
        except Exception as e:
            print(f"  [x] {e}")
            for line in SimReader.errors:
                print(f"      - {line}")
        return 0

    cfg = load_config()
    if args.server:
        cfg["server"] = args.server.rstrip("/")
        save_config(cfg)

    if args.setup or not cfg.get("token") or not cfg.get("server"):
        try:
            cfg = setup(cfg)
        except Exception as e:
            print(f"\n[x] Configurazione non riuscita: {e}")
            return 1

    server, token = cfg["server"], cfg["token"]
    print()
    print("=" * 64)
    print("  JeppViewer Tracker")
    print(f"  Server: {server}")
    print(f"  Account: {cfg.get('email', '(token)')}")
    print(f"  SimBrief: {cfg.get('simbrief') or '(non impostato)'}")
    print("  Ctrl+C per uscire")
    print("=" * 64)

    plan, plan_at = None, 0.0
    reader = None
    sim_mode = args.simulate

    while True:
        try:
            if time.time() - plan_at > PLAN_REFRESH:
                plan_at = time.time()
                plan = fetch_plan(cfg.get("simbrief"))
                if plan:
                    print(f"  Piano: {plan['dep']} -> {plan['arr']}  {plan['callsign']} {plan['aircraft']} {plan['reg']}")

            if reader is None:
                if sim_mode:
                    reader = Simulator(plan["dep"] if plan else "LIMC", plan["arr"] if plan else "LIRF")
                    print("  Modalità SIMULAZIONE attiva (nessun MSFS richiesto)")
                else:
                    try:
                        reader = SimReader(cfg.get("simconnect_dll"))
                    except Exception as e:
                        if msfs_running() is False:
                            print("  [..] MSFS non e' avviato: apri il simulatore e carica un volo, riprovo tra 5 s")
                        else:
                            print(f"  [..] MSFS non collegato ({e}): riprovo tra 5 s")
                            for line in SimReader.errors[:4]:
                                print(f"        - {line}")
                            print("        Suggerimento: entra in volo (il menu non basta) e chiudi altri")
                            print("        programmi collegati al simulatore (FSUIPC, FS2Crew, ...).")
                        time.sleep(5)
                        continue
                    if cfg.get("simconnect_dll") != str(reader.dll_path):
                        cfg["simconnect_dll"] = str(reader.dll_path)
                        save_config(cfg)
                    print(f"  MSFS collegato (SimConnect: {reader.dll_path})")

            d = reader.read()
            payload = {
                "lat": float(d["lat"]),
                "lon": float(d["lon"]),
                "alt": float(d["alt"] or 0),
                "gs": float(d["gs"] or 0),
                "hdg": float(d["hdg"] or 0),
                "vsi": float(d["vsi"] or 0),
                "onGround": bool(d["ground"]) if d["ground"] is not None else False,
                "callsign": (plan or {}).get("callsign") or cfg.get("callsign") or "",
                "dep": (plan or {}).get("dep") or "",
                "arr": (plan or {}).get("arr") or "",
                "reg": (plan or {}).get("reg") or cfg.get("reg") or "",
                "aircraft": (plan or {}).get("aircraft") or cfg.get("aircraft") or "",
            }
            res = api(server, "/api/ingest", payload, token=token)
            ts = datetime.now().strftime("%H:%M:%S")
            route = f"{(plan or {}).get('dep', '????')}->{(plan or {}).get('arr', '????')}"
            print(
                f"  {ts}  {route}  {payload['lat']:.4f} {payload['lon']:.4f} "
                f"ALT {payload['alt']:5.0f}  GS {payload['gs']:3.0f}  HDG {payload['hdg']:3.0f}  "
                f"{'A TERRA' if payload['onGround'] else 'IN VOLO'}  [inviato]"
            )
            if res.get("ended"):
                print("  Volo chiuso e salvato nel logbook.")
            if args.once:
                return 0
        except KeyboardInterrupt:
            print("\n  Uscita.")
            return 0
        except Exception as e:
            if isinstance(e, ConnectionError):
                if reader is not None:
                    reader.close()
                reader = None
            print(f"  [!] {e} - riprovo")
        time.sleep(INTERVAL if not sim_mode else 1.0)


if __name__ == "__main__":
    sys.exit(main())
