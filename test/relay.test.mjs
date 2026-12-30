// The relay: serves only its three files, only to its own site, and reuses copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../relay/worker.js';
test('relay', async () => {
  let calls = 0, fail = false; const real = globalThis.fetch;
  globalThis.fetch = async u => { calls++; return fail ? new Response('', { status: 500 }) : new Response('body of ' + u); };
  const ask = (p, origin, method = 'GET') => worker.fetch(new Request('https://r.example.workers.dev' + p, { method, headers: origin ? { Origin: origin } : {} }));
  try {
    const good = 'https://scerva.github.io';
    fail = true; assert.equal((await ask('/tripupdate', good)).status, 502); fail = false;
    assert.equal((await ask('/tripupdate', good)).status, 200, 'a failure is not remembered');
    calls = 0; const [a, b] = await Promise.all([ask('/vehicleposition', good), ask('/vehicleposition', good)]);
    assert.match(await a.text(), /vehicleposition$/); assert.equal(b.status, 200); assert.equal(calls, 1);
    assert.equal(a.headers.get('access-control-allow-origin'), good);
    assert.equal((await ask('/vehicleposition', 'https://scerva.github.io.evil.com')).status, 403);
    assert.equal((await ask('/vehicleposition', good, 'POST')).status, 405);
    for (const p of ['/x', '/__proto__', '/?url=http://a']) assert.notEqual((await ask(p, good)).headers.get('content-type'), 'application/octet-stream');
    assert.match(JSON.stringify(await (await ask('/')).json()), /OK/);
  } finally { globalThis.fetch = real; }
});
