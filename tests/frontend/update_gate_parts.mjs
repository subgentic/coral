#!/usr/bin/env node
// Writes gate_parts.json, the fixed part of every gated suite (task #27573; read by run_cdp_suites.mjs --part K/N through fixedParts in suite_order.mjs).
//   node update_gate_parts.mjs [--parts N] <dir>/cdp-*-a1/results.json ...
//       freeze the split a gate run used: each suite keeps the part it ran in (N, default 12, is the run's number of parts)
//   node update_gate_parts.mjs --rebalance [--parts N] [--from-parts M] <run1>/cdp-*-a1/results.json [<run2>/cdp-*-a1/results.json ...]
//       a new split into N parts by measured time (task #27634): each suite's seconds are the median, over the given runs, of its first
//       attempt when that attempt passed (durationsFromResults); a suite with no passing first attempt in them falls back to
//       suite_durations.json, then to the median. M (default: the parts of the current gate_parts.json, else N) is the number of parts the
//       given runs had, so a 12-part run can be cut into 20.
// The folder of each file names its part: cdp-<index>-a<attempt> is part index + 1 (cdp-gate.yml's matrix index); indexes from the run's
// part count up (the sequences, strict, tmux and prod-tier jobs) are not default-mode parts and are left out. Freezing a green gate's split
// keeps the order that was green; --rebalance moves suites, so run the gate on it before it lands.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { durationsFile, durationsFromResults, loadDurations, loadGateParts, manifestOf, partsByDuration } from './suite_order.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const oi = args.indexOf('--out');
const out = oi >= 0 ? path.resolve(args[oi + 1]) : path.join(here, 'gate_parts.json'); // --out: another file (the tests)
const rebalance = args.includes('--rebalance');
const opt = name => { const i = args.indexOf(name); return i >= 0 ? Number(args[i + 1]) : undefined; };
const valued = new Set(['--parts', '--from-parts', '--out']);
const files = args.filter((a, i) => a !== '--rebalance' && !valued.has(a) && !valued.has(args[i - 1]));
const n = opt('--parts') ?? 12;
const current = loadGateParts(path.join(here, 'gate_parts.json'));
const m = opt('--from-parts') ?? (rebalance && current ? current.parts : n);
if (!files.length || ![n, m].every(v => Number.isInteger(v) && v >= 1) || (!rebalance && m !== n)) {
  console.error('usage: node update_gate_parts.mjs [--parts N] <cdp-K-aA/results.json> ...\n       node update_gate_parts.mjs --rebalance [--parts N] [--from-parts M] <cdp-K-aA/results.json> ...');
  process.exit(2);
}
const byPart = Array.from({ length: m }, () => []);
const seen = new Map();
const measured = new Map(); // suite -> [seconds, one per run that passed it on its first attempt]
for (const f of files) {
  const mm = /cdp-(\d+)-a\d+$/.exec(path.basename(path.dirname(path.resolve(f))));
  if (!mm) { console.error(`${f}: not in a folder named cdp-<index>-a<attempt>, so its part is unknown`); process.exit(2); }
  const k = Number(mm[1]) + 1;
  if (k > m) continue;
  const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = r && r.test;
    if (typeof t !== 'string' || /^(strict|tmux|sequence): /.test(t)) continue;
    // Freezing needs one run: a suite in two parts is two runs mixed. A rebalance may read several runs, so a suite may appear once per run.
    if (!rebalance && seen.has(t) && seen.get(t) !== k) { console.error(`${t} ran in part ${seen.get(t)} and part ${k}: give one attempt per part`); process.exit(2); }
    if (!seen.has(t)) { seen.set(t, k); byPart[k - 1].push(t); }
  }
  for (const [t, s] of Object.entries(durationsFromResults(rows))) if (seen.has(t)) (measured.get(t) || measured.set(t, []).get(t)).push(s);
}
if (byPart.filter(p => p.length).length !== m) { console.error(`results for ${byPart.filter(p => p.length).length} of ${m} parts: give every part's results.json`); process.exit(2); }
const median = xs => { const s = xs.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
let split = byPart;
if (rebalance) {
  const durations = { ...loadDurations(durationsFile(here, 'linux')) };
  for (const [t, xs] of measured) durations[t] = median(xs);
  split = partsByDuration([...seen.keys()].sort(), durations, n);
  const load = split.map(p => p.reduce((a, t) => a + (typeof durations[t] === 'number' ? durations[t] : 0), 0));
  const avg = load.reduce((a, b) => a + b, 0) / n;
  console.log(`measured ${measured.size} of ${seen.size} suites in the given runs; part seconds ${load.map(x => x.toFixed(0)).join(' ')} (average ${avg.toFixed(0)}, longest ${(Math.max(...load) / avg).toFixed(2)}x)`);
}
fs.writeFileSync(out, JSON.stringify(manifestOf(split, n), null, 1) + '\n');
console.log(`wrote ${seen.size} suites in ${n} parts to ${out} (${rebalance ? `rebalanced by measured time from ${m}-part runs` : 'the split of the given run'}): ${split.map(p => p.length).join(' ')}`);
