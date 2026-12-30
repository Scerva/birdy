// Readers for each public feed, plus the code that merges boats. Runs in the browser and in Node.
// Every reader returns plain objects and throws on failure.

export const AREA = { s: 40.40, w: -74.28, n: 40.92, e: -73.70 };
export const URLS = {
  ais: 'https://ais.openwaters.io/v1/vessels',
  stream: 'wss://ais.openwaters.io/v1/stream',
  ferry: 'https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx',
  gtfs: 'http://nycferry.connexionz.net/rtt/public/resource/gtfs.zip',
  meteo: 'https://api.open-meteo.com/v1/forecast',
  twc: 'https://api.weather.com/v3/wx/observations/current',
  nws: 'https://api.weather.gov/alerts/active',
  radar: 'https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q.cgi',
  inat: 'https://api.inaturalist.org/v1/observations',
};
export const settings = { headers: undefined, twcKey: '' }; // the local server fills these in

export async function get(url, kind = 'json', ms = 12000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: settings.headers });
  if (!r.ok) {
    const e = new Error(`HTTP ${r.status}`);
    e.retryAfter = Number(r.headers.get('retry-after')) || 0;
    throw e;
  }
  return kind === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer());
}

// ---- Ships: Open Waters AIS -------------------------------------------------
const TYPES = [[30, 30, 'Fishing boat'], [31, 32, 'Tug'], [33, 33, 'Dredger'], [35, 35, 'Military vessel'],
  [36, 36, 'Sailboat'], [37, 37, 'Pleasure boat'], [40, 49, 'High-speed craft'], [50, 50, 'Pilot boat'],
  [51, 51, 'Search and rescue'], [52, 52, 'Tug'], [53, 53, 'Port tender'], [55, 55, 'Law enforcement'],
  [60, 69, 'Passenger boat'], [70, 79, 'Cargo ship'], [80, 89, 'Tanker']];
export const typeName = t => TYPES.find(([a, b]) => t >= a && t <= b)?.[2] || 'Vessel';

export async function ships() {
  const j = await get(`${URLS.ais}?bbox=${AREA.s},${AREA.w},${AREA.n},${AREA.e}&max_age=15m`);
  const list = [];
  for (const f of j.features || []) {
    const p = f.properties || {}, [lon, lat] = f.geometry?.coordinates || [];
    const at = Date.parse(p.position_at || p.seen);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(at)) continue;
    if (p.kind && !/vessel|ship/i.test(p.kind)) continue; // buoys, shore stations
    if (!/^[2-7]\d{8}$/.test(String(p.mmsi))) continue;
    list.push({ mmsi: p.mmsi, name: (p.name || '').trim(), type: p.type || 0, lat, lon, at,
      sog: p.sog ?? null, cog: p.cog ?? null, hdg: p.heading ?? null, len: p.length || 0,
      dest: (p.destination || '').trim() });
  }
  return { list, credit: Object.values(j.attribution || {}).filter(v => typeof v === 'string') };
}

// One message from the live stream -> the same shape as ships() gives. Null if it is not a vessel.
export function fromStream(e) {
  if (e.type !== 'event' || !/^[2-7]\d{8}$/.test(String(e.mmsi)) || /Aircraft/.test(e.msg_type)) return null;
  const m = e.message || {}, at = Date.parse(e.position_at || e.time), ok = (v, na) => v == null || v >= na ? null : v;
  const d = m.Dimension || {}, s = { mmsi: e.mmsi, name: (m.Name || m.ReportA?.Name || '').replace(/@.*/, '').trim(), type: m.Type || m.ReportB?.ShipType || 0,
    dest: (m.Destination || '').replace(/@.*/, '').trim(), len: (d.A || 0) + (d.B || 0) };
  if (/PositionReport|LongRange/.test(e.msg_type) && Math.abs(e.lat) <= 90 && Math.abs(e.lon) <= 180 && Number.isFinite(at))
    Object.assign(s, { lat: e.lat, lon: e.lon, at, sog: ok(m.Sog, 102.3), cog: ok(m.Cog, 360), hdg: ok(m.TrueHeading, 360) });
  return s;
}

// ---- NYC Ferry: GTFS Realtime (protocol buffers) ----------------------------
const utf8 = new TextDecoder();
function pb(buf) { // -> {fieldNumber: [values]}
  const o = {}, view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); let i = 0;
  const vint = () => {
    let r = 0n, s = 0n, b;
    do { if (i >= buf.length) throw new Error('truncated feed'); b = buf[i++]; r |= BigInt(b & 127) << s; s += 7n; } while (b & 128);
    return Number(r);
  };
  while (i < buf.length) {
    const k = vint(), f = Math.floor(k / 8), w = k & 7; let v;
    if (w === 0) v = vint();
    else if (w === 1) { v = view.getFloat64(i, true); i += 8; }
    else if (w === 5) { v = view.getFloat32(i, true); i += 4; }
    else if (w === 2) { const n = vint(); if (i + n > buf.length) throw new Error('truncated feed'); v = buf.subarray(i, i + n); i += n; }
    else throw new Error('not a GTFS Realtime feed');
    (o[f] ||= []).push(v);
  }
  return o;
}
const sub = (o, f) => o?.[f] ? pb(o[f][0]) : null;
const str = (o, f) => o?.[f] ? utf8.decode(o[f][0]) : '';
const num = (o, f) => o?.[f]?.[0] ?? null;

export async function ferryVehicles() {
  const m = pb(await get(`${URLS.ferry}/vehicleposition`, 'bin'));
  const head = num(sub(m, 1), 3);
  return (m[2] || []).map(e => {
    const v = sub(pb(e), 4); if (!v) return null;
    const p = sub(v, 2), t = sub(v, 1), d = sub(v, 8);
    if (!num(p, 1) || !num(p, 2)) return null;
    const mps = num(p, 5), at = num(v, 5) || head;
    return { id: str(d, 1) || str(d, 2) || str(pb(e), 1), name: str(d, 2), trip: str(t, 1), route: str(t, 5),
      lat: num(p, 1), lon: num(p, 2), cog: num(p, 3), sog: mps == null ? null : mps * 1.94384,
      docked: num(v, 4) === 1, at: at ? at * 1000 : Date.now() };
  }).filter(Boolean);
}
export async function ferryTrips() { // trip id -> [{stop, at}]
  const m = pb(await get(`${URLS.ferry}/tripupdate`, 'bin')), out = {};
  for (const e of m[2] || []) {
    const u = sub(pb(e), 3); if (!u) continue;
    out[str(sub(u, 1), 1)] = (u[2] || []).map(b => {
      const s = pb(b), t = num(sub(s, 2), 2) || num(sub(s, 3), 2);
      return t ? { stop: str(s, 4), at: t * 1000 } : null;
    }).filter(Boolean);
  }
  return out;
}

// ---- NYC Ferry timetable (a zip of CSV files) -------------------------------
async function unzip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), u16 = i => v.getUint16(i, true), u32 = i => v.getUint32(i, true);
  let e = b.length - 22;
  while (e >= 0 && u32(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('timetable is not a zip');
  const files = {}; let p = u32(e + 16);
  for (let n = u16(e + 10); n--;) {
    const method = u16(p + 10), size = u32(p + 20), nl = u16(p + 28), at = u32(p + 42), name = utf8.decode(b.subarray(p + 46, p + 46 + nl));
    const st = at + 30 + u16(at + 26) + u16(at + 28), raw = b.subarray(st, st + size);
    files[name] = async () => !method ? utf8.decode(raw) : new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    p += 46 + nl + u16(p + 30) + u16(p + 32);
  }
  return files;
}
export function csv(t) {
  const rows = []; let row = [], c = '', q = false;
  t = t.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(c); c = ''; }
    else if (ch === '\n') { row.push(c.replace(/\r$/, '')); rows.push(row); row = []; c = ''; }
    else c += ch;
  }
  if (c || row.length) { row.push(c); rows.push(row); }
  const h = rows.shift().map(x => x.trim());
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}
export async function timetable() {
  const z = await unzip(await get(URLS.gtfs, 'bin', 30000)), read = async n => z[n] ? csv(await z[n]()) : [];
  const route = {}, trip = {}, stop = {};
  for (const r of await read('routes.txt')) route[r.route_id] = r.route_long_name || r.route_short_name;
  for (const t of await read('trips.txt')) trip[t.trip_id] = { route: route[t.route_id], head: t.trip_headsign };
  for (const s of await read('stops.txt')) stop[s.stop_id] = s.stop_name;
  return { route, trip, stop };
}

// ---- Weather ----------------------------------------------------------------
const WMO = c => c === 0 ? ['clear', 'Clear'] : c === 1 ? ['clear', 'Mostly clear'] : c === 2 ? ['cloud', 'Partly cloudy']
  : c === 3 ? ['cloud', 'Overcast'] : c <= 48 ? ['fog', 'Fog'] : c <= 57 ? ['rain', 'Drizzle']
  : c <= 67 ? ['rain', c >= 66 ? 'Freezing rain' : 'Rain'] : c <= 77 ? ['snow', 'Snow'] : c <= 82 ? ['rain', 'Showers']
  : c <= 86 ? ['snow', 'Snow showers'] : ['storm', 'Thunderstorm'];

async function openMeteo() {
  const q = 'temperature_2m,apparent_temperature,precipitation,snowfall,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility';
  const { current: c } = await get(`${URLS.meteo}?latitude=40.70&longitude=-74.01&current=${q}&temperature_unit=fahrenheit&wind_speed_unit=mph&timeformat=unixtime`);
  const [kind, text] = WMO(c.weather_code);
  return { temp: c.temperature_2m, feels: c.apparent_temperature, kind, text, cloud: c.cloud_cover,
    wind: c.wind_speed_10m, from: c.wind_direction_10m, gust: c.wind_gusts_10m, mm: c.precipitation || 0,
    at: c.time * 1000, source: 'Open-Meteo' };
}
async function weatherChannel() {
  const c = await get(`${URLS.twc}?geocode=40.70,-74.01&units=e&language=en-US&format=json&apiKey=${encodeURIComponent(settings.twcKey)}`);
  const text = c.wxPhraseLong || '', t = text.toLowerCase();
  const kind = /thunder|storm/.test(t) ? 'storm' : /snow|flurr|sleet/.test(t) ? 'snow' : /rain|shower|drizzle/.test(t) ? 'rain'
    : /fog|haze|mist/.test(t) ? 'fog' : /cloud|overcast/.test(t) ? 'cloud' : 'clear';
  const cloud = kind === 'clear' ? 10 : /partly/.test(t) ? 45 : 90;
  return { temp: c.temperature, feels: c.temperatureFeelsLike, kind, text, cloud, wind: c.windSpeed, from: c.windDirection,
    gust: c.windGust, mm: (c.precip1Hour || 0) * 25.4, at: c.validTimeUtc * 1000, source: 'The Weather Channel' };
}
export async function weather() {
  if (settings.twcKey) try { return await weatherChannel(); } catch (e) {
    return { ...await openMeteo(), note: `Weather Channel failed (${e.message})` };
  }
  return openMeteo();
}
export async function alerts() {
  const j = await get(`${URLS.nws}?point=40.70,-74.01`);
  return (j.features || []).map(f => ({ event: f.properties.event, headline: f.properties.headline }));
}
export const radarUrl = () => `${URLS.radar}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=nexrad-n0q-900913&STYLES=&SRS=EPSG:4326&BBOX=${AREA.w},${AREA.s},${AREA.e},${AREA.n}&WIDTH=512&HEIGHT=512&FORMAT=image/png&TRANSPARENT=true`;

// ---- Wildlife: iNaturalist --------------------------------------------------
const TAXA = [['Cetacea', 'whale'], ['Phocidae', 'seal'], ['Cheloniidae', 'turtle']];
export async function sightings() {
  const d1 = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10), out = [];
  for (const [taxon, kind] of TAXA) {
    const j = await get(`${URLS.inat}?taxon_name=${taxon}&swlat=${AREA.s}&swlng=${AREA.w}&nelat=${AREA.n}&nelng=${AREA.e}&d1=${d1}&order_by=observed_on&per_page=60`);
    for (const o of j.results || []) {
      const [lat, lon] = (o.location || '').split(',').map(Number);
      if (!lat || !lon) continue;
      out.push({ id: o.id, kind, lat, lon, name: o.taxon?.preferred_common_name || o.taxon?.name || taxon,
        when: o.time_observed_at || o.observed_on, blurred: !!o.obscured, url: `https://www.inaturalist.org/observations/${o.id}` });
    }
  }
  return out;
}

// ---- Fleet: one list of boats, no doubles, each with an operator --------------
const R = 111000, COS = Math.cos(40.7 * Math.PI / 180);
export const metres = (a, b) => Math.hypot((a.lat - b.lat) * R, (a.lon - b.lon) * R * COS);
const clean = s => s.toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

export class Fleet {
  constructor(config, landings) {
    this.landings = landings;           // [{n, op:[...], lat, lon}]
    this.names = {}; this.mmsi = config.mmsi || {};
    for (const [op, l] of Object.entries(config.names || {})) for (const n of l) this.names[clean(n)] = op;
    this.ais = new Map(); this.facts = new Map(); this.gps = new Map();
    this.calls = new Map();             // mmsi -> Set of landing names
    this.votes = new Map();             // "gps|mmsi" -> how often they moved together
    this.pair = new Map();              // gps id -> mmsi
  }
  addShips(list) {
    for (const s of list) {
      const old = this.ais.get(s.mmsi) || this.facts.get(s.mmsi);
      if (s.at == null) { // a name-and-type message, no position
        const keep = { ...old, mmsi: s.mmsi, name: s.name || old?.name || '', type: s.type || old?.type || 0, dest: s.dest || old?.dest || '', len: s.len || old?.len || 0 };
        (this.ais.has(s.mmsi) ? this.ais : this.facts).set(s.mmsi, keep); continue;
      }
      if (old?.at && s.at < old.at) continue;
      this.ais.set(s.mmsi, { ...s, len: s.len || old?.len || 0, name: s.name || old?.name || '', type: s.type || old?.type || 0, dest: s.dest || old?.dest || '' });
      if ((s.sog ?? 9) < 1.5) {
        const l = this.landings.find(l => metres(l, s) < 130);
        if (l) { if (!this.calls.has(s.mmsi)) this.calls.set(s.mmsi, new Set()); this.calls.get(s.mmsi).add(l.n); }
      }
    }
  }
  addFerries(list) { for (const f of list) if (!(this.gps.get(f.id)?.at > f.at)) this.gps.set(f.id, f); }

  // NYC Ferry boats arrive twice: own GPS and ship radio. Pair those that keep moving together.
  match() {
    for (const g of this.gps.values()) {
      const m = this.pair.get(g.id), a = m && this.ais.get(m);
      if (a && Math.abs(a.at - g.at) < 20000 && metres(a, g) > 900) { this.pair.delete(g.id); this.votes.delete(g.id + '|' + m); }
      if (this.pair.has(g.id) || !(g.sog > 4)) continue;
      const taken = new Set(this.pair.values()); let best = null, second = 1e9;
      for (const s of this.ais.values()) {
        if (taken.has(s.mmsi) || !(s.sog > 4) || Math.abs(s.at - g.at) > 20000 || (s.type && (s.type < 40 || s.type > 69))) continue;
        const d = metres(s, g);
        if (!best || d < best.d) { second = best?.d ?? second; best = { s, d }; } else second = Math.min(second, d);
      }
      if (best && best.d < 300 && second > best.d * 2) {
        const k = g.id + '|' + best.s.mmsi, stamp = best.s.at + '/' + g.at, v = this.votes.get(k) || { n: 0 };
        if (v.stamp !== stamp) { v.n++; v.stamp = stamp; this.votes.set(k, v); }
        if (v.n >= 3) this.pair.set(g.id, best.s.mmsi);
      }
    }
  }
  operator(s) {
    const set = this.mmsi[s.mmsi] || this.names[clean(s.name)];
    if (set) return { op: set };
    const passenger = s.type >= 60 && s.type <= 69 || s.type >= 40 && s.type <= 49;
    const calls = this.calls.get(s.mmsi);
    if (passenger && calls?.size >= 2) { // which operators use every landing this boat has called at?
      const ops = [...calls].map(n => this.landings.find(l => l.n === n).op).reduce((a, b) => a.filter(x => b.includes(x)));
      if (ops.length === 1) return { op: ops[0], guess: true };
    }
    return { op: passenger ? 'passenger' : 'other' };
  }
  list(now, info = {}) {
    this.match();
    for (const m of [this.ais, this.gps]) for (const [k, v] of m) if (now - v.at > 15 * 60e3) m.delete(k);
    for (const [g, m] of this.pair) if (!this.gps.has(g) || !this.ais.has(m)) this.pair.delete(g);
    const used = new Set(), out = [];
    for (const g of this.gps.values()) {
      const m = this.pair.get(g.id), a = m && this.ais.get(m); if (a) used.add(m);
      const p = a && a.at > g.at ? a : g, t = info.tt?.trip[g.trip];
      const next = (info.trips?.[g.trip] || []).find(x => x.at > now - 30000);
      out.push({ id: 'f' + g.id, name: g.name || a?.name || 'NYC Ferry ' + g.id, op: 'nycf', kind: 'NYC Ferry',
        route: t?.route || info.tt?.route[g.route] || '', dest: t?.head || '', next: next ? info.tt?.stop[next.stop] || '' : '', eta: next?.at || null,
        lat: p.lat, lon: p.lon, sog: p.sog, cog: p.cog, hdg: a?.hdg ?? null, at: p.at, len: a?.len || 26,
        src: a ? 'NYC Ferry GPS and ship radio' : 'NYC Ferry GPS' });
    }
    for (const s of this.ais.values()) {
      if (used.has(s.mmsi)) continue;
      const { op, guess } = this.operator(s);
      out.push({ id: 's' + s.mmsi, name: s.name || 'MMSI ' + s.mmsi, op, guess, kind: typeName(s.type), dest: s.dest, lat: s.lat, lon: s.lon,
        sog: s.sog, cog: s.cog, hdg: s.hdg, at: s.at, len: s.len, src: 'Ship radio (AIS)' });
    }
    return out;
  }
}
export const isFerry = b => !['other', 'passenger'].includes(b.op);
export const landingsOf = map => Object.entries(map.stops).filter(([k]) => k[0] !== '_')
  .map(([, s]) => ({ n: s.n, op: [...s.op], lat: map.lat0 - s.y / map.ky, lon: map.lon0 + s.x / map.kx }));
