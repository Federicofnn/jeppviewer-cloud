/* JeppViewer Cloud — single page app */
const S = {
  token: localStorage.getItem("jv_token") || "",
  user: null,
  settings: {},
  stats: {},
  authMode: "login",
  pendingEmail: "",
  devCode: "",
  tab: "volo",
  plan: JSON.parse(localStorage.getItem("jv_plan") || "null"),
  live: null,
  liveFlightId: null,
  flightDetail: null,
  map: null,
  trackLayer: null,
  planeMarker: null,
  pollTimer: null,
  photoReg: null,
  photo: null,
  airports: [],
  charts: null,
  chartsIcao: "",
  busy: false,
};

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ------------------------------- API ------------------------------- */
/* Il sito gira sia sul Worker (stessa origine) sia su GitHub Pages, dove le
   API stanno su un altro dominio: in quel caso uso l'URL assoluto. */
const API_BASE = (() => {
  const h = location.hostname;
  if (!h || location.protocol === "file:") return "https://jeppviewer-cloud-xqeo6v.freebuff.site";
  if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || /(^|\.)freebuff\.site$/.test(h)) return "";
  return "https://jeppviewer-cloud-xqeo6v.freebuff.site";
})();
const apiUrl = (p) => (/^https?:/i.test(p) ? p : API_BASE + p);

async function api(path, opts = {}) {
  const { method = "GET", body = null } = opts;
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (S.token) headers.authorization = "Bearer " + S.token;
  const res = await fetch(apiUrl(path), { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = {};
  try {
    j = await res.json();
  } catch (e) {}
  if (!res.ok || j.ok === false) throw new Error(j.error || "Errore di rete (" + res.status + ")");
  return j;
}

function toast(msg, kind = "") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = "toast " + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = "toast hidden"), 3600);
}

/* ------------------------------ format ----------------------------- */
const fmtDur = (sec) => {
  if (!sec || sec < 0) return "—";
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
};
const fmtDate = (unix) => (unix ? new Date(unix * 1000).toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "2-digit" }) : "—");
const fmtTime = (unix) => (unix ? new Date(unix * 1000).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" }) : "—");
const fmtNum = (n) => (n == null || n === "" ? "—" : Number(n).toLocaleString("it-IT"));

/* ------------------------------ boot ------------------------------- */
(async function boot() {
  if (S.token) {
    try {
      const me = await api("/api/me");
      S.user = me.user;
      S.settings = me.settings || {};
      S.stats = me.stats || {};
    } catch (e) {
      S.token = "";
      localStorage.removeItem("jv_token");
    }
  }
  render();
})();

function render() {
  stopPolling();
  destroyMap();
  const app = $("#app");
  app.innerHTML = S.user ? renderApp() : renderAuth();
  if (S.user) afterAppRender();
  bindGlobal();
}

function bindGlobal() {
  const oc = $("#overlay-close");
  if (oc) oc.onclick = closeOverlay;
}

/* ------------------------------ auth ------------------------------- */
function renderAuth() {
  const login = S.authMode === "login";
  return `
  <div class="auth">
    <div class="row" style="gap:14px;margin-bottom:18px">
      <div class="logo">✈</div>
      <div>
        <div class="title">JeppViewer Cloud</div>
        <div class="sub">Chart, piano di volo e tracker live</div>
      </div>
    </div>
    <div class="card">
      <div class="switch">
        <button class="${login ? "on" : ""}" data-auth="login">Accedi</button>
        <button class="${!login ? "on" : ""}" data-auth="register">Registrati</button>
      </div>
      <label>Email</label>
      <input id="auth-email" type="email" inputmode="email" autocomplete="email" placeholder="pilota@esempio.com" value="${esc(S.pendingEmail)}" />
      <label>Password</label>
      <input id="auth-pass" type="password" autocomplete="${login ? "current-password" : "new-password"}" placeholder="minimo 6 caratteri" />
      ${login ? "" : `<label>Nome (facoltativo)</label><input id="auth-name" placeholder="Come ti chiami" />`}
      <div style="height:16px"></div>
      <button class="btn primary" id="auth-go">${login ? "Accedi" : "Crea account"}</button>
      <div class="small center" style="margin-top:12px">
        ${login ? "Nuovo qui? Tocca <b>Registrati</b>." : "Ti inviamo un codice di verifica a 6 cifre via email."}
      </div>
    </div>
    <div class="small center" style="margin-top:8px">Accesso permanente: non dovrai più reinserire la password.</div>
  </div>`;
}

async function doVerifyUI(email) {
  S.pendingEmail = email;
  $("#app").innerHTML = `
  <div class="auth">
    <div class="row" style="gap:14px;margin-bottom:18px">
      <div class="logo">✉</div>
      <div>
        <div class="title">Verifica email</div>
        <div class="sub">${esc(email)}</div>
      </div>
    </div>
    <div class="card">
      <label>Codice a 6 cifre</label>
      <input id="ver-code" inputmode="numeric" maxlength="6" placeholder="000000" style="letter-spacing:8px;font-size:22px;text-align:center" />
      ${S.devCode ? `<div class="small" style="margin-top:10px">Email non configurata sul server: il tuo codice è <b style="color:var(--accent)">${esc(S.devCode)}</b></div>` : `<div class="small" style="margin-top:10px">Controlla la casella (anche lo spam).</div>`}
      <div style="height:14px"></div>
      <button class="btn primary" id="ver-go">Verifica e accedi</button>
      <div style="height:8px"></div>
      <button class="btn ghost small" id="ver-back" style="width:100%">← Indietro</button>
    </div>
  </div>`;
  $("#ver-go").onclick = async () => {
    const code = $("#ver-code").value.trim();
    if (code.length !== 6) return toast("Inserisci le 6 cifre", "err");
    try {
      const r = await api("/api/verify", { method: "POST", body: { email, code } });
      finishLogin(r);
    } catch (e) {
      toast(e.message, "err");
    }
  };
  $("#ver-back").onclick = () => {
    S.authMode = "login";
    render();
  };
}

function finishLogin(r) {
  S.token = r.token;
  S.user = r.user;
  S.settings = r.settings || {};
  localStorage.setItem("jv_token", r.token);
  toast("Benvenuto, " + (r.user.name || r.user.email), "ok");
  S.tab = "volo";
  render();
}

/* ------------------------------ shell ------------------------------ */
function renderApp() {
  const tabs = [
    ["volo", "Volo", "🛰"],
    ["piano", "Piano", "🧭"],
    ["charts", "Charts", "🗺"],
    ["logbook", "Logbook", "📖"],
    ["profilo", "Profilo", "👤"],
  ];
  return `
  <div class="top">
    <div class="logo">✈</div>
    <div>
      <div class="title">JeppViewer</div>
      <div class="sub">Cloud · ${esc(S.user.email)}</div>
    </div>
    <div class="spacer"></div>
    <div class="avatar" id="btn-logout" title="Esci">${esc((S.user.name || S.user.email || "?").slice(0, 1).toUpperCase())}</div>
  </div>
  <div class="wrap" id="view">${renderTab()}</div>
  <nav class="tabs">
    ${tabs.map(([id, label, ic]) => `<button data-tab="${id}" class="${S.tab === id ? "on" : ""}"><span class="ic">${ic}</span>${label}</button>`).join("")}
  </nav>`;
}

function renderTab() {
  switch (S.tab) {
    case "piano":
      return renderPiano();
    case "charts":
      return renderCharts();
    case "logbook":
      return renderLogbook();
    case "profilo":
      return renderProfilo();
    default:
      return renderVolo();
  }
}

function afterAppRender() {
  const lo = $("#btn-logout");
  if (lo)
    lo.onclick = async () => {
      if (!confirm("Uscire dall'account?")) return;
      try {
        await api("/api/logout", { method: "POST" });
      } catch (e) {}
      S.token = "";
      S.user = null;
      localStorage.removeItem("jv_token");
      render();
    };
  document.querySelectorAll("nav.tabs button").forEach((b) => {
    b.onclick = () => {
      S.tab = b.dataset.tab;
      S.flightDetail = null;
      render();
    };
  });
  if (S.tab === "volo") startVolo();
  if (S.tab === "piano") afterPiano();
  if (S.tab === "charts") afterCharts();
  if (S.tab === "profilo") afterProfilo();
}

/* ------------------------------- VOLO ------------------------------ */
function renderVolo() {
  return `
  <div class="card">
    <div class="row">
      <span class="pill ${S.live && S.live.flight ? "live" : ""}">${S.live && S.live.flight ? "VOLO IN CORSO" : "IN ATTESA"}</span>
      <div class="spacer"></div>
      <button class="btn small ghost" id="btn-refresh">Aggiorna</button>
    </div>
    <div id="live-card">${renderLiveCard()}</div>
  </div>
  <div class="card">
    <h3>Tracker</h3>
    <div id="tracker-box">${renderTrackerBox()}</div>
  </div>`;
}

function renderLiveCard() {
  const f = S.live && S.live.flight;
  if (!f) {
    return `<div class="hint" style="padding:12px 0">
      Nessun volo attivo. Avvia il <b>tracker</b> sul PC con MSFS: la posizione arriva qui in tempo reale,
      con chart di partenza/arrivo e foto dell'aereo.
    </div>`;
  }
  const photo = S.photo && S.photoReg === (f.reg || "") ? S.photo : null;
  return `
    <div class="flight-line">
      <span class="icao-badge">${esc(f.dep || "????")}</span>
      <span class="to">→</span>
      <span class="icao-badge">${esc(f.arr || "????")}</span>
      <div class="spacer"></div>
      <div class="center small">${esc(f.callsign || "—")}</div>
    </div>
    <div class="badges">
      <span class="pill">${esc(f.reg || "reg. n/d")}</span>
      <span class="pill">${esc(f.aircraft || "tipo n/d")}</span>
      <span class="pill">${fmtDur((f.last_at || 0) - f.started_at)}</span>
    </div>
    ${photo ? `<img class="photo" style="margin-top:12px" src="${esc(photo.url)}" alt="Aereo" /><div class="photo-cap">© ${esc(photo.photographer || "")}</div>` : ""}
    <div class="grid4" style="margin-top:12px">
      <div class="stat"><div class="k">Altitudine</div><div class="v" id="t-alt">${fmtNum(f.alt)}<small>ft</small></div></div>
      <div class="stat"><div class="k">Velocità</div><div class="v" id="t-gs">${fmtNum(f.gs)}<small>kt</small></div></div>
      <div class="stat"><div class="k">Rotta</div><div class="v" id="t-hdg">${fmtNum(f.hdg)}<small>°</small></div></div>
      <div class="stat"><div class="k">Distanza</div><div class="v" id="t-dist">${Math.round(f.distance || 0)}<small>NM</small></div></div>
    </div>
    <div id="live-map" class="map"></div>
    <div class="row" style="margin-top:12px">
      <button class="btn" data-charts="${esc(f.dep || "")}">Chart ${esc(f.dep || "partenza")}</button>
      <button class="btn" data-charts="${esc(f.arr || "")}">Chart ${esc(f.arr || "arrivo")}</button>
    </div>`;
}

function renderTrackerBox() {
  return `<div class="hint">Il tracker (PC) invia la posizione MSFS a questo sito. Il token si crea in <b>Profilo</b>.</div>`;
}

async function startVolo() {
  $("#btn-refresh").onclick = () => pollLive(true);
  document.querySelectorAll("[data-charts]").forEach((b) => (b.onclick = () => openAirportCharts(b.dataset.charts)));
  await pollLive();
  S.pollTimer = setInterval(pollLive, 6000);
}

function stopPolling() {
  if (S.pollTimer) clearInterval(S.pollTimer);
  S.pollTimer = null;
}

async function pollLive(force = false) {
  try {
    const r = await api("/api/live");
    const changedFlight = (r.flight && r.flight.id) !== S.liveFlightId;
    S.live = r;
    if (r.flight) S.liveFlightId = r.flight.id;

    if (S.tab !== "volo") return;
    if (changedFlight) {
      S.photo = null;
      if (r.flight && r.flight.reg) loadPhoto(r.flight.reg);
      $("#live-card").innerHTML = renderLiveCard();
      rebindLive();
      await pollLive(false);
      return;
    }
    // aggiornamento in-place
    const f = r.flight;
    if (!f) {
      if (!changedFlight) {
        /* nulla */
      }
      return;
    }
    if ($("#t-alt")) $("#t-alt").innerHTML = fmtNum(f.alt) + "<small>ft</small>";
    if ($("#t-gs")) $("#t-gs").innerHTML = fmtNum(f.gs) + "<small>kt</small>";
    if ($("#t-hdg")) $("#t-hdg").innerHTML = fmtNum(f.hdg) + "<small>°</small>";
    if ($("#t-dist")) $("#t-dist").innerHTML = Math.round(f.distance || 0) + "<small>NM</small>";
    drawTrack(r.positions, f);
  } catch (e) {
    if (force) toast(e.message, "err");
  }
}

function rebindLive() {
  document.querySelectorAll("[data-charts]").forEach((b) => (b.onclick = () => openAirportCharts(b.dataset.charts)));
  const el = $("#live-map");
  if (el) {
    S.map = L.map(el, { zoomControl: false, attributionControl: false }).setView([42, 12], 5);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", { maxZoom: 18 }).addTo(S.map);
    S.trackLayer = L.polyline([], { color: "#22d3ee", weight: 3, opacity: 0.9 }).addTo(S.map);
    drawTrack(S.live ? S.live.positions : [], S.live ? S.live.flight : null);
  }
}

async function loadPhoto(reg) {
  try {
    const r = await api("/api/photo?reg=" + encodeURIComponent(reg));
    if (!r.photo) return;
    S.photo = r.photo;
    S.photoReg = reg;
    if (S.tab === "volo" && S.live && S.live.flight) {
      $("#live-card").innerHTML = renderLiveCard();
      rebindLive();
    }
  } catch (e) {}
}

function planeDivIcon(hdg) {
  return L.divIcon({
    className: "",
    html: `<div style="transform:rotate(${Number(hdg) || 0}deg);font-size:22px;line-height:22px;filter:drop-shadow(0 0 6px #22d3ee)">✈</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function drawTrack(points, flight) {
  if (!S.map || !points || !points.length) return;
  const latlngs = points.map((p) => [p.lat, p.lon]);
  S.trackLayer.setLatLngs(latlngs);
  const last = latlngs[latlngs.length - 1];
  if (!S.planeMarker) S.planeMarker = L.marker(last, { icon: planeDivIcon(flight.hdg) }).addTo(S.map);
  else {
    S.planeMarker.setLatLng(last);
    S.planeMarker.setIcon(planeDivIcon(flight.hdg));
  }
  if (!S.map._fitted) {
    S.map.fitBounds(L.latLngBounds(latlngs).pad(0.35));
    S.map._fitted = true;
  } else {
    S.map.panTo(last, { animate: true, duration: 0.4 });
  }
}

function destroyMap() {
  if (S.map) {
    try {
      S.map.remove();
    } catch (e) {}
  }
  S.map = null;
  S.trackLayer = null;
  S.planeMarker = null;
}

/* ------------------------------- PIANO ----------------------------- */
function renderPiano() {
  const p = S.plan;
  return `
  <div class="card">
    <h3>Piano di volo SimBrief</h3>
    <label>Username SimBrief</label>
    <input id="sb-user" placeholder="es. federico" value="${esc(S.settings.simbrief || "")}" />
    <div style="height:12px"></div>
    <button class="btn primary" id="sb-go">Carica piano e chart</button>
    <div class="small" style="margin-top:10px">Genera prima il volo su simbrief.com: qui arrivano partenza, arrivo, rotta e chart.</div>
  </div>
  <div id="plan-box">${p ? renderPlan(p) : ""}</div>`;
}

function afterPiano() {
  $("#sb-go").onclick = async () => {
    const user = $("#sb-user").value.trim();
    if (!user) return toast("Inserisci lo username SimBrief", "err");
    const btn = $("#sb-go");
    btn.disabled = true;
    btn.textContent = "Carico…";
    try {
      const r = await api("/api/plan", { method: "POST", body: { simbrief: user } });
      S.plan = r.plan;
      localStorage.setItem("jv_plan", JSON.stringify(r.plan));
      S.settings.simbrief = user;
      $("#plan-box").innerHTML = renderPlan(r.plan);
      bindPlan();
      toast("Piano caricato", "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Carica piano e chart";
    }
  };
  bindPlan();
}

function bindPlan() {
  document.querySelectorAll("[data-charts]").forEach((b) => (b.onclick = () => openAirportCharts(b.dataset.charts)));
}

function renderPlan(p) {
  return `
  <div class="card">
    <div class="row">
      <span class="pill">${esc(p.callsign || "CALLSIGN")}</span>
      <span class="pill">${esc(p.aircraftType || "")}</span>
      <span class="pill">${esc(p.reg || "")}</span>
      <div class="spacer"></div>
      <span class="small">${fmtTime(p.updatedAt)}</span>
    </div>
    <div class="flight-line">
      <span class="icao-badge">${esc(p.origin)}</span>
      <span class="to">→</span>
      <span class="icao-badge">${esc(p.dest)}</span>
      ${p.alternate ? `<span class="small">ALTN ${esc(p.alternate)}</span>` : ""}
    </div>
    <div class="small" style="margin-top:2px">${esc(p.originName || "")} → ${esc(p.destName || "")}</div>
    <div class="grid4" style="margin-top:12px">
      <div class="stat"><div class="k">Distanza</div><div class="v">${fmtNum(p.distanceNm)}<small>NM</small></div></div>
      <div class="stat"><div class="k">Quota</div><div class="v">${fmtNum(p.cruiseAlt)}<small>ft</small></div></div>
      <div class="stat"><div class="k">Pista EP</div><div class="v">${esc(p.depRwy || "—")}</div></div>
      <div class="stat"><div class="k">Pista AR</div><div class="v">${esc(p.arrRwy || "—")}</div></div>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn" data-charts="${esc(p.origin)}">Chart ${esc(p.origin)}</button>
      <button class="btn" data-charts="${esc(p.dest)}">Chart ${esc(p.dest)}</button>
    </div>
    ${p.route ? `<div style="height:14px"></div><div class="route">${esc(p.route)}</div>` : ""}
    ${p.ofpUrl ? `<div style="margin-top:10px"><a class="small" href="${esc(p.ofpUrl)}" target="_blank" rel="noopener">Apri OFP PDF di SimBrief ↗</a></div>` : ""}
  </div>`;
}

/* ------------------------------- CHARTS ---------------------------- */
function renderCharts() {
  return `
  <div class="card">
    <h3>Chart aeroporto</h3>
    <input id="apt-q" placeholder="ICAO, nome o città (es. LIMC, MILANO)" autocomplete="off" />
    <div id="apt-results" class="list" style="margin-top:10px"></div>
  </div>
  <div id="chart-box">${S.charts ? renderChartList() : ""}</div>`;
}

function afterCharts() {
  const input = $("#apt-q");
  let t = null;
  input.oninput = () => {
    clearTimeout(t);
    t = setTimeout(() => searchAirports(input.value), 250);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const v = input.value.trim().toUpperCase();
      if (/^[A-Z0-9]{3,5}$/.test(v)) openAirportCharts(v);
    }
  });
  bindChartList();
  searchAirports("");
}

async function searchAirports(q) {
  const box = $("#apt-results");
  if (!box) return;
  box.innerHTML = `<div class="small">Cerco…</div>`;
  try {
    const r = await api("/api/airports?q=" + encodeURIComponent(q || ""));
    box.innerHTML = (r.results || [])
      .slice(0, 25)
      .map(
        (a) => `<div class="item" data-icao="${esc(a.icao)}">
          <div class="id">${esc(a.icao)}</div>
          <div class="meta"><div class="n">${esc(a.name || "")}</div><div class="t">${esc(a.city || "")} · ${esc(a.country || "")}</div></div>
        </div>`
      )
      .join("");
    box.querySelectorAll("[data-icao]").forEach((el) => (el.onclick = () => openAirportCharts(el.dataset.icao)));
  } catch (e) {
    box.innerHTML = `<div class="small">${esc(e.message)}</div>`;
  }
}

async function openAirportCharts(icao) {
  icao = (icao || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{3,5}$/.test(icao)) return toast("ICAO non valido", "err");
  S.tab = "charts";
  S.chartsIcao = icao;
  S.charts = null;
  if (S.user) render();
  const box = $("#chart-box");
  if (box) box.innerHTML = `<div class="card"><div class="small">Carico chart di ${esc(icao)}…</div></div>`;
  try {
    const r = await api("/api/charts?icao=" + encodeURIComponent(icao));
    S.charts = r.charts || [];
    if ($("#chart-box")) {
      $("#chart-box").innerHTML = renderChartList();
      bindChartList();
      $("#chart-box").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (e) {
    if ($("#chart-box")) $("#chart-box").innerHTML = `<div class="card"><div class="small">${esc(e.message)}</div></div>`;
  }
}

function chartGroup(c) {
  const p = (c.proc || "").toUpperCase();
  if (/AIRPORT BRIEFING|GENERAL|GEN\b/.test(p)) return "Generale";
  if (/\bSID\b|\bDEPS?\b|DEPARTURE/.test(p)) return "SID / Partenze";
  if (/\bSTAR\b|\bARRS?\b|ARRIVAL/.test(p)) return "STAR / Arrivi";
  if (/ILS|APPROACH|RNAV \(RNP\)|VOR|NDB|LOC/.test(p)) return "Avvicinamenti";
  if (/TAXI/.test(p)) return "Taxi";
  return "Altro";
}

function renderChartList() {
  if (!S.charts || !S.charts.length) return "";
  const groups = {};
  for (const c of S.charts) {
    const g = chartGroup(c);
    (groups[g] = groups[g] || []).push(c);
  }
  const order = ["SID / Partenze", "STAR / Arrivi", "Avvicinamenti", "Taxi", "Generale", "Altro"];
  const keys = Object.keys(groups).sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return `<div class="card">
    <h3>${esc(S.chartsIcao)} · ${S.charts.length} chart</h3>
    ${keys
      .map(
        (k) => `<div style="margin:12px 0 6px" class="small"><b style="color:var(--txt)">${esc(k)}</b> · ${groups[k].length}</div>
        <div class="chart-grid">
          ${groups[k]
            .slice(0, 200)
            .map(
              (c) => `<div class="chart" data-file="${esc(c.fileId)}" data-label="${esc(S.chartsIcao + " " + (c.index || "") + " " + (c.proc || ""))}">
                <div class="ci">${esc(c.index || "")}</div>
                <div class="cp">${esc(c.proc || "")}</div>
                <div class="cr">rev ${esc(c.rev || "")}</div>
              </div>`
            )
            .join("")}
        </div>`
      )
      .join("")}
  </div>`;
}

function bindChartList() {
  document.querySelectorAll(".chart[data-file]").forEach((el) => {
    el.onclick = () => openOverlay(el.dataset.label, apiUrl("/api/chart?pdf=1&file=" + encodeURIComponent(el.dataset.file)));
  });
}

/* ------------------------------ LOGBOOK ---------------------------- */
function renderLogbook() {
  if (S.flightDetail) return renderFlightDetail();
  return `<div class="card"><h3>Logbook</h3><div id="lb-list" class="list"><div class="small">Carico…</div></div></div>`;
}

async function afterLogbook() {}

function renderFlightDetail() {
  const f = S.flightDetail.flight;
  const pts = S.flightDetail.positions || [];
  return `
  <div class="card">
    <div class="row">
      <button class="btn ghost small" id="lb-back">← Logbook</button>
      <div class="spacer"></div>
      <span class="small">${fmtDate(f.started_at)}</span>
    </div>
    <div class="flight-line">
      <span class="icao-badge">${esc(f.dep || "????")}</span>
      <span class="to">→</span>
      <span class="icao-badge">${esc(f.arr || "????")}</span>
    </div>
    <div class="badges">
      <span class="pill">${esc(f.callsign || "—")}</span>
      <span class="pill">${esc(f.reg || "")}</span>
      <span class="pill">${fmtDur((f.ended_at || f.last_at) - f.started_at)}</span>
      <span class="pill">${Math.round(f.distance || 0)} NM</span>
      <span class="pill">max ${fmtNum(f.max_alt)} ft</span>
    </div>
    <div id="lb-map" class="map tall"></div>
    <div class="row" style="margin-top:12px">
      <button class="btn" data-charts="${esc(f.dep || "")}">Chart ${esc(f.dep || "EP")}</button>
      <button class="btn" data-charts="${esc(f.arr || "")}">Chart ${esc(f.arr || "AR")}</button>
    </div>
    <div class="small" style="margin-top:10px">${pts.length} punti traccia</div>
  </div>`;
}

function bindFlightDetail() {
  const d = S.flightDetail;
  $("#lb-back").onclick = () => {
    S.flightDetail = null;
    render();
  };
  document.querySelectorAll("[data-charts]").forEach((b) => (b.onclick = () => openAirportCharts(b.dataset.charts)));
  const el = $("#lb-map");
  if (el && d && d.positions.length) {
    S.map = L.map(el, { zoomControl: false, attributionControl: false });
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", { maxZoom: 18 }).addTo(S.map);
    const ll = d.positions.map((p) => [p.lat, p.lon]);
    L.polyline(ll, { color: "#22d3ee", weight: 3 }).addTo(S.map);
    S.map.fitBounds(L.latLngBounds(ll).pad(0.25));
  }
}

async function loadLogbook() {
  const box = $("#lb-list");
  if (!box) return;
  try {
    const r = await api("/api/flights");
    const flights = r.flights || [];
    if (!flights.length) {
      box.innerHTML = `<div class="small">Nessun volo registrato. Avvia il tracker e vola: i voli finiscono qui da soli.</div>`;
      return;
    }
    box.innerHTML = flights
      .map(
        (f) => `<div class="item" data-flight="${esc(f.id)}">
          <div class="id">${esc(f.dep || "????")}<br>${esc(f.arr || "????")}</div>
          <div class="meta">
            <div class="n">${esc(f.callsign || "—")} · ${esc(f.aircraft || "")} ${esc(f.reg || "")}</div>
            <div class="t">${fmtDate(f.started_at)} · ${f.ended_at ? fmtDur(f.ended_at - f.started_at) : "in corso"} · ${Math.round(f.distance || 0)} NM</div>
          </div>
        </div>`
      )
      .join("");
    box.querySelectorAll("[data-flight]").forEach((el) => {
      el.onclick = async () => {
        try {
          const d = await api("/api/flights/" + encodeURIComponent(el.dataset.flight));
          S.flightDetail = d;
          $("#view").innerHTML = renderFlightDetail();
          bindFlightDetail();
          document.querySelectorAll("nav.tabs button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; S.flightDetail = null; render(); }));
        } catch (e) {
          toast(e.message, "err");
        }
      };
    });
  } catch (e) {
    box.innerHTML = `<div class="small">${esc(e.message)}</div>`;
  }
}

/* ------------------------------ PROFILO ---------------------------- */
function renderProfilo() {
  const st = S.settings || {};
  return `
  <div class="card">
    <h3>Account</h3>
    <div class="small">${esc(S.user.email)} · accesso permanente su questo dispositivo</div>
    <div class="badges" style="margin-top:10px">
      <span class="pill">${S.stats.flights || 0} voli nel logbook</span>
    </div>
  </div>
  <div class="card">
    <h3>Associazione</h3>
    <label>Username SimBrief</label>
    <input id="pf-sb" value="${esc(st.simbrief || "")}" placeholder="es. federico" />
    <label>Callsign (usato dal tracker)</label>
    <input id="pf-cs" value="${esc(st.callsign || "")}" placeholder="es. ITA123" />
    <label>Aeromobile</label>
    <input id="pf-ac" value="${esc(st.aircraft || "")}" placeholder="es. A320" />
    <label>Registrazione</label>
    <input id="pf-reg" value="${esc(st.reg || "")}" placeholder="es. EI-ITB" />
    <div style="height:14px"></div>
    <button class="btn primary" id="pf-save">Salva</button>
  </div>
  <div class="card">
    <h3>Tracker per MSFS</h3>
    <div class="hint">Crea un token, poi avvia <b>MSFS-Tablet-Tracker.exe</b> sul PC: ti chiederà server e token (una volta sola).</div>
    <div style="height:12px"></div>
    <button class="btn" id="trk-token">Genera token tracker</button>
    <div id="trk-out"></div>
  </div>
  <div class="card">
    <h3>Sessione</h3>
    <button class="btn ghost" id="pf-logout">Esci dall'account</button>
  </div>`;
}

function afterProfilo() {
  $("#pf-save").onclick = async () => {
    try {
      const r = await api("/api/settings", {
        method: "POST",
        body: {
          simbrief: $("#pf-sb").value,
          callsign: $("#pf-cs").value,
          aircraft: $("#pf-ac").value,
          reg: $("#pf-reg").value,
        },
      });
      S.settings = r.settings;
      toast("Impostazioni salvate", "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  };
  $("#trk-token").onclick = async () => {
    try {
      const r = await api("/api/tracker/token", { method: "POST" });
      $("#trk-out").innerHTML = `<div style="height:12px"></div>
        <div class="small">Token (mostrato una sola volta):</div>
        <div class="code-box" id="trk-code">${esc(r.token)}</div>
        <div style="height:8px"></div>
        <button class="btn ghost small" id="trk-copy" style="width:100%">Copia token</button>`;
      $("#trk-copy").onclick = async () => {
        try {
          await navigator.clipboard.writeText(r.token);
          toast("Token copiato", "ok");
        } catch (e) {
          toast("Copia manuale: seleziona il testo", "err");
        }
      };
    } catch (e) {
      toast(e.message, "err");
    }
  };
  $("#pf-logout").onclick = async () => {
    try {
      await api("/api/logout", { method: "POST" });
    } catch (e) {}
    S.token = "";
    S.user = null;
    localStorage.removeItem("jv_token");
    render();
  };
}

/* ------------------------------ overlay ---------------------------- */
function openOverlay(title, url) {
  $("#overlay-title").textContent = title || "Chart";
  $("#overlay-frame").src = url;
  $("#overlay").classList.remove("hidden");
}
function closeOverlay() {
  $("#overlay").classList.add("hidden");
  $("#overlay-frame").src = "about:blank";
}

/* --------------------------- deleghe globali ----------------------- */
document.addEventListener("click", (e) => {
  const auth = e.target.closest("[data-auth]");
  if (auth) {
    S.authMode = auth.dataset.auth;
    render();
    return;
  }
  if (e.target.id === "auth-go") {
    const email = $("#auth-email").value.trim();
    const pass = $("#auth-pass").value;
    const name = $("#auth-name") ? $("#auth-name").value.trim() : "";
    if (!email) return toast("Inserisci l'email", "err");
    if (pass.length < 6) return toast("Password di almeno 6 caratteri", "err");
    (async () => {
      try {
        if (S.authMode === "register") {
          const r = await api("/api/register", { method: "POST", body: { email, password: pass, name } });
          S.devCode = r.code || "";
          if (r.emailSent) toast("Codice inviato via email", "ok");
          doVerifyUI(email.toLowerCase());
        } else {
          const r = await api("/api/login", { method: "POST", body: { email, password: pass } });
          finishLogin(r);
        }
      } catch (ex) {
        toast(ex.message, "err");
      }
    })();
  }
});

/* logbook: caricamento quando serve */
const _origRenderTab = renderTab;
renderTab = function () {
  const out = _origRenderTab();
  if (S.tab === "logbook" && !S.flightDetail) setTimeout(loadLogbook, 0);
  return out;
};
