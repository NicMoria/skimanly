/**
 * Replay: what did the app's own engine say about the tours where accidents happened, on that day, with that day's bulletin?
 * The tours within 100 m of every touring accident are rated, and the other tours within 10 km for comparison, with the
 * current engine and an older one (src/lib/risk.ts of another version).
 *
 *   npx esbuild replay-verdicts.mjs --bundle --platform=node --format=cjs --tsconfig=<repo>/tsconfig.json \
 *     --alias:old-risk=<older risk.ts> --outfile=<out.cjs> && node <out.cjs> <repo> [<dir with <date>.json bulletins>]
 *
 * With a folder: original bulletins (CAAML, winter 2023/24 on), each region with its own rating. Without: all winters since
 * 2004/05, with a bulletin rebuilt from accidents-enriched.csv (level, sub-level, problems and core zone at the accident)
 * and used for every tour within 10 km. All problems get the same core zone there, because the table has only one.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as old from 'old-risk';
import { compactBulletin } from '../../../src/lib/bulletin';
import * as now from '../../../src/lib/risk';

const [, , repo, dir] = process.argv;
const KX = 76.3e3;
const KY = 111.2e3;
const index = JSON.parse(fs.readFileSync(path.join(repo, 'src/data/tours-index.full.json'), 'utf8'));
const tracks = index.tours.map((t) => {
  const d = JSON.parse(fs.readFileSync(path.join(repo, `public/data/tours/${t.id}.json`), 'utf8'));
  return d.lat.map((v, i) => [d.lon[i] * KX, v * KY]);
});
const csv = (line) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1] ?? m[2]);
const [head, ...rows] = fs.readFileSync(path.join(repo, 'docs/research/avalanche-accidents/data/accidents-enriched.csv'), 'utf8').trim().split('\n');
const cols = csv(head);
const at = (row, c) => row[cols.indexOf(c)];
const files = dir ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
const SUB = { '-': 'minus', '=': 'neutral', '+': 'plus' };
/** One bulletin for all regions from the table's row, or null when level, problems or core zone are not known. */
function rebuilt(r) {
  const level = Number(at(r, 'bulletin_level'));
  const types = at(r, 'bulletin_problems').split(';').filter((p) => p && p !== 'none');
  const aspects = at(r, 'bulletin_core_aspects').split(';').filter(Boolean);
  const lo = at(r, 'bulletin_core_elev_min_m');
  if (types.some((t) => !/^[a-z_]+$/.test(t)) || aspects.some((a) => !/^[NESW]{1,2}$/.test(a))) throw new Error(`cannot read ${at(r, 'avalanche_id')}`);
  if (!level || at(r, 'bulletin_match') !== 'unique' || !types.length || !aspects.length || lo === '') return null;
  const sub = SUB[at(r, 'bulletin_sublevel')];
  const problems = types.map((type) => ({ type, aspects: aspects.length === 8 ? [] : aspects, period: 'all_day', lo: Number(lo) }));
  return {
    source: 'SLF', lang: 'en', fetchedAt: '', publicationTime: '', validFrom: '', validTo: '', regionNames: {},
    regionToBulletin: Object.fromEntries(index.regions.map((id) => [id, 'B'])),
    bulletins: { B: { key: 'B', danger: [{ level, period: 'all_day', ...(sub ? { sub } : {}) }], problems } },
  };
}
const cls = ['green', 'orange', 'red', 'unknown'];
const count = {};
const add = (k, v) => (count[k] = (count[k] ?? 0) + v);
let n = 0;
let far = 0;
const eased = [];
for (const line of rows) {
  const r = csv(line);
  const date = at(r, 'date');
  if (!at(r, 'activity').includes('tour') || !['0', '100'].includes(at(r, 'coord_accuracy_m'))) continue;
  const f = files.find((x) => x.startsWith(date));
  const table = dir ? null : rebuilt(r);
  if (!f && !table) continue;
  const x = Number(at(r, 'lon')) * KX;
  const y = Number(at(r, 'lat')) * KY;
  const dist = tracks.map((t) => Math.min(...t.map(([a, b]) => Math.hypot(a - x, b - y))));
  const near = index.tours.filter((_, i) => dist[i] <= 100);
  const other = index.tours.filter((_, i) => dist[i] > 500 && dist[i] <= 10_000);
  if (!near.length || other.length < 3) {
    far++;
    continue;
  }
  const b = table ?? compactBulletin(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), 'en');
  n++;
  for (const [group, tours] of [['accident', near], ['nearby', other]])
    for (const t of tours) {
      const a = old.rateTour(t, index.regions, b);
      const c = now.rateTour(t, index.regions, b);
      const lv = `level ${c.level}`;
      add(`${group} ${lv} ${c.cls}`, 1 / tours.length);
      add(`${group} ${lv}`, 1 / tours.length);
      add(`${group} before ${a.cls}`, 1 / tours.length);
      add(`${group} now ${c.cls}`, 1 / tours.length);
      if (a.cls !== c.cls && group === 'accident') eased.push(`${date} ${t.id} ${a.cls} → ${c.cls}: ${c.reasons[0].text}`);
    }
}
console.log(`${n} accidents within 100 m of a tour of the app; ${far} further away or without other tours nearby\n`);
console.log('| tours | ' + cls.join(' | ') + ' |\n|---|---|---|---|---|');
for (const g of ['accident before', 'accident now', 'nearby before', 'nearby now'])
  console.log(`| ${g} | ` + cls.map((c) => `${(((count[`${g} ${c}`] ?? 0) / n) * 100).toFixed(0)} %`).join(' | ') + ' |');
console.log('\n| tours now, by level | accidents or their share | ' + cls.join(' | ') + ' |\n|---|---|---|---|---|---|');
for (const l of [1, 2, 3, 4]) for (const g of ['accident', 'nearby']) {
  const all = count[`${g} level ${l}`] ?? 0;
  if (all) console.log(`| ${g}, level ${l} | ${all.toFixed(0)} | ` + cls.map((c) => `${(((count[`${g} level ${l} ${c}`] ?? 0) / all) * 100).toFixed(0)} %`).join(' | ') + ' |');
}
console.log(`\nAccident tours with another verdict now: ${eased.length}\n${eased.join('\n')}`);
