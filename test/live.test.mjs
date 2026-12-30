// Starts the real server against stand-in feeds and checks what comes out. No internet needed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// tiny protocol buffer writer
const vint = n => { n = BigInt(n); const o = []; do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; o.push(b); } while (n); return Buffer.from(o); };
const key = (f, w) => vint(f * 8 + w);
const I = (f, n) => Buffer.concat([key(f, 0), vint(n)]);
const F = (f, x) => { const b = Buffer.alloc(4); b.writeFloatLE(x); return Buffer.concat([key(f, 5), b]); };
const B = (f, ...p) => { const b = Buffer.concat(p.map(x => Buffer.from(x))); return Buffer.concat([key(f, 2), vint(b.length), b]); };
const crcless = files => { // stored (uncompressed) zip
  const parts = [], dir = []; let at = 0;
  for (const [n, t] of Object.entries(files)) {
    const h = Buffer.alloc(30), d = Buffer.from(t), c = Buffer.alloc(46); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, Buffer.from(n), d); dir.push(c, Buffer.from(n)); at += 30 + n.length + d.length; }
  const cd = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50); e.writeUInt16LE(dir.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]); };
const T0 = Date.now();
const posAt = () => 40.660 + (Date.now() - T0) / 1000 * 0.0001; // about 11 m/s north
const agents = new Set(); let aisDown = false;
const mock = http.createServer((q, r) => {
  agents.add(q.headers['user-agent']); const u = new URL(q.url, 'http://x'), now = Date.now(), s = Math.floor(now / 1000), j = o => r.end(JSON.stringify(o));
  if (u.pathname === '/ais') { if (aisDown) { r.statusCode = 503; return r.end(); }
    const f = (mmsi, lat, lon, p) => ({ type: 'Feature', id: mmsi, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { mmsi, kind: 'vessel', position_at: new Date(now).toISOString(), seen: new Date(now).toISOString(), ...p } });
    return j({ type: 'FeatureCollection', attribution: { x: 'Credit line' }, features: [
      f(366952790, 40.65, -74.05, { name: 'JOHN J. MARCHI', type: 60, sog: 15, cog: 200 }), f(366952791, 40.66, -74.055, { name: 'SSG MICHAEL H. OLLIS', type: 60, sog: 15, cog: 200 }),
      f(367000001, posAt(), -74.0302, { name: 'H204', type: 60, sog: 21, cog: 0 }), f(367000002, 40.5, -74.0, { name: 'BIG BOX', type: 71, sog: 0 }),
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-74, 40.6] }, properties: { mmsi: 993000001, kind: 'aton', seen: new Date(now).toISOString() } }] }); }
  if (u.pathname === '/ferry/vehicleposition') return r.end(Buffer.concat([B(1, B(1, '2.0'), I(3, s)), B(2, B(1, 'e1'), B(4, B(1, B(1, 'T9'), B(5, 'R1')), B(8, B(1, '204'), B(2, 'Lunch Box')), B(2, F(1, posAt()), F(2, -74.03), F(3, 0), F(5, 10.8)), I(5, s)))]));
  if (u.pathname === '/ferry/tripupdate') return r.end(Buffer.concat([B(1, I(3, s)), B(2, B(1, 'e1'), B(3, B(1, B(1, 'T9')), B(2, I(1, 1), B(4, 'S1'), B(2, I(2, s - 600))), B(2, I(1, 2), B(4, 'S2'), B(2, I(2, s + 300)))))]));
  if (u.pathname === '/gtfs') return r.end(crcless({ 'routes.txt': '\uFEFFroute_id,route_short_name,route_long_name\r\nR1,SB,South Brooklyn\r\n', 'trips.txt': 'route_id,trip_id,trip_headsign\r\nR1,T9,"Wall St, Pier 11"\r\n', 'stops.txt': 'stop_id,stop_name\r\nS1,Bay Ridge\r\nS2,Red Hook\r\n' }));
  if (u.pathname === '/meteo') return j({ current: { time: s, temperature_2m: 38.6, apparent_temperature: 31, precipitation: .4, snowfall: 0, weather_code: 61, cloud_cover: 100, wind_speed_10m: 12, wind_direction_10m: 300, wind_gusts_10m: 25, visibility: 9000 } });
  if (u.pathname === '/nws') return j({ features: [{ properties: { event: 'Wind Advisory', headline: 'x' } }] });
  if (u.pathname === '/radar') return r.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  if (u.pathname === '/inat') return j({ results: u.searchParams.get('taxon_name') === 'Phocidae' ? [{ id: 5, location: '40.6,-74.02', time_observed_at: new Date(now - 864e5).toISOString(), obscured: true, taxon: { name: 'Phoca vitulina', preferred_common_name: '<b>Harbor Seal</b>' } }] : [] });
  r.statusCode = 404; r.end();
});
await new Promise(r => mock.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${mock.address().port}`, PORT = 18080 + process.pid % 500, LOG_DIR = mkdtempSync(path.join(tmpdir(), 'harbor-'));
const srv = spawn(process.execPath, [path.join(import.meta.dirname, '../server.mjs')], { stdio: 'inherit', env: { ...process.env, PORT, LOG_DIR, TWC_API_KEY: '', CONTACT: 't@example.org',
  AIS_URL: base + '/ais', FERRY_URL: base + '/ferry', GTFS_URL: base + '/gtfs', METEO_URL: base + '/meteo', NWS_URL: base + '/nws', RADAR_URL: base + '/radar', INAT_URL: base + '/inat' } });
after(() => { srv.kill(); mock.close(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function snap() { const c = new AbortController, r = await fetch(`http://127.0.0.1:${PORT}/api/stream`, { signal: c.signal }); let t = ''; for await (const x of r.body) { t += Buffer.from(x); if (t.includes('\n\n')) break; } c.abort(); return JSON.parse(t.slice(6)); }

test('live pipeline', { timeout: 60000 }, async () => {
  await sleep(3000); let s = await snap(); const by = n => s.boats.find(b => b.name === n);
  const f = by('Lunch Box'); assert.ok(f); assert.equal(f.route, 'South Brooklyn'); assert.equal(f.next, 'Red Hook'); assert.equal(f.dest, 'Wall St, Pier 11');
  assert.ok(Math.abs(f.sog - 21) < .1); assert.ok(Math.abs(f.lon + 74.03) < 1e-4);
  assert.equal(by('SSG MICHAEL H. OLLIS').op, 'sif'); assert.equal(by('BIG BOX').op, 'other');
  assert.ok(!s.boats.some(b => b.id === 's993000001'), 'buoys are left out');
  assert.ok(by('H204'), 'not merged on the first look');
  await sleep(17000); s = await snap();
  assert.ok(!by('H204'), 'same boat from two feeds is shown once'); assert.match(by('Lunch Box').src, /radio/);
  const w = await (await fetch(`http://127.0.0.1:${PORT}/api/world`)).json();
  assert.equal(w.weather.kind, 'rain'); assert.equal(w.alerts[0].event, 'Wind Advisory'); assert.equal(w.sightings[0].kind, 'seal'); assert.deepEqual(w.credit, ['Credit line']);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/api/radar.png`)).status, 200);
  assert.notEqual((await fetch(`http://127.0.0.1:${PORT}/..%2f.env`)).status, 200);
  assert.ok([...agents].every(a => a.includes('t@example.org')));
  const log = readFileSync(path.join(LOG_DIR, readdirSync(LOG_DIR)[0]), 'utf8'); assert.match(log, /Lunch Box/); assert.doesNotMatch(log, /BIG BOX/);
  aisDown = true; await sleep(7000); s = await snap(); const st = s.status.find(x => /radio/.test(x.name)); assert.equal(st.ok, false); assert.equal(st.error, 'HTTP 503');
  if (process.env.HOLD) { aisDown = false; console.log('PORT', PORT); await sleep(25000); }
});
