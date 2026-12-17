#!/usr/bin/env node
// Writes gate_parts.json, the fixed part of every gated suite (task #27573; read by run_cdp_suites.mjs --part K/N through fixedParts in suite_order.mjs).
//   node update_gate_parts.mjs <dir>/cdp-*-a1/results.json ...      freeze the split a gate run used: each suite keeps the part it ran in
//   node update_gate_parts.mjs --rebalance <results.json> ...       a new split by recorded time (suite_durations.json) of the suites in the files
// The folder of each file names its part: cdp-<index>-a<attempt> is part index + 1 (cdp-gate.yml's matrix index); indexes from --parts N up
// (the sequences, strict, tmux and prod-tier jobs) are not default-mode parts and are left out. Freezing a green gate's split keeps the order
// that was green; --rebalance is for when the gate prints UNBALANCED, and moves suites, so run the gate on it before it lands.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { durationsFile, loadDurations, manifestOf, partsByDuration } from './suite_order.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'gate_parts.json');
const args = process.argv.slice(2);
const rebalance = args.includes('--rebalance');
const pi = args.indexOf('--parts');
const n = pi >= 0 ? Number(args[pi + 1]) : 12;
const files = args.filter((a, i) => a !== '--rebalance' && a !== '--parts' && !(pi >= 0 && i === pi + 1));
if (!files.length || !Number.isInteger(n) || n < 1) { console.error('usage: node update_gate_parts.mjs [--rebalance] [--parts N] <cdp-K-aA/results.json> [...]'); process.exit(2); }
const byPart = Array.from({ length: n }, () => []);
const seen = new Map();
for (const f of files) {
  const m = /cdp-(\d+)-a\d+$/.exec(path.basename(path.dirname(path.resolve(f))));
  if (!m) { console.error(`${f}: not in a folder named cdp-<index>-a<attempt>, so its part is unknown`); process.exit(2); }
  const k = Number(m[1]) + 1;
  if (k > n) continue;
  const rows = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = r && r.test;
    if (typeof t !== 'string' || /^(strict|tmux|sequence): /.test(t)) continue;
    if (seen.has(t) && seen.get(t) !== k) { console.error(`${t} ran in part ${seen.get(t)} and part ${k}: give one attempt per part`); process.exit(2); }
    if (!seen.has(t)) { seen.set(t, k); byPart[k - 1].push(t); }
  }
}
if (byPart.filter(p => p.length).length !== n) { console.error(`results for ${byPart.filter(p => p.length).length} of ${n} parts: give every part's results.json`); process.exit(2); }
const split = rebalance ? partsByDuration([...seen.keys()].sort(), loadDurations(durationsFile(here, 'linux')), n) : byPart;
fs.writeFileSync(out, JSON.stringify(manifestOf(split, n), null, 1) + '\n');
console.log(`wrote ${seen.size} suites in ${n} parts to ${out} (${rebalance ? 'rebalanced by recorded time' : 'the split of the given run'}): ${split.map(p => p.length).join(' ')}`);
