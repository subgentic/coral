// Median table of the Analytics runs (run.sh): node summary.mjs <workdir> <baseLabel> <newLabel>
// Targets (goal #376): full load at least 2x faster than the base, height moves under 32 px after first paint, idle at most ~1 request per few seconds (10 per 30 s here).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const [work, baseL, newL] = process.argv.slice(2);
const med = xs => { const v = xs.filter(x => x !== null && x !== undefined).sort((a, b) => a - b); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const runs = fs.readdirSync(work).filter(f => /^res-.*\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(work, f), 'utf8')));
const widths = [...new Set(runs.map(r => r.width))].sort((a, b) => b - a);
const fmt = (x, unit = '') => (x === null ? 'never' : `${Math.round(x * 10) / 10}${unit}`);
const lines = ['| Width | Build | Runs | First paint | Full load (Analytics) | Full load (whole page) | Height move after first paint | CLS | Idle API req / 30 s | Requests, first 60 s |', '|---|---|---|---|---|---|---|---|---|---|'];
const verdict = [];
for (const w of widths) {
  const stat = {};
  for (const L of [baseL, newL]) {
    const rs = runs.filter(r => r.width === w && r.label === L);
    const nulls = rs.filter(r => r.fullLoadMs === null).length, pnulls = rs.filter(r => r.fullLoadPageMs === null || r.fullLoadPageMs === undefined).length;
    stat[L] = { n: rs.length, fp: med(rs.map(r => r.firstPaintMs)), fl: nulls * 2 > rs.length ? null : med(rs.map(r => r.fullLoadMs ?? 60000)), pfl: pnulls * 2 > rs.length ? null : med(rs.map(r => r.fullLoadPageMs ?? 60000)), pnulls, hm: med(rs.map(r => r.heightMovePx)), cls: med(rs.map(r => r.cls)), idle: med(rs.map(r => r.idlePer30s)), f60: med(rs.map(r => r.first60Reqs)), nulls };
    const s = stat[L];
    lines.push(`| ${w} | ${L} | ${s.n} | ${fmt(s.fp, ' ms')} | ${s.fl === null ? 'not quiet in 60 s' : fmt(s.fl, ' ms')}${s.nulls && s.fl !== null ? ` (${s.nulls} not quiet, counted 60 s)` : ''} | ${s.pfl === null ? 'not quiet in 60 s' : fmt(s.pfl, ' ms')}${s.pnulls && s.pfl !== null ? ` (${s.pnulls} not quiet, counted 60 s)` : ''} | ${fmt(s.hm, ' px')} | ${fmt(s.cls)} | ${fmt(s.idle)} | ${fmt(s.f60)} |`);
  }
  const b = stat[baseL], n = stat[newL];
  const ratio = (x, y) => (x === null ? (y === null ? null : Infinity) : (y ? x / y : null));
  const said = r => (r === null ? 'not measurable' : r === Infinity ? 'base never quiet in 60 s' : r.toFixed(1) + 'x faster');
  const met = r => (r !== null && r >= 2 ? 'MET' : 'MISSED');
  const sa = ratio(b.fl, n.fl), sp = ratio(b.pfl, n.pfl);
  verdict.push(`${w}: full load (Analytics) ${said(sa)} (target 2x: ${met(sa)}); full load (whole page) ${said(sp)} (target 2x: ${met(sp)}); height move ${fmt(n.hm, ' px')} (target < 32 px: ${n.hm !== null && n.hm < 32 ? 'MET' : 'MISSED'}); idle ${fmt(n.idle)} per 30 s (target <= 10: ${n.idle !== null && n.idle <= 10 ? 'MET' : 'MISSED'})`);
}
console.log(`Machine: ${process.env.MACHINE || "set MACHINE=<name>"} (${os.type()} ${os.arch()}, ${os.cpus().length} CPUs). First paint depends on the box (fixed 5 s after start and 4 s on Home before Analytics opens).`);
console.log('');
console.log(lines.join('\n'));
console.log('');
console.log(verdict.join('\n'));
// the busiest idle paths of the new build, per 30 s: topIdle in each res-*.json counts the whole 60 s idle window, so it is halved here (median over the runs)
for (const w of widths) {
  const rs = runs.filter(r => r.width === w && r.label === newL && Array.isArray(r.topIdle));
  const paths = [...new Set(rs.flatMap(r => r.topIdle.map(([p]) => p)))];
  const per30 = paths.map(p => [p, med(rs.map(r => ((r.topIdle.find(([q]) => q === p) || [p, 0])[1]) / 2))]).sort((a, b) => b[1] - a[1]).slice(0, 8);
  if (per30.length) console.log(`${w} ${newL} busiest idle paths per 30 s (topIdle in res-*.json is per 60 s): ${per30.map(([p, n]) => `${p} ${n}`).join(', ')}`);
}
