/* ============================================================================
   JeppViewer — un'unica app: mappa live + traffico VATSIM + meteo + piano
   + chart + logbook. Nessuna chiave API: OpenFreeMap (vettoriale), Esri,
   OpenTopoMap, RainViewer, aviationweather.gov, VATSIM data feed.
   ============================================================================ */
(function () {
  "use strict";

  /* ------------------------------- API -------------------------------- */
  const API_BASE = (() => {
    const q = new URLSearchParams(location.search).get("api");
    if (q) {
      try { sessionStorage.setItem("jv_api", q.replace(/\/+$/, "")); } catch (e) {}
    }
    let saved = "";
    try { saved = sessionStorage.getItem("jv_api") || ""; } catch (e) {}
    if (saved) return saved;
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
    const res = await fetch(apiUrl(path), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    let j = {};
    try { j = await res.json(); } catch (e) {}
    if (!res.ok || j.ok === false) throw new Error(j.error || "Errore di rete (" + res.status + ")");
    return j;
  }

  /* ------------------------------ helpers ------------------------------ */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  const num = (n, d = 0) => (n == null || n === "" || !isFinite(n) ? "—" : Math.round(n).toLocaleString("it-IT"));
  const fmtDur = (sec) => {
    if (sec == null || !isFinite(sec) || sec < 0) return "—";
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? h + "h " + String(m).padStart(2, "0") + "m" : m + "m";
  };
  const fmtUTC = (unix) => (unix ? new Date(unix * 1000).toISOString().slice(11, 16) + "Z" : "—");
  const fmtDate = (unix) =>
    unix ? new Date(unix * 1000).toLocaleDateString("it-IT", { day: "2-digit", month: "short", year: "2-digit" }) : "—";
  /* Vertical speed al contatto: il dato che conta in un logbook. */
  const fmtFpm = (v) => {
    if (v == null || v === "" || !isFinite(v)) return "—";
    const n = Math.round(Number(v));
    return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n) + " fpm";
  };
  const fpmColor = (v) => {
    if (v == null || v === "" || !isFinite(v)) return "#8ea4bd";
    const n = Math.abs(Number(v));
    return n < 300 ? "#34d399" : n < 600 ? "#fbbf24" : "#f87171";
  };
  const one = (v, dec = 1) => (v == null || v === "" || !isFinite(v) ? "—" : Number(v).toFixed(dec));
  const SRC_LABEL = { elevatex: "ElevateX", volanta: "Volanta", vatsim: "VATSIM", tracker: "Tracker PC" };
  const srcName = (f) => (f && f.source && f.source !== "tracker" ? SRC_LABEL[f.source] || f.source : "");
  const srcPill = (f) => {
    const s = srcName(f);
    return s ? '<span class="pill src">' + esc(s) + "</span>" : "";
  };

  function toast(msg, kind = "") {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.className = "toast " + kind;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (el.className = "toast hidden"), 3800);
  }

  /* ------------------------------- stato ------------------------------- */
  const S = {
    token: localStorage.getItem("jv_token") || "",
    user: null, settings: {}, stats: {},
    tab: "volo",
    plan: JSON.parse(localStorage.getItem("jv_plan") || "null"),
    live: { flight: null, positions: [] },
    apt: {},            // icao -> {id,lat,lon,name}
    aptKey: "", aptMarks: [],
    base: localStorage.getItem("jv_base") || "dark",
    show: Object.assign({ vatsim: true, ivao: true, atc: true, route: true, gates: true, radar: false, metar: false },
      JSON.parse(localStorage.getItem("jv_show") || "{}")),
    map: null, mapReady: false, follow: false, fitted: false, ownMarker: null,
    vatsim: [], vatsimAt: 0, ivao: [], ivaoAt: 0, atc: [], atcAt: 0,
    atcCov: {}, atcSel: "",
    metarNear: [], photos: {}, aptIcao: "", aptKeyCard: "", aptClosed: "",
    aptLayout: {}, aptLayoutKey: "", standMarkers: [], layoutTimer: null,
    radarHost: "", radarFrames: [], radarIdx: 0, radarTimer: null,
    charts: null, chartsIcao: "", geo: {}, metarIcao: "", metarSel: null, airac: null,
    logbook: [], flightDetail: null,
    connections: [], connBusy: false, syncBusy: false, elevLink: null, elevTimer: null, connMsg: "", connVlUser: "",
    trfQuery: "", atcQuery: "", atcType: "", omniItems: [],
    authMode: "login", pendingEmail: "", devCode: "",
    timer: null, trfTimer: null, radarRefresh: null, metarDebounce: null,
  };

  /* ---------------------------- basemaps ------------------------------- */
  const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
  const BASES = {
    dark:   { label: "Notte",    style: "https://tiles.openfreemap.org/styles/dark" },
    light:  { label: "Chiaro",   style: "https://tiles.openfreemap.org/styles/positron" },
    street: { label: "Strade",   style: "https://tiles.openfreemap.org/styles/liberty" },
    bright: { label: "Dettagli", style: "https://tiles.openfreemap.org/styles/bright" },
    sat:    { label: "Satellite", raster: { tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"], maxzoom: 14 } },
    topo:   { label: "Terreno",   raster: { tiles: ["https://a.tile.opentopomap.org/{z}/{x}/{y}.png"], maxzoom: 13 } },
  };
  const OVERLAYS = [
    { id: "vatsim", label: "Traffico VATSIM", icon: "✈" },
    { id: "atc",    label: "Controllori VATSIM", icon: "🎧" },
    { id: "ivao",   label: "Traffico IVAO",   icon: "🛫" },
    { id: "route",  label: "Rotta pianificata", icon: "🧭" },
    { id: "gates",  label: "Gate e piste",    icon: "🅿" },
    { id: "radar",  label: "Radar pioggia",   icon: "🌧" },
    { id: "metar",  label: "METAR aeroporti", icon: "🌡" },
  ];

  /* Tutti gli aerei delle due reti (VATSIM + IVAO) in un'unica lista. */
  const allPilots = () => S.vatsim.concat(S.ivao);

  /* Controllori VATSIM: ruoli, colori sulla mappa, rating. */
  const ATC_TYPES = {
    TWR: { label: "Torre (Tower)", color: "#fb923c" },
    APP: { label: "Avvicinamento (Approach / Radar)", color: "#38bdf8" },
    DEP: { label: "Partenze (Departure)", color: "#22d3ee" },
    CTR: { label: "Area (Center / Radar)", color: "#34d399" },
    GND: { label: "Ground (rullaggio)", color: "#94a3b8" },
    DEL: { label: "Delivery (consegna autorizzazioni)", color: "#a78bfa" },
    FSS: { label: "FSS (servizio informazioni volo)", color: "#fbbf24" },
    ATIS: { label: "ATIS (informazioni aeroporto)", color: "#f472b6" },
    OTHER: { label: "Altro", color: "#cbd5e1" },
  };
  const ATC_ORDER = ["TWR", "APP", "DEP", "CTR", "GND", "DEL", "FSS", "ATIS", "OTHER"];
  const ATC_RATINGS = { 0: "SUS", 1: "OBS", 2: "S1", 3: "S2", 4: "S3", 5: "C1", 6: "C2", 7: "C3", 8: "I1", 9: "I2", 10: "I3", 11: "SUP", 12: "ADM" };
  const atcType = (c) => ATC_TYPES[(c && c.type) || "OTHER"] || ATC_TYPES.OTHER;
  const allAtc = () => S.atc || [];

  function styleFor(key) {
    const b = BASES[key] || BASES.dark;
    if (!b.raster) return b.style;
    return {
      version: 8,
      glyphs: GLYPHS,
      sources: { base: { type: "raster", tiles: b.raster.tiles, tileSize: 256, maxzoom: b.raster.maxzoom || 16 } },
      layers: [{ id: "base", type: "raster", source: "base" }],
    };
  }

  /* ------------------------------- mappa ------------------------------- */
  function initMap() {
    if (S.map) return;
    const m = new maplibregl.Map({
      container: "map",
      style: styleFor(S.base),
      center: [9.5, 44.5],
      zoom: 4.3,
      minZoom: 1.5,
      maxZoom: 16,
      dragRotate: false,
      attributionControl: { compact: true },
    });
    S.map = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
    m.on("style.load", onStyleLoad);
    m.on("moveend", () => {
      updateAirportCard();
      scheduleAirportLayout();
      clearTimeout(S.metarDebounce);
      S.metarDebounce = setTimeout(() => { if (S.show.metar) loadMetarBbox(); }, 1400);
    });
    m.on("click", "vatsim-layer", (e) => {
      const f = e.features && e.features[0];
      if (f) showPilotDetail(f.properties.cs);
    });
    m.on("click", "ivao-layer", (e) => {
      const f = e.features && e.features[0];
      if (f) showPilotDetail(f.properties.cs);
    });
    m.on("click", "vatc-layer", (e) => {
      const f = e.features && e.features[0];
      if (f) showAtcDetail(f.properties.cs);
    });
    m.on("click", "vatc-labels", (e) => {
      const f = e.features && e.features[0];
      if (f) showAtcDetail(f.properties.cs);
    });
    /* clic sul settore colorato: apre il controllore che lo copre (come VATSIM Radar) */
    m.on("click", "atc-cov-fill", (e) => {
      /* se il clic e' su un aereo o su un controllore vince quello */
      const top = ["vatc-layer", "vatc-labels", "vatsim-layer", "ivao-layer", "metar-dots"].filter((id) => m.getLayer(id));
      if (top.length && m.queryRenderedFeatures(e.point, { layers: top }).length) return;
      const f = e.features && e.features[0];
      if (f) showAtcDetail(f.properties.cs);
    });
    m.on("click", "metar-dots", (e) => {
      const f = e.features && e.features[0];
      if (f) openMeteo(f.properties.id);
    });
    ["vatsim-layer", "ivao-layer", "vatc-layer", "vatc-labels", "atc-cov-fill", "metar-dots"].forEach((id) =>
      m.on("mouseenter", id, () => (m.getCanvas().style.cursor = "pointer"))
    );
    ["vatsim-layer", "ivao-layer", "vatc-layer", "vatc-labels", "atc-cov-fill", "metar-dots"].forEach((id) =>
      m.on("mouseleave", id, () => (m.getCanvas().style.cursor = ""))
    );
  }

  function planeSvg(color) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M32 3c2.2 0 3.6 2.6 3.9 6.6l1.2 13.2 21.6 12.6c1.6.9 2.3 2.2 2.3 3.7v3.4L37 37.6l.9 14.7 7.6 5.4c.9.7 1.4 1.5 1.4 2.6v2.2L32 60.1 17.1 62.5v-2.2c0-1.1.5-1.9 1.4-2.6l7.6-5.4.9-14.7L4 42.5v-3.4c0-1.5.7-2.8 2.3-3.7l21.6-12.6 1.2-13.2C29.4 5.6 29.8 3 32 3z" fill="' + color + '"/></svg>';
  }

  function addPlaneImages(done) {
    const defs = [
      ["pl-gnd", "#9fb0c4"], ["pl-low", "#37e0c4"], ["pl-mid", "#34d399"],
      ["pl-high", "#fbbf24"], ["pl-vhigh", "#f472b6"],
    ];
    let n = 0;
    const tick = () => { if (++n === defs.length) done(); };
    defs.forEach(([name, color]) => {
      if (S.map.hasImage(name)) return tick();
      const img = new Image(64, 64);
      img.onload = () => {
        try { if (!S.map.hasImage(name)) S.map.addImage(name, img, { pixelRatio: 2 }); } catch (e) {}
        tick();
      };
      img.onerror = tick;
      img.src = "data:image/svg+xml;base64," + btoa(planeSvg(color));
    });
  }

  function onStyleLoad() {
    if (!S.map) return;
    S.mapReady = false;
    addPlaneImages(() => {
      S.mapReady = true;
      addLayers();
      S.aptKey = "";
      refreshMapData();
    });
  }

  function addLayers() {
    const m = S.map;
    const empty = { type: "FeatureCollection", features: [] };
    const has = (id) => !!m.getLayer(id);

    if (!m.getSource("own-track")) m.addSource("own-track", { type: "geojson", data: empty });
    if (!has("own-track-line"))
      m.addLayer({
        id: "own-track-line", type: "line", source: "own-track",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#37e0c4", "line-width": 2.6, "line-opacity": 0.95 },
      });

    if (!m.getSource("plan-route")) m.addSource("plan-route", { type: "geojson", data: empty });
    if (!has("plan-route-line"))
      m.addLayer({
        id: "plan-route-line", type: "line", source: "plan-route",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#8b9dff", "line-width": 1.8, "line-opacity": 0.85, "line-dasharray": [2.5, 2.5] },
      });

    /* Copertura dei controllori: settori FIR/ARTCC/settori radar (VATSpy) e
       avvicinamenti (SimAware TRACON), gli stessi dati di VATSIM Radar.
       Sono sotto i pallini dei controllori, cosi' i pallini restano visibili. */
    if (!m.getSource("atc-cov")) m.addSource("atc-cov", { type: "geojson", data: empty });
    if (!has("atc-cov-fill"))
      m.addLayer({
        id: "atc-cov-fill", type: "fill", source: "atc-cov",
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.08 },
      });
    if (!has("atc-cov-line"))
      m.addLayer({
        id: "atc-cov-line", type: "line", source: "atc-cov",
        layout: { "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 1.1, "line-opacity": 0.6 },
      });
    if (!m.getSource("atc-sel")) m.addSource("atc-sel", { type: "geojson", data: empty });
    if (!has("atc-sel-fill"))
      m.addLayer({
        id: "atc-sel-fill", type: "fill", source: "atc-sel",
        filter: ["==", ["get", "kind"], "cov"],
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.17 },
      });
    if (!has("atc-sel-line"))
      m.addLayer({
        id: "atc-sel-line", type: "line", source: "atc-sel",
        filter: ["==", ["get", "kind"], "cov"],
        layout: { "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 2.4, "line-opacity": 0.95 },
      });
    if (!has("atc-range-fill"))
      m.addLayer({
        id: "atc-range-fill", type: "fill", source: "atc-sel",
        filter: ["==", ["get", "kind"], "range"],
        paint: { "fill-color": ["get", "color"], "fill-opacity": 0.05 },
      });
    if (!has("atc-range-line"))
      m.addLayer({
        id: "atc-range-line", type: "line", source: "atc-sel",
        filter: ["==", ["get", "kind"], "range"],
        layout: { "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-dasharray": [3, 2], "line-opacity": 0.85 },
      });

    /* controllori VATSIM: pallino colorato per ruolo + etichetta con frequenza */
    if (!m.getSource("vatc")) m.addSource("vatc", { type: "geojson", data: empty });
    if (!has("vatc-layer"))
      m.addLayer({
        id: "vatc-layer", type: "circle", source: "vatc",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 3, 5, 5.5, 9, 8],
          "circle-color": ["get", "color"],
          "circle-stroke-width": 1.4,
          "circle-stroke-color": "#05080f",
          "circle-opacity": 0.95,
        },
      });
    if (!has("vatc-labels"))
      m.addLayer({
        id: "vatc-labels", type: "symbol", source: "vatc", minzoom: 4.2,
        layout: {
          "text-field": ["get", "txt"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 10,
          "text-offset": ["get", "off"],
          "text-anchor": "top",
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "text-optional": false,
        },
        paint: { "text-color": ["get", "tcol"], "text-halo-color": "#05080f", "text-halo-width": 1.6 },
      });

    if (!m.getSource("vatsim")) m.addSource("vatsim", { type: "geojson", data: empty });
    if (!has("vatsim-layer"))
      m.addLayer({
        id: "vatsim-layer", type: "symbol", source: "vatsim",
        layout: {
          "icon-image": ["get", "band"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.34, 5, 0.5, 8, 0.72, 12, 0.95],
          "icon-rotate": ["get", "hdg"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });

    if (!m.getSource("ivao")) m.addSource("ivao", { type: "geojson", data: empty });
    if (!has("ivao-layer"))
      m.addLayer({
        id: "ivao-layer", type: "symbol", source: "ivao",
        layout: {
          "icon-image": ["get", "band"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.34, 5, 0.5, 8, 0.72, 12, 0.95],
          "icon-rotate": ["get", "hdg"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
      });

    if (!m.getSource("metar-pts")) m.addSource("metar-pts", { type: "geojson", data: empty });
    if (!has("metar-dots"))
      m.addLayer({
        id: "metar-dots", type: "circle", source: "metar-pts",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 2.5, 5, 4.5, 9, 6.5],
          "circle-color": ["match", ["get", "cat"], "VFR", "#22c55e", "MVFR", "#3b82f6", "IFR", "#ef4444", "LIFR", "#a855f7", "#7f92ad"],
          "circle-stroke-width": 1.2,
          "circle-stroke-color": "#05080f",
          "circle-opacity": 0.92,
        },
      });
    if (!has("metar-labels"))
      m.addLayer({
        id: "metar-labels", type: "symbol", source: "metar-pts", minzoom: 4.6,
        layout: {
          "text-field": ["get", "id"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 9.5,
          "text-offset": [0, 1.1],
          "text-anchor": "top",
          "text-allow-overlap": false,
        },
        paint: { "text-color": "#b9cbe2", "text-halo-color": "#05080f", "text-halo-width": 1.4 },
      });

    /* --- vista aeroporto (piste, raccordi, piazzali) come VATSIM Radar --- */
    const omt = omtSourceId();
    /* Il basemap disegna la pista come una striscia bianca spessa (e i raccordi
       sottili): si spengono le sue linee e resta il disegno nostro, grigio e
       sottile come su VATSIM Radar, con i numeri rossi in grassetto. */
    (m.getStyle().layers || []).forEach((l) => {
      /* i layer aggiunti da noi (apt-…) restano come sono */
      if (l["source-layer"] !== "aeroway" || String(l.id).startsWith("apt-")) return;
      try {
        if (l.type === "line" || l.type === "symbol") m.setLayoutProperty(l.id, "visibility", "none");
        else if (l.type === "fill") {
          m.setPaintProperty(l.id, "fill-color", "#2b3644");
          m.setPaintProperty(l.id, "fill-opacity", 0.9);
        }
      } catch (e) {}
    });
    if (!has("apt-apron"))
      m.addLayer({
        id: "apt-apron", type: "fill", source: omt, "source-layer": "aeroway", minzoom: 11.8,
        filter: ["==", ["get", "class"], "apron"],
        paint: { "fill-color": "#26313e", "fill-opacity": 0.9 },
      });
    /* raccordi (taxiway): bordo scuro + linea chiara e spessa, così la rete di
       rullaggio si legge subito su tutte le mappe, anche quella scura. */
    if (!has("apt-taxiway-case"))
      m.addLayer({
        id: "apt-taxiway-case", type: "line", source: omt, "source-layer": "aeroway", minzoom: 11.8,
        filter: ["==", ["get", "class"], "taxiway"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#050a11",
          "line-width": ["interpolate", ["linear"], ["zoom"], 11.8, 1.6, 14, 3.8, 17, 9.2],
          "line-opacity": 0.8,
        },
      });
    if (!has("apt-taxiway"))
      m.addLayer({
        id: "apt-taxiway", type: "line", source: omt, "source-layer": "aeroway", minzoom: 11.8,
        filter: ["==", ["get", "class"], "taxiway"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#d3dfee",
          "line-width": ["interpolate", ["linear"], ["zoom"], 11.8, 1, 14, 2.8, 17, 6.8],
          "line-opacity": 0.96,
        },
      });
    if (!has("apt-runway-case"))
      m.addLayer({
        id: "apt-runway-case", type: "line", source: omt, "source-layer": "aeroway", minzoom: 10.4,
        filter: ["==", ["get", "class"], "runway"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#202a37",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10.4, 2.4, 12, 4, 14, 7.2, 17, 11.6],
          "line-opacity": 0.85,
        },
      });
    if (!has("apt-runway"))
      m.addLayer({
        id: "apt-runway", type: "line", source: omt, "source-layer": "aeroway", minzoom: 10.4,
        filter: ["==", ["get", "class"], "runway"],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": "#8d99aa",
          "line-width": ["interpolate", ["linear"], ["zoom"], 10.4, 1.6, 12, 2.8, 14, 5, 17, 8.4],
          "line-opacity": 0.95,
        },
      });
    /* Il basemap scrive i numeri di pista con i due capi attaccati ("16L/34R"):
       si spengono le sue etichette e restano solo le nostre, separate. */
    (m.getStyle().layers || []).forEach((l) => {
      if (l.type === "symbol" && l["source-layer"] === "aeroway" && !String(l.id).startsWith("apt-")) {
        try { m.setLayoutProperty(l.id, "visibility", "none"); } catch (e) {}
      }
    });

    /* Numeri di pista scritti come sui cartelli: un'etichetta per ogni testata
       (16L, 16R, 34L, 34R), non "16L/34R" attaccati sulla stessa riga. Le
       testate arrivano da OpenStreetMap e le posiziona loadAirportLayout(). */
    if (!m.getSource("rwy-ends")) m.addSource("rwy-ends", { type: "geojson", data: empty });
    if (!has("apt-rwy-end"))
      m.addLayer({
        id: "apt-rwy-end", type: "symbol", source: "rwy-ends", minzoom: 11.4,
        layout: {
          "text-field": ["get", "ref"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 11.4, 9.5, 14, 11.5, 17, 14],
          "text-letter-spacing": 0.02,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "text-padding": 1,
        },
        paint: {
          "text-color": "#ff3b30",
          "text-halo-color": "#05080f",
          "text-halo-width": 1.9,
          "text-halo-blur": 0.5,
        },
      });
    /* Lettere dei raccordi (A, B, C…) dove OSM le ha, come sulla carta a terra. */
    if (!has("apt-taxi-lbl"))
      m.addLayer({
        id: "apt-taxi-lbl", type: "symbol", source: omt, "source-layer": "aeroway", minzoom: 13.6,
        filter: ["all", ["==", ["get", "class"], "taxiway"], ["has", "ref"]],
        layout: {
          "text-field": ["get", "ref"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 13.6, 9, 17, 12],
          "symbol-placement": "line",
          "text-padding": 6,
        },
        paint: { "text-color": "#e6f3d2", "text-halo-color": "#05080f", "text-halo-width": 1.7 },
      });
    if (!has("apt-name"))
      m.addLayer({
        id: "apt-name", type: "symbol", source: omt, "source-layer": "aerodrome_label", minzoom: 8.6,
        layout: {
          "text-field": ["coalesce", ["get", "icao"], ["get", "name"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 9, 10, 14, 13],
          "text-offset": [0, 1.2],
          "text-anchor": "top",
          "text-allow-overlap": false,
        },
        paint: { "text-color": "#ffd27a", "text-halo-color": "#05080f", "text-halo-width": 1.7 },
      });
  }

  function omtSourceId() {
    const st = S.map.getStyle();
    const sources = (st && st.sources) || {};
    if (sources.openmaptiles) return "openmaptiles";
    if (sources.omt) return "omt";
    S.map.addSource("omt", { type: "vector", url: "https://tiles.openfreemap.org/planet" });
    return "omt";
  }

  function refreshMapData() {
    drawTraffic();
    drawMetar();
    updateOwn(S.live.flight, S.live.positions);
    drawPlan();
    loadAirportLayout(false);
    if (S.show.radar) { buildRadarLayers(); startRadarAnim(); }
  }

  function setBase(key) {
    if (!BASES[key]) key = "dark";
    S.base = key;
    try { localStorage.setItem("jv_base", key); } catch (e) {}
    buildLayerUI();
    if (!S.map) return;
    S.map.setStyle(styleFor(key));
  }

  function buildLayerUI() {
    const b = $("#bases");
    if (b)
      b.innerHTML = Object.keys(BASES)
        .map((k) => '<button data-base="' + k + '" class="' + (S.base === k ? "on" : "") + '">' + BASES[k].label + "</button>")
        .join("");
    const t = $("#toggles");
    if (t)
      t.innerHTML = OVERLAYS.map(
        (o) => '<button class="tg' + (S.show[o.id] ? " on" : "") + '" data-toggle="' + o.id + '"><i>' + o.icon + "</i>" + o.label + '<span class="sw"></span></button>'
      ).join("");
    const bar = $("#radar-bar");
    if (bar) bar.classList.toggle("hidden", !S.show.radar);
  }

  function toggleLayer(id) {
    S.show[id] = !S.show[id];
    try { localStorage.setItem("jv_show", JSON.stringify(S.show)); } catch (e) {}
    buildLayerUI();
    if (id === "radar") {
      if (S.show.radar) loadRadar();
      else { stopRadarAnim(); removeRadarLayers(); }
    }
    if (id === "vatsim") {
      if (S.show.vatsim) fetchTraffic();
      else if (S.map && S.map.getSource("vatsim")) S.map.getSource("vatsim").setData({ type: "FeatureCollection", features: [] });
    }
    if (id === "atc") {
      if (S.show.atc && !allAtc().length) fetchTraffic();
      else drawAtc();
    }
    if (id === "ivao") {
      if (S.show.ivao) fetchIvao();
      else if (S.map && S.map.getSource("ivao")) S.map.getSource("ivao").setData({ type: "FeatureCollection", features: [] });
    }
    if (id === "route") drawPlan();
    if (id === "gates") loadAirportLayout(true);
    if (id === "metar") {
      if (S.show.metar) loadMetarBbox();
      else if (S.map && S.map.getSource("metar-pts")) S.map.getSource("metar-pts").setData({ type: "FeatureCollection", features: [] });
    }
  }

  /* ------------------------------- geo --------------------------------- */
  const R_NM = 3440.065;
  function gcDist(lat1, lon1, lat2, lon2) {
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    return R_NM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function gcLine(a, b, n = 56) {
    const R = Math.PI / 180, D = 180 / Math.PI;
    const f1 = a[1] * R, l1 = a[0] * R, f2 = b[1] * R, l2 = b[0] * R;
    const d = 2 * Math.asin(Math.sqrt(Math.sin((f2 - f1) / 2) ** 2 + Math.cos(f1) * Math.cos(f2) * Math.sin((l2 - l1) / 2) ** 2));
    if (!isFinite(d) || d === 0) return [a, b];
    const out = [];
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(f1) * Math.cos(l1) + B * Math.cos(f2) * Math.cos(l2);
      const y = A * Math.cos(f1) * Math.sin(l1) + B * Math.cos(f2) * Math.sin(l2);
      const z = A * Math.sin(f1) + B * Math.sin(f2);
      out.push([Math.atan2(y, x) * D, Math.atan2(z, Math.sqrt(x * x + y * y)) * D]);
    }
    return out;
  }

  /* ------------------------------ traffico ----------------------------- */
  function bandOf(alt) {
    if (alt < 500) return "pl-gnd";
    if (alt < 12000) return "pl-low";
    if (alt < 24000) return "pl-mid";
    if (alt < 34000) return "pl-high";
    return "pl-vhigh";
  }

  function drawTraffic() {
    if (!S.map || !S.mapReady) return;
    drawNet("vatsim", S.vatsim);
    drawNet("ivao", S.ivao);
    drawAtc();
  }

  /* Etichetta corta del controllore: ruolo + frequenza, come su VATSIM Radar.
     "LIRF_APP" -> "APP 118.700", "LFPG_N_APP" -> "N_APP 121.155". */
  function atcShortLabel(c) {
    const cs = String(c.callsign || "");
    const i = cs.indexOf("_");
    const tail = i >= 0 ? cs.slice(i + 1) : cs;
    return tail + "\n" + c.freq;
  }

  /* anello geodetico di raggio rNm attorno a un punto (copertura radar) */
  function circleRing(lat, lon, rNm, n = 72) {
    const pts = [];
    const R = 3440.065, d = rNm / R, f1 = lat * D2R, l1 = lon * D2R;
    for (let i = 0; i <= n; i++) {
      const b = (i / n) * 2 * Math.PI;
      const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(b));
      const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
      pts.push([(((l2 * R2D + 540) % 360) - 180), f2 * R2D]);
    }
    return pts;
  }

  /* Scarica i poligoni di copertura dei controllori online (una volta sola). */
  let covLoading = false;
  async function ensureAtcCov() {
    if (!S.show.atc || covLoading) return;
    const need = [];
    for (const c of allAtc()) if (c.cov && !S.atcCov[c.cov]) need.push(c.cov);
    const uniq = Array.from(new Set(need));
    if (!uniq.length) return;
    covLoading = true;
    try {
      for (let i = 0; i < uniq.length; i += 50) {
        const r = await api("/api/atccov?ids=" + encodeURIComponent(uniq.slice(i, i + 50).join(",")));
        Object.assign(S.atcCov, r.shapes || {});
      }
      covLoading = false;
      drawAtc();
    } catch (e) {
      covLoading = false;
    }
  }

  function drawAtcSel() {
    if (!S.map || !S.mapReady) return;
    const src = S.map.getSource("atc-sel");
    if (!src) return;
    const feats = [];
    const sel = S.atcSel ? allAtc().find((c) => c.callsign === S.atcSel) : null;
    if (sel && S.show.atc) {
      const col = atcType(sel).color;
      const sh = sel.cov ? S.atcCov[sel.cov] : null;
      if (sh) {
        for (const ring of sh.rings || []) {
          feats.push({
            type: "Feature",
            geometry: { type: "Polygon", coordinates: [ring] },
            properties: { cs: sel.callsign, color: col, kind: "cov" },
          });
        }
      }
      if (isFinite(sel.lat) && isFinite(sel.lon) && sel.visualRange) {
        feats.push({
          type: "Feature",
          geometry: { type: "Polygon", coordinates: [circleRing(sel.lat, sel.lon, sel.visualRange)] },
          properties: { cs: sel.callsign, color: col, kind: "range" },
        });
      }
    }
    src.setData({ type: "FeatureCollection", features: feats });
  }

  function drawAtc() {
    if (!S.map || !S.mapReady) return;
    const src = S.map.getSource("vatc");
    if (!src) return;
    const feats = [];
    if (S.show.atc) {
      const list = allAtc();
      /* piu' controllori sullo stesso aeroporto: etichette a ventaglio, come su VATSIM Radar */
      const groups = {};
      for (const c of list) {
        if (!isFinite(c.lat) || !isFinite(c.lon)) continue;
        const gk = c.lat.toFixed(3) + "," + c.lon.toFixed(3);
        (groups[gk] = groups[gk] || []).push(c);
      }
      const rank = { DEL: 0, GND: 1, TWR: 2, APP: 3, DEP: 4, CTR: 5, FSS: 6, ATIS: 7, OTHER: 8 };
      for (const gk of Object.keys(groups)) {
        const g = groups[gk].sort((a, b) => (rank[a.type] || 8) - (rank[b.type] || 8));
        const n = g.length;
        g.forEach((c, i) => {
          const t = atcType(c);
          /* colonna a ventaglio: ogni etichetta ha il suo posto, niente sovrapposizioni */
          const off = n === 1 ? [0, 1.1] : [Math.round((i - (n - 1) / 2) * 211) / 100, i % 2 ? 2.8 : 1.2];
          feats.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [c.lon, c.lat] },
            properties: {
              cs: c.callsign, color: t.color, txt: atcShortLabel(c), off,
              tcol: c.callsign === S.atcSel ? "#ffffff" : t.color,
            },
          });
        });
      }
    }
    src.setData({ type: "FeatureCollection", features: feats });
    /* poligoni di copertura dei settori online */
    const covSrc = S.map.getSource("atc-cov");
    if (covSrc) {
      const covFeats = [];
      if (S.show.atc) {
        for (const c of allAtc()) {
          if (!c.cov) continue;
          const sh = S.atcCov[c.cov];
          if (!sh) continue;
          const col = atcType(c).color;
          for (const ring of sh.rings || []) {
            covFeats.push({
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [ring] },
              properties: { cs: c.callsign, color: col },
            });
          }
        }
      }
      covSrc.setData({ type: "FeatureCollection", features: covFeats });
    }
    drawAtcSel();
    ensureAtcCov();
  }

  function drawNet(source, list) {
    const src = S.map && S.map.getSource(source);
    if (!src) return;
    const feats = [];
    for (const p of list || []) {
      if (!isFinite(p.lat) || !isFinite(p.lon)) continue;
      feats.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.lon, p.lat] },
        properties: { cs: p.callsign, hdg: p.hdg || 0, alt: p.alt || 0, band: bandOf(p.alt || 0) },
      });
    }
    src.setData({ type: "FeatureCollection", features: feats });
  }

  async function fetchTraffic() {
    try {
      const r = await api("/api/vatsim");
      S.vatsim = r.pilots || [];
      S.atc = r.controllers || [];
      S.vatsimAt = r.updated || 0;
      S.atcAt = S.vatsimAt;
      drawTraffic();
      updateTopbar();
      if (S.tab === "traffico") { renderTrafficList(); renderAtcList(); }
    } catch (e) {
      /* rete non raggiungibile: nessun allarme */
    }
  }

  async function fetchIvao() {
    try {
      const r = await api("/api/ivao");
      S.ivao = r.pilots || [];
      S.ivaoAt = r.updated || 0;
      drawTraffic();
      updateTopbar();
      if (S.tab === "traffico") renderTrafficList();
    } catch (e) {
      /* IVAO non raggiungibile: la mappa resta con VATSIM */
    }
  }

  function fetchAllTraffic() {
    if (S.show.vatsim || S.show.atc || S.tab === "traffico") fetchTraffic();
    if (S.show.ivao || S.tab === "traffico") fetchIvao();
  }

  function showPilotDetail(cs) {
    const p = allPilots().find((x) => x.callsign === cs);
    if (!p || !S.map) return;
    const el = $("#detail");
    el.classList.remove("hidden");
    el.innerHTML =
      '<div class="d-top"><span class="d-cs">' + esc(p.callsign) + '</span>' +
      '<span class="pill ' + (p.net === "IVAO" ? "ivao" : "vatsim") + '">' + esc(p.net || "VATSIM") + '</span>' +
      '<span class="pill">' + esc(p.ac || "—") + '</span>' +
      '<button class="d-x" data-close-detail>✕</button></div>' +
      '<div class="d-route"><span>' + esc(p.dep || "????") + '</span><span class="dim">→</span><span>' + esc(p.arr || "????") + '</span></div>' +
      '<div class="d-row"><span>Quota</span><b>' + (p.alt >= 10000 ? "FL" + Math.round(p.alt / 100) : num(p.alt) + " ft") + '</b></div>' +
      '<div class="d-row"><span>Velocità</span><b>' + num(p.gs) + ' kt</b></div>' +
      '<div class="d-row"><span>Rotta</span><b>' + num(p.hdg) + '°</b></div>' +
      '<div class="d-row"><span>Registrazione</span><b>' + esc(p.reg || "—") + '</b></div>' +
      '<div class="d-row"><span>Squawk</span><b>' + esc(p.squawk || "—") + '</b></div>' +
      (p.route ? '<div class="d-route-txt">' + esc(p.route) + '</div>' : "") +
      '<div class="ph" id="d-photo"><div class="ph-load">foto…</div></div>';
    S.map.easeTo({ center: [p.lon, p.lat], zoom: Math.max(S.map.getZoom(), 6), duration: 700 });
    const pKey = "p:" + p.callsign + ":" + (p.reg || "");
    const pParams = { reg: p.reg, callsign: p.callsign, type: p.ac };
    const pTitle = p.ac || p.callsign;
    const pReload = photoReloader("d-photo", pKey, pParams, pTitle);
    fetchPhoto(pKey, pParams).then((res) => renderPhotoInto("d-photo", res, pTitle, pReload));
  }

  function showAtcDetail(cs) {
    const c = allAtc().find((x) => x.callsign === cs);
    if (!c) return;
    S.atcSel = cs;
    drawAtc();
    const t = atcType(c);
    const el = $("#detail");
    if (!el) return;
    el.classList.remove("hidden");
    const lines = (c.atis || []).join(" ");
    const online = c.logon ? Math.max(0, Math.floor(Date.now() / 1000) - c.logon) : null;
    const rating = c.rating != null ? ATC_RATINGS[c.rating] || String(c.rating) : "";
    const sh = c.cov ? S.atcCov[c.cov] : null;
    const sectorName = c.sector || (sh && sh.name) || "";
    /* frequenze collegate ADESSO nello stesso aeroporto (solo quelle online) */
    const prefix = String(c.callsign || "").split("_")[0];
    const here = allAtc().filter((x) => x.callsign !== c.callsign && String(x.callsign || "").split("_")[0] === prefix);
    const hereHtml = here.length
      ? '<div class="sec">Frequenze attive ora a ' + esc(prefix) + "</div>" +
        here
          .map((x) => {
            const tt = atcType(x);
            return (
              '<button class="ri" data-atc="' + esc(x.callsign) + '"><span class="dot" style="background:' + tt.color + '"></span>' +
              '<span class="ri-id">' + esc(x.callsign) + "</span>" +
              '<span class="ri-main"><span class="ri-t"><span class="atc-freq">' + esc(x.freq) + " MHz</span> · " + esc(tt.label) + "</span></span></button>"
            );
          })
          .join("")
      : "";
    el.innerHTML =
      '<div class="d-top"><span class="d-cs">' + esc(c.callsign) + '</span>' +
      '<span class="pill" style="color:' + t.color + ';border-color:' + t.color + '66">' + esc(t.label) + '</span>' +
      '<button class="d-x" data-close-detail>✕</button></div>' +
      '<div class="d-route"><span class="atc-freq">' + esc(c.freq) + ' MHz</span><span class="dim">·</span><span>' + esc(c.airport || t.label) + '</span></div>' +
      (c.name ? '<div class="d-row"><span>Controllore</span><b>' + esc(c.name) + '</b></div>' : '') +
      '<div class="d-row"><span>Frequenza</span><b>' + esc(c.freq) + ' MHz</b></div>' +
      '<div class="d-row"><span>Tipo</span><b>' + esc(t.label) + '</b></div>' +
      (sectorName ? '<div class="d-row"><span>Settore</span><b>' + esc(sectorName) + '</b></div>' : '') +
      (c.cov ? '<div class="d-row"><span>Copertura radar</span><b>settore sulla mappa</b></div>' : '') +
      (c.visualRange ? '<div class="d-row"><span>Raggio di copertura</span><b>' + num(c.visualRange) + ' NM</b></div>' : '') +
      (rating ? '<div class="d-row"><span>Rating</span><b>' + esc(rating) + '</b></div>' : '') +
      (online != null ? '<div class="d-row"><span>Online da</span><b>' + fmtDur(online) + '</b></div>' : '') +
      (c.atisCode ? '<div class="d-row"><span>ATIS</span><b>' + esc(c.atisCode) + '</b></div>' : '') +
      hereHtml +
      (lines ? '<div class="sec">ATIS / informazioni</div><div class="raw route">' + esc(lines) + '</div>' : '') +
      (!isFinite(c.lat) || !isFinite(c.lon) ? '<div class="small" style="margin-top:6px">Posizione sulla mappa non disponibile per questo settore.</div>' : '');
    /* mappa: se c'e' il settore si inquadra il poligono, altrimenti si va sul punto */
    if (S.map) {
      if (sh && sh.rings && sh.rings.length) {
        let w = 180, e = -180, s = 90, nn = -90;
        for (const ring of sh.rings) for (const p of ring) { if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < s) s = p[1]; if (p[1] > nn) nn = p[1]; }
        try { S.map.fitBounds([[w, s], [e, nn]], { padding: 40, duration: 700, maxZoom: 9 }); } catch (err) {}
      } else if (isFinite(c.lat) && isFinite(c.lon)) {
        S.map.easeTo({ center: [c.lon, c.lat], zoom: Math.max(S.map.getZoom(), 7), duration: 700 });
      }
    }
  }

  /* --------------------------- foto aereo ---------------------------- */
  function photoPlaceholder(titleText) {
    return (
      '<div class="ph-none"><span class="ph-ico">✈</span><div><b>' + esc(titleText || "Aeromobile") +
      '</b><span>nessuna foto verificata di questo aereo</span></div></div>'
    );
  }

  function fetchPhoto(key, params, fresh) {
    if (!key) return Promise.resolve(null);
    if (!fresh && Object.prototype.hasOwnProperty.call(S.photos, key)) return Promise.resolve(S.photos[key]);
    delete S.photos[key];
    const qs = new URLSearchParams();
    Object.keys(params || {}).forEach((k) => {
      if (params[k]) qs.set(k, params[k]);
    });
    /* fresh: il server cerca di nuovo invece di usare la sua cache */
    if (fresh) qs.set("fresh", "1");
    /* versione della ricerca foto: invalida le vecchie risposte in cache */
    qs.set("v", "2");
    return api("/api/photo?" + qs.toString())
      .then((r) => { S.photos[key] = r; return r; })
      .catch(() => { S.photos[key] = null; return null; });
  }

  /* stesso aereo, ricerca nuova: serve al pulsante di ricarica */
  function photoReloader(id, key, params, titleText) {
    function reload() {
      fetchPhoto(key, params, true).then((res) => renderPhotoInto(id, res, titleText, reload));
    }
    return reload;
  }

  /* piccolo pulsante per cercare di nuovo la foto dell'aereo */
  const PH_RELOAD =
    '<button class="ph-re" type="button" title="Ricarica l\'immagine" aria-label="Ricarica l\'immagine">↻</button>';

  function bindPhotoReload(box, onReload) {
    if (!onReload) return;
    const b = box.querySelector(".ph-re");
    if (!b) return;
    b.onclick = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      b.classList.add("spin");
      onReload();
    };
  }

  function renderPhotoInto(id, res, titleText, onReload) {
    const box = document.getElementById(id);
    if (!box) return;
    const p = res && res.photo;
    const a = res && res.airline;
    const btn = onReload ? PH_RELOAD : "";
    if (!p) {
      box.innerHTML = photoPlaceholder((a && a.name) || titleText) + btn;
      bindPhotoReload(box, onReload);
      return;
    }
    /* l'etichetta dice su cosa è stata verificata la foto: esemplare esatto,
       oppure solo livrea e tipo. Il credito è sempre accanto all'immagine. */
    const label = (res && res.matchLabel) || p.label || "";
    const credit = p.credit
      ? esc(p.credit)
      : ["© " + (p.photographer || "—"), p.source || "Planespotters.net", p.operator || (a && a.name)]
          .filter(Boolean)
          .map(esc)
          .join(" · ");
    box.innerHTML =
      '<a class="ph-link" href="' + esc(p.link || "#") + '" target="_blank" rel="noopener">' +
      '<img src="' + esc(p.url) + '" alt="' + esc(titleText || "Aereo") + '" loading="lazy">' +
      (label ? '<span class="ph-tag">' + esc(label) + "</span>" : "") +
      '<span class="ph-cred">' + credit + "</span></a>" + btn;
    /* se l'archivio blocca l'immagine resta un riquadro pulito, mai un buco */
    const img = box.querySelector("img");
    if (img) {
      img.onerror = () => {
        box.innerHTML = photoPlaceholder(titleText) + btn;
        bindPhotoReload(box, onReload);
      };
    }
    bindPhotoReload(box, onReload);
  }

  function loadFlightPhoto(f) {
    if (!f) return;
    const reg = (f.reg || "").trim();
    const key = reg ? "r:" + reg : "c:" + (f.callsign || "");
    const params = { reg: reg, type: f.aircraft, callsign: f.callsign };
    const title = ((f.aircraft || "") + " " + reg).trim();
    const reload = photoReloader("lb-photo", key, params, title);
    fetchPhoto(key, params).then((res) => renderPhotoInto("lb-photo", res, title, reload));
  }

  function loadOwnPhoto() {
    const f = S.live.flight;
    if (!f || S.tab !== "volo" || !S.user) return;
    /* l'aereo del volo live ha la precedenza sul piano: la foto deve essere
       quella dell'aereo che sta davvero volando (es. foto ElevateX) */
    const reg = f.reg || (S.plan && S.plan.reg) || S.settings.reg || "";
    const type = f.aircraft || (S.plan && S.plan.aircraftType) || "";
    const airline = (S.plan && S.plan.airline) || "";
    const airlineName = (S.plan && S.plan.airlineName) || "";
    const model = (S.plan && S.plan.aircraftName) || "";
    const key = (reg ? "r:" + reg : "c:" + (f.callsign || "")) + "|" + type + "|" + airline;
    const params = { reg: reg, type: type, callsign: f.callsign, airline: airline, airlineName: airlineName, model: model };
    const title = (f.aircraft || "") + " " + (reg || "");
    const reload = photoReloader("own-photo", key, params, title);
    fetchPhoto(key, params).then((res) => renderPhotoInto("own-photo", res, title, reload));
  }

  /* ------------------------ vista aeroporto -------------------------- */
  function airportUnderCenter() {
    if (!S.map || !S.mapReady || !S.map.getLayer("apt-name")) return null;
    let feats = [];
    try { feats = S.map.queryRenderedFeatures({ layers: ["apt-name"] }); } catch (e) { return null; }
    if (!feats.length) return null;
    const c = S.map.getCenter();
    let best = null, bestD = 1e9;
    for (const f of feats) {
      const p = f.properties || {};
      const icao = String(p.icao || p.icao_code || "").toUpperCase();
      const name = p.name || p["name:latin"] || "";
      if (!icao && !name) continue;
      const g = f.geometry && f.geometry.coordinates;
      const d = g && g.length === 2 ? Math.abs(g[0] - c.lng) + Math.abs(g[1] - c.lat) : 0.001;
      if (d < bestD) { bestD = d; best = { icao: icao, name: name }; }
    }
    return best;
  }

  /* Piste in vista: si leggono le feature del source vettoriale (funziona
     anche mentre si trascina la mappa e per qualunque aeroporto del mondo). */
  function runwaysInView() {
    if (!S.map || !S.map.getLayer("apt-runway")) return [];
    try {
      const omt = omtSourceId();
      if (!omt) return [];
      const feats = S.map.querySourceFeatures(omt, {
        sourceLayer: "aeroway",
        filter: ["all", ["==", ["get", "class"], "runway"], ["has", "ref"]],
      });
      const refs = [];
      for (const f of feats) {
        const r = (f.properties || {}).ref;
        if (!r) continue;
        /* OSM scrive "16L/34R": qui servono i due numeri separati. */
        String(r).split(/[\/,\-–]/).forEach((part) => {
          const d = rwyDesignator(part);
          if (d && refs.indexOf(d) < 0) refs.push(d);
        });
      }
      return refs.slice(0, 8);
    } catch (e) {
      return [];
    }
  }

  /* ------------------ piste, testate e gate (OpenStreetMap) ---------------- */
  /* Le etichette delle piste si calcolano dalle testate vere della pista:
     cosi si leggono "16L" da una parte e "34R" dall'altra, come sui cartelli,
     mai "16L/34R" attaccati in mezzo alla pista. I numeri dei piazzali
     arrivano dalle parking_position/gate di OSM, come su VATSIM Radar. */
  function rwyDesignator(ref) {
    const m = String(ref || "").toUpperCase().replace(/\s+/g, "").match(/^(\d{1,2})([LRC]?)$/);
    if (!m) return "";
    let n = Number(m[1]);
    if (!(n >= 1 && n <= 36)) return "";
    return String(n).padStart(2, "0") + (m[2] || "");
  }

  function rwyReciprocal(des) {
    const m = String(des || "").match(/^(\d{2})([LRC]?)$/);
    if (!m) return "";
    let n = (Number(m[1]) + 18) % 36;
    if (n === 0) n = 36;
    const side = m[2] === "L" ? "R" : m[2] === "R" ? "L" : "";
    return String(n).padStart(2, "0") + side;
  }

  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  function bearingDeg(a, b) {
    const f1 = a[0] * D2R, f2 = b[0] * D2R, dl = (b[1] - a[1]) * D2R;
    const y = Math.sin(dl) * Math.cos(f2);
    const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
    return (Math.atan2(y, x) * R2D + 360) % 360;
  }

  function moveNm(pt, brg, dNm) {
    const R = 3440.065, f1 = pt[0] * D2R, l1 = pt[1] * D2R, t = brg * D2R, dr = dNm / R;
    const f2 = Math.asin(Math.sin(f1) * Math.cos(dr) + Math.cos(f1) * Math.sin(dr) * Math.cos(t));
    const l2 = l1 + Math.atan2(Math.sin(t) * Math.sin(dr) * Math.cos(f1), Math.cos(dr) - Math.sin(f1) * Math.sin(f2));
    return [f2 * R2D, ((l2 * R2D + 540) % 360) - 180];
  }

  /* Il testo resta dritto anche per le piste 25/34. */
  const upright = (brg) => (brg > 90 && brg < 270 ? (brg + 180) % 360 : brg);

  function setRunwayEnds(feats) {
    const src = S.map && S.map.getSource("rwy-ends");
    if (src) src.setData({ type: "FeatureCollection", features: feats });
  }

  function clearStands() {
    S.standMarkers.forEach((m) => m.remove());
    S.standMarkers = [];
  }

  function setStands(list) {
    clearStands();
    if (!S.map || !S.show.gates) return;
    if (S.map.getZoom() < 12.6) return;
    (list || []).slice(0, 1200).forEach((st) => {
      if (!isFinite(st.lat) || !isFinite(st.lon)) return;
      const el = document.createElement("div");
      el.className = st.ref ? "stand" : "stand dot";
      if (st.ref) el.textContent = st.ref;
      S.standMarkers.push(new maplibregl.Marker({ element: el, anchor: "center" }).setLngLat([st.lon, st.lat]).addTo(S.map));
    });
  }

  async function loadAirportLayout(force) {
    if (!S.map || !S.mapReady) return;
    if (!S.show.gates) {
      setRunwayEnds([]);
      clearStands();
      S.aptLayoutKey = "";
      return;
    }
    const z = S.map.getZoom();
    if (z < 11.4) {
      setRunwayEnds([]);
      clearStands();
      S.aptLayoutKey = "";
      return;
    }
    const apt = airportNearCenter();
    if (!apt) return;
    const nowMs = Date.now();
    if (!force && nowMs - (S.layoutAt || 0) < 4000) return;
    const c = S.map.getCenter();
    const key = (apt.icao || apt.name || "?") + "@" + c.lat.toFixed(1) + "," + c.lng.toFixed(1) + (z >= 12.6 ? "|gate" : "|rwy");
    if (!force && key === S.aptLayoutKey) {
      if (z >= 12.6 && !S.standMarkers.length && S.aptLayout[key]) setStands(S.aptLayout[key].stands);
      return;
    }
    S.aptLayoutKey = key;
    S.layoutAt = nowMs;
    try {
      /* intanto le testate si leggono dai dati vettoriali: etichette subito,
         poi Overpass aggiunge i gate e le piste mancanti. */
      setRunwayEnds(buildRunwayEnds(linesFromTiles()));
      const r = await api(
        "/api/runways?lat=" + c.lat.toFixed(3) + "&lon=" + c.lng.toFixed(3) + "&r=3200" +
          "&icao=" + encodeURIComponent(apt.icao || ""),
      );
      if (!r || !r.ok) return;
      if (S.aptLayoutKey !== key) return;
      /* OurAirports dà le due testate con numero e coordinate esatte: è la
         fonte preferita. Se manca, si usano le piste OSM o dei tile. */
      if (r.ends && r.ends.length) {
        setRunwayEnds(
          r.ends
            .filter((e) => isFinite(e.lat) && isFinite(e.lon) && e.ref)
            .map((e) => ({
              type: "Feature",
              geometry: { type: "Point", coordinates: [e.lon, e.lat] },
              properties: { ref: e.ref },
            })),
        );
      } else {
        const apiEnds = buildRunwayEnds(r.lines || []);
        if (apiEnds.length) setRunwayEnds(apiEnds);
      }
      S.aptLayout[key] = { stands: r.stands || [] };
      setStands(r.stands || []);
    } catch (e) {
      /* Overpass lento o giù: restano le testate dalle mappe vettoriali */
      setRunwayEnds(buildRunwayEnds(linesFromTiles()));
    }
  }

  /* Piste lette dai tile vettoriali (nessuna richiesta esterna). */
  function linesFromTiles() {
    const out = [];
    if (!S.map) return out;
    try {
      const feats = S.map.querySourceFeatures(omtSourceId(), {
        sourceLayer: "aeroway",
        filter: ["all", ["==", ["get", "class"], "runway"], ["has", "ref"]],
      });
      const seen = {};
      for (const f of feats) {
        const ref = (f.properties || {}).ref;
        const g = f.geometry || {};
        const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        for (const ln of lines) {
          if (!ln || ln.length < 2) continue;
          const points = ln.map((pt) => [pt[1], pt[0]]);
          const k = String(ref) + "|" + points[0].join(",") + "|" + points[points.length - 1].join(",");
          if (seen[k]) continue;
          seen[k] = 1;
          out.push({ ref: ref, taxi: false, points: points });
        }
      }
    } catch (e) {
      return out;
    }
    return out;
  }

  /* Direzione (gradi) scritta in un designatore: "16L" -> 160. */
  function rwyHeading(des) {
    const m = String(des || "").match(/^(\d{2})/);
    if (!m) return null;
    const n = Number(m[1]);
    return n === 0 ? 0 : n * 10;
  }
  function angDiff(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  /* Testate delle piste: ogni numero va alla sua soglia vera.
     - Le piste possono arrivare a pezzi (tile vettoriali tagliati): prima si
       ricompone la coppia di punti più lontani per ogni ref, così si ottengono
       le due testate reali.
     - La direzione del way OSM non segue l'ordine del ref ("07C/25C" può
       essere disegnato da sud a nord): il numero si assegna confrontando la
       prua di ogni testata con la direzione del designatore, non l'ordine. */
  function buildRunwayEnds(lines) {
    const groups = {};
    (lines || []).forEach((ln) => {
      if (ln.taxi || !ln.ref) return;
      const pts = ln.points || [];
      if (pts.length < 2) return;
      const key = String(ln.ref).toUpperCase();
      const g = groups[key] || (groups[key] = []);
      for (const p of pts) if (isFinite(p[0]) && isFinite(p[1])) g.push(p);
    });
    const feats = [];
    Object.keys(groups).forEach((ref) => {
      const pts = groups[ref];
      let a = pts[0], b = pts[1], len = -1;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const d = gcDist(pts[i][0], pts[i][1], pts[j][0], pts[j][1]);
          if (d > len) { len = d; a = pts[i]; b = pts[j]; }
        }
      }
      if (len < 0.25) return;
      const brg = bearingDeg(a, b);
      const ends = [
        { p: a, h: brg, used: false },
        { p: b, h: (brg + 180) % 360, used: false },
      ];
      const parts = String(ref).split(/[\/,\-–]/).map(rwyDesignator).filter(Boolean);
      const place = (des) => {
        const hd = rwyHeading(des);
        if (hd == null) return;
        let pick = -1, best = 999;
        ends.forEach((e, i) => {
          if (e.used) return;
          const d = angDiff(e.h, hd);
          if (d < best) { best = d; pick = i; }
        });
        const e = ends[pick];
        if (!e) return;
        e.used = true;
        const inset = Math.min(0.1, Math.max(0.025, len * 0.08));
        const q = moveNm(e.p, e.h, inset);
        feats.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [q[1], q[0]] },
          properties: { ref: des, rot: upright(e.h) },
        });
      };
      parts.slice(0, 2).forEach(place);
      if (parts.length === 1) {
        const other = rwyReciprocal(parts[0]);
        if (other) place(other);
      }
    });
    return feats;
  }

  /* Aeroporto vicino al centro: prima l'etichetta dell'aerodromo, altrimenti
     la presenza di una pista entro 4 NM (funziona anche senza etichette). */
  function airportNearCenter() {
    const apt = airportUnderCenter();
    if (apt) return apt;
    if (!S.map) return null;
    try {
      const feats = S.map.querySourceFeatures(omtSourceId(), {
        sourceLayer: "aeroway",
        filter: ["==", ["get", "class"], "runway"],
      });
      const c = S.map.getCenter();
      for (const f of feats) {
        const g = f.geometry || {};
        const lines =
          g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
        for (const ln of lines) {
          for (const pt of ln) {
            if (isFinite(pt[0]) && gcDist(c.lat, c.lng, pt[1], pt[0]) < 4) return { icao: "", name: "rwy" };
          }
        }
      }
    } catch (e) {
      return null;
    }
    return null;
  }

  function scheduleAirportLayout() {
    clearTimeout(S.layoutTimer);
    S.layoutTimer = setTimeout(() => loadAirportLayout(false), 450);
  }

  function updateAirportCard() {
    const card = $("#apt-card");
    if (!card || !S.map) return;
    if (S.map.getZoom() < 10.2) {
      card.classList.add("hidden");
      S.aptIcao = "";
      S.aptClosed = "";
      return;
    }
    const apt = airportUnderCenter();
    if (!apt) { card.classList.add("hidden"); S.aptIcao = ""; return; }
    if (S.aptClosed && S.aptClosed === (apt.icao || apt.name)) { card.classList.add("hidden"); return; }
    const rw = runwaysInView();
    const key = apt.icao + "|" + apt.name;
    const changed = key !== S.aptKeyCard;
    S.aptKeyCard = key;
    S.aptIcao = apt.icao;
    card.classList.remove("hidden");
    card.innerHTML =
      '<div class="ac-h"><span class="ac-icao">' + esc(apt.icao || "AEROPORTO") + '</span>' +
      '<span class="ac-name">' + esc(apt.name || "") + '</span>' +
      '<button class="ac-x" data-close-apt>✕</button></div>' +
      '<div class="ac-rw">' + (rw.length ? "Piste: " + esc(rw.join(" · ")) : "Zoom più vicino per le piste") + '</div>' +
      '<div class="ac-wx" id="apt-wx"><span class="small">meteo…</span></div>' +
      '<div class="ac-btns">' +
      (apt.icao
        ? '<button class="btn sm" data-charts="' + esc(apt.icao) + '">Chart</button>' +
          '<button class="btn sm" data-metar="' + esc(apt.icao) + '">METAR</button>'
        : "") +
      '<button class="btn sm" data-apt-refresh="1">↻</button></div>';
    if (apt.icao && changed) loadAirportWeather(apt.icao);
  }

  function loadAirportWeather(icao) {
    api("/api/metar?ids=" + encodeURIComponent(icao))
      .then((r) => {
        const el = $("#apt-wx");
        if (!el) return;
        const m = (r.data || [])[0];
        if (!m) { el.innerHTML = '<span class="small">METAR non disponibile</span>'; return; }
        const cat = (m.fltCat || "").toUpperCase();
        el.innerHTML =
          '<span class="pill ' + cat.toLowerCase() + '">' + esc(cat || "—") + "</span> " +
          esc(windTxt(m) + " · " + (m.visib || "—") + " SM · " + (m.temp != null ? m.temp : "—") + "°C · Q" + (m.altim || "—"));
      })
      .catch(() => {
        const el = $("#apt-wx");
        if (el) el.innerHTML = '<span class="small">meteo non disponibile</span>';
      });
  }

  function focusPilot(cs) {
    const p = allPilots().find((x) => x.callsign === cs);
    if (!p) return;
    if (S.tab !== "traffico") { S.tab = "traffico"; renderPanel(); }
    showPilotDetail(cs);
  }

  function focusAtc(cs) {
    const c = allAtc().find((x) => x.callsign === cs);
    if (!c) return;
    if (S.tab !== "traffico") { S.tab = "traffico"; renderPanel(); }
    showAtcDetail(cs);
  }

  /* -------------------------------- meteo ------------------------------ */
  const CATS = { VFR: "#22c55e", MVFR: "#3b82f6", IFR: "#ef4444", LIFR: "#a855f7" };
  const windTxt = (m) => {
    if (m.wspd == null) return "calma";
    const dir = m.wdir == null || m.wdir === "VRB" ? "VRB" : String(m.wdir).padStart(3, "0") + "°";
    return dir + " " + m.wspd + " kt" + (m.wgst ? " G" + m.wgst : "");
  };
  const cloudTxt = (m) => {
    if (m.cover === "CAVOK") return "CAVOK";
    if (m.cover === "CLR" || m.cover === "SKC" || m.cover === "NSC") return "sereno";
    const c = (m.clouds || []).map((x) => x.cover + (x.base != null ? " " + Math.round(x.base) + "ft" : ""));
    return c.length ? c.join(" · ") : m.cover || "—";
  };

  async function loadMetarBbox(force) {
    if (!S.map) return;
    const b = S.map.getBounds();
    let s = b.getSouth(), w = b.getWest(), n = b.getNorth(), e = b.getEast();
    // limita l'area: l'API meteo pubblica non accetta bbox enormi
    const maxLat = 24, maxLon = 48;
    if (n - s > maxLat) { const c = (n + s) / 2; s = c - maxLat / 2; n = c + maxLat / 2; }
    if (e - w > maxLon) { const c = (e + w) / 2; w = c - maxLon / 2; e = c + maxLon / 2; }
    const bbox = [s, w, n, e].map((v) => v.toFixed(2)).join(",");
    try {
      const r = await api("/api/metar?bbox=" + bbox);
      S.metarNear = r.data || [];
      S.metarNear.forEach((m) => { if (m.icaoId) S.apt[m.icaoId] = { id: m.icaoId, lat: m.lat, lon: m.lon, name: m.name || "" }; });
      drawMetar();
      if (S.tab === "meteo") renderMetarNear();
      if (force) toast(S.metarNear.length + " stazioni meteo aggiornate", "ok");
    } catch (err) {
      if (force) toast(err.message, "err");
    }
  }

  function drawMetar() {
    if (!S.map || !S.mapReady) return;
    const src = S.map.getSource("metar-pts");
    if (!src) return;
    const feats = [];
    for (const m of S.metarNear) {
      if (!isFinite(m.lat) || !isFinite(m.lon)) continue;
      feats.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [m.lon, m.lat] },
        properties: { id: m.icaoId, cat: (m.fltCat || "").toUpperCase() },
      });
    }
    src.setData({ type: "FeatureCollection", features: feats });
  }

  function openMeteo(icao) {
    icao = String(icao || "").toUpperCase().trim();
    if (!/^[A-Z0-9]{3,5}$/.test(icao)) return toast("ICAO non valido", "err");
    S.metarIcao = icao;
    S.tab = "meteo";
    S.flightDetail = null;
    renderPanel();
    loadMetarCard(icao);
  }

  async function loadMetarCard(icao) {
    const box = $("#metar-card");
    if (!box) return;
    box.innerHTML = '<div class="card"><div class="small">Carico METAR ' + esc(icao) + "…</div></div>";
    try {
      const [mRes, tRes] = await Promise.all([
        api("/api/metar?ids=" + encodeURIComponent(icao)),
        api("/api/metar?ids=" + encodeURIComponent(icao) + "&taf=1").catch(() => ({ data: [] })),
      ]);
      const met = (mRes.data || [])[0];
      const taf = (tRes.data || [])[0];
      if (!met) {
        box.innerHTML = '<div class="card"><div class="empty">Nessun METAR per <b>' + esc(icao) + "</b>.<br>Controlla il codice ICAO (4 lettere, es. LIMC).</div></div>";
        return;
      }
      S.apt[icao] = { id: icao, lat: met.lat, lon: met.lon, name: met.name || "" };
      box.innerHTML = metarCardHTML(met, taf);
      if (S.metarIcao === icao && S.map) S.map.easeTo({ center: [met.lon, met.lat], zoom: Math.max(S.map.getZoom(), 6.2), duration: 600 });
      setAirportMarks(S.live.flight);
    } catch (e) {
      box.innerHTML = '<div class="card"><div class="empty">' + esc(e.message) + "</div></div>";
    }
  }

  function metarCardHTML(m, taf) {
    const cat = (m.fltCat || "").toUpperCase();
    const cls = cat ? cat.toLowerCase() : "";
    return (
      '<div class="card">' +
      '<div class="card-h"><h3>METAR ' + esc(m.icaoId) + '</h3><div class="sp"></div>' +
      '<span class="pill ' + cls + '">' + esc(cat || "n/d") + "</span></div>" +
      '<div class="small" style="margin:-4px 0 8px">' + esc(m.name || "") + " · " + esc(fmtUTC(m.obsTime)) + "</div>" +
      '<div class="kv">' +
      "<div><b>" + esc(windTxt(m)) + "</b><span>Vento</span></div>" +
      "<div><b>" + esc((m.visib || "—") + " SM") + "</b><span>Visibilità</span></div>" +
      "<div><b>" + esc(cloudTxt(m)) + "</b><span>Nuvole</span></div>" +
      "<div><b>" + esc((m.temp != null ? m.temp : "—") + "° / " + (m.dewp != null ? m.dewp : "—") + "°") + "</b><span>Temp / rugiada</span></div>" +
      "<div><b>" + esc((m.altim || "—") + " hPa") + "</b><span>QNH</span></div>" +
      "<div><b>" + esc(num(m.elev) + " ft") + "</b><span>Quota campo</span></div>" +
      "</div>" +
      (m.wxString ? '<div class="sec">Fenomeni</div><div class="raw">' + esc(m.wxString) + "</div>" : "") +
      '<div class="sec">Bollettino METAR</div><div class="raw">' + esc(m.rawOb || "") + "</div>" +
      (taf ? '<div class="sec">TAF</div><div class="raw">' + esc(taf.rawTAF || "") + "</div>" : "") +
      '<div class="row" style="margin-top:9px">' +
      '<button class="btn sm" data-charts="' + esc(m.icaoId) + '">Chart ' + esc(m.icaoId) + "</button>" +
      '<button class="btn sm" data-metar-area="1">METAR area</button></div>' +
      "</div>"
    );
  }

  function renderMetarNear() {
    const box = $("#metar-near");
    if (!box) return;
    if (!S.metarNear.length) {
      box.innerHTML = '<div class="small">Nessuna stazione nell\'area. Sposta/ingrandisci la mappa e tocca Aggiorna.</div>';
      return;
    }
    const list = S.metarNear.slice().sort((a, b) => (a.icaoId > b.icaoId ? 1 : -1)).slice(0, 40);
    box.innerHTML = list
      .map((m) => {
        const cat = (m.fltCat || "").toUpperCase();
        return (
          '<button class="ri" data-metar="' + esc(m.icaoId) + '">' +
          '<span class="dot" style="background:' + (CATS[cat] || "#7f92ad") + '"></span>' +
          '<span class="ri-id">' + esc(m.icaoId) + "</span>" +
          '<span class="ri-main"><span class="ri-t">' + esc(cloudTxt(m)) + "</span>" +
          '<span class="ri-s">' + esc(windTxt(m)) + " · " + esc((m.temp != null ? m.temp : "—") + "°C") + " · Q" + esc(m.altim || "—") + "</span></span>" +
          '<span class="ri-r">' + esc(cat || "—") + "</span></button>"
        );
      })
      .join("");
  }

  /* -------------------------------- radar ------------------------------ */
  /* un layer per frame: niente setTiles durante l'animazione (abortiva le
     richieste in corso), solo accensione/spegnimento dei layer. */
  const RADAR_FRAMES = 8;
  function radarUrl(frame) {
    return S.radarHost + frame.path + "/256/{z}/{x}/{y}/2/1_1.png";
  }
  function removeRadarLayers() {
    if (!S.map) return;
    for (let i = 0; i < RADAR_FRAMES + 2; i++) {
      if (S.map.getLayer("radar-layer-" + i)) S.map.removeLayer("radar-layer-" + i);
      if (S.map.getSource("radar-src-" + i)) S.map.removeSource("radar-src-" + i);
    }
  }
  function buildRadarLayers() {
    if (!S.map || !S.mapReady) return;
    removeRadarLayers();
    if (!S.radarFrames.length) return;
    const before = ["own-track-line", "plan-route-line", "vatsim-layer"].find((id) => S.map.getLayer(id));
    for (let i = 0; i < S.radarFrames.length; i++) {
      S.map.addSource("radar-src-" + i, {
        type: "raster",
        tiles: [radarUrl(S.radarFrames[i])],
        tileSize: 256,
        maxzoom: 10,
      });
      S.map.addLayer(
        {
          id: "radar-layer-" + i,
          type: "raster",
          source: "radar-src-" + i,
          layout: { visibility: i === S.radarIdx ? "visible" : "none" },
          paint: { "raster-opacity": 0.65, "raster-fade-duration": 0 },
        },
        before
      );
    }
    updateRadarTime();
  }
  function showRadarFrame(idx) {
    if (!S.map || !S.mapReady || !S.radarFrames.length) return;
    const n = S.radarFrames.length;
    S.radarIdx = ((idx % n) + n) % n;
    for (let i = 0; i < n; i++) {
      const id = "radar-layer-" + i;
      if (S.map.getLayer(id)) S.map.setLayoutProperty(id, "visibility", i === S.radarIdx ? "visible" : "none");
    }
    updateRadarTime();
  }
  async function loadRadar() {
    try {
      const r = await api("/api/radar");
      S.radarHost = r.host || "https://tilecache.rainviewer.com";
      const past = (r.radar && r.radar.past) || [];
      S.radarFrames = past.slice(-RADAR_FRAMES);
      S.radarIdx = Math.max(0, S.radarFrames.length - 1);
      if (!S.radarFrames.length) {
        toast("Radar non disponibile in questo momento", "err");
        return;
      }
      buildRadarLayers();
      startRadarAnim();
    } catch (e) {
      toast(e.message, "err");
    }
  }
  function startRadarAnim() {
    stopRadarAnim();
    if (S.radarFrames.length < 2) return;
    S.radarTimer = setInterval(() => {
      if (!S.show.radar || !S.map) return;
      showRadarFrame(S.radarIdx + 1);
    }, 800);
  }
  function stopRadarAnim() {
    if (S.radarTimer) clearInterval(S.radarTimer);
    S.radarTimer = null;
  }
  function updateRadarTime() {
    const el = $("#radar-time");
    if (!el) return;
    const f = S.radarFrames[S.radarIdx];
    el.textContent = f ? fmtUTC(f.time) : "—";
  }

  /* ------------------------------ volo live ---------------------------- */
  /* "02:15" / "2:15" del piano SimBrief -> secondi */
  function parseClock(s) {
    const m = /^(\d{1,3}):([0-5]\d)$/.exec(String(s || "").trim());
    return m ? (Number(m[1]) * 60 + Number(m[2])) * 60 : 0;
  }

  /* Progresso, tempo in volo e arrivo previsto.
     La distanza che resta si misura sempre dalla posizione dell'aereo alla
     destinazione: così l'ETA non può andare a zero mentre sei ancora in
     crociera (prima si usava la distanza percorsa, che va oltre il piano).
     Il tempo include la discesa: gli ultimi NM si volano più piano. */
  function progressOf(f) {
    const plan = S.plan || {};
    /* un piano vecchio non vale per un volo con un'altra destinazione */
    const samePlan = !plan.dest || !f.arr || plan.dest === f.arr;
    const dep = S.apt[f.dep], arr = S.apt[f.arr];
    const destLat = samePlan && plan.destLat != null ? plan.destLat : arr ? arr.lat : null;
    const destLon = samePlan && plan.destLon != null ? plan.destLon : arr ? arr.lon : null;
    const depLat = samePlan && plan.originLat != null ? plan.originLat : dep ? dep.lat : null;
    const depLon = samePlan && plan.originLon != null ? plan.originLon : dep ? dep.lon : null;
    const havePos = isFinite(f.lat) && isFinite(f.lon) && (f.lat !== 0 || f.lon !== 0);

    let total = samePlan ? Number(plan.distanceNm) || 0 : 0;
    if (!total && depLat != null && destLat != null) total = gcDist(depLat, depLon, destLat, destLon) * 1.06;

    let rem;
    if (havePos && destLat != null) rem = gcDist(f.lat, f.lon, destLat, destLon);
    else rem = Math.max(0, total - (Number(f.distance) || 0));
    rem = Math.max(0, rem);
    if (!total) total = (Number(f.distance) || 0) + rem;
    total = Math.max(total, rem, 1);
    const done = Math.max(0, total - rem);
    const pct = Math.max(0, Math.min(100, (done / total) * 100));

    const blockSec = parseClock(plan.blockTime);
    const avgKt = blockSec > 0 && total ? total / (blockSec / 3600) : 0;
    const gs = Number(f.gs) || 0;
    const alt = Number(f.alt) || 0;
    const airborne = gs >= 100;
    const eff = gs >= 150 ? gs : avgKt || 430;

    /* discesa: circa 3 NM ogni 1000 ft a 250 kt medi, più 3 min di avvicinamento */
    let eteSec;
    if (airborne) {
      const descNm = Math.min(rem, Math.max(0, alt) / 1000 * 3);
      const cruiseNm = Math.max(0, rem - descNm);
      eteSec = (cruiseNm / Math.max(150, eff)) * 3600 + (descNm / 250) * 3600 + (rem > 5 ? 180 : 0);
    } else {
      eteSec = (rem / Math.max(120, avgKt || 430)) * 3600;
    }
    const nowS = Math.floor(Date.now() / 1000);
    const startAt = f.takeoff_at || f.started_at || 0;
    const elapsed = startAt ? Math.max(0, nowS - startAt) : 0;
    const etaAt = nowS + eteSec;
    const schedArr = startAt && blockSec ? startAt + blockSec : 0;
    const deltaSec = schedArr ? Math.round(etaAt - schedArr) : null;
    const left = Math.round(rem) + " NM a destinazione";
    return { pct, done, rem, total, left, eteSec, etaAt, elapsed, eff, gs, avgKt, deltaSec };
  }

  function setOwnTrack(positions) {
    if (!S.map || !S.mapReady) return;
    const src = S.map.getSource("own-track");
    if (!src) return;
    const coords = (positions || []).map((p) => [p.lon, p.lat]);
    src.setData({
      type: "FeatureCollection",
      features:
        coords.length > 1
          ? [{ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }]
          : [],
    });
  }

  function updateOwn(flight, positions) {
    if (!S.map || !S.mapReady) return;
    if (!flight || !positions || !positions.length) {
      if (S.ownMarker) { S.ownMarker.remove(); S.ownMarker = null; }
      setOwnTrack([]);
      return;
    }
    const last = positions[positions.length - 1];
    if (!isFinite(last.lon) || !isFinite(last.lat)) return;
    if (!S.ownMarker) {
      const el = document.createElement("div");
      el.className = "own-plane";
      el.innerHTML = planeSvg("#37e0c4");
      S.ownMarker = new maplibregl.Marker({ element: el, rotation: last.hdg || 0 })
        .setLngLat([last.lon, last.lat])
        .addTo(S.map);
    } else {
      S.ownMarker.setLngLat([last.lon, last.lat]);
      S.ownMarker.setRotation(last.hdg || 0);
    }
    setOwnTrack(positions);
    if (cvEl("viewer") && !cvEl("viewer").classList.contains("hidden")) cvPlacePlane();
    setAirportMarks(flight);
    if (S.follow) S.map.easeTo({ center: [last.lon, last.lat], duration: 800 });
    else if (!S.fitted) {
      const lats = positions.map((p) => p.lat), lons = positions.map((p) => p.lon);
      if (positions.length > 2) {
        S.map.fitBounds(
          [[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]],
          { padding: 90, duration: 700, maxZoom: 10 }
        );
        S.fitted = true;
      }
    }
  }

  function setAirportMarks(flight) {
    if (!S.map || !S.mapReady) return;
    const want = [];
    const add = (id, kind) => {
      const a = S.apt[id];
      if (a && isFinite(a.lat) && isFinite(a.lon)) want.push({ id: id, lat: a.lat, lon: a.lon, kind: kind });
    };
    if (flight) { add(flight.dep, "DEP"); add(flight.arr, "ARR"); }
    if (S.plan) {
      if (S.plan.originLat != null) want.push({ id: S.plan.origin, lat: S.plan.originLat, lon: S.plan.originLon, kind: "DEP" });
      else add(S.plan.origin, "DEP");
      if (S.plan.destLat != null) want.push({ id: S.plan.dest, lat: S.plan.destLat, lon: S.plan.destLon, kind: "ARR" });
      else add(S.plan.dest, "ARR");
    }
    const key = want.map((w) => w.id + w.kind).join(",");
    if (key === S.aptKey) return;
    S.aptKey = key;
    S.aptMarks.forEach((m) => m.remove());
    S.aptMarks = [];
    want.forEach((w) => {
      const el = document.createElement("div");
      el.className = "apt-mark";
      el.innerHTML = '<span class="apt-dot"></span><span class="apt-lbl">' + esc(w.kind + " " + w.id) + "</span>";
      S.aptMarks.push(new maplibregl.Marker({ element: el }).setLngLat([w.lon, w.lat]).addTo(S.map));
    });
  }

  async function ensureAirports(list) {
    const need = Array.from(new Set((list || []).filter((x) => x && /^[A-Z0-9]{3,5}$/.test(x) && !S.apt[x])));
    if (!need.length) return;
    try {
      const r = await api("/api/metar?ids=" + need.join(","));
      (r.data || []).forEach((m) => {
        if (m.icaoId) S.apt[m.icaoId] = { id: m.icaoId, lat: m.lat, lon: m.lon, name: m.name || "" };
      });
    } catch (e) {}
  }

  async function pollLive(force) {
    if (!S.token) return;
    try {
      const r = await api("/api/live");
      const prevId = S.live.flight ? S.live.flight.id : null;
      S.live = { flight: r.flight || null, positions: r.positions || [] };
      const f = S.live.flight;
      if (f) maybeRefreshPlan(f);
      if (f && (f.dep || f.arr)) {
        ensureAirports([f.dep, f.arr]).then(() => {
          setAirportMarks(S.live.flight);
          updateLiveDOM();
        });
      }
      updateOwn(f, S.live.positions);
      updateTopbar();
      updateHud();
      if ((f ? f.id : null) !== prevId) {
        S.fitted = false;
        renderPanel();
      } else {
        updateLiveDOM();
      }
    } catch (e) {
      if (force) toast(e.message, "err");
    }
  }

  /* "Calcolato con GS 438 kt, vento incluso · +6 min sul piano" */
  function etaNote(pr) {
    let s = "GS " + Math.round(pr.eff) + " kt (vento incluso)";
    if (pr.deltaSec != null) {
      const m = Math.round(pr.deltaSec / 60);
      s += m === 0 ? " · in orario sul piano" : " · " + (m > 0 ? "+" : "−") + Math.abs(m) + " min sul piano";
    }
    return esc(s);
  }

  function updateLiveDOM() {
    const f = S.live.flight;
    if (!f) return;
    const pr = progressOf(f);
    const set = (id, html) => { const el = $(id); if (el) el.innerHTML = html; };
    const bar = $("#v-prog");
    if (bar) bar.style.width = pr.pct + "%";
    const lastPos = S.live.positions.length ? S.live.positions[S.live.positions.length - 1] : null;
    set("#v-done", Math.round(pr.done) + " NM fatti");
    set("#v-left", esc(pr.left));
    set("#v-eta", esc(fmtDur(pr.eteSec)));
    set("#v-eta-clock", esc(fmtUTC(pr.etaAt)));
    set("#v-elapsed", esc(fmtDur(pr.elapsed)));
    set("#v-eta-note", etaNote(pr));
    set("#v-alt", num(f.alt));
    set("#v-gs", num(f.gs));
    set("#v-hdg", num(f.hdg));
    set("#v-vs", lastPos && lastPos.vsi != null ? (lastPos.vsi > 0 ? "+" : "") + num(lastPos.vsi) : "—");
    set("#v-dist", Math.round(f.distance || 0));
    set("#v-time", fmtDur(pr.elapsed));
  }

  function updateHud() {
    const hud = $("#hud");
    if (!hud) return;
    const f = S.live.flight;
    if (!f) { hud.classList.add("hidden"); return; }
    hud.classList.remove("hidden");
    hud.innerHTML =
      '<span class="h-cs">' + esc(f.callsign || "—") + "</span>" +
      '<span class="h-route">' + esc(f.dep || "????") + " → " + esc(f.arr || "????") + "</span>" +
      '<span class="h-sep"></span>' +
      '<span><span class="h-k">ALT</span> <span class="h-v">' + num(f.alt) + " ft</span></span>" +
      '<span><span class="h-k">GS</span> <span class="h-v">' + num(f.gs) + " kt</span></span>" +
      '<span><span class="h-k">HDG</span> <span class="h-v">' + num(f.hdg) + "°</span></span>" +
      '<span><span class="h-k">DIST</span> <span class="h-v">' + Math.round(f.distance || 0) + " NM</span></span>" +
      '<span class="h-sep"></span>' +
      '<span><span class="h-k">ETA</span> <span class="h-v">' + fmtUTC(progressOf(f).etaAt) + "</span></span>";
  }

  /* -------------------------------- piano ------------------------------ */
  function planCoords() {
    const p = S.plan;
    if (!p) return [];
    const pts = [];
    if (p.originLat != null && p.originLon != null) pts.push([p.originLon, p.originLat]);
    for (const f of p.fixes || []) if (f.lat && f.lon) pts.push([f.lon, f.lat]);
    if (p.destLat != null && p.destLon != null) pts.push([p.destLon, p.destLat]);
    if (pts.length >= 2) return pts;
    const a = S.apt[p.origin], b = S.apt[p.dest];
    if (a && b) return gcLine([a.lon, a.lat], [b.lon, b.lat]);
    return [];
  }

  function drawPlan() {
    if (!S.map || !S.mapReady) return;
    const src = S.map.getSource("plan-route");
    if (!src) return;
    const coords = S.show.route ? planCoords() : [];
    src.setData({
      type: "FeatureCollection",
      features: coords.length > 1 ? [{ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }] : [],
    });
  }

  function fitPlan() {
    const coords = planCoords();
    if (!coords.length || !S.map) return;
    const lons = coords.map((c) => c[0]), lats = coords.map((c) => c[1]);
    S.map.fitBounds([[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]], {
      padding: 80, duration: 800,
    });
  }

  async function loadPlan() {
    if (!S.user) return openAuth("login");
    const input = $("#sb-user");
    const user = ((input && input.value) || S.settings.simbrief || "").trim().replace(/^@/, "");
    if (!user) return toast("Inserisci lo username SimBrief", "err");
    const btn = $("[data-sb-load]");
    if (btn) { btn.disabled = true; btn.textContent = "Carico…"; }
    try {
      const r = await api("/api/plan", { method: "POST", body: { simbrief: user } });
      S.plan = r.plan;
      S.settings.simbrief = user;
      try { localStorage.setItem("jv_plan", JSON.stringify(r.plan)); } catch (e) {}
      await ensureAirports([r.plan.origin, r.plan.dest]);
      renderPanel();
      drawPlan();
      setAirportMarks(S.live.flight);
      fitPlan();
      toast("Piano " + r.plan.origin + " → " + r.plan.dest + " caricato", "ok");
    } catch (e) {
      toast(e.message, "err");
    } finally {
      const b2 = $("[data-sb-load]");
      if (b2) { b2.disabled = false; b2.textContent = "Carica piano"; }
    }
  }

  /* Rilegge il piano attivo da SimBrief con un solo click (o da solo, quando
     il volo è su un'altra destinazione). Non serve riscrivere lo username. */
  let planTryAt = 0;
  async function refreshPlan(silent) {
    if (!S.user) return openAuth("login");
    const user = ((S.settings && S.settings.simbrief) || "").trim().replace(/^@/, "");
    if (!user) {
      if (!silent) toast("Inserisci lo username SimBrief in Setup", "err");
      return;
    }
    const btns = document.querySelectorAll("[data-sb-refresh], [data-sb-load]");
    btns.forEach((b) => { b.disabled = true; });
    try {
      const r = await api("/api/plan", { method: "POST", body: { simbrief: user } });
      S.plan = r.plan;
      try { localStorage.setItem("jv_plan", JSON.stringify(r.plan)); } catch (e) {}
      await ensureAirports([r.plan.origin, r.plan.dest]);
      drawPlan();
      setAirportMarks(S.live.flight);
      renderPanel();
      if (!silent) toast("Piano aggiornato: " + r.plan.origin + " → " + r.plan.dest, "ok");
    } catch (e) {
      if (!silent) toast(e.message, "err");
    } finally {
      document.querySelectorAll("[data-sb-refresh], [data-sb-load]").forEach((b) => { b.disabled = false; });
    }
  }

  /* Il piano salvato è di un altro volo? Allora si rilegge da solo. */
  function planIsStale(f) {
    if (!S.user || !S.plan || !f || !f.arr || !S.plan.dest) return false;
    return f.arr !== S.plan.dest || (!!f.dep && !!S.plan.origin && f.dep !== S.plan.origin);
  }
  function maybeRefreshPlan(f) {
    if (!planIsStale(f)) return;
    const now = Date.now();
    if (now - planTryAt < 120000) return;
    planTryAt = now;
    refreshPlan(true);
  }

  /* Piano caricato in automatico all'avvio: così barra, ETA e rotta ci sono
     anche aprendo il sito su un altro dispositivo (basta l'account). */
  async function autoLoadPlan(user) {
    if (!user) return;
    try {
      const r = await api("/api/plan", { method: "POST", body: { simbrief: user } });
      if (!r.plan) return;
      S.plan = r.plan;
      try { localStorage.setItem("jv_plan", JSON.stringify(r.plan)); } catch (e) {}
      await ensureAirports([r.plan.origin, r.plan.dest]);
      drawPlan();
      setAirportMarks(S.live.flight);
      if (S.tab === "piano" || S.tab === "volo") renderPanel();
    } catch (e) {
      /* SimBrief non raggiungibile: si resta senza piano, nessun errore */
    }
  }

  /* -------------------------------- chart ------------------------------ */
  function chartGroup(c) {
    const p = (c.proc || "").toUpperCase();
    if (/AIRPORT BRIEFING|GENERAL|\bGEN\b/.test(p)) return "Generale";
    if (/\bSID\b|\bDEPS?\b|DEPARTURE/.test(p)) return "SID / Partenze";
    if (/\bSTAR\b|\bARRS?\b|ARRIVAL/.test(p)) return "STAR / Arrivi";
    if (/ILS|APPROACH|RNAV|VOR|NDB|LOC/.test(p)) return "Avvicinamenti";
    if (/TAXI/.test(p)) return "Taxi";
    return "Altro";
  }

  async function openCharts(icao) {
    icao = String(icao || "").toUpperCase().trim();
    if (!/^[A-Z0-9]{3,5}$/.test(icao)) return toast("ICAO non valido", "err");
    S.tab = "chart";
    S.chartsIcao = icao;
    S.charts = null;
    renderPanel();
    try {
      const r = await api("/api/charts?icao=" + encodeURIComponent(icao));
      S.charts = r.charts || [];
      S.geo[icao] = r.geo || {};
    } catch (e) {
      S.charts = [];
      toast(e.message, "err");
    }
    if (S.tab === "chart" && S.chartsIcao === icao) renderPanel();
  }

  /* ==================== visore chart con l'aereo sopra ==================== */
  /* La cartina e' un PDF disegnato con pdf.js. Se la chart e' georeferenziata
     (charts-geo/<ICAO>.json: lon0/lon1 -> x, lat0/lat1 -> y in Mercatore) si
     mette sopra la freccia dell'aereo e la traccia del volo. La freccia resta
     della stessa dimensione a ogni zoom, come su Navigraph / VATSIM Radar. */
  const CV = {
    pdf: null, page: null, fileId: "", icao: "", label: "",
    base: 1, zoom: 1, tx: 0, ty: 0, W: 800, H: 600, geo: null, token: 0,
    dpr: 1, pointers: new Map(), pinch: 0, drag: null, raf: 0,
  };
  const cvEl = (id) => document.getElementById(id);
  const cvMerc = (lat) => Math.log(Math.tan(Math.PI / 4 + (Number(lat) * Math.PI) / 360));
  function cvGeoXY(geo, lat, lon) {
    const dx = geo.lon1 - geo.lon0, dy = cvMerc(geo.lat1) - cvMerc(geo.lat0);
    if (!dx || !dy || !isFinite(lat) || !isFinite(lon)) return null;
    return [(lon - geo.lon0) / dx, (cvMerc(lat) - cvMerc(geo.lat0)) / dy];
  }
  function cvFlag(text, cls) {
    const f = cvEl("cv-flag");
    if (!f) return;
    f.textContent = text || "";
    f.className = "cv-flag" + (text ? " " + (cls || "") : " hidden");
  }
  function cvNote(text) {
    const n = cvEl("cv-note");
    if (!n) return;
    if (!text) { n.classList.add("hidden"); n.textContent = ""; return; }
    n.textContent = text;
    n.classList.remove("hidden");
  }
  function cvPlaneSvg() {
    return '<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg"><path d="M32 3c2.2 0 3.6 2.6 3.9 6.6l1.2 13.2 21.6 12.6c1.6.9 2.3 2.2 2.3 3.7v3.4L37 37.6l.9 14.7 7.6 5.4c.9.7 1.4 1.5 1.4 2.6v2.2L32 60.1 17.1 62.5v-2.2c0-1.1.5-1.9 1.4-2.6l7.6-5.4.9-14.7L4 42.5v-3.4c0-1.5.7-2.8 2.3-3.7l21.6-12.6 1.2-13.2C29.4 5.6 29.8 3 32 3z" fill="#ff2fd6" stroke="#ffffff" stroke-width="3.4" stroke-linejoin="round"/></svg>';
  }
  function cvWrapSize() {
    const w = cvEl("cv-wrap");
    return w ? { w: w.clientWidth || 800, h: w.clientHeight || 600 } : { w: 800, h: 600 };
  }
  function cvLayoutBase() {
    const s = cvWrapSize();
    CV.base = Math.min(s.w / CV.W, s.h / CV.H) * 0.96 || 1;
  }
  function cvApply() {
    const stage = cvEl("cv-stage");
    if (!stage) return;
    stage.style.width = CV.W * CV.base + "px";
    stage.style.height = CV.H * CV.base + "px";
    stage.style.transform = "translate(" + CV.tx + "px," + CV.ty + "px) scale(" + CV.zoom + ")";
    cvPlacePlane();
  }
  function cvFit() {
    const s = cvWrapSize();
    cvLayoutBase();
    CV.zoom = 1;
    CV.tx = (s.w - CV.W * CV.base) / 2;
    CV.ty = (s.h - CV.H * CV.base) / 2;
    cvApply();
    const btn = cvEl("cv-center");
    if (btn) btn.classList.remove("on");
  }
  function cvZoomAt(factor, cx, cy) {
    const z2 = Math.max(0.6, Math.min(14, CV.zoom * factor));
    if (z2 === CV.zoom) return;
    const k = z2 / CV.zoom;
    CV.tx = cx - (cx - CV.tx) * k;
    CV.ty = cy - (cy - CV.ty) * k;
    CV.zoom = z2;
    cvApply();
    cvScheduleRender();
  }
  function cvZoomCenter(factor) {
    const s = cvWrapSize();
    cvZoomAt(factor, s.w / 2, s.h / 2);
  }
  function cvScheduleRender() {
    clearTimeout(CV.raf);
    CV.raf = setTimeout(() => { cvRender(); }, 160);
  }
  async function cvRender() {
    if (!CV.page) return;
    const canvas = cvEl("cv-canvas");
    if (!canvas) return;
    CV.dpr = Math.min(2, window.devicePixelRatio || 1);
    const q = Math.min(3.2, Math.max(1.3, CV.dpr * Math.max(1, CV.zoom) * 1.15));
    const w = Math.round(CV.W * q), h = Math.round(CV.H * q);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const vp = CV.page.getViewport({ scale: q });
    const ctx = canvas.getContext("2d");
    ctx.save();
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    try { await CV.page.render({ canvasContext: ctx, viewport: vp }).promise; } catch (e) {}
    ctx.restore();
    cvApply();
  }
  /* freccia dell'aereo + traccia, in coordinate della cartina. */
  function cvPlacePlane() {
    const plane = cvEl("cv-plane"), track = cvEl("cv-track");
    if (!plane || !track) return;
    const f = S.live.flight, pts = S.live.positions || [];
    if (!CV.geo || !pts.length || !f) {
      plane.classList.add("hidden");
      track.innerHTML = "";
      return;
    }
    const W0 = CV.W * CV.base, H0 = CV.H * CV.base;
    const last = pts[pts.length - 1];
    const xy = cvGeoXY(CV.geo, last.lat, last.lon);
    if (!xy) { plane.classList.add("hidden"); return; }
    /* traccia: ultimi punti del volo */
    const trail = pts.slice(-500);
    const coords = [];
    for (const p of trail) {
      const q = cvGeoXY(CV.geo, p.lat, p.lon);
      if (q && q[0] > -0.05 && q[0] < 1.05 && q[1] > -0.05 && q[1] < 1.05) {
        coords.push((q[0] * CV.W).toFixed(1) + "," + (q[1] * CV.H).toFixed(1));
      }
    }
    track.setAttribute("viewBox", "0 0 " + CV.W + " " + CV.H);
    track.innerHTML = coords.length > 1
      ? '<polyline points="' + coords.join(" ") + '" stroke="#ffffff" stroke-width="5" stroke-opacity=".85"/>' +
        '<polyline points="' + coords.join(" ") + '" stroke="#8b3dff" stroke-width="2.4" stroke-opacity=".95"/>'
      : "";
    const inside = xy[0] > -0.02 && xy[0] < 1.02 && xy[1] > -0.02 && xy[1] < 1.02;
    if (!inside) {
      plane.classList.add("hidden");
      const d = Math.round(gcDist(last.lat, last.lon, (CV.geo.lat0 + CV.geo.lat1) / 2, (CV.geo.lon0 + CV.geo.lon1) / 2));
      cvNote("L'aereo è fuori da questa cartina (" + d + " NM dal centro)");
      cvFlag("aereo fuori cartina", "warn");
      return;
    }
    plane.classList.remove("hidden");
    plane.style.left = CV.tx + xy[0] * W0 * CV.zoom + "px";
    plane.style.top = CV.ty + xy[1] * H0 * CV.zoom + "px";
    const hdg = Number(last.hdg != null ? last.hdg : f.hdg || 0) || 0;
    const size = Math.max(26, Math.min(54, Math.round(30 + CV.zoom * 5)));
    plane.style.width = size + "px";
    plane.style.height = size + "px";
    plane.style.transform = "translate(-50%,-50%) rotate(" + hdg + "deg)";
    cvFlag("aereo sulla cartina", "ok");
    cvNote("");
  }
  function cvCenterOnPlane() {
    if (!CV.geo) { toast("Questa cartina non è georeferenziata", "err"); return; }
    const pts = S.live.positions || [];
    if (!pts.length) { toast("Nessun volo in diretta: avvia il tracker", "err"); return; }
    const last = pts[pts.length - 1];
    const xy = cvGeoXY(CV.geo, last.lat, last.lon);
    if (!xy) return;
    const s = cvWrapSize();
    CV.zoom = Math.max(CV.zoom, 2.4);
    CV.tx = s.w / 2 - xy[0] * CV.W * CV.base * CV.zoom;
    CV.ty = s.h / 2 - xy[1] * CV.H * CV.base * CV.zoom;
    cvApply();
    cvScheduleRender();
    const btn = cvEl("cv-center");
    if (btn) btn.classList.add("on");
  }
  async function cvLoadGeo(icao) {
    CV.geo = null;
    if (!icao) return;
    let g = S.geo[icao];
    if (!g) {
      try {
        const r = await api("/api/chartgeo?icao=" + encodeURIComponent(icao));
        g = r.geo || {};
        S.geo[icao] = g;
      } catch (e) { g = {}; }
    }
    if (CV.icao !== icao) return;
    CV.geo = g[CV.fileId] || null;
    if (!CV.geo) {
      cvPlacePlane();
      cvNote("Cartina non georeferenziata: l'aereo non si può mettere sopra");
      cvFlag("non georeferenziata", "warn");
    } else if (!S.live.positions || !S.live.positions.length) {
      cvNote("Nessun volo in diretta: la freccia compare appena il tracker manda la posizione");
      cvFlag("in attesa del volo", "");
    } else {
      cvPlacePlane();
    }
  }
  async function openChart(fileId, label, icao) {
    const v = cvEl("viewer");
    if (!v) return;
    fileId = String(fileId || "").trim().toUpperCase();
    if (!/^[0-9A-Z]{6,32}$/.test(fileId)) return toast("Chart non valida", "err");
    CV.fileId = fileId;
    CV.label = label || "Chart";
    CV.icao = String(icao || "").trim().toUpperCase();
    CV.geo = null; CV.page = null; CV.pdf = null; CV.zoom = 1; CV.tx = 0; CV.ty = 0;
    const my = ++CV.token;
    const t = cvEl("viewer-t");
    if (t) t.textContent = CV.label;
    const url = apiUrl("/api/chart?pdf=1&file=" + encodeURIComponent(fileId));
    const open = cvEl("viewer-open");
    if (open) open.href = url;
    v.classList.remove("hidden");
    cvFlag("", "");
    cvNote("");
    const plane = cvEl("cv-plane");
    if (plane) { plane.classList.add("hidden"); plane.innerHTML = cvPlaneSvg(); }
    const track = cvEl("cv-track");
    if (track) track.innerHTML = "";
    const canvas = cvEl("cv-canvas");
    if (canvas) { canvas.width = 8; canvas.height = 8; }
    if (!window.pdfjsLib) { cvNote("Lettore PDF non caricato: ricarica la pagina"); return; }
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
    cvNote("Carico la cartina…");
    try {
      const pdf = await window.pdfjsLib.getDocument({ url, isEvalSupported: false }).promise;
      if (my !== CV.token) { try { pdf.destroy(); } catch (e) {} return; }
      CV.pdf = pdf;
      CV.page = await pdf.getPage(1);
      const vp = CV.page.getViewport({ scale: 1 });
      CV.W = vp.width; CV.H = vp.height;
      cvLayoutBase();
      await cvRender();
      if (my !== CV.token) return;
      cvFit();
      cvNote("");
      await cvLoadGeo(CV.icao);
    } catch (e) {
      if (my !== CV.token) return;
      cvNote("Non riesco a caricare la cartina: " + ((e && e.message) || e));
    }
  }
  function closeViewer() {
    const v = cvEl("viewer");
    if (!v) return;
    v.classList.add("hidden");
    CV.token++;
    try { if (CV.pdf) CV.pdf.destroy(); } catch (e) {}
    CV.pdf = null; CV.page = null; CV.geo = null;
    const track = cvEl("cv-track");
    if (track) track.innerHTML = "";
    const plane = cvEl("cv-plane");
    if (plane) plane.classList.add("hidden");
  }
  function initChartViewer() {
    const wrap = cvEl("cv-wrap");
    if (!wrap || wrap.dataset.cvInit) return;
    wrap.dataset.cvInit = "1";
    wrap.addEventListener("wheel", (e) => {
      if (cvEl("viewer").classList.contains("hidden")) return;
      e.preventDefault();
      const r = wrap.getBoundingClientRect();
      cvZoomAt(Math.exp(-e.deltaY * 0.0016), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    wrap.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
      CV.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (CV.pointers.size === 1) CV.drag = { x: e.clientX, y: e.clientY, tx: CV.tx, ty: CV.ty };
      else {
        CV.drag = null;
        const p = Array.from(CV.pointers.values());
        CV.pinch = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      }
    });
    wrap.addEventListener("pointermove", (e) => {
      if (!CV.pointers.has(e.pointerId)) return;
      CV.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (CV.pointers.size === 1 && CV.drag) {
        CV.tx = CV.drag.tx + (e.clientX - CV.drag.x);
        CV.ty = CV.drag.ty + (e.clientY - CV.drag.y);
        cvApply();
      } else if (CV.pointers.size === 2) {
        const p = Array.from(CV.pointers.values());
        const d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
        if (CV.pinch > 0 && d > 0) {
          const r = wrap.getBoundingClientRect();
          cvZoomAt(d / CV.pinch, (p[0].x + p[1].x) / 2 - r.left, (p[0].y + p[1].y) / 2 - r.top);
        }
        CV.pinch = d;
      }
    });
    const end = (e) => {
      CV.pointers.delete(e.pointerId);
      if (CV.pointers.size < 2) CV.pinch = 0;
      if (CV.pointers.size === 0) CV.drag = null;
    };
    wrap.addEventListener("pointerup", end);
    wrap.addEventListener("pointercancel", end);
    wrap.addEventListener("dblclick", (e) => {
      const r = wrap.getBoundingClientRect();
      cvZoomAt(1.8, e.clientX - r.left, e.clientY - r.top);
    });
    window.addEventListener("resize", () => {
      const v = cvEl("viewer");
      if (v && !v.classList.contains("hidden") && CV.page) cvFit();
    });
  }

  /* ------------------------------- logbook ----------------------------- */
  async function loadLogbook() {
    if (!S.user) return;
    try {
      const r = await api("/api/flights");
      S.logbook = r.flights || [];
      if (S.tab === "logbook" && !S.flightDetail) renderPanel();
    } catch (e) {
      if (S.tab === "logbook") toast(e.message, "err");
    }
  }

  async function openFlight(id) {
    try {
      const r = await api("/api/flights/" + encodeURIComponent(id));
      S.flightDetail = r;
      S.tab = "logbook";
      renderPanel();
      loadFlightPhoto(r.flight);
      const pts = (r.positions || []).map((p) => [p.lon, p.lat]);
      if (S.map && S.mapReady && pts.length) {
        const src = S.map.getSource("own-track");
        if (src) src.setData({ type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "LineString", coordinates: pts }, properties: {} }] });
        if (S.ownMarker) { S.ownMarker.remove(); S.ownMarker = null; }
        const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
        S.map.fitBounds([[Math.min.apply(null, lons), Math.min.apply(null, lats)], [Math.max.apply(null, lons), Math.max.apply(null, lats)]], { padding: 80, duration: 700 });
      }
    } catch (e) {
      toast(e.message, "err");
    }
  }

  /* -------------------------------- auth ------------------------------- */
  function openAuth(mode) {
    S.authMode = mode || "login";
    const el = $("#auth");
    el.classList.remove("hidden");
    el.innerHTML = authHTML();
  }
  function closeAuth() {
    const el = $("#auth");
    if (el) { el.classList.add("hidden"); el.innerHTML = ""; }
  }
  function authHTML() {
    const login = S.authMode === "login";
    return (
      '<div class="auth-box" style="position:relative">' +
      '<button class="auth-x" data-close-auth>✕</button>' +
      "<h2>" + (login ? "Accedi" : "Crea account") + "</h2>" +
      '<p class="sub">Sincronizza volo live, piano SimBrief e logbook. Mappa, traffico e meteo restano liberi.</p>' +
      '<div class="seg"><button data-auth-mode="login" class="' + (login ? "on" : "") + '">Accedi</button>' +
      '<button data-auth-mode="register" class="' + (!login ? "on" : "") + '">Registrati</button></div>' +
      "<label>Email</label><input id=\"a-email\" type=\"email\" autocomplete=\"email\" placeholder=\"pilota@esempio.com\" value=\"" + esc(S.pendingEmail) + "\">" +
      "<label>Password</label><input id=\"a-pass\" type=\"password\" autocomplete=\"" + (login ? "current-password" : "new-password") + "\" placeholder=\"minimo 6 caratteri\">" +
      (login ? "" : "<label>Nome (facoltativo)</label><input id=\"a-name\" placeholder=\"Come ti chiami\">") +
      '<div style="height:12px"></div>' +
      '<button class="btn primary full" id="a-go">' + (login ? "Accedi" : "Crea account") + "</button>" +
      '<div class="auth-note">' + (login ? "Accesso permanente su questo dispositivo." : "Ti inviamo un codice di verifica a 6 cifre.") + "</div>" +
      "</div>"
    );
  }
  function authVerify(email) {
    S.pendingEmail = email;
    $("#auth").classList.remove("hidden");
    $("#auth").innerHTML =
      '<div class="auth-box" style="position:relative">' +
      '<button class="auth-x" data-close-auth>✕</button>' +
      "<h2>Verifica email</h2><p class=\"sub\">" + esc(email) + "</p>" +
      "<label>Codice a 6 cifre</label>" +
      '<input id="v-code" inputmode="numeric" maxlength="6" placeholder="000000" style="letter-spacing:8px;text-align:center;font-size:18px">' +
      (S.devCode ? '<div class="auth-note">Email non configurata sul server: il tuo codice è <b style="color:var(--acc)">' + esc(S.devCode) + "</b></div>" : "") +
      '<div style="height:12px"></div><button class="btn primary full" id="v-go">Verifica e accedi</button>' +
      "</div>";
  }
  async function doAuthGo() {
    const email = ($("#a-email") || {}).value ? $("#a-email").value.trim() : "";
    const pass = ($("#a-pass") || {}).value ? $("#a-pass").value : "";
    const name = $("#a-name") ? $("#a-name").value.trim() : "";
    if (!email) return toast("Inserisci l'email", "err");
    if (pass.length < 6) return toast("Password di almeno 6 caratteri", "err");
    try {
      if (S.authMode === "register") {
        const r = await api("/api/register", { method: "POST", body: { email, password: pass, name } });
        S.devCode = r.code || "";
        authVerify(email.toLowerCase());
      } else {
        const r = await api("/api/login", { method: "POST", body: { email, password: pass } });
        finishLogin(r);
      }
    } catch (e) {
      toast(e.message, "err");
    }
  }
  async function doVerify() {
    const code = ($("#v-code") || {}).value ? $("#v-code").value.trim() : "";
    if (code.length !== 6) return toast("Inserisci le 6 cifre", "err");
    try {
      const r = await api("/api/verify", { method: "POST", body: { email: S.pendingEmail, code } });
      finishLogin(r);
    } catch (e) {
      toast(e.message, "err");
    }
  }
  function finishLogin(r) {
    S.token = r.token;
    S.user = r.user;
    S.settings = r.settings || {};
    S.connections = [];
    S.connMsg = "";
    stopElevatexPolling();
    S.elevLink = null;
    try { localStorage.setItem("jv_token", r.token); } catch (e) {}
    S.devCode = "";
    closeAuth();
    renderTopbar();
    S.tab = "volo";
    renderPanel();
    pollLive();
    toast("Benvenuto, " + (r.user.name || r.user.email), "ok");
  }
  async function doLogout() {
    try { await api("/api/logout", { method: "POST" }); } catch (e) {}
    S.token = "";
    S.user = null;
    S.connections = [];
    S.connMsg = "";
    stopElevatexPolling();
    S.elevLink = null;
    S.live = { flight: null, positions: [] };
    try { localStorage.removeItem("jv_token"); } catch (e) {}
    if (S.ownMarker) { S.ownMarker.remove(); S.ownMarker = null; }
    setOwnTrack([]);
    updateHud();
    renderTopbar();
    S.tab = "volo";
    renderPanel();
  }

  /* --------------------------- pannello / tabs -------------------------- */
  const TABS = [
    { id: "volo", label: "Volo", icon: "✈" },
    { id: "traffico", label: "Traffico", icon: "🛰" },
    { id: "meteo", label: "Meteo", icon: "🌦" },
    { id: "piano", label: "Piano", icon: "🧭" },
    { id: "chart", label: "Chart", icon: "🗺" },
    { id: "logbook", label: "Log", icon: "📖" },
    { id: "setup", label: "Setup", icon: "⚙" },
  ];

  function renderPanel() {
    const p = $("#panel");
    if (!p) return;
    p.innerHTML =
      '<div class="tabs">' +
      TABS.map(
        (t) => '<button class="tab' + (S.tab === t.id ? " on" : "") + '" data-tab="' + t.id + '"><i>' + t.icon + "</i><b>" + t.label + "</b></button>"
      ).join("") +
      '</div><div class="pbody" id="pbody">' + tabBody() + "</div>";
    if (S.map) setTimeout(() => S.map.resize(), 30);
    if (S.tab === "logbook" && S.user && !S.logbook.length) loadLogbook();
    if (S.tab === "setup" && S.user) loadConnections();
    if (S.tab === "volo") loadOwnPhoto();
    if (S.tab === "traffico") {
      renderTrafficList();
      renderAtcList();
      if (!allPilots().length || !allAtc().length) fetchAllTraffic();
    }
    if (S.tab === "meteo") {
      renderMetarNear();
      if (!S.metarNear.length) loadMetarBbox();
    }
  }

  function tabBody() {
    switch (S.tab) {
      case "traffico": return tabTraffico();
      case "meteo": return tabMeteo();
      case "piano": return tabPiano();
      case "chart": return tabChart();
      case "logbook": return tabLogbook();
      case "setup": return tabSetup();
      default: return tabVolo();
    }
  }

  function tabVolo() {
    if (!S.user) {
      return (
        '<div class="card"><div class="card-h"><h3>Il tuo volo</h3></div>' +
        '<div class="empty">Accedi per vedere il tuo aereo MSFS in diretta, il piano SimBrief e il logbook.<br>Mappa, traffico VATSIM e meteo sono già attivi senza account.</div>' +
        '<button class="btn primary full" data-login>Accedi / Registrati</button></div>' +
        cardTracker()
      );
    }
    const f = S.live.flight;
    let html = "";
    if (!f) {
      html =
        '<div class="card"><div class="card-h"><h3>Volo in diretta</h3><div class="sp"></div>' +
        '<button class="btn sm" data-sb-refresh title="Rileggi il piano da SimBrief">↻ Piano</button><span class="pill">in attesa</span></div>' +
        '<div class="empty">Nessun volo attivo. Avvia <b>tracker Fede.exe</b> sul PC con MSFS oppure apri <b>ElevateX</b> / <b>Volanta</b> (collegati in Setup): appena parte il volo compare tutto qui.</div>' +
        '<button class="btn sm" data-refresh-live>Aggiorna ora</button></div>';
    } else {
      const pr = progressOf(f);
      html =
        '<div class="card"><div class="card-h"><h3>Volo in diretta</h3><div class="sp"></div>' +
        '<button class="btn sm" data-sb-refresh title="Rileggi il piano da SimBrief">↻ Piano</button>' + srcPill(f) + '<span class="pill live">live</span></div>' +
        '<div class="flight-head"><span class="fh-icao">' + esc(f.dep || "????") + '</span><span class="fh-arrow">→</span><span class="fh-icao">' + esc(f.arr || "????") + "</span>" +
        '<div class="fh-right"><div class="fh-cs">' + esc(f.callsign || "—") + '</div><div class="fh-sub">' + esc((f.aircraft || "") + " " + (f.reg || "")) + "</div></div></div>" +
        '<div class="ph wide" id="own-photo"><div class="ph-load">foto…</div></div>' +
        '<div class="prog"><i id="v-prog" style="width:' + pr.pct.toFixed(1) + '%"></i></div>' +
        '<div class="prog-lbl"><span id="v-done">' + Math.round(pr.done) + ' NM fatti</span><span id="v-left">' + esc(pr.left) + "</span></div>" +
        '<div class="eta">' +
        '<div class="eta-b"><b id="v-eta">' + esc(fmtDur(pr.eteSec)) + '</b><span>Arrivo tra</span></div>' +
        '<div class="eta-b"><b id="v-eta-clock">' + esc(fmtUTC(pr.etaAt)) + '</b><span>Ora prevista</span></div>' +
        '<div class="eta-b"><b id="v-elapsed">' + esc(fmtDur(pr.elapsed)) + '</b><span>In volo</span></div>' +
        "</div>" +
        '<div class="small eta-note" id="v-eta-note">' + etaNote(pr) + "</div>" +
        '<div class="statgrid" style="margin-top:9px">' +
        '<div class="stat"><b id="v-alt">' + num(f.alt) + '</b><span>Altitudine ft</span></div>' +
        '<div class="stat"><b id="v-gs">' + num(f.gs) + '</b><span>Velocità kt</span></div>' +
        '<div class="stat"><b id="v-hdg">' + num(f.hdg) + '</b><span>Rotta</span></div>' +
        '<div class="stat"><b id="v-vs">—</b><span>V/S fpm</span></div>' +
        '<div class="stat"><b id="v-dist">' + Math.round(f.distance || 0) + '</b><span>NM percorsi</span></div>' +
        '<div class="stat"><b id="v-time">' + fmtDur((f.last_at || 0) - (f.started_at || 0)) + '</b><span>Tempo volo</span></div>' +
        "</div>" +
        '<div class="row" style="margin-top:9px"><button class="btn sm" data-follow>Segui aereo</button>' +
        '<button class="btn sm" data-charts="' + esc(f.dep || "") + '">Chart ' + esc(f.dep || "EP") + "</button>" +
        '<button class="btn sm" data-charts="' + esc(f.arr || "") + '">Chart ' + esc(f.arr || "AR") + "</button></div></div>";
    }
    return html + cardTracker();
  }

  function cardTracker() {
    return (
      '<div class="card flat"><div class="card-h"><h3>Tracker MSFS</h3></div>' +
      '<div class="small">Il PC invia la posizione con <b>tracker Fede.exe</b>. Il token si crea in <b>Setup</b>. Senza token la mappa resta comunque piena di traffico e meteo.</div></div>'
    );
  }

  function tabTraffico() {
    const types = {};
    for (const c of allAtc()) types[c.type || "OTHER"] = (types[c.type || "OTHER"] || 0) + 1;
    const chips =
      '<button class="' + (S.atcType ? "" : "on") + '" data-atc-type="">Tutti · ' + allAtc().length + '</button>' +
      ATC_ORDER.filter((t) => types[t])
        .map(
          (t) => '<button class="' + (S.atcType === t ? "on" : "") + '" data-atc-type="' + t + '">' + esc(ATC_TYPES[t].label.split(" (")[0]) + " · " + types[t] + "</button>"
        )
        .join("");
    return (
      '<div class="card"><div class="card-h"><h3>Controllori VATSIM</h3><div class="sp"></div><span class="small" id="atc-count">' +
      (allAtc().length ? allAtc().length + " in servizio" : "carico…") + "</span></div>" +
      '<div class="field"><input id="atc-q" placeholder="Filtra controllore, frequenza, aeroporto" value="' + esc(S.atcQuery) + '">' +
      '<button class="btn sm" data-atc-refresh title="Aggiorna">↻</button></div>' +
      '<div class="atc-chips" id="atc-chips">' + chips + "</div>" +
      '<div class="small" style="margin-top:6px">Tower, Approach e Radar, Center, Ground, Delivery, FSS e ATIS. I puntini sulla mappa sono colorati per ruolo: tocca un puntino o una riga per frequenza e dettagli.</div></div>' +
      '<div class="list" id="atc-list"></div>' +
      '<div class="card"><div class="card-h"><h3>Traffico VATSIM + IVAO</h3><div class="sp"></div><span class="small" id="trf-count">' +
      (allPilots().length ? S.vatsim.length + " VATSIM · " + S.ivao.length + " IVAO" : "carico…") + "</span></div>" +
      '<div class="field"><input id="trf-q" placeholder="Filtra callsign, partenza, arrivo" value="' + esc(S.trfQuery) + '">' +
      '<button class="btn sm" data-trf-refresh>↻</button></div></div>' +
      '<div class="list" id="trf-list"></div>'
    );
  }

  function renderAtcList() {
    const box = $("#atc-list");
    if (!box) return;
    const q = (S.atcQuery || "").toUpperCase().trim();
    const rows = allAtc()
      .filter((c) => !S.atcType || (c.type || "OTHER") === S.atcType)
      .filter((c) => {
        if (!q) return true;
        const hay = [c.callsign, c.freq, c.name, c.airport, atcType(c).label, c.atisCode, (c.atis || []).join(" ")]
          .join(" ")
          .toUpperCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        const oa = ATC_ORDER.indexOf(a.type || "OTHER"), ob = ATC_ORDER.indexOf(b.type || "OTHER");
        return oa - ob || String(a.callsign).localeCompare(String(b.callsign));
      });
    const cnt = $("#atc-count");
    if (cnt) cnt.textContent = rows.length + (rows.length === allAtc().length ? " in servizio" : " di " + allAtc().length);
    const chips = $("#atc-chips");
    if (chips) {
      $$("[data-atc-type]", chips).forEach((b) => b.classList.toggle("on", (b.dataset.atcType || "") === (S.atcType || "")));
    }
    if (!rows.length) {
      box.innerHTML = '<div class="small">' + (allAtc().length ? "Nessun controllore con questo filtro." : "Carico i controllori VATSIM…") + "</div>";
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    box.innerHTML = rows
      .map((c) => {
        const t = atcType(c);
        const online = c.logon ? fmtDur(Math.max(0, nowSec - c.logon)) : "—";
        const sub = [c.name, c.airport, c.atisCode ? "ATIS " + c.atisCode : ""]
          .filter(Boolean)
          .join(" · ");
        return (
          '<button class="ri" data-atc="' + esc(c.callsign) + '"><span class="dot" style="background:' + t.color + '"></span>' +
          '<span class="ri-id">' + esc(c.callsign) + "</span>" +
          '<span class="ri-main"><span class="ri-t"><span class="atc-freq">' + esc(c.freq) + " MHz</span> · " + esc(t.label) + "</span>" +
          '<span class="ri-s">' + esc(sub || "—") + "</span></span>" +
          '<span class="ri-r">' + esc(online) + "</span></button>"
        );
      })
      .join("");
  }

  function renderTrafficList() {
    const box = $("#trf-list");
    if (!box) return;
    const q = (S.trfQuery || "").toUpperCase().trim();
    const rows = allPilots()
      .filter((p) =>
        !q || (p.callsign || "").toUpperCase().includes(q) || (p.dep || "").includes(q) || (p.arr || "").includes(q)
      )
      .sort((a, b) => (b.alt || 0) - (a.alt || 0))
      .slice(0, 100);
    if (!rows.length) {
      box.innerHTML = '<div class="small">Nessun aereo con questo filtro.</div>';
      return;
    }
    box.innerHTML = rows
      .map(
        (p) =>
          '<button class="ri" data-pilot="' + esc(p.callsign) + '"><span class="dot" style="background:' +
          (p.alt > 24000 ? "#f472b6" : p.alt > 12000 ? "#fbbf24" : p.alt > 500 ? "#34d399" : "#9fb0c4") + '"></span>' +
          '<span class="ri-id">' + esc(p.callsign) + "</span>" +
          '<span class="ri-main"><span class="ri-t">' + esc((p.dep || "????") + " → " + (p.arr || "????")) + "</span>" +
          '<span class="ri-s">' + esc((p.net === "IVAO" ? "IVAO" : "VATSIM") + " · " + (p.ac || "") + " · " + num(p.gs) + " kt") + "</span></span>" +
          '<span class="ri-r">' + (p.alt >= 10000 ? "FL" + Math.round(p.alt / 100) : num(p.alt) + "ft") + "</span></button>"
      )
      .join("");
    const c = $("#trf-count");
    if (c) c.textContent = S.vatsim.length + " VATSIM · " + S.ivao.length + " IVAO";
  }

  function tabMeteo() {
    return (
      '<div class="card"><div class="card-h"><h3>Metar & TAF</h3></div>' +
      '<div class="field"><input id="metar-icao" placeholder="ICAO (LIMC, EGLL…)" value="' + esc(S.metarIcao) + '" maxlength="5">' +
      '<button class="btn sm" data-metar-go>Cerca</button></div>' +
      '<div class="small" style="margin-top:6px">Dati aviationweather.gov, aggiornati ogni pochi minuti.</div></div>' +
      '<div id="metar-card"></div>' +
      '<div class="card"><div class="card-h"><h3>Stazioni nell\'area</h3><div class="sp"></div>' +
      '<button class="btn sm" data-metar-area>Aggiorna</button></div>' +
      '<div class="list" id="metar-near"><div class="small">Carico…</div></div></div>'
    );
  }

  function tabPiano() {
    if (!S.user) {
      return '<div class="card"><div class="empty">Il piano SimBrief richiede un account (serve per salvare le impostazioni).</div><button class="btn primary full" data-login>Accedi</button></div>';
    }
    const p = S.plan;
    let html =
      '<div class="card"><div class="card-h"><h3>Piano SimBrief</h3></div>' +
      '<label>Username SimBrief</label><input id="sb-user" placeholder="es. federico" value="' + esc(S.settings.simbrief || "") + '">' +
      '<div style="height:9px"></div><button class="btn primary full" data-sb-load>Carica piano</button>' +
      '<div class="small" style="margin-top:7px">Genera prima il volo su simbrief.com.</div></div>';
    if (!p) return html + '<div class="card"><div class="empty">Nessun piano caricato.</div></div>';
    html +=
      '<div class="card"><div class="card-h"><h3>Piano attivo</h3><div class="sp"></div>' +
      '<button class="btn sm" data-sb-refresh>↻ Aggiorna</button><span class="pill">' + esc(p.callsign || "—") + "</span></div>" +
      '<div class="flight-head"><span class="fh-icao">' + esc(p.origin) + '</span><span class="fh-arrow">→</span><span class="fh-icao">' + esc(p.dest) + "</span>" +
      '<div class="fh-right"><div class="fh-sub">' + esc((p.aircraftType || "") + " " + (p.reg || "")) + '</div><div class="fh-sub">' + esc(p.alternate ? "ALTN " + p.alternate : "") + "</div></div></div>" +
      '<div class="small" style="margin-bottom:8px">' + esc((p.originName || "") + " → " + (p.destName || "")) + "</div>" +
      '<div class="kv">' +
      "<div><b>" + num(p.distanceNm) + " NM</b><span>Distanza</span></div>" +
      "<div><b>" + num(p.cruiseAlt) + " ft</b><span>Quota</span></div>" +
      "<div><b>" + esc(p.depRwy || "—") + "</b><span>Pista partenza</span></div>" +
      "<div><b>" + esc(p.arrRwy || "—") + "</b><span>Pista arrivo</span></div>" +
      "<div><b>" + esc(p.blockTime || "—") + "</b><span>Tempo blocco</span></div>" +
      "<div><b>" + num(p.fuelKg) + " kg</b><span>Carburante</span></div>" +
      "</div>" +
      '<div class="row" style="margin-top:9px"><button class="btn sm" data-plan-fit>Centra rotta</button>' +
      '<button class="btn sm" data-charts="' + esc(p.origin) + '">Chart ' + esc(p.origin) + "</button>" +
      '<button class="btn sm" data-charts="' + esc(p.dest) + '">Chart ' + esc(p.dest) + "</button></div>" +
      (p.route ? '<div class="sec">Rotta</div><div class="raw route">' + esc(p.route) + "</div>" : "") +
      (p.ofpUrl ? '<div class="small" style="margin-top:7px"><a href="' + esc(p.ofpUrl) + '" target="_blank" rel="noopener">Apri OFP SimBrief ↗</a></div>' : "") +
      "</div>";
    return html;
  }

  function tabChart() {
    let html =
      '<div class="card"><div class="card-h"><h3>Chart Jeppesen</h3></div>' +
      '<div class="field"><input id="apt-q" placeholder="ICAO, nome o città" autocomplete="off">' +
      '<button class="btn sm" data-apt-go>Cerca</button></div>' +
      '<div class="list" id="apt-results" style="margin-top:7px"></div></div>';
    if (!S.chartsIcao) return html;
    if (!S.charts) return html + '<div class="card"><div class="small">Carico chart di ' + esc(S.chartsIcao) + "…</div></div>";
    if (!S.charts.length) return html + '<div class="card"><div class="empty">Nessuna chart per ' + esc(S.chartsIcao) + ".</div></div>";
    const groups = {};
    for (const c of S.charts) (groups[chartGroup(c)] = groups[chartGroup(c)] || []).push(c);
    const order = ["SID / Partenze", "STAR / Arrivi", "Avvicinamenti", "Taxi", "Generale", "Altro"];
    const keys = Object.keys(groups).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    html +=
      '<div class="card"><div class="card-h"><h3>' + esc(S.chartsIcao) + "</h3><div class=\"sp\"></div><span class=\"small\">" + S.charts.length + " chart</span></div>" +
      keys
        .map(
          (k) =>
            '<div class="sec">' + esc(k) + " · " + groups[k].length + "</div>" +
            '<div class="chart-grid">' +
            groups[k]
              .slice(0, 120)
              .map(
                (c) =>
                  '<button class="chart" data-chart-file="' + esc(c.fileId) + '" data-label="' + esc(S.chartsIcao + " " + (c.index || "") + " " + (c.proc || "")) + '">' +
                  '<div class="ci">' + esc(c.index || "") + '</div><div class="cp">' + esc(c.proc || "") + "</div></button>"
              )
              .join("") +
            "</div>"
        )
        .join("") +
      "</div>";
    return html;
  }

  function tabLogbook() {
    if (!S.user) return '<div class="card"><div class="empty">Il logbook richiede un account.</div><button class="btn primary full" data-login>Accedi</button></div>';
    if (S.flightDetail) {
      const d = S.flightDetail;
      const f = d.flight || {};
      const started = f.started_at || 0;
      const ended = f.ended_at || f.last_at || 0;
      const block = ended > started ? ended - started : 0;
      const air = f.takeoff_at && ended > f.takeoff_at ? ended - f.takeoff_at : null;
      const used = f.fuel_start != null && f.fuel_end != null && f.fuel_start > f.fuel_end
        ? f.fuel_start - f.fuel_end : null;
      const cell = (label, value) => "<div><b>" + value + "</b><span>" + label + "</span></div>";
      const wind = f.landing_wind_kts != null
        ? (f.landing_wind_dir != null ? String(Math.round(f.landing_wind_dir)).padStart(3, "0") + "° / " : "") + Math.round(f.landing_wind_kts) + " kt"
        : "—";
      return (
        '<div class="card"><div class="card-h"><button class="btn sm" data-back-logbook>← Logbook</button><div class="sp"></div>' + srcPill(f) + '<span class="small">' + fmtDate(f.started_at) + "</span></div>" +
        '<div class="flight-head"><span class="fh-icao">' + esc(f.dep || "????") + '</span><span class="fh-arrow">→</span><span class="fh-icao">' + esc(f.arr || "????") + "</span>" +
        '<div class="fh-right"><div class="fh-cs">' + esc(f.callsign || "—") + '</div><div class="fh-sub">' + esc((f.aircraft || "") + " " + (f.reg || "")) + "</div></div></div>" +

        '<div class="kv" style="margin-top:8px">' +
        cell("Durata", fmtDur(block)) +
        cell("In volo", air != null ? fmtDur(air) : "—") +
        cell("Distanza", num(f.distance) + " NM") +
        cell("Quota max", num(f.max_alt) + " ft") +
        cell("GS max", f.max_gs != null ? num(f.max_gs) + " kt" : "—") +
        cell("Punti traccia", (d.positions || []).length) +
        cell("Decollo", f.takeoff_at ? fmtUTC(f.takeoff_at) : "—") +
        cell("Atterraggio", f.touchdown_at ? fmtUTC(f.touchdown_at) : "—") +
        "</div>" +

        '<div class="card-h" style="margin-top:12px"><h3>Atterraggio</h3><div class="sp"></div>' +
        '<b style="font-size:15px;color:' + fpmColor(f.landing_fpm) + '">' + fmtFpm(f.landing_fpm) + "</b></div>" +
        '<div class="kv">' +
        cell("GS contatto", f.landing_gs != null ? num(f.landing_gs) + " kt" : "—") +
        cell("IAS contatto", f.landing_ias != null ? num(f.landing_ias) + " kt" : "—") +
        cell("Pitch", one(f.landing_pitch) + "°") +
        cell("Bank", one(f.landing_bank) + "°") +
        cell("G force", one(f.landing_g, 2) + " G") +
        cell("AoA", one(f.landing_aoa) + "°") +
        cell("Vento", wind) +
        cell("Flap", f.landing_flaps != null ? one(f.landing_flaps, 0) + "%" : "—") +
        cell("Spoiler", f.landing_spoilers != null ? one(f.landing_spoilers, 0) + "%" : "—") +
        cell("Carburante", used != null ? num(used) + " gal" : "—") +
        "</div>" +

        '<div class="ph" id="lb-photo" style="margin-top:10px"><div class="ph-load">foto…</div></div>' +
        '<div class="row" style="margin-top:9px"><button class="btn sm" data-charts="' + esc(f.dep || "") + '">Chart ' + esc(f.dep || "EP") + "</button>" +
        '<button class="btn sm" data-charts="' + esc(f.arr || "") + '">Chart ' + esc(f.arr || "AR") + "</button>" +
        (f.ended_at ? "" : '<button class="btn sm" data-refresh-live>Aggiorna</button>') + "</div>" +
        (f.end_reason && f.end_reason !== "manual" && f.end_reason !== "sync" ? '<div class="small" style="margin-top:6px">Chiuso automaticamente (' + esc(f.end_reason) + ")</div>" : "") +
        (f.notes ? '<div class="small" style="margin-top:6px">' + esc(f.notes) + "</div>" : "") +
        "</div>"
      );
    }
    if (!S.logbook.length) return '<div class="card"><div class="empty">Carico… se resta vuoto: ancora nessun volo registrato.</div></div>';
    let h = '<div class="card"><div class="card-h"><h3>Logbook</h3><div class="sp"></div><span class="small">' + S.logbook.length + " voli</span></div><div class=\"list\">";
    h += S.logbook
      .map(
        (f) =>
          '<button class="ri" data-flight="' + esc(f.id) + '"><span class="ri-id">' + esc((f.dep || "????") + "→" + (f.arr || "????")) + "</span>" +
          '<span class="ri-main"><span class="ri-t">' + esc(f.callsign || "—") + " · " + esc(f.aircraft || "") + "</span>" +
          '<span class="ri-s">' + (srcName(f) ? srcName(f) + " · " : "") + fmtDate(f.started_at) + " · " + (f.ended_at ? fmtDur(f.ended_at - f.started_at) : "in corso") +
          " · " + Math.round(f.distance || 0) + " NM" +
          (f.max_alt ? " · " + num(f.max_alt) + " ft" : "") + "</span></span>" +
          '<span class="ri-r" style="color:' + fpmColor(f.landing_fpm) + '">' +
          (f.ended_at ? (f.landing_fpm != null ? fmtFpm(f.landing_fpm) : "—") : "in corso") + "</span></button>"
      )
      .join("");
    return h + "</div></div>";
  }

  /* ------------------------------ download ---------------------------- */
  /* Setup → Download: sempre l'ultima versione pubblicata del tracker PC e
     dell'app Android. I file stanno nel dataset (cartella app/) e il Worker
     li serve con il nome giusto, così vale sia sul Worker sia su GitHub Pages. */
  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (!n) return "";
    return n >= 1048576 ? (n / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  }

  function dlMeta(d, extra) {
    return [d && d.version ? "v" + d.version : "", fmtSize(d && d.size), extra].filter(Boolean).join(" · ");
  }

  function downloadCard() {
    const d = S.downloads || {};
    return (
      '<div class="card dl-card"><div class="card-h"><h3>Download</h3><div class="sp"></div>' +
      '<span class="pill live">ultima versione</span></div>' +
      '<div class="dl-row"><span class="dl-ico">🖥</span><div class="dl-txt"><b>Tracker PC</b>' +
      '<span id="dl-trk-meta">' + esc(dlMeta(d.tracker, "Windows · MSFS 2020/2024")) + "</span>" +
      '<span class="dl-hint">Collega il simulatore: posizione, piano SimBrief e logbook.</span></div>' +
      '<a class="btn primary dl-btn" id="dl-trk-a" href="' + esc(apiUrl("/api/download/tracker")) + '" download>Scarica</a></div>' +
      '<div class="dl-row"><span class="dl-ico">📱</span><div class="dl-txt"><b>App Android</b>' +
      '<span id="dl-app-meta">' + esc(dlMeta(d.app, "APK · Android 7+")) + "</span>" +
      '<span class="dl-hint">Mappa live, traffico, meteo e logbook sul telefono.</span></div>' +
      '<a class="btn primary dl-btn" id="dl-app-a" href="' + esc(apiUrl("/api/download/app")) + '" download>Scarica</a></div>' +
      '<div class="small dl-note">Sempre l\'ultima versione pubblicata. L\'app si aggiorna anche da sola: Setup → Aggiornamenti.</div>' +
      "</div>"
    );
  }

  async function loadDownloads() {
    if (!S.downloads) {
      try {
        const r = await api("/api/download/info");
        S.downloads = { app: r.app || {}, tracker: r.tracker || {} };
      } catch (e) {
        S.downloads = { app: {}, tracker: {} };
      }
    }
    if (S.tab !== "setup") return;
    const d = S.downloads || {};
    const am = $("#dl-app-meta"), tm = $("#dl-trk-meta");
    if (am) am.textContent = dlMeta(d.app, "APK · Android 7+");
    if (tm) tm.textContent = dlMeta(d.tracker, "Windows · MSFS 2020/2024");
  }

  function tabSetup() {
    const dl = downloadCard();
    if (!S.user) {
      return (
        dl +
        '<div class="card"><div class="card-h"><h3>Account</h3></div>' +
        '<div class="empty">Accedi per token del tracker, impostazioni e logbook.</div>' +
        '<button class="btn primary full" data-login>Accedi / Registrati</button></div>' +
        '<div class="card flat"><div class="card-h"><h3>Info</h3></div><div class="small"><span id="airac-info">AIRAC: carico…</span></div>' +
        '<div class="small" style="margin-top:6px">Mappa OpenFreeMap, radar RainViewer, METAR/TAF aviationweather.gov, traffico VATSIM, chart dal tuo archivio. Nessuna chiave API, nessun costo.</div></div>'
      );
    }
    const st = S.settings || {};
    return (
      dl +
      '<div class="card"><div class="card-h"><h3>Account</h3></div>' +
      '<div class="small">' + esc(S.user.email) + " · accesso permanente</div>" +
      '<div class="row" style="margin-top:8px"><span class="pill">' + (S.stats.flights || 0) + " voli</span></div></div>" +
      connectionsCard() +
      '<div class="card"><div class="card-h"><h3>Impostazioni</h3></div>' +
      '<label>Username SimBrief</label><input id="pf-sb" value="' + esc(st.simbrief || "") + '" placeholder="es. federico">' +
      '<label>Callsign</label><input id="pf-cs" value="' + esc(st.callsign || "") + '" placeholder="es. ITA123">' +
      '<label>Aeromobile</label><input id="pf-ac" value="' + esc(st.aircraft || "") + '" placeholder="es. A320">' +
      '<label>Registrazione</label><input id="pf-reg" value="' + esc(st.reg || "") + '" placeholder="es. EI-ITB">' +
      '<div style="height:9px"></div><button class="btn primary full" data-save-settings>Salva</button></div>' +
      '<div class="card"><div class="card-h"><h3>Token tracker</h3></div>' +
      '<div class="small">Crea un token e inseriscilo in <b>tracker Fede.exe</b> (una volta sola).</div>' +
      '<div style="height:8px"></div><button class="btn full" data-token>Genera token</button><div id="trk-out"></div></div>' +
      '<div class="card"><div class="card-h"><h3>Sessione</h3></div><button class="btn danger full" data-logout>Esci dall\'account</button></div>' +
      '<div class="card flat"><div class="card-h"><h3>Fonti dati</h3></div><div class="small"><span id="airac-info">AIRAC: carico…</span></div>' +
      '<div class="small" style="margin-top:6px">Mappa: OpenFreeMap / Esri / OpenTopoMap · Radar: RainViewer · Meteo: NOAA aviationweather.gov · Traffico: VATSIM · Chart: archivio Jeppesen su Hugging Face. Tutto gratuito, nessuna API key.</div></div>'
    );
  }

  /* versione AIRAC attiva (letta dal dataset) */
  async function loadAirac() {
    if (!S.airac) {
      try { S.airac = await api("/api/airac"); } catch (e) { S.airac = null; }
    }
    const el = $("#airac-info");
    if (!el) return;
    const a = S.airac;
    if (!a || !a.cycle) { el.textContent = "AIRAC: non disponibile"; return; }
    el.innerHTML = "AIRAC <b>" + esc(String(a.cycle)) + "</b>" +
      (a.validity ? " · valido " + esc(String(a.validity)) : "") +
      (a.provider ? " · " + esc(String(a.provider)) : "");
  }

  async function saveSettings() {
    try {
      const r = await api("/api/settings", {
        method: "POST",
        body: {
          simbrief: ($("#pf-sb") || {}).value || "",
          callsign: ($("#pf-cs") || {}).value || "",
          aircraft: ($("#pf-ac") || {}).value || "",
          reg: ($("#pf-reg") || {}).value || "",
        },
      });
      S.settings = r.settings;
      toast("Impostazioni salvate", "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  }

  async function makeToken() {
    try {
      const r = await api("/api/tracker/token", { method: "POST" });
      const out = $("#trk-out");
      if (!out) return;
      out.innerHTML =
        '<div class="small" style="margin-top:8px">Token (mostrato una sola volta):</div><div class="codebox">' + esc(r.token) + "</div>" +
        '<div style="height:6px"></div><button class="btn sm full" data-copy-token="' + esc(r.token) + '">Copia token</button>';
    } catch (e) {
      toast(e.message, "err");
    }
  }

  /* --------------------- account collegati (ElevateX/Volanta) --------------- */
  function connSyncLine(c) {
    const when = c.lastSync
      ? new Date(c.lastSync * 1000).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
      : "mai";
    return "Ultimo import: " + when + (c.lastError ? ' · <span style="color:var(--red)">' + esc(c.lastError) + "</span>" : "");
  }

  function connectionsCard() {
    if (!S.user) return "";
    const list = S.connections || [];
    const by = {};
    for (const c of list) by[c.provider] = c;
    const ex = by.elevatex || { provider: "elevatex", linked: false };
    const vl = by.volanta || { provider: "volanta", linked: false };
    const anyLinked = ex.linked || vl.linked;
    let h =
      '<div class="card" id="conn-box"><div class="card-h"><h3>Account collegati</h3><div class="sp"></div>' +
      (anyLinked
        ? '<button class="btn sm" data-sync-all' + (S.syncBusy ? " disabled" : "") + ">" + (S.syncBusy ? "Sincronizzo…" : "↻ Sincronizza ora") + "</button>"
        : "") +
      "</div>" +
      '<div class="small" style="margin-bottom:4px">Collega ElevateX e Volanta: i voli vengono importati da soli nel logbook. Se apri una delle due app, il volo compare anche in diretta.</div>';

    /* ElevateX */
    h +=
      '<div class="conn"><div class="conn-h"><b>ElevateX</b><div class="sp"></div>' +
      (ex.linked ? '<span class="pill live">collegato</span>' : '<span class="pill">non collegato</span>') +
      "</div>";
    if (ex.linked) {
      h +=
        '<div class="small">Account <b>' + esc(ex.username || "—") + "</b><br>" + connSyncLine(ex) + "</div>" +
        '<div class="row" style="margin-top:7px"><button class="btn sm" data-conn-disconnect="elevatex">Scollega</button></div>';
    } else if (S.elevLink) {
      const l = S.elevLink;
      h +=
        '<div class="small">1. Apri il link e autorizza con il tuo account ElevateX.<br>2. Codice: <b style="letter-spacing:2px;color:var(--acc)">' +
        esc(l.userCode || "") + "</b></div>" +
        '<a class="btn primary full" style="margin-top:7px" href="' + esc(l.verificationUriComplete) + '" target="_blank" rel="noopener">Apri ElevateX e autorizza ↗</a>' +
        '<div class="small" id="conn-elv-status" style="margin-top:6px">In attesa di conferma…</div>' +
        '<div class="row" style="margin-top:7px"><button class="btn sm" data-conn-cancel>Annulla</button></div>';
    } else {
      h +=
        '<div class="small">Accedi con il tuo account ElevateX: si apre la pagina ufficiale di autorizzazione.</div>' +
        '<button class="btn primary full" style="margin-top:7px" data-conn-elevatex' + (S.connBusy ? " disabled" : "") + ">Collega ElevateX</button>";
    }
    h += "</div>";

    /* Volanta */
    h +=
      '<div class="conn"><div class="conn-h"><b>Volanta</b><div class="sp"></div>' +
      (vl.linked ? '<span class="pill live">collegato</span>' : '<span class="pill">non collegato</span>') +
      "</div>";
    if (vl.linked) {
      h +=
        '<div class="small">Account <b>' + esc(vl.username || "—") + "</b><br>" + connSyncLine(vl) + "</div>" +
        '<div class="row" style="margin-top:7px"><button class="btn sm" data-conn-disconnect="volanta">Scollega</button></div>';
    } else {
      h +=
        '<label>Username Volanta</label><input id="conn-vl-user" autocomplete="username" placeholder="username" value="' + esc(S.connVlUser || "") + '">' +
        '<label>Password</label><input id="conn-vl-pass" type="password" autocomplete="current-password" placeholder="password">' +
        '<label>Codice 2FA (solo se attivo)</label><input id="conn-vl-2fa" inputmode="numeric" autocomplete="one-time-code" placeholder="facoltativo">' +
        '<button class="btn primary full" style="margin-top:8px" data-conn-volanta' + (S.connBusy ? " disabled" : "") + ">Collega Volanta</button>" +
        '<div class="small" style="margin-top:6px">La password non viene salvata: resta solo il token di sessione.</div>';
    }
    h += "</div>";
    if (S.connMsg) h += '<div class="small" style="margin-top:7px">' + esc(S.connMsg) + "</div>";
    return h + "</div>";
  }

  function renderConn() {
    const box = $("#conn-box");
    if (box) box.outerHTML = connectionsCard();
  }

  async function loadConnections() {
    if (!S.user) { S.connections = []; return; }
    try {
      const r = await api("/api/connections");
      S.connections = r.connections || [];
    } catch (e) { /* tengo le ultime conosciute */ }
    renderConn();
  }

  function stopElevatexPolling() {
    if (S.elevTimer) { clearInterval(S.elevTimer); S.elevTimer = null; }
  }

  async function startElevatex() {
    if (S.connBusy) return;
    S.connBusy = true;
    S.connMsg = "";
    S.connVlUser = (($("#conn-vl-user") || {}).value || S.connVlUser || "").trim();
    renderConn();
    try {
      const r = await api("/api/connections/elevatex/start", { method: "POST" });
      S.elevLink = r;
      S.connBusy = false;
      renderConn();
      startElevatexPolling(r.interval || 5, r.expiresIn || 300);
    } catch (e) {
      S.connBusy = false;
      S.connMsg = e.message;
      renderConn();
      toast(e.message, "err");
    }
  }

  function startElevatexPolling(interval, expiresIn) {
    stopElevatexPolling();
    const started = Date.now();
    const ms = Math.max(5, Number(interval) || 5) * 1000;
    S.elevTimer = setInterval(async () => {
      if (!S.elevLink) { stopElevatexPolling(); return; }
      if (Date.now() - started > (Number(expiresIn) || 300) * 1000) {
        stopElevatexPolling();
        S.elevLink = null;
        S.connMsg = "Codice scaduto: riprova";
        renderConn();
        return;
      }
      const code = S.elevLink.deviceCode;
      try {
        const r = await api("/api/connections/elevatex/poll", { method: "POST", body: { deviceCode: code } });
        if (r.pending) return;
        stopElevatexPolling();
        S.elevLink = null;
        S.connBusy = false;
        S.connMsg = "";
        await loadConnections();
        S.logbook = [];
        toast("ElevateX collegato" + (r.username ? ": " + r.username : ""), "ok");
        pollLive();
      } catch (e) {
        stopElevatexPolling();
        S.elevLink = null;
        S.connMsg = e.message;
        renderConn();
        toast(e.message, "err");
      }
    }, ms);
  }

  async function connectVolanta() {
    if (S.connBusy) return;
    const username = (($("#conn-vl-user") || {}).value || "").trim();
    const password = ($("#conn-vl-pass") || {}).value || "";
    const twoFactorCode = (($("#conn-vl-2fa") || {}).value || "").trim();
    if (!username || !password) return toast("Inserisci username e password di Volanta", "err");
    S.connVlUser = username;
    S.connBusy = true;
    S.connMsg = "";
    renderConn();
    try {
      const r = await api("/api/connections/volanta", { method: "POST", body: { username, password, twoFactorCode } });
      S.connBusy = false;
      if (r.needs2fa) {
        S.connMsg = "Volanta chiede il codice 2FA: inseriscilo e premi di nuovo Collega Volanta.";
        renderConn();
        return;
      }
      S.connMsg = "";
      await loadConnections();
      S.logbook = [];
      toast("Volanta collegato" + (r.username ? ": " + r.username : ""), "ok");
      pollLive();
    } catch (e) {
      S.connBusy = false;
      S.connMsg = e.message;
      renderConn();
      toast(e.message, "err");
    }
  }

  async function disconnectProvider(provider) {
    const label = SRC_LABEL[provider] || provider;
    if (!confirm("Scollegare " + label + "? I voli già importati restano nel logbook.")) return;
    try {
      const r = await api("/api/connections/disconnect", { method: "POST", body: { provider } });
      S.connections = r.connections || [];
      if (provider === "elevatex") { stopElevatexPolling(); S.elevLink = null; }
      S.connMsg = "";
      renderConn();
      toast(label + " scollegato", "ok");
      pollLive();
    } catch (e) {
      S.connMsg = e.message;
      renderConn();
      toast(e.message, "err");
    }
  }

  async function syncNow() {
    if (S.syncBusy) return;
    S.syncBusy = true;
    S.connMsg = "";
    renderConn();
    try {
      const r = await api("/api/sync", { method: "POST" });
      S.connections = r.connections || S.connections;
      S.logbook = [];
      S.syncBusy = false;
      const res = r.results || [];
      const errs = res.filter((x) => !x.ok);
      const ok = res.filter((x) => x.ok);
      S.connMsg = errs.length
        ? "Sincronizzato con errori: " + errs.map((x) => x.label + " (" + x.error + ")").join("; ")
        : "Voli importati: " + ok.map((x) => x.label + " (" + x.flights + ")").join(", ");
      renderConn();
      if (S.tab === "logbook") loadLogbook();
      pollLive();
      toast(errs.length ? "Sincronizzato con errori" : "Voli aggiornati", errs.length ? "err" : "ok");
    } catch (e) {
      S.syncBusy = false;
      S.connMsg = e.message;
      renderConn();
      toast(e.message, "err");
    }
  }

  /* ------------------------------ topbar ------------------------------ */
  function renderTopbar() {
    const b = $("#btn-auth"), a = $("#btn-user");
    if (b) b.classList.toggle("hidden", !!S.user);
    if (a) {
      a.classList.toggle("hidden", !S.user);
      if (S.user) a.textContent = String(S.user.name || S.user.email || "?").slice(0, 1).toUpperCase();
    }
    updateTopbar();
  }
  function updateTopbar() {
    const chip = $("#chip-net");
    if (!chip) return;
    if (S.live.flight) {
      chip.className = "chip live";
      chip.textContent = "live " + (S.live.flight.callsign || "");
    } else if (allPilots().length) {
      chip.className = "chip";
      chip.textContent = S.vatsim.length + " VATSIM · " + S.ivao.length + " IVAO" + (allAtc().length ? " · " + allAtc().length + " ATC" : "");
    } else {
      chip.className = "chip";
      chip.textContent = "rete";
    }
  }

  /* ---------------------------- ricerca omni --------------------------- */
  let omniTimer = null;
  function omniSearch(q) {
    clearTimeout(omniTimer);
    q = String(q || "").trim();
    if (q.length < 2) return hideOmni();
    omniTimer = setTimeout(async () => {
      try {
        const r = await api("/api/airports?q=" + encodeURIComponent(q));
        const items = [];
        (r.results || []).slice(0, 6).forEach((a) =>
          items.push({ kind: "apt", id: a.icao, t: a.icao, s: (a.name || "") + " · " + (a.city || "") })
        );
        const uq = q.toUpperCase();
        allPilots()
          .filter((p) => (p.callsign || "").toUpperCase().startsWith(uq))
          .slice(0, 4)
          .forEach((p) => items.push({ kind: "pilot", id: p.callsign, t: p.callsign, s: (p.dep || "?") + " → " + (p.arr || "?") + " · " + (p.ac || "") }));
        allAtc()
          .filter((c) => (c.callsign || "").toUpperCase().includes(uq) || String(c.freq || "").includes(uq))
          .slice(0, 4)
          .forEach((c) => items.push({ kind: "atc", id: c.callsign, t: c.callsign, s: c.freq + " MHz · " + atcType(c).label }));
        S.omniItems = items;
        renderOmni();
      } catch (e) {
        hideOmni();
      }
    }, 240);
  }
  function renderOmni() {
    const out = $("#omni-out");
    if (!out) return;
    if (!S.omniItems.length) return hideOmni();
    out.classList.remove("hidden");
    out.innerHTML = S.omniItems
      .map(
        (it, i) =>
          '<div class="omni-item" data-omni="' + i + '"><span class="oi-ico">' + (it.kind === "pilot" ? "✈" : it.kind === "atc" ? "🎧" : "▣") + "</span>" +
          "<div><div class=\"oi-t\">" + esc(it.t) + '</div><div class="oi-s">' + esc(it.s) + "</div></div></div>"
      )
      .join("");
  }
  function hideOmni() {
    const out = $("#omni-out");
    if (out) { out.classList.add("hidden"); out.innerHTML = ""; }
  }

  /* ------------------------------- eventi ------------------------------ */
  function onClick(e) {
    const pick = (sel) => e.target.closest(sel);

    const om = pick("[data-omni]");
    if (om) {
      const it = S.omniItems[Number(om.dataset.omni)];
      hideOmni();
      const inp = $("#omni");
      if (inp) inp.value = "";
      if (!it) return;
      if (it.kind === "apt") openMeteo(it.id);
      else if (it.kind === "atc") focusAtc(it.id);
      else focusPilot(it.id);
      return;
    }
    if (pick("[data-close-auth]")) return closeAuth();
    const am = pick("[data-auth-mode]");
    if (am) { S.authMode = am.dataset.authMode; openAuth(S.authMode); return; }
    if (e.target.id === "a-go") return doAuthGo();
    if (e.target.id === "v-go") return doVerify();

    const tab = pick("[data-tab]");
    if (tab) {
      S.tab = tab.dataset.tab;
      S.flightDetail = null;
      renderPanel();
      if (S.tab === "setup") { loadDownloads(); loadConnections(); loadAirac(); }
      if (S.tab === "traffico") fetchAllTraffic();
      if (S.tab === "meteo") { renderMetarNear(); if (!S.metarNear.length) loadMetarBbox(); }
      return;
    }
    if (pick("[data-login]")) return openAuth("login");
    if (pick("[data-logout]")) return doLogout();
    if (pick("[data-refresh-live]")) return pollLive(true);
    if (pick("[data-follow]")) {
      S.follow = !S.follow;
      toast(S.follow ? "Mappa agganciata all'aereo" : "Segui disattivato", "ok");
      return;
    }
    const ch = pick("[data-charts]");
    if (ch) {
      const id = ch.dataset.charts;
      if (id) openCharts(id);
      return;
    }
    const cf = pick("[data-chart-file]");
    if (cf) {
      openChart(cf.dataset.chartFile, cf.dataset.label, S.chartsIcao);
      return;
    }
    if (pick("#cv-center")) return cvCenterOnPlane();
    if (pick("#cv-zin")) return cvZoomCenter(1.4);
    if (pick("#cv-zout")) return cvZoomCenter(1 / 1.4);
    if (pick("#cv-fit")) return cvFit();
    const mt = pick("[data-metar]");
    if (mt) return openMeteo(mt.dataset.metar);
    const fl = pick("[data-flight]");
    if (fl) return openFlight(fl.dataset.flight);
    const pl = pick("[data-pilot]");
    if (pl) return focusPilot(pl.dataset.pilot);
    const at = pick("[data-atc]");
    if (at) return focusAtc(at.dataset.atc);
    const act = pick("[data-atc-type]");
    if (act) {
      S.atcType = act.dataset.atcType || "";
      renderAtcList();
      return;
    }
    if (pick("[data-atc-refresh]")) return fetchTraffic();
    const bs = pick("[data-base]");
    if (bs) return setBase(bs.dataset.base);
    const tg = pick("[data-toggle]");
    if (tg) return toggleLayer(tg.dataset.toggle);
    const zm = pick("[data-zoom]");
    if (zm) {
      if (!S.map) return;
      const z = S.map.getZoom();
      if (zm.dataset.zoom === "in") S.map.zoomTo(z + 1, { duration: 250 });
      else S.map.zoomTo(z - 1, { duration: 250 });
      return;
    }
    if (pick("[data-metar-area]")) return loadMetarBbox(true);
    if (pick("[data-metar-go]")) {
      const v = ($("#metar-icao") || {}).value || S.metarIcao;
      return openMeteo(v);
    }
    if (pick("[data-apt-go]")) {
      const v = (($("#apt-q") || {}).value || "").trim().toUpperCase();
      if (!v) return;
      if (/^[A-Z0-9]{3,5}$/.test(v)) return openCharts(v);
      return searchAirports(v);
    }
    if (pick("[data-trf-refresh]")) return fetchTraffic();
    if (pick("[data-sb-refresh]")) return refreshPlan();
    if (pick("[data-sb-load]")) return loadPlan();
    if (pick("[data-plan-fit]")) return fitPlan();
    if (pick("[data-conn-elevatex]")) return startElevatex();
    if (pick("[data-conn-cancel]")) { stopElevatexPolling(); S.elevLink = null; S.connBusy = false; S.connMsg = ""; renderConn(); return; }
    if (pick("[data-conn-volanta]")) return connectVolanta();
    const cdisc = pick("[data-conn-disconnect]");
    if (cdisc) return disconnectProvider(cdisc.dataset.connDisconnect);
    if (pick("[data-sync-all]")) return syncNow();
    if (pick("[data-save-settings]")) return saveSettings();
    if (pick("[data-token]")) return makeToken();
    const cp = pick("[data-copy-token]");
    if (cp) {
      navigator.clipboard.writeText(cp.dataset.copyToken).then(
        () => toast("Token copiato", "ok"),
        () => toast("Copia manuale: seleziona il testo", "err")
      );
      return;
    }
    if (pick("[data-close-detail]")) {
      $("#detail").classList.add("hidden");
      if (S.atcSel) { S.atcSel = null; drawAtcSel(); }
      return;
    }
    if (pick("[data-close-apt]")) {
      S.aptClosed = S.aptIcao || S.aptKeyCard;
      $("#apt-card").classList.add("hidden");
      return;
    }
    if (pick("[data-apt-refresh]")) {
      S.aptKeyCard = "";
      updateAirportCard();
      return;
    }
    if (pick("[data-close-viewer]")) return closeViewer();
    if (pick("[data-back-logbook]")) {
      S.flightDetail = null;
      if (S.live.flight) setOwnTrack(S.live.positions);
      else setOwnTrack([]);
      renderPanel();
      return;
    }
    if (e.target.id === "radar-play") {
      if (S.radarTimer) { stopRadarAnim(); e.target.textContent = "▶"; }
      else { startRadarAnim(); e.target.textContent = "❚❚"; }
      return;
    }
    if (e.target.id === "brand") {
      S.tab = "volo";
      renderPanel();
      if (S.map) S.map.easeTo({ center: [9.5, 44.5], zoom: 4.3, duration: 700 });
      return;
    }
    if (!e.target.closest(".omni")) hideOmni();
  }

  function onInput(e) {
    if (e.target.id === "omni") return omniSearch(e.target.value);
    if (e.target.id === "trf-q") {
      S.trfQuery = e.target.value;
      renderTrafficList();
      return;
    }
    if (e.target.id === "atc-q") {
      S.atcQuery = e.target.value;
      renderAtcList();
      return;
    }
  }

  function onKey(e) {
    if (e.key === "Escape") {
      hideOmni();
      closeViewer();
      if (!$("#auth").classList.contains("hidden")) closeAuth();
    }
    if (e.key === "Enter") {
      if (e.target.id === "omni") {
        if (S.omniItems.length) $("[data-omni='0']").click();
      } else if (e.target.id === "metar-icao") {
        openMeteo(e.target.value);
      } else if (e.target.id === "apt-q") {
        const v = e.target.value.trim().toUpperCase();
        if (/^[A-Z0-9]{3,5}$/.test(v)) openCharts(v);
      } else if (e.target.id === "a-pass") {
        doAuthGo();
      } else if (e.target.id === "v-code") {
        doVerify();
      }
    }
  }

  async function searchAirports(q) {
    const box = $("#apt-results");
    if (!box) return;
    box.innerHTML = '<div class="small">Cerco…</div>';
    try {
      const r = await api("/api/airports?q=" + encodeURIComponent(q || ""));
      const list = (r.results || []).slice(0, 20);
      box.innerHTML = list.length
        ? list
            .map(
              (a) =>
                '<button class="ri" data-metar="' + esc(a.icao) + '"><span class="ri-id">' + esc(a.icao) + "</span>" +
                '<span class="ri-main"><span class="ri-t">' + esc(a.name || "") + "</span>" +
                '<span class="ri-s">' + esc((a.city || "") + " · " + (a.country || "")) + "</span></span>" +
                '<span class="ri-r">METAR</span></button>'
            )
            .join("")
        : '<div class="small">Nessun aeroporto trovato.</div>';
    } catch (e) {
      box.innerHTML = '<div class="small">' + esc(e.message) + "</div>";
    }
  }

  /* -------------------------------- boot ------------------------------- */
  function restoreLayers() {
    if (!S.mapReady) {
      setTimeout(restoreLayers, 700);
      return;
    }
    if (S.show.radar && !S.radarFrames.length) loadRadar();
    if (S.show.metar && !S.metarNear.length) loadMetarBbox();
  }

  async function boot() {
    // dentro l'app Android (?embed=1) la topbar è quella nativa dell'app:
    // la mappa resta pulita e i livelli si aprono da un tasto piccolo.
    const qs0 = new URLSearchParams(location.search);
    if (qs0.get("bare") === "1") document.body.classList.add("bare");
    if (qs0.get("embed") === "1") {
      document.body.classList.add("embed");
      const lb = document.createElement("button");
      lb.type = "button";
      lb.className = "embed-layers";
      lb.textContent = "☰ Livelli";
      lb.addEventListener("click", () => document.body.classList.toggle("show-layers"));
      document.body.appendChild(lb);
    }
    buildLayerUI();
    initMap();
    renderPanel();
    renderTopbar();
    document.addEventListener("click", onClick);
    document.addEventListener("input", onInput);
    document.addEventListener("keydown", onKey);

    if (S.token) {
      try {
        const me = await api("/api/me");
        S.user = me.user;
        S.settings = me.settings || {};
        S.stats = me.stats || {};
        renderTopbar();
        renderPanel();
        if (!S.plan && S.settings.simbrief) autoLoadPlan(S.settings.simbrief);
      } catch (e) {
        S.token = "";
        try { localStorage.removeItem("jv_token"); } catch (err) {}
      }
    }

    pollLive();
    restoreLayers();
    initChartViewer();
    /* deep-link alla chart con l'aereo sopra (usato anche dall'app Android) */
    if (qs0.get("chart")) {
      openChart(qs0.get("chart"), qs0.get("label") || "Chart", qs0.get("icao") || "");
    }
    S.timer = setInterval(pollLive, 6000);
    S.trfTimer = setInterval(fetchAllTraffic, 30000);
    S.radarRefresh = setInterval(() => { if (S.show.radar) loadRadar(); }, 240000);
    setTimeout(fetchAllTraffic, 300);
    if (S.plan) { ensureAirports([S.plan.origin, S.plan.dest]).then(() => { drawPlan(); setAirportMarks(S.live.flight); }); }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();

  /* hook di diagnostica (usato per verificare la mappa) */
  window.jv = {
    state: S,
    map: () => S.map,
    showPilot: showPilotDetail,
    airport: updateAirportCard,
    meteo: openMeteo,
    chart: openChart,
  };
})();
