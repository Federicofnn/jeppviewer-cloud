#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
JeppViewer Tracker — invia la posizione di MSFS al tuo account JeppViewer Cloud.

Come funziona
─────────────
1. La prima volta fai il login con l'account JeppViewer (email + password):
   il programma crea un token del tracker e lo salva in
   %APPDATA%\\JeppViewer\\tracker.json — non dovrai più reinserirlo.
2. Ogni 2 secondi legge da MSFS (SimConnect) posizione, quota, velocità,
   rotta e stato e la manda al server (internet, non serve la stessa Wi-Fi).
3. Se associ lo username SimBrief, il piano di volo (partenza/arrivo,
   callsign, aeromobile, registrazione) viene letto da SimBrief e allegato
   al volo: nell'app e sul sito compaiono le chart giuste.

Uso
───
  tracker Fede.exe                 avvio normale
  tracker Fede.exe --setup         riconfigura account/server
  tracker Fede.exe --simulate      prova senza MSFS (posizione finta)
  tracker Fede.exe --server URL    cambia server
"""
import argparse
import json
import math
import os
import sys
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


# ─────────────────────────────── configurazione ──────────────────────────────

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
    print("  JeppViewer Tracker — configurazione")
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


# ───────────────────────────────── SimBrief ──────────────────────────────────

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


# ────────────────────────────────── MSFS ─────────────────────────────────────

class SimReader:
    """Legge i dati da MSFS via SimConnect (pysimconnect)."""

    VARS = {
        "lat": "PLANE_LATITUDE",
        "lon": "PLANE_LONGITUDE",
        "alt": "PLANE_ALTITUDE",
        "ias": "AIRSPEED INDICATED",
        "gs": "GPS GROUND SPEED",
        "hdg": "PLANE HEADING DEGREES TRUE",
        "vsi": "VERTICAL SPEED",
        "ground": "SIM ON GROUND",
        "title": "TITLE",
    }

    def __init__(self):
        from SimConnect import SimConnect, AircraftRequests  # import locale

        self.sm = SimConnect()
        self.aq = AircraftRequests(self.sm, _time=200)
        self._last_ok = time.time()

    def read(self):
        out = {}
        for key, var in self.VARS.items():
            try:
                out[key] = self.aq.get(var, _time=200)
            except Exception:
                out[key] = None
        if out.get("lat") is None or out.get("lon") is None:
            raise ConnectionError("SimConnect non risponde")
        return out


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


# ─────────────────────────────────── main ────────────────────────────────────

def main():
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except Exception:
        pass
    ap = argparse.ArgumentParser(add_help=True)
    ap.add_argument("--setup", action="store_true", help="riconfigura account e server")
    ap.add_argument("--server", help="URL del server JeppViewer")
    ap.add_argument("--simulate", action="store_true", help="modalità prova senza MSFS")
    ap.add_argument("--once", action="store_true", help="invia un solo campione ed esce")
    args = ap.parse_args()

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
                    print(f"  Piano: {plan['dep']} → {plan['arr']}  {plan['callsign']} {plan['aircraft']} {plan['reg']}")

            if reader is None:
                if sim_mode:
                    reader = Simulator(plan["dep"] if plan else "LIMC", plan["arr"] if plan else "LIRF")
                    print("  Modalità SIMULAZIONE attiva (nessun MSFS richiesto)")
                else:
                    try:
                        reader = SimReader()
                        print("  MSFS collegato (SimConnect)")
                    except Exception as e:
                        print(f"  [..] MSFS non collegato ({e}) — riprovo tra 5 s")
                        time.sleep(5)
                        continue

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
            route = f"{(plan or {}).get('dep', '????')}→{(plan or {}).get('arr', '????')}"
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
            reader = None if isinstance(e, ConnectionError) else reader
            print(f"  [!] {e} — riprovo")
        time.sleep(INTERVAL if not sim_mode else 1.0)


if __name__ == "__main__":
    sys.exit(main())
