// NYC Ferry relay. Paste this whole file into a Cloudflare Worker and press Deploy.
// It fetches three public NYC Ferry files and passes them on, so a web page is allowed to read them.
// It holds no keys, stores nothing, and will not fetch anything else.

const FILES = { // path: [where it lives, seconds to reuse one copy]
  '/vehicleposition': ['https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/vehicleposition', 4],
  '/tripupdate': ['https://nycferry.connexionz.net/rtt/public/utility/gtfsrealtime.aspx/tripupdate', 15],
  '/timetable': ['http://nycferry.connexionz.net/rtt/public/resource/gtfs.zip', 21600],
};
// Websites allowed to use the relay. Others are turned away so they can't spend your free quota.
const SITES = [/^https:\/\/scerva\.github\.io$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];

const kept = new Map(); // one copy per file, shared by everyone this machine serves

async function load(path) {
  const [url, secs] = FILES[path], old = kept.get(path);
  if (old && Date.now() - old.at < secs * 1000) return old.copy;
  const copy = (async () => {
    const r = await fetch(url, { headers: { 'User-Agent': 'nyc-harbor-live-relay/1.0' }, signal: AbortSignal.timeout(20000), cf: { cacheTtl: secs, cacheEverything: true } });
    if (!r.ok) throw new Error('NYC Ferry answered ' + r.status);
    return r.arrayBuffer();
  })();
  kept.set(path, { at: Date.now(), copy });
  try { return await copy; } catch (e) { if (kept.get(path)?.copy === copy) kept.delete(path); throw e; }
}

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin'), path = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    const ok = !origin || SITES.some(s => s.test(origin));
    const headers = { 'Access-Control-Allow-Origin': ok && origin ? origin : 'null', Vary: 'Origin' };
    if (!ok) return new Response('This relay only serves its own site.', { status: 403, headers });
    if (request.method !== 'GET') return new Response('GET only', { status: 405, headers });
    if (path === '/') { // open the relay's address in a browser to see this check
      const out = {};
      for (const p in FILES) out[p] = await load(p).then(b => `OK, ${b.byteLength} bytes`, e => 'FAILED: ' + e.message);
      return Response.json(out, { headers });
    }
    if (!Object.hasOwn(FILES, path)) return new Response('Not found', { status: 404, headers });
    try {
      return new Response(await load(path), { headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Cache-Control': `public, max-age=${FILES[path][1]}` } });
    } catch (e) { return new Response(e.message, { status: 502, headers }); }
  },
};
