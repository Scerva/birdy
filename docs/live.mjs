// Runs the live map with no server of its own: the browser reads each feed directly.
import * as core from './core.mjs';

export async function run(map, config, show) {
  Object.assign(core.URLS, config.urls);
  const relay = (config.relay || '').replace(/\/+$/, '');
  if (relay) { core.URLS.ferry = relay; core.URLS.gtfs = relay + '/timetable'; }
  const names = await fetch('fleet.json').then(r => r.json()).catch(() => ({}));
  const fleet = new core.Fleet(names, core.landingsOf(map)), info = { tt: null, trips: {} };
  const world = { weather: null, alerts: [], sightings: [], radarAt: null, credit: [] }, status = [];
  const boats = () => show.boats(fleet.list(Date.now(), info), status), sky = () => show.world(world, core.radarUrl() + '&t=' + world.radarAt);
  const line = name => { const s = { name, ok: null, at: null }; status.push(s); return s; };
  const bad = (s, e) => { s.ok = false; s.error = e.name === 'TimeoutError' ? 'timed out' : e.message === 'Failed to fetch' ? 'not reachable' : e.message; };

  // Ships come as a stream. Close it while the tab is hidden, and reconnect with growing pauses.
  const radio = line('Ship radio (Open Waters AIS)'); let ws = null, tries = 0, heard = 0, timer = 0;
  const { s, w, n, e } = core.AREA;
  function connect() {
    clearTimeout(timer); if (document.hidden || ws) return;
    const me = ws = new WebSocket(core.URLS.stream); heard = Date.now(); let why = '';
    me.onopen = () => me.send(JSON.stringify({ type: 'subscribe', bbox: [[s, w, n, e]], snapshot: true }));
    me.onmessage = async m => {
      const j = JSON.parse(typeof m.data === 'string' ? m.data : await m.data.text()); heard = Date.now();
      if (j.type === 'error') { why = j.error; return bad(radio, new Error(why)); }
      const ship = core.fromStream(j); if (!ship) return;
      radio.ok = true; radio.at = heard; delete radio.error; tries = 0; fleet.addShips([ship]);
      if (j.attribution && !world.credit.includes(j.attribution) && world.credit.length < 6) { world.credit.push(j.attribution); sky(); }
    };
    me.onclose = () => { if (ws !== me) return; ws = null; if (document.hidden) return; bad(radio, new Error(why || 'disconnected')); timer = setTimeout(connect, Math.min(120, 5 * 2 ** tries++) * 1000); };
  }
  setInterval(() => { if (ws && Date.now() - heard > 60000) ws.close(); }, 10000);

  // Everything else is asked for on a timer, only while someone is looking.
  const jobs = [];
  function job(name, every, work) {
    const st = line(name); let due = 0, busy = false, fails = 0;
    jobs.push(async () => {
      if (busy || Date.now() < due) return; busy = true;
      try { await work(); st.ok = true; st.at = Date.now(); delete st.error; fails = 0; due = Date.now() + every * 1000; }
      catch (err) { bad(st, err); due = Date.now() + Math.max(err.retryAfter || 0, Math.min(300, Math.max(every, 5 * 2 ** ++fails))) * 1000; }
      busy = false;
    });
  }
  if (relay) {
    job('NYC Ferry GPS', 5, async () => fleet.addFerries(await core.ferryVehicles()));
    job('NYC Ferry arrivals', 30, async () => { info.trips = await core.ferryTrips(); });
    job('NYC Ferry timetable', 43200, async () => { info.tt = await core.timetable(); });
  } else bad(line('NYC Ferry GPS'), new Error('relay not set up'));
  job('Weather', 300, async () => { world.weather = await core.weather(); sky(); });
  job('Weather alerts (NWS)', 300, async () => { world.alerts = await core.alerts(); sky(); });
  job('Rain radar (NEXRAD)', 300, () => new Promise((ok, no) => { const i = new Image, t = Date.now(); i.onload = () => { world.radarAt = t; sky(); ok(); }; i.onerror = () => no(new Error('no image')); i.src = core.radarUrl() + '&t=' + t; }));
  job('Wildlife (iNaturalist)', 1800, async () => { world.sightings = await core.sightings(); sky(); });

  const beat = () => { if (document.hidden) return; jobs.forEach(j => j()); boats(); };
  setInterval(beat, 1000);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(timer); const old = ws; ws = null; old?.close(); } else { tries = 0; connect(); beat(); } });
  connect(); beat();
}
