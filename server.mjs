import http from 'node:http';
import { readFile, mkdir, appendFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
const here = import.meta.dirname;
if (existsSync(path.join(here, '.env'))) process.loadEnvFile(path.join(here, '.env'));
const feeds = await import('./docs/core.mjs');
const { Fleet, isFerry } = feeds;
for (const k in feeds.URLS) feeds.URLS[k] = process.env[k.toUpperCase() + '_URL'] || feeds.URLS[k];
feeds.settings.headers = { 'User-Agent': `nyc-harbor-live/0.2 (${process.env.CONTACT || 'personal use'})` };
feeds.settings.twcKey = process.env.TWC_API_KEY || '';

const PORT = Number(process.env.PORT) || 8080, HOST = process.env.HOST || '127.0.0.1';
const LOG = process.env.LOG_DIR || path.join(here, 'data');
const box = { window: {} };
vm.runInNewContext(readFileSync(path.join(here, 'docs/harbor-map.js'), 'utf8'), box);
const map = box.window.HARBOR;
const landings = feeds.landingsOf(map);
const fleet = new Fleet(JSON.parse(readFileSync(path.join(here, 'docs/fleet.json'))), landings);

const info = { tt: null, trips: {} }, world = { weather: null, alerts: [], sightings: [], radarAt: null };
const status = {}; let radarPng = null, boats = [], credit = [];

const JOBS = { // name, seconds between calls, work
  'Ship radio (Open Waters AIS)': [5, async () => { const r = await feeds.ships(); fleet.addShips(r.list); credit = r.credit; return r.list.length; }],
  'NYC Ferry GPS': [5, async () => { const l = await feeds.ferryVehicles(); fleet.addFerries(l); return l.length; }],
  'NYC Ferry arrivals': [20, async () => { info.trips = await feeds.ferryTrips(); return Object.keys(info.trips).length; }],
  'NYC Ferry timetable': [43200, async () => { info.tt = await feeds.timetable(); return Object.keys(info.tt.trip).length; }],
  'Weather': [300, async () => { world.weather = await feeds.weather(); return `${Math.round(world.weather.temp)}F, ${world.weather.text} (${world.weather.source})`; }],
  'Weather alerts (NWS)': [300, async () => { world.alerts = await feeds.alerts(); return world.alerts.length; }],
  'Rain radar (NEXRAD)': [300, async () => { const b = Buffer.from(await feeds.get(feeds.radarUrl(), 'bin')); if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('no image'); radarPng = b; world.radarAt = Date.now(); return `${b.length} bytes`; }],
  'Wildlife (iNaturalist)': [1800, async () => { world.sightings = await feeds.sightings(); return world.sightings.length; }],
};
async function run(name) {
  const st = status[name] ||= { ok: null, fails: 0 };
  try { st.result = await JOBS[name][1](); st.ok = true; st.at = Date.now(); st.fails = 0; delete st.error; return 0; }
  catch (e) { st.ok = false; st.error = e.cause?.code || e.message; st.fails++; return Math.max(e.retryAfter || 0, Math.min(300, 5 * 2 ** st.fails)); }
}
if (process.argv.includes('--check')) {
  for (const n of Object.keys(JOBS)) {
    await run(n); const s = status[n];
    console.log(`${s.ok ? 'OK  ' : 'FAIL'}  ${n}: ${s.ok ? s.result : s.error}`);
  }
  const l = fleet.list(Date.now(), info), n = {}; for (const b of l) n[b.op] = (n[b.op] || 0) + 1;
  console.log('\nBoats right now:', n); process.exit(0);
}
for (const n of Object.keys(JOBS)) (async function loop() {
  const wait = await run(n);
  if (wait && status[n].fails === 1) console.log(`${n}: ${status[n].error}, retrying`);
  setTimeout(loop, Math.max(JOBS[n][0], wait) * 1000);
})();

// ---- Log every ferry position, at most one row per boat every 30 s ----------
await mkdir(LOG, { recursive: true });
const logged = new Map();
const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
async function log(now) {
  const f = path.join(LOG, `ferries-${new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })}.csv`);
  let rows = existsSync(f) ? '' : 'reported_utc,id,name,operator,guess,route,lat,lon,knots,source\n';
  let any = false;
  for (const b of boats) {
    if (!isFerry(b) && b.op !== 'passenger' || b.at - (logged.get(b.id) || 0) < 30000) continue;
    logged.set(b.id, b.at); any = true;
    rows += [new Date(b.at).toISOString(), b.id, q(b.name), b.op, b.guess ? 1 : 0, q(b.route), b.lat.toFixed(5), b.lon.toFixed(5), b.sog?.toFixed(1) ?? '', q(b.src)].join(',') + '\n';
  }
  if (any) await appendFile(f, rows);
}

// ---- Web server -------------------------------------------------------------
const clients = new Set();
const publicStatus = () => Object.entries(status).map(([name, s]) => ({ name, ok: s.ok, at: s.at || null, error: s.error }));
const frame = () => JSON.stringify({ now: Date.now(), boats, status: publicStatus() });
setInterval(() => {
  boats = fleet.list(Date.now(), info);
  const m = `data: ${frame()}\n\n`;
  for (const c of clients) c.write(m);
  log(Date.now()).catch(e => console.error('log:', e.message));
}, 5000);

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png' };
http.createServer(async (req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  const send = (code, type, body) => res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(body);
  if (p === '/api/world') return send(200, 'application/json', JSON.stringify({ live: true, ...world, credit }));
  if (p === '/api/radar.png') return radarPng ? send(200, 'image/png', radarPng) : send(404, 'text/plain', 'no radar yet');
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    boats = fleet.list(Date.now(), info); res.write(`data: ${frame()}\n\n`);
    clients.add(res); return req.on('close', () => clients.delete(res));
  }
  const root = path.join(here, 'docs'), f = path.join(root, p === '/' ? 'index.html' : path.normalize(p));
  if (!f.startsWith(root + path.sep)) return send(403, 'text/plain', 'no');
  try { send(200, MIME[path.extname(f)] || 'application/octet-stream', await readFile(f)); } catch { send(404, 'text/plain', 'not found'); }
}).listen(PORT, HOST, () => {
  console.log(`NYC Harbor Live: http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') for (const n of Object.values(networkInterfaces()).flat()) if (n.family === 'IPv4' && !n.internal) console.log(`On your phone, same Wi-Fi: http://${n.address}:${PORT}`);
});
