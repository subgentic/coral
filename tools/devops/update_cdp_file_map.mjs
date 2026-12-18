#!/usr/bin/env node
// tools/devops/update_cdp_file_map.mjs <recording folder>... [--commit SHA]: folds a recording run into tests/frontend/cdp_file_map.json (task #27659), the map
// tools/devops/test-branch.sh reads to pick the browser suites a changed dashboard file or Go handler can break.
//
// Record: every browser suite with CDP_FILE_MAP_OUT set, about twice a gate's time (coverage on, files unbundled). One run is past epoch's 2 h command cap, so split
// the suite list into parts of about 350 (--only-file) and run each part where it fits (frontier took about 15 min a part on 8 shards, 2 parts at a time):
//   cd tests/frontend && CDP_FILE_MAP_OUT=<folder for this part> node run_cdp_suites.mjs --retries 0 --shards 8 --only-file <part list>
// then bring the parts' shard-*.jsonl folders back (about 250 MB in all) and fold them, on the commit the run used:
//   node tools/devops/update_cdp_file_map.mjs <part folder>... --commit <sha>
// A suite that fails under recording still counts (settings_html_pin and editions fail only there: unbundled files). The map is about 10 MB; refresh it about once a
// release, or when test-branch.sh says many lines changed since the recording. Between refreshes, test-branch.sh moves lines through git's diff.
//
// The map, by dashboard file (repository path):
//   "loaded": the suites that loaded it, whether or not they ran it. A change at the file's top level (an import, a constant, a statement) runs these.
//   "ran":    the suites that ran a function in the file (a stylesheet: matched one of its rules); "loaded" when the same.
//   "fns":    [first line, last line, name, suites] for each function some suite called, when fewer suites called it than "ran" lists. A changed line runs the suites of the
//             innermost function around it. A list starting with "-" is the file's "ran" suites less the ones after it.
//   "rules":  [first line, last line, "", suites] for each CSS rule some suite matched. A changed line runs the suites of the rule around it.
// Lines are the recorded commit's (recorded.commit); test-branch.sh moves a branch's lines to them through git's diff. Suites are places in "suites" as ranges ("0-4,9"); "*" is all.
// The recording serves the files unbundled and unminified (run_cdp_suites.mjs), so a coverage offset is an offset in the repository's file.
// "api": by API call (method and path, ids folded to ':'), the suites that made it; a changed Go handler runs the suites that call its route.
// A suite that failed in the recording run still counts: what it loaded before it failed is what it uses.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const MAP_PATH = path.join(ROOT, 'tests/frontend/cdp_file_map.json');

/** Reads the recording folders' shard-*.jsonl lines into { suite: { loaded: Set, ran: Set, api: Set } } (a suite recorded twice, a retry, is the union). */
export function readRecording(dirs) {
  const by = new Map();
  for (const d of dirs) for (const f of fs.readdirSync(d).filter(f => /^shard-.*\.jsonl$/.test(f))) {
    for (const line of fs.readFileSync(path.join(d, f), 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(line);
      const name = path.basename(r.suite);
      const s = by.get(name) || { loaded: new Set(), ran: new Set(), api: new Set(), fns: new Map(), rules: new Map() };
      for (const k of ['fns', 'rules']) for (const [p, list] of Object.entries(r[k] || {})) { if (!s[k].has(p)) s[k].set(p, new Set()); for (const x of list) s[k].get(p).add(x); }
      for (const k of ['loaded', 'ran', 'api']) for (const x of r[k] || []) s[k].add(x);
      by.set(name, s);
    }
  }
  return by;
}

/** foldApi folds the generated part of a recorded call ("DELETE /api/board/a11y-mxsrubr3") to ":", as the recorder does: a path segment with a digit in it is an id or a test's made-up name, not a route. */
export const foldApi = call => call.replace(/ (.*)$/, (_, p) => ' ' + p.split('/').map(seg => /\d|%/.test(seg) || /^[A-Za-z0-9_-]{24,}$/.test(seg) ? ':' : seg).join('/'));

/** Builds the map object from a recording. */
export function buildMap(by, { commit = '', date = new Date().toISOString().slice(0, 10), textOf = () => null } = {}) {
  const loaded = new Map(), ran = new Map(), api = new Map(), at = { fns: new Map(), rules: new Map() }; // at.fns: file -> Map("start-end:name" -> suites)
  const put = (m, k, s) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(s); };
  for (const [suite, r] of by) {
    for (const f of r.loaded) put(loaded, f, suite);
    for (const f of r.ran) { put(ran, f, suite); put(loaded, f, suite); }
    for (const a of r.api) put(api, foldApi(a), suite);
    for (const k of ['fns', 'rules']) for (const [p, keys] of r[k] || []) { if (!at[k].has(p)) at[k].set(p, new Map()); for (const x of keys) put(at[k].get(p), x, suite); }
  }
  // Suites are written by their place in "suites" (sorted names), as ranges: "0-4,9" is suites 0 to 4 and 9. A name list would make the map 15 MB; this is about 2 MB.
  // "*" is every recorded suite; a file's "ran" is "loaded" when the two are the same. node tools/devops/test_branch.mjs --who <file or call> prints the names.
  const all = [...by.keys()].sort();
  const idx = new Map(all.map((s, i) => [s, i]));
  const ranges = set => {
    if (set.size === all.length) return '*';
    const a = [...set].map(s => idx.get(s)).sort((x, y) => x - y), out = [];
    for (let i = 0; i < a.length;) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i ? `${a[i]}-${a[j]}` : `${a[i]}`); i = j + 1; }
    return out.join(',');
  };
  const files = {};
  for (const f of [...loaded.keys()].sort()) {
    const l = loaded.get(f), r = ran.get(f) || new Set();
    files[f] = { loaded: ranges(l), ran: r.size === l.size ? 'loaded' : ranges(r) };
    const text = textOf(f);
    if (text == null) continue; // not in the recorded commit: file level only
    const starts = [0]; for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    const lineOf = off => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; } return lo + 1; };
    for (const k of ['fns', 'rules']) {
      const m = at[k].get(f); if (!m) continue;
      const rows = [];
      for (const [key, set] of m) {
        if (k === 'fns' && set.size >= r.size) continue; // every suite that ran the file: the file's "ran" says it
        const mm = /^(\d+)-(\d+)(?::(.*))?$/.exec(key); if (!mm || +mm[2] > text.length) continue;
        rows.push([lineOf(+mm[1]), lineOf(Math.max(+mm[1], +mm[2] - 1)), mm[3] || '', set]);
      }
      rows.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
      // A nested function whose suites are its parent's adds nothing: the parent around it gives the same.
      const kept = rows.filter(e => { const p = rows.filter(q => q !== e && q[0] <= e[0] && e[1] <= q[1] && (q[0] !== e[0] || q[1] !== e[1])).sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]))[0]; return !p || p[3].size !== e[3].size || [...e[3]].some(x => !p[3].has(x)); });
      // A list is written as ranges, or as "-" and the ranges of the file's "ran" suites it leaves out, whichever is shorter.
      if (kept.length) files[f][k] = kept.map(([a, b, name, set]) => { const plain = ranges(set); const less = '-' + ranges(new Set([...r].filter(x => !set.has(x)))); return [a, b, name, [...set].every(x => r.has(x)) && less.length < plain.length ? less : plain]; });
    }
  }
  const apiOut = {};
  for (const a of [...api.keys()].sort()) apiOut[a] = ranges(api.get(a));
  return {
    about: 'Which browser suites use each dashboard file and API call, recorded from a full run with coverage on (tools/devops/update_cdp_file_map.mjs, task #27659). Read by tools/devops/test-branch.sh. A list is suite places in "suites" as ranges ("0-4,9"); "*" is every suite. Names: node tools/devops/test_branch.mjs --who <file or "GET /api/...">.',
    recorded: { commit, date, suites: by.size },
    suites: all, files, api: apiOut,
  };
}

/** Expands a list written in the map ("0-4,9", "*", or "loaded" with the file's loaded list) back into a Set of suite names. */
export function expand(map, v, loadedOf, ranOf) {
  if (v === 'loaded') return expand(map, loadedOf);
  if (typeof v === 'string' && v.startsWith('-')) { const out = expand(map, ranOf, loadedOf); for (const x of expand(map, v.slice(1))) out.delete(x); return out; } // a fns/rules entry: the file's "ran" less these
  const all = map.suites || [];
  if (v === '*') return new Set(all);
  const out = new Set();
  if (typeof v !== 'string' || !v) return out;
  for (const part of v.split(',')) {
    const [a, b] = part.split('-').map(Number);
    for (let i = a; i <= (Number.isNaN(b) || b === undefined ? a : b); i++) if (all[i] !== undefined) out.add(all[i]);
  }
  return out;
}

/** writeMap: the map as JSON with one line per file and per API call, so a refresh's diff reads file by file. */
export function writeMap(map) {
  const block = obj => '{\n' + Object.entries(obj).map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n }';
  return '{\n' + [
    ` "about": ${JSON.stringify(map.about)}`, ` "recorded": ${JSON.stringify(map.recorded)}`, ` "suites": ${JSON.stringify(map.suites)}`,
    ` "files": ${block(map.files)}`, ` "api": ${block(map.api)}`,
  ].join(',\n') + '\n}\n';
}

function main() {
  const args = process.argv.slice(2);
  const ci = args.indexOf('--commit');
  const commit = ci >= 0 ? args.splice(ci, 2)[1] : '';
  if (!args.length || args.some(a => a.startsWith('-'))) { console.error('usage: node tools/devops/update_cdp_file_map.mjs <recording folder>... [--commit SHA]'); process.exit(2); }
  const by = readRecording(args);
  if (by.size < 100) { console.error(`only ${by.size} suites recorded: a map is made from a full run (refusing to write a partial map)`); process.exit(1); }
  const textOf = f => { if (!commit) return null; try { return execFileSync('git', ['show', `${commit}:${f}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const map = buildMap(by, { commit, textOf });
  fs.writeFileSync(MAP_PATH, writeMap(map));
  const n = Object.keys(map.files).length;
  console.log(`wrote ${path.relative(ROOT, MAP_PATH)}: ${by.size} suites, ${n} files, ${Object.keys(map.api).length} API calls, ${fs.statSync(MAP_PATH).size} bytes`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
