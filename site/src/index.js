// JeppViewer Cloud — Worker API + static app (Cloudflare Workers, D1)
//
//  API:
//   POST /api/register        {email,password,name}      -> invia codice (o lo restituisce se manca la mail)
//   POST /api/verify          {email,code}               -> sessione permanente (180 gg)
//   POST /api/login           {email,password}           -> sessione permanente
//   POST /api/logout
//   GET  /api/me                                         -> utente + impostazioni
//   POST /api/settings        {simbrief,callsign,aircraft,reg}
//   POST /api/tracker/token                               -> token del tracker (mostrato una volta)
//   POST /api/ingest          {lat,lon,alt,gs,hdg,vsi,onGround,callsign,dep,arr,reg}  (Bearer token tracker)
//   GET  /api/live                                        -> volo aperto + traccia
//   GET  /api/flights                                     -> logbook
//   GET  /api/flights/:id                                 -> volo + traccia
//   POST /api/plan            {simbrief}                  -> piano SimBrief (grezzo+normalizzato)
//   GET  /api/charts?icao=LIMC                            -> elenco chart dell'aeroporto
//   GET  /api/chart?file=<fileId>&pdf=1                   -> PDF (proxy, il token HF resta sul server)
//   GET  /api/airports?q=...                              -> ricerca aeroporti (dati HF)

const HF_REPO_DEFAULT = "Splitfnn/jepp-data";
const SESSION_DAYS = 180;

// Il frontend gira anche su GitHub Pages (github.io): le API devono essere
// raggiungibili da un'altra origine. L'autenticazione viaggia in un header
// Bearer (nessun cookie), quindi l'asterisco non espone sessioni.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-expose-headers": "content-disposition, content-type",
  "access-control-max-age": "86400",
};

const withCors = (res) => {
  const h = new Headers(res.headers);
  for (const k of Object.keys(CORS)) h.set(k, CORS[k]);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      try {
        return withCors(await api(request, env, ctx, url));
      } catch (err) {
        return json({ ok: false, error: String((err && err.message) || err) }, 500, CORS);
      }
    }
    return env.ASSETS.fetch(request);
  },
};

/* ---------------------------------- utils --------------------------------- */

const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
const now = () => Math.floor(Date.now() / 1000);
const nowMs = () => Date.now();

async function sha256(s) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

function hexToBytes(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

async function pbkdf2(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: hexToBytes(saltHex), iterations: 40000 },
    key,
    256
  );
  return hex(bits);
}

const validEmail = (e) => typeof e === "string" && /^[^@\s]+@[^@\s]+\.[a-zA-Z]{2,}$/.test(e) && e.length < 200;

async function body(request) {
  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) return await request.json();
  const fd = await request.formData();
  return Object.fromEntries(fd.entries());
}

function bearer(request) {
  const h = request.headers.get("authorization") || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : (request.headers.get("x-tracker-token") || "").trim();
}

async function userFromSession(request, env) {
  const token = bearer(request);
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare(
    "SELECT s.user_id AS id, u.email, u.name, u.verified FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?"
  )
    .bind(hash, now())
    .first();
  return row || null;
}

async function userFromTracker(request, env) {
  const token = bearer(request);
  if (!token) return null;
  const hash = await sha256(token);
  const row = await env.DB.prepare("SELECT user_id AS id FROM trackers WHERE token = ?").bind(hash).first();
  return row || null;
}

async function createSession(env, userId) {
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires, created_at) VALUES (?,?,?,?)")
    .bind(await sha256(token), userId, now() + SESSION_DAYS * 86400, now())
    .run();
  return token;
}

async function settingsOf(env, userId) {
  const row = await env.DB.prepare("SELECT simbrief, callsign, aircraft, reg FROM settings WHERE user_id = ?").bind(userId).first();
  return row || { simbrief: null, callsign: null, aircraft: null, reg: null };
}

/* ---------------------------------- email --------------------------------- */

async function sendCode(env, email, code) {
  const key = env.RESEND_API_KEY;
  if (!key) return false;
  const from = env.MAIL_FROM || "JeppViewer <onboarding@resend.dev>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      from,
      to: [email],
      subject: `JeppViewer — codice di verifica ${code}`,
      html: `<div style="font-family:system-ui,Segoe UI,sans-serif;background:#0b1220;color:#e6edf7;padding:28px;border-radius:16px">
        <h2 style="margin:0 0 6px;font-size:20px">JeppViewer Cloud</h2>
        <p style="color:#93a4bd;margin:0 0 18px">Il tuo codice di verifica:</p>
        <div style="font-size:34px;letter-spacing:10px;font-weight:700;color:#22d3ee">${code}</div>
        <p style="color:#64748b;font-size:13px;margin-top:18px">Valido 15 minuti. Se non hai richiesto l'account ignora questa email.</p>
      </div>`,
    }),
  });
  return res.ok;
}

/* ---------------------------------- HF data -------------------------------- */

function hfBase(env) {
  return `https://huggingface.co/datasets/${env.HF_REPO || HF_REPO_DEFAULT}/resolve/main`;
}

// Cache in memoria per isolate (la cache Cloudflare di default non è disponibile
// in questo runtime). I file HF restano comunque cachati dalla CDN di Hugging Face.
const MEM = new Map();

async function hfFetch(env, path, ctx, ttl = 3600) {
  const key = path;
  const hit = MEM.get(key);
  if (hit && hit.exp > Date.now()) {
    return new Response(hit.body, { headers: hit.headers });
  }
  const headers = {};
  if (env.HF_TOKEN) headers.authorization = `Bearer ${env.HF_TOKEN}`;
  const res = await fetch(`${hfBase(env)}/${path}`, { headers });
  if (!res.ok) return new Response(JSON.stringify({ error: `HF ${res.status}` }), { status: res.status });
  const type = res.headers.get("content-type") || "application/octet-stream";

  // JSON piccoli: tenuti in memoria. PDF/binari: streaming diretto.
  if (ttl > 0 && /json|text/.test(type)) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 4 * 1024 * 1024) {
      const hdrs = { "content-type": type, "cache-control": `public, max-age=${ttl}` };
      MEM.set(key, { exp: Date.now() + ttl * 1000, body: buf, headers: hdrs });
      if (MEM.size > 60) MEM.delete(MEM.keys().next().value);
      return new Response(buf, { headers: hdrs });
    }
    return new Response(buf, { headers: { "content-type": type } });
  }
  return new Response(res.body, {
    headers: { "content-type": type, "cache-control": "public, max-age=604800" },
  });
}

/* -------------------------------- schema D1 -------------------------------- */

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, pass TEXT NOT NULL, salt TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, code TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS trackers (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, label TEXT, created_at INTEGER NOT NULL, last_seen INTEGER)`,
  `CREATE INDEX IF NOT EXISTS trackers_user ON trackers(user_id)`,
  `CREATE TABLE IF NOT EXISTS settings (user_id TEXT PRIMARY KEY, simbrief TEXT, callsign TEXT, aircraft TEXT, reg TEXT, updated_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS flights (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, callsign TEXT, dep TEXT, arr TEXT, aircraft TEXT, reg TEXT, photo TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, last_at INTEGER, lat REAL, lon REAL, alt INTEGER, gs INTEGER, hdg INTEGER, distance REAL NOT NULL DEFAULT 0, max_alt INTEGER NOT NULL DEFAULT 0, ground_since INTEGER, points INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS flights_user ON flights(user_id, started_at)`,
  `CREATE TABLE IF NOT EXISTS positions (flight_id TEXT NOT NULL, ts INTEGER NOT NULL, lat REAL, lon REAL, alt INTEGER, gs INTEGER, hdg INTEGER, vsi INTEGER)`,
  `CREATE INDEX IF NOT EXISTS positions_flight ON positions(flight_id, ts)`,
];

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  for (const stmt of DDL) await env.DB.prepare(stmt).run();
  schemaReady = true;
}

/* ---------------------------------- router --------------------------------- */

async function api(request, env, ctx, url) {
  const p = url.pathname.replace(/\/+$/, "") || "/api";
  const m = request.method;
  if (p !== "/api/health") await ensureSchema(env);

  if (p === "/api/health") return json({ ok: true, service: "jeppviewer-cloud", time: now() });

  /* ---- registrazione / accesso ---- */
  if (p === "/api/register" && m === "POST") {
    const b = await body(request);
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const name = String(b.name || "").trim().slice(0, 60);
    if (!validEmail(email)) return json({ ok: false, error: "Email non valida" }, 400);
    if (password.length < 6) return json({ ok: false, error: "Password troppo corta (minimo 6 caratteri)" }, 400);

    const existing = await env.DB.prepare("SELECT id, verified FROM users WHERE email = ?").bind(email).first();
    if (existing && existing.verified) return json({ ok: false, error: "Email già registrata: accedi" }, 409);

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expires = now() + 15 * 60;

    if (!existing) {
      const salt = randomHex(16);
      await env.DB.prepare("INSERT INTO users (id,email,name,pass,salt,verified,created_at) VALUES (?,?,?,?,?,0,?)")
        .bind(randomHex(12), email, name || email.split("@")[0], await pbkdf2(password, salt), salt, now())
        .run();
    } else {
      const salt = randomHex(16);
      await env.DB.prepare("UPDATE users SET pass = ?, salt = ?, name = ? WHERE email = ?")
        .bind(await pbkdf2(password, salt), salt, name || email.split("@")[0], email)
        .run();
    }
    await env.DB.prepare("INSERT INTO codes (email,code,expires,tries) VALUES (?,?,?,0) ON CONFLICT(email) DO UPDATE SET code=excluded.code, expires=excluded.expires, tries=0")
      .bind(email, code, expires)
      .run();

    const sent = await sendCode(env, email, code);
    return json({ ok: true, needsVerify: true, emailSent: sent, ...(sent ? {} : { code }) });
  }

  if (p === "/api/verify" && m === "POST") {
    const b = await body(request);
    const email = String(b.email || "").trim().toLowerCase();
    const code = String(b.code || "").trim();
    const row = await env.DB.prepare("SELECT code, expires, tries FROM codes WHERE email = ?").bind(email).first();
    if (!row) return json({ ok: false, error: "Nessun codice attivo: registrati di nuovo" }, 400);
    if (row.expires < now()) return json({ ok: false, error: "Codice scaduto: richiedine uno nuovo" }, 400);
    if (row.tries >= 8) return json({ ok: false, error: "Troppi tentativi: registrati di nuovo" }, 429);
    if (row.code !== code) {
      await env.DB.prepare("UPDATE codes SET tries = tries + 1 WHERE email = ?").bind(email).run();
      return json({ ok: false, error: "Codice errato" }, 400);
    }
    const user = await env.DB.prepare("SELECT id, email, name FROM users WHERE email = ?").bind(email).first();
    if (!user) return json({ ok: false, error: "Utente inesistente" }, 404);
    await env.DB.prepare("UPDATE users SET verified = 1 WHERE id = ?").bind(user.id).run();
    await env.DB.prepare("DELETE FROM codes WHERE email = ?").bind(email).run();
    const token = await createSession(env, user.id);
    return json({ ok: true, token, user, settings: await settingsOf(env, user.id) });
  }

  if (p === "/api/login" && m === "POST") {
    const b = await body(request);
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const user = await env.DB.prepare("SELECT id, email, name, pass, salt, verified FROM users WHERE email = ?").bind(email).first();
    if (!user) return json({ ok: false, error: "Email o password errati" }, 401);
    const hash = await pbkdf2(password, user.salt);
    if (hash !== user.pass) return json({ ok: false, error: "Email o password errati" }, 401);
    if (!user.verified) return json({ ok: false, error: "Account non verificato: registrati di nuovo per il codice", needsVerify: true }, 403);
    const token = await createSession(env, user.id);
    return json({
      ok: true,
      token,
      user: { id: user.id, email: user.email, name: user.name },
      settings: await settingsOf(env, user.id),
    });
  }

  if (p === "/api/logout" && m === "POST") {
    const token = bearer(request);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha256(token)).run();
    return json({ ok: true });
  }

  /* ---- utente ---- */
  const user = await userFromSession(request, env);

  if (p === "/api/me") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const flights = await env.DB.prepare("SELECT COUNT(*) AS n FROM flights WHERE user_id = ? AND ended_at IS NOT NULL").bind(user.id).first();
    return json({ ok: true, user, settings: await settingsOf(env, user.id), stats: { flights: flights ? flights.n : 0 } });
  }

  if (p === "/api/settings" && m === "POST") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const b = await body(request);
    const clean = (v, n = 40) => (v === null || v === undefined ? null : String(v).trim().slice(0, n) || null);
    await env.DB.prepare(
      `INSERT INTO settings (user_id,simbrief,callsign,aircraft,reg,updated_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET simbrief=excluded.simbrief, callsign=excluded.callsign,
       aircraft=excluded.aircraft, reg=excluded.reg, updated_at=excluded.updated_at`
    )
      .bind(user.id, clean(b.simbrief, 60), clean(b.callsign, 12), clean(b.aircraft, 30), clean(b.reg, 10), now())
      .run();
    return json({ ok: true, settings: await settingsOf(env, user.id) });
  }

  if (p === "/api/tracker/token" && m === "POST") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const token = "trk_" + randomHex(24);
    await env.DB.prepare("INSERT INTO trackers (token,user_id,label,created_at) VALUES (?,?,?,?)")
      .bind(await sha256(token), user.id, "Tracker", now())
      .run();
    return json({ ok: true, token });
  }

  /* ---- tracker ---- */
  if (p === "/api/ingest" && m === "POST") {
    const owner = await userFromTracker(request, env);
    if (!owner) return json({ ok: false, error: "Token tracker non valido" }, 401);

    const b = await body(request);
    const num = (v, d = 0) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : d;
    };
    const lat = num(b.lat), lon = num(b.lon), alt = Math.round(num(b.alt)), gs = Math.round(num(b.gs));
    const hdg = Math.round(num(b.hdg)), vsi = Math.round(num(b.vsi));
    const onGround = b.onGround === true || b.onGround === 1 || b.onGround === "1";
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return json({ ok: false, error: "Posizione non valida" }, 400);

    const ts = now();
    let flight = await env.DB.prepare("SELECT * FROM flights WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1")
      .bind(owner.id)
      .first();

    const cs = b.callsign ? String(b.callsign).trim().toUpperCase().slice(0, 12) : null;
    const dep = b.dep ? String(b.dep).trim().toUpperCase().slice(0, 4) : null;
    const arr = b.arr ? String(b.arr).trim().toUpperCase().slice(0, 4) : null;
    const reg = b.reg ? String(b.reg).trim().toUpperCase().slice(0, 10) : null;
    const acft = b.aircraft ? String(b.aircraft).trim().slice(0, 30) : null;

    let created = false;
    if (flight && ts - (flight.last_at || flight.started_at) > 6 * 3600) {
      await env.DB.prepare("UPDATE flights SET ended_at = ? WHERE id = ?").bind(flight.last_at || ts, flight.id).run();
      flight = null;
    }
    if (!flight) {
      const id = randomHex(10);
      await env.DB.prepare(
        "INSERT INTO flights (id,user_id,callsign,dep,arr,aircraft,reg,started_at,lat,lon,alt,gs,hdg) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
      )
        .bind(id, owner.id, cs, dep, arr, acft, reg, ts, lat, lon, alt, gs, hdg)
        .run();
      flight = { id, started_at: ts, distance: 0, max_alt: 0, ground_since: null, points: 0 };
      created = true;
    }

    // distanza (haversine) solo in volo
    let distance = flight.distance || 0;
    if (flight.lat != null && gs > 30) {
      distance += haversine(flight.lat, flight.lon, lat, lon);
    }
    const maxAlt = Math.max(flight.max_alt || 0, alt);
    let groundSince = flight.ground_since;
    if (!onGround || gs > 45) groundSince = null;
    else if (groundSince == null && maxAlt > 300) groundSince = ts;

    await env.DB.prepare(
      `UPDATE flights SET last_at=?, lat=?, lon=?, alt=?, gs=?, hdg=?, distance=?, max_alt=?, ground_since=?,
       callsign=COALESCE(?,callsign), dep=COALESCE(?,dep), arr=COALESCE(?,arr), aircraft=COALESCE(?,aircraft),
       reg=COALESCE(?,reg), points=points+1 WHERE id=?`
    )
      .bind(ts, lat, lon, alt, gs, hdg, distance, maxAlt, groundSince, cs, dep, arr, acft, reg, flight.id)
      .run();

    await env.DB.prepare("INSERT INTO positions (flight_id,ts,lat,lon,alt,gs,hdg,vsi) VALUES (?,?,?,?,?,?,?,?)")
      .bind(flight.id, nowMs(), lat, lon, alt, gs, hdg, vsi)
      .run();

    let ended = false;
    if (groundSince && ts - groundSince >= 300) {
      await env.DB.prepare("UPDATE flights SET ended_at = ? WHERE id = ?").bind(ts, flight.id).run();
      ended = true;
    }

    await env.DB.prepare("UPDATE trackers SET last_seen = ? WHERE token = ?").bind(ts, await sha256(bearer(request))).run();
    return json({ ok: true, flightId: flight.id, created, ended, airborne: !onGround || gs > 45 });
  }

  /* ---- voli ---- */
  if (p === "/api/live") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const flight = await env.DB.prepare("SELECT * FROM flights WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1")
      .bind(user.id)
      .first();
    if (!flight) return json({ ok: true, flight: null, positions: [] });
    const pos = await env.DB.prepare("SELECT ts,lat,lon,alt,gs,hdg,vsi FROM positions WHERE flight_id = ? ORDER BY ts DESC LIMIT 900")
      .bind(flight.id)
      .all();
    return json({ ok: true, flight, positions: (pos.results || []).reverse() });
  }

  if (p === "/api/flights") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const rows = await env.DB.prepare(
      "SELECT id,callsign,dep,arr,aircraft,reg,photo,started_at,ended_at,distance,max_alt FROM flights WHERE user_id = ? ORDER BY started_at DESC LIMIT 100"
    )
      .bind(user.id)
      .all();
    return json({ ok: true, flights: rows.results || [] });
  }

  if (p.startsWith("/api/flights/")) {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const id = p.split("/")[3];
    const flight = await env.DB.prepare("SELECT * FROM flights WHERE id = ? AND user_id = ?").bind(id, user.id).first();
    if (!flight) return json({ ok: false, error: "Volo non trovato" }, 404);
    const pos = await env.DB.prepare("SELECT ts,lat,lon,alt,gs,hdg,vsi FROM positions WHERE flight_id = ? ORDER BY ts ASC").bind(id).all();
    return json({ ok: true, flight, positions: pos.results || [] });
  }

  /* ---- SimBrief ---- */
  if (p === "/api/plan" && m === "POST") {
    if (!user) return json({ ok: false, error: "Non autenticato" }, 401);
    const b = await body(request);
    const sb = String(b.simbrief || "").trim().replace(/^@/, "");
    if (!sb) return json({ ok: false, error: "Inserisci il tuo username SimBrief" }, 400);
    const res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?username=${encodeURIComponent(sb)}&json=1`, {
      headers: { "user-agent": "JeppViewerCloud/1.0 (+https://jeppviewer.app/contact)" },
    });
    if (res.status === 400) return json({ ok: false, error: `SimBrief: username "${sb}" non valido o nessun piano presente` }, 404);
    if (!res.ok) return json({ ok: false, error: `SimBrief HTTP ${res.status}` }, 502);
    const txt = await res.text();
    let ofp;
    try {
      ofp = JSON.parse(txt);
    } catch {
      return json({ ok: false, error: "SimBrief: nessun piano trovato per questo username" }, 404);
    }
    const fetchInfo = ofp && ofp.fetch;
    if (fetchInfo && fetchInfo.status && String(fetchInfo.status).toLowerCase().includes("error")) {
      return json({ ok: false, error: String(fetchInfo.message || "SimBrief: piano non disponibile") }, 404);
    }
    const plan = normalizeOfp(ofp);
    if (!plan.origin || !plan.dest) return json({ ok: false, error: "OFP senza aeroporti di partenza/arrivo" }, 404);
    plan.ofpUrl = `https://www.simbrief.com/ofp/flightplans/PDF.php?username=${encodeURIComponent(sb)}`;

    await env.DB.prepare(
      `INSERT INTO settings (user_id,simbrief,callsign,aircraft,reg,updated_at) VALUES (?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET simbrief=excluded.simbrief,
         callsign=COALESCE(excluded.callsign,settings.callsign),
         aircraft=COALESCE(excluded.aircraft,settings.aircraft),
         reg=COALESCE(excluded.reg,settings.reg), updated_at=excluded.updated_at`
    )
      .bind(user.id, sb, plan.callsign, plan.aircraftType, plan.reg, now())
      .run();

    return json({ ok: true, plan });
  }

  /* ---- chart + aeroporti (dati HF) ---- */
  if (p === "/api/airports") {
    const q = (url.searchParams.get("q") || "").trim().toUpperCase();
    const raw = await hfFetch(env, "airports.json", ctx, 86400);
    if (!raw.ok) return json({ ok: false, error: "Indice aeroporti non disponibile" }, 502);
    const list = await raw.json();
    const scored = [];
    for (const a of list) {
      const icao = (a.icao || "").toUpperCase();
      const name = (a.name || "").toUpperCase();
      const city = (a.city || "").toUpperCase();
      let score = 0;
      if (!q) score = 1;
      else if (icao === q) score = 100;
      else if (icao.startsWith(q)) score = 80;
      else if (name.startsWith(q)) score = 60;
      else if (city.startsWith(q)) score = 50;
      else if (name.includes(q)) score = 30;
      else if (city.includes(q)) score = 25;
      if (score) scored.push([score, a]);
      if (scored.length > 4000) break;
    }
    scored.sort((x, y) => y[0] - x[0] || (x[1].icao > y[1].icao ? 1 : -1));
    return json({ ok: true, results: scored.slice(0, 40).map((s) => s[1]) });
  }

  if (p === "/api/charts") {
    const icao = (url.searchParams.get("icao") || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{3,5}$/.test(icao)) return json({ ok: false, error: "ICAO non valido" }, 400);
    const r = await hfFetch(env, `charts-by-icao/${icao}.json`, ctx, 86400);
    if (!r.ok) return json({ ok: false, error: "Nessuna chart per questo aeroporto" }, 404);
    const charts = await r.json();
    return json({ ok: true, icao, charts });
  }

  if (p === "/api/chart") {
    const file = (url.searchParams.get("file") || "").trim();
    if (!/^[0-9A-Za-z]{6,32}$/.test(file)) return json({ ok: false, error: "file non valido" }, 400);
    const asPdf = url.searchParams.get("pdf") !== "0";
    const ll = file.slice(-2);
    const path = asPdf ? `charts-pdf/${ll}/${file}.pdf` : `charts/${ll}/${file}.tcl`;
    const r = await hfFetch(env, path, ctx, 604800);
    if (!r.ok) return json({ ok: false, error: "chart non trovata" }, 404);
    const headers = new Headers(r.headers);
    headers.set("content-type", asPdf ? "application/pdf" : "application/octet-stream");
    headers.set("content-disposition", `inline; filename="${file}.${asPdf ? "pdf" : "tcl"}"`);
    return new Response(r.body, { headers });
  }

  /* ---- foto aereo (planespotters.net) ---- */
  if (p === "/api/photo") {
    const reg = (url.searchParams.get("reg") || "").trim().toUpperCase();
    const icao24 = (url.searchParams.get("hex") || "").trim().toLowerCase();
    if (!reg && !icao24) return json({ ok: false, error: "reg o hex richiesto" }, 400);
    const target = reg
      ? `https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`
      : `https://api.planespotters.net/pub/photos/hex/${encodeURIComponent(icao24)}`;
    const r = await fetch(target, { headers: { "user-agent": "JeppViewerCloud/1.0 (+https://jeppviewer.app/contact)" } });
    if (!r.ok) return json({ ok: true, photo: null });
    const j = await r.json();
    const first = (j.photos || [])[0];
    if (!first) return json({ ok: true, photo: null });
    return json({
      ok: true,
      photo: {
        url: (first.thumbnail_large || first.thumbnail || {}).src || null,
        link: first.link || null,
        photographer: first.photographer || null,
      },
    });
  }

  return json({ ok: false, error: "Endpoint non trovato" }, 404);
}

/* --------------------------------- helpers -------------------------------- */

function haversine(lat1, lon1, lat2, lon2) {
  const R = 3440.065; // NM
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeOfp(o) {
  const g = o.general || {};
  const ac = o.aircraft || {};
  const atc = o.atc || {};
  const origin = o.origin || {};
  const dest = o.destination || {};
  const alt = o.alternate || {};
  const times = o.times || {};
  const fuel = o.fuel || {};
  const weights = o.weights || {};
  const fixes = (o.navlog && o.navlog.fix) || [];
  const route = (g.route || g.route_ifps || "").toString().replace(/\s+/g, " ").trim();
  return {
    origin: (origin.icao_code || "").toUpperCase(),
    dest: (dest.icao_code || "").toUpperCase(),
    alternate: (alt.icao_code || "").toUpperCase() || null,
    originName: origin.name || null,
    destName: dest.name || null,
    depRwy: origin.plan_rwy || null,
    arrRwy: dest.plan_rwy || null,
    callsign: (atc.callsign || `${g.icao_airline || ""}${g.flight_number || ""}` || "").toUpperCase().replace(/\s+/g, ""),
    aircraftType: (ac.icao_code || ac.icao || "").toUpperCase() || null,
    aircraftName: ac.name || null,
    reg: (ac.reg || "").toUpperCase() || null,
    route,
    distanceNm: Number(g.route_distance || 0) || null,
    cruiseAlt: Number(g.initial_altitude || 0) || null,
    blockTime: times.est_time_enroute || null,
    fuelKg: Number(fuel.plan_ramp || fuel.enroute_burn || 0) || null,
    zfw: Number(weights.est_zfw || 0) || null,
    pax: Number(weights.pax_count_actual || 0) || null,
    fixes: fixes
      .map((f) => ({
        ident: (f.ident || "").toUpperCase(),
        lat: Number(f.pos_lat) || null,
        lon: Number(f.pos_long) || null,
        alt: Number(f.alt_feet_max || 0) || null,
      }))
      .filter((f) => f.ident && f.lat && f.lon),
    updatedAt: now(),
  };
}
