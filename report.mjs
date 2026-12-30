// How complete is "every ferry"? Reads the logs and shows, per boat, how often its position went missing.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { csv } from './docs/core.mjs';
const dir = process.env.LOG_DIR || path.join(import.meta.dirname, 'data');
const files = existsSync(dir) ? readdirSync(dir).filter(f => /^ferries-.*\.csv$/.test(f)).sort() : [];
if (!files.length) { console.log('No logs yet. Run npm start for a while first.'); process.exit(); }
const file = process.argv[2] || files.at(-1), by = {};
for (const r of csv(readFileSync(path.join(dir, file), 'utf8'))) (by[r.id] ||= []).push(r);
const rows = Object.values(by).map(l => {
  l.sort((a, b) => a.reported_utc < b.reported_utc ? -1 : 1);
  const gaps = l.slice(1).map((r, i) => (Date.parse(r.reported_utc) - Date.parse(l[i].reported_utc)) / 1000 * (Number(l[i].knots) > 1 ? 1 : 0)).filter(Boolean).sort((a, b) => a - b);
  const last = l.at(-1);
  return { boat: last.name, operator: last.operator + (last.guess === '1' ? ' (guess)' : ''), fixes: l.length, 'typical gap s': Math.round(gaps[gaps.length >> 1] || 0),
    'longest gap min': +((gaps.at(-1) || 0) / 60).toFixed(1), 'gaps over 2 min': gaps.filter(g => g > 120).length };
}).sort((a, b) => a.operator.localeCompare(b.operator) || a.boat.localeCompare(b.boat));
console.log(`${file}: gaps are counted only while a boat was moving. 30 s is the best possible, since that is how often the log writes.`);
console.table(rows);
