# JeppViewer Cloud

Sito + backend del tracker **JeppViewer**: account, piano di volo SimBrief, volo live,
logbook e consultazione delle cartine Jeppesen.

- **Sito su GitHub Pages**: https://federicofnn.github.io/jeppviewer-cloud/
- Sito anche su Cloudflare (stesse pagine, API sulla stessa origine): https://jeppviewer-cloud-xqeo6v.freebuff.site
- Backend: Cloudflare Worker (`site/src/index.js`) + database D1
- Frontend: single page app statica (`site/public`)
- Tracker per MSFS: `tracker/jepp_tracker.py` (compilato in `tracker Fede.exe`)
- Schermate Android: `tracker/android/*.java` (sorgenti delle classi aggiunte all'APK)

## Funzioni

| Area | Cosa fa |
|---|---|
| Account | registrazione con codice di verifica a 6 cifre via email, login, sessione permanente (180 giorni) |
| Piano di volo | legge l'OFP SimBrief (partenza/arrivo, piste, rotta, aeromobile, registrazione) e collega le chart |
| Tracker live | posizione, quota, velocità, rotta, distanza in tempo reale dal simulatore, con foto dell'aereo |
| Chart | ricerca aeroporto per ICAO/nome/città, chart divise per SID/STAR/Avvicchiamanti/Taxi/Generale, PDF |
| Logbook | voli chiusi automaticamente (durata, NM, quota massima, traccia) |

## Struttura

```
site/
  src/index.js      Worker: API + serving degli asset
  public/           index.html, app.js, styles.css (SPA)
  schema.sql        schema D1 (il Worker lo applica anche da solo al primo avvio)
  wrangler.jsonc    config per lo sviluppo locale (wrangler dev)
  deploy.json       manifest di deploy
tracker/
  jepp_tracker.py   tracker MSFS -> server (SimConnect, internet)
  android/          classi Java aggiunte all'app: Cloud, CloudUi, CloudActivity
```

## API

```
POST /api/register        {email,password,name}   -> invia il codice
POST /api/verify          {email,code}            -> token di sessione
POST /api/login           {email,password}        -> token di sessione
POST /api/logout
GET  /api/me
POST /api/settings        {simbrief,callsign,aircraft,reg}
POST /api/tracker/token                           -> token del tracker (una volta sola)
POST /api/ingest          {lat,lon,alt,gs,hdg,vsi,onGround,callsign,dep,arr,reg}
GET  /api/live                                    -> volo aperto + traccia
GET  /api/flights                                 -> logbook
GET  /api/flights/:id
POST /api/plan            {simbrief}              -> piano SimBrief normalizzato
GET  /api/charts?icao=LIMC
GET  /api/chart?file=<fileId>&pdf=1               -> PDF (proxy, il token resta sul server)
GET  /api/airports?q=...
GET  /api/photo?reg=EI-DEF                        -> foto dell'aereo
```

L'API risponde JSON `{ok:true,...}` oppure `{ok:false,error:"..."}`.
Le rotte autenticate usano `Authorization: Bearer <token di sessione>`; il tracker usa
il proprio token (`Bearer trk_...`).

## Configurazione

Secret del Worker (Sites → Secrets, oppure `wrangler secret put`):

| Nome | A cosa serve |
|---|---|
| `HF_TOKEN` | token di lettura del dataset Hugging Face con chart e PDF |
| `RESEND_API_KEY` | invio dei codici di verifica via email (Resend). Se manca, il codice viene mostrato nella risposta e nell'app, utile solo per prove |
| `MAIL_FROM` | mittente, es. `JeppViewer <noreply@tuodominio.it>` |

Variabili: `HF_REPO` (dataset, default `Splitfnn/jepp-data`).

### Sviluppo locale

```bash
cd site
npx wrangler d1 execute DB --local --file=schema.sql
npx wrangler dev --ip 127.0.0.1 --port 8788 --var HF_TOKEN:<token>
```

### Deploy

```bash
cd site && npx wrangler deploy
```

### Pubblicare il sito su GitHub Pages

La cartella `site/public` è il sito completo: va copiata nel branch `gh-pages`.

```bash
rm -rf /tmp/ghp && mkdir -p /tmp/ghp && cd /tmp/ghp
git init -b gh-pages && cp -r <progetto>/site/public/. . && touch .nojekyll
git add -A && git commit -m "Sito JeppViewer"
git remote add origin https://github.com/Federicofnn/jeppviewer-cloud.git
git push -f origin gh-pages
```

GitHub Pages serve il sito su `https://federicofnn.github.io/jeppviewer-cloud/`.
Su quel dominio `app.js` riconosce di non essere sul Worker e chiama le API con
l'URL assoluto (`https://jeppviewer-cloud-xqeo6v.freebuff.site/api/...`), che rispondono
con CORS aperto (`access-control-allow-origin: *`). L'autenticazione viaggia solo
nell'header `Authorization: Bearer`, quindi nessun cookie viene esposto.

## Tracker

```bash
pip install requests
python tracker/jepp_tracker.py            # avvio (chiede l'account la prima volta)
python tracker/jepp_tracker.py --setup    # riconfigura account/server
python tracker/jepp_tracker.py --simulate # prova senza MSFS
python tracker/jepp_tracker.py --diag     # diagnostica SimConnect
```

SimConnect viene chiamato direttamente (ctypes) dalla DLL inclusa: non serve
`pysimconnect` né nessun altro pacchetto del simulatore. Il tracker chiede un
campione reale al simulatore e scrive "MSFS collegato" solo quando i dati
arrivano davvero.

Configurazione salvata in `%APPDATA%\JeppViewer\tracker.json`.
Il file `tracker/simconnect/SimConnect.dll` (versione nuova, MSFS 2020/2024) viene incluso
nell'eseguibile: non serve installare SDK, FSUIPC o altro.

Build dell'eseguibile (dalla radice del progetto):

```bash
python -m PyInstaller --noconfirm --onefile --console --name "tracker Fede" \
  --collect-all SimConnect \
  --add-data "tracker/simconnect/SimConnect.dll;SimConnectDll" \
  --paths tracker tracker/jepp_tracker.py
```

Diagnostica: `tracker Fede.exe --diag` mostra se il simulatore è avviato, quali
`SimConnect.dll` trova e perché la connessione non riesce.

## App Android

Le classi in `tracker/android/` vanno compilate (`javac -encoding UTF-8 --release 8`,
`d8`) e aggiunte all'APK come dex secondario; `CloudActivity` è registrata nel manifest
e le due schermate (**Chart** e **Piano & Tracker**) sono collegate da `CloudUi.attach`.

## Note legali

I dati Jeppesen/Navigraph sono concessi per uso simulativo personale: il dataset su
Hugging Face deve restare privato e personale.
