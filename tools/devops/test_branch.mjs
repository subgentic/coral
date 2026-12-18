#!/usr/bin/env node
// tools/devops/test-branch.sh <base> [options]: run only the tests a branch touches (task #27659, from the Operator's comment on the test-audit report, goal #460).
// It reads what the branch changed since its fork point from <base>, picks the tests that can see those changes, prints each pick with its reason (file -> tests),
// runs them, and exits non-zero when any fails. It is the quick check while a branch is worked on; the full gate still runs before every release.
//
//   Go       the changed packages and every package whose tests import one (go list); for a changed test file, its own tests; for a changed embedded file (the dashboard
//            under pkg/frontend), the embedding package; the Go tests that read a changed file (tests/frontend/source_readers.json, then a grep of coral-go's tests for
//            the file's name); a slow package (internal/server/routes) runs only the test files that read the change, never the whole package for a file it reads.
//   Browser  tests/frontend/cdp_file_map.json, recorded from a full run with coverage on (tools/devops/update_cdp_file_map.mjs): a changed dashboard file runs the suites
//            that used it, a changed Go handler runs the suites that called its route; then tests/frontend/affected_suites.mjs's net (a string, class, id or label the
//            diff removed), the suites that import a changed test file (helpers and harnesses, any depth), the suites that name a changed file, and the changed suites.
//   Node     the test:cloud suites whose imports reach a changed file (any depth), the readers in source_readers.json, the ones that name a changed file, the changed ones,
//            and the three non-suite checks (lint:undef, vendor_manifest, start_bytes_delta).
//   Always   every census, golden and pin test (Go, browser and node).
//
// Options:
//   --head REV        compare REV instead of the working tree (default: HEAD plus uncommitted changes to tracked files, plus new files under coral-go/ and tests/)
//   --plan            print the picks and the commands, run nothing
//   --json            print the plan as JSON (with --plan)
//   --only go,cdp,node   run only these parts
//   --local           run here, with no resource claim (inside a claim already, or on a box of its own)
//   --go-on R --cdp-on R --node-on R   the resource for each part (default epoch-go for all three; the Operator's Mac is for light work)
//   --claim-timeout MIN   how long to keep trying for a busy resource (default 45); a busy resource is asked again every minute, never with --wait (task #27645)
// Exit codes: 0 all picked tests passed (or --plan), 1 a test failed, 2 a usage or setup error, 3 a resource stayed busy past --claim-timeout.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expand } from './update_cdp_file_map.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FE = path.join(ROOT, 'tests/frontend');
const STATIC = 'coral-go/pkg/frontend/static/';
const TEMPLATES = 'coral-go/pkg/frontend/templates/';

/** Census, golden and pin tests run on every branch. */
export const ALWAYS = /census|golden|_pin(_|\.|s\b)|_pins\b/;
/** Go packages that take too long to run whole for a file their tests read (seconds measured on the team's machines, task #27278); a code change in them still runs them whole. */
export const SLOW_PACKAGES = new Set(['coral-go/internal/server/routes']);
/** A file name shorter than this is too common to grep tests for. */
const MIN_NAME = 6;
/** A command longer than this is split (Windows and some ssh paths refuse ~8 KB). */
const MAX_COMMAND = 6000;

// ---------- small pure helpers (tests/frontend/test_branch_plan.test.mjs) ----------

/** A glob of source_readers.json (`**` any depth, `*` within a folder) as a RegExp over repository paths. */
export function globRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

/** The relative module specifiers a JS file imports or requires (static import, export from, dynamic import of a literal, require of a literal). */
export function importsOf(text) {
  const out = new Set();
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"`])(\.{1,2}\/[^'"`$]+)\1/g)) out.add(m[2]);
  return [...out];
}

/** Resolves a relative specifier from a repository file to a repository path that exists, or ''. */
export function resolveImport(fromFile, spec, exists) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  for (const p of [base, base + '.js', base + '.mjs', base + '/index.js']) if (exists(p)) return p;
  return '';
}

/** The Go test functions a _test.go file declares (TestX, ExampleX, FuzzX; TestMain is not a test). */
export function goTestFuncs(text) {
  return [...text.matchAll(/^func ((?:Test|Example|Fuzz)[A-Za-z0-9_]*)\(/gm)].map(m => m[1]).filter(n => n !== 'TestMain');
}

/** The chi routes a router file registers: [{ method, pattern, handler }] from lines like r.Get("/api/x/{id}", h.Show). */
export function routesOf(text) {
  const out = [];
  for (const m of text.matchAll(/\b\w+\.(Get|Post|Put|Patch|Delete|Head|Options|Handle|HandleFunc|Method)\(\s*(?:"([A-Z]+)",\s*)?"(\/[^"]*)",\s*([\w.]+)/g)) {
    const method = m[1] === 'Method' ? m[2] : /^Handle/.test(m[1]) ? '*' : m[1].toUpperCase();
    out.push({ method, pattern: m[3], handler: m[4].split('.').pop() });
  }
  return out;
}

/** The function and method names a Go file defines. */
export function goFuncsDefined(text) {
  return new Set([...text.matchAll(/^func (?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[[(]/gm)].map(m => m[1]));
}

/** Whether a recorded call ("GET /api/sessions/:/kill") matches a chi route (method, "/api/sessions/{id}/kill"). */
export function routeMatches(method, pattern, recorded) {
  const sp = recorded.indexOf(' ');
  const rm = recorded.slice(0, sp), rp = recorded.slice(sp + 1);
  if (method !== '*' && method !== rm) return false;
  const a = pattern.replace(/\/$/, '').split('/'), b = rp.replace(/\/$/, '').split('/');
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '*') return true;
    if (i >= b.length) return false;
    if (/^\{.*\}$/.test(a[i]) || b[i] === ':') continue;
    if (a[i] !== b[i]) return false;
  }
  return a.length === b.length;
}

/** Tokens a template diff touches, added or removed: ids, classes, data- attributes, aria-labels. */
export function templateTokens(lines) {
  const out = new Set();
  for (const l of lines) {
    for (const m of l.matchAll(/\b(?:id|aria-label|data-[\w-]+)="([^"{}]{4,})"/g)) out.add(m[1]);
    for (const m of l.matchAll(/\bclass="([^"{}]*)"/g)) for (const c of m[1].split(/\s+/)) if (c.length >= 6) out.add(c);
    for (const m of l.matchAll(/\b(data-[\w-]{4,})\b/g)) out.add(m[1]);
  }
  return [...out];
}

/** The lines a `git diff -U0` touches in each file's new text: Map(file -> [line numbers]); a deletion counts the lines on both sides of where it was. */
export function changedLines(diff) {
  const out = new Map(); let file = null;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); continue; }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!m || !file) continue;
    const start = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
    const list = out.get(file) || []; out.set(file, list);
    if (n === 0) list.push(start, start + 1); else for (let i = 0; i < n; i++) list.push(start + i);
  }
  return out;
}

/** codeOf: a line without its comment, for telling a comment-only edit: a trailing // comment (after a space, with no quote after it, so a URL in a string stays),
 * a /* ... *\/ comment, and the spaces around. */
export const codeOf = l => l.replace(/\/\*.*?\*\//g, '').replace(/(^|\s)\/\/[^'"`]*$/, '').trim();

/** The lines a `git diff -U0` touches in each file's OLD text (the fork point's): Map(file -> [line numbers]); an insertion counts the old lines on both sides of it.
 * A hunk that only edits comments (each old line's code is the new line's, a line for a line) or only adds or removes comment lines touches nothing. */
export function changedBaseLines(diff) {
  const out = new Map(); let file = null, hunk = null;
  const flush = () => {
    if (!hunk) return;
    const { start, n, minus, plus } = hunk; hunk = null;
    const codeMinus = minus.map(codeOf).filter(Boolean), codePlus = plus.map(codeOf).filter(Boolean);
    // comments only (a hunk with no body lines, a bare header, cannot be judged: it counts as changed)
    if (minus.length + plus.length > 0 && codeMinus.length === codePlus.length && codeMinus.every((c, i) => c === codePlus[i])) return;
    const list = out.get(file) || []; out.set(file, list);
    if (n === 0) list.push(start, start + 1); else for (let i = 0; i < n; i++) list.push(start + i);
  };
  for (const l of diff.split('\n')) {
    if (l.startsWith('--- ')) { flush(); file = l.slice(4).replace(/^a\//, ''); continue; }
    if (l.startsWith('+++ ')) { if (file === '/dev/null') file = null; continue; }
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/.exec(l);
    if (m) { flush(); if (file) hunk = { start: Number(m[1]), n: m[2] === undefined ? 1 : Number(m[2]), minus: [], plus: [] }; continue; }
    if (hunk && l.startsWith('-')) hunk.minus.push(l.slice(1));
    else if (hunk && l.startsWith('+')) hunk.plus.push(l.slice(1));
    else if (l.startsWith('diff ')) flush();
  }
  flush();
  return out;
}

/** lineMover reads a `git diff -U0 <recorded> <fork point>` and returns, per file, a function from a fork-point line to the same line at the recorded commit, or null for a line
 * changed since the recording (its function or rule may not be the one recorded). A file the diff does not name is unchanged: every line keeps its number. */
export function lineMover(diff) {
  const hunks = new Map(); let file = null;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { file = l.slice(4).replace(/^b\//, ''); continue; }
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!m || !file) continue;
    const h = { oldStart: +m[1], oldLen: m[2] === undefined ? 1 : +m[2], newStart: +m[3], newLen: m[4] === undefined ? 1 : +m[4] };
    (hunks.get(file) || hunks.set(file, []).get(file)).push(h);
  }
  return f => line => {
    let delta = 0;
    for (const h of hunks.get(f) || []) {
      const newFirst = h.newLen === 0 ? h.newStart + 1 : h.newStart; // a deletion's header names the line before it
      if (line < newFirst) break;
      if (h.newLen > 0 && line < h.newStart + h.newLen) return null;
      delta += h.oldLen - h.newLen;
    }
    return line + delta;
  };
}

/** The innermost entry ([start line, end line, ...]) that holds a line, or null. */
export function innermost(entries, line) {
  let best = null;
  for (const e of entries || []) if (e[0] <= line && line <= e[1] && (!best || e[1] - e[0] < best[1] - best[0])) best = e;
  return best;
}

const FUNCTION_OPENER = /^(export\s+)?(default\s+)?(async\s+)?function\b|^(export\s+)?(const|let|var)\s+[\w$]+\s*=\s*(async\s+)?(function\b|(\([^)]*\)|[\w$]+)\s*=>)|^(export\s+)?(default\s+)?class\b/;

/** Whether every changed line of a JS file is inside a function body (or a class), read by indentation: the nearest line above it that starts at column 0 opens a
 * function. A line at column 0 (an import, a constant, a declaration's own line) or inside a top-level object or array is the file's top level: every suite that
 * loaded the file runs it. Conservative: anything it cannot tell is top level. */
export function insideFunctions(text, lines) {
  const ls = text.split('\n');
  for (const n of lines) {
    const i = n - 1;
    if (i < 0 || i >= ls.length) continue; // past the end: a deletion at the end of the file
    const line = ls[i];
    if (/^\s*$/.test(line) || /^\s*(\/\/|\*|\/\*)/.test(line)) continue; // blank or comment
    if (/^\S/.test(line) && !/^[}\])]/.test(line)) return false;
    let j = i - (/^[}\])]/.test(line) ? 1 : 0);
    for (; j >= 0; j--) if (/^[^\s}\])/]/.test(ls[j]) && !/^\s*$/.test(ls[j])) break;
    if (j < 0 || !FUNCTION_OPENER.test(ls[j])) return false;
  }
  return true;
}

/** Splits shell commands into groups whose joined length stays under max. */
export function chunk(cmds, max = MAX_COMMAND) {
  const out = []; let cur = [], len = 0;
  for (const c of cmds) { if (cur.length && len + c.length > max) { out.push(cur); cur = []; len = 0; } cur.push(c); len += c.length + 8; }
  if (cur.length) out.push(cur);
  return out;
}

// ---------- git ----------

function git(args, opts = {}) { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 29, ...opts }); }
/** shq quotes one word for sh: a file name with a space, a quote or a $ stays one argument and runs nothing. */
export function shq(x) { return `'${String(x).replace(/'/g, `'\\''`)}'`; }

export function revArg(x) { if (typeof x === 'string' && x.startsWith('-')) throw new Error(`refusing "${x}": a revision does not start with "-"`); return x; }

/** What the branch changed since its fork point from base: { forkPoint, files: [paths, deleted ones too], diff: `git diff -U0` text }. */
export function branchChanges(base, head) {
  revArg(base); revArg(head);
  const fork = git(['merge-base', base, head || 'HEAD']).trim();
  const range = head ? [fork, head] : [fork];
  const files = new Set(git(['diff', '--name-only', '--no-renames', ...range, '--']).split('\n').filter(Boolean));
  let diff = git(['diff', '-U0', '--no-color', '--no-renames', ...range, '--']);
  if (!head) {
    for (const f of git(['ls-files', '--others', '--exclude-standard', '--', 'coral-go', 'tests']).split('\n').filter(Boolean)) {
      files.add(f);
      try { diff += `\n+++ b/${f}\n` + fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').map(l => '+' + l).join('\n'); } catch { /* unreadable */ }
    }
  }
  return { forkPoint: fork, files: [...files].sort(), diff };
}

/** A file's text at the compared head (the working tree when head is empty), or '' when it does not exist there. */
function textAt(head, file) {
  if (!head) { try { return fs.readFileSync(path.join(ROOT, file), 'utf8'); } catch { return ''; } }
  try { return git(['show', `${head}:${file}`], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

/** The text of many files at a commit in one git process (git cat-file --batch): Map(path -> text). */
export function textsAt(head, files) {
  const out = new Map();
  if (!files.length) return out;
  const buf = execFileSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: files.map(f => `${head}:${f}`).join('\n') + '\n', maxBuffer: 1 << 30 });
  let at = 0;
  for (const f of files) {
    const nl = buf.indexOf(10, at);
    const header = buf.toString('utf8', at, nl);
    at = nl + 1;
    const m = / blob (\d+)$/.exec(header);
    if (!m) { out.set(f, ''); continue; } // "<rev> missing"
    const n = Number(m[1]);
    out.set(f, buf.toString('utf8', at, at + n));
    at += n + 1;
  }
  return out;
}

// ---------- the plan ----------

class Picks {
  constructor() { this.why = new Map(); }
  add(test, reason) { if (!this.why.has(test)) this.why.set(test, []); const w = this.why.get(test); if (w.length < 4 && !w.includes(reason)) w.push(reason); }
  get size() { return this.why.size; }
  list() { return [...this.why.keys()].sort(); }
}

/** The Go packages of the coral-go module: { importPath: { dir (repo-relative), imports, testImports, embeds: [repo paths] } }. */
export function goPackages() {
  const out = execFileSync('go', ['list', '-e', '-f', '{{.ImportPath}}\t{{.Dir}}\t{{join .Imports " "}}\t{{join .TestImports " "}} {{join .XTestImports " "}}\t{{join .EmbedFiles " "}} {{join .TestEmbedFiles " "}}', './...'],
    { cwd: path.join(ROOT, 'coral-go'), encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, GOFLAGS: '-mod=mod' } });
  const pkgs = {};
  for (const line of out.split('\n').filter(Boolean)) {
    const [ip, dir, imports, testImports, embeds] = line.split('\t');
    const rel = path.relative(ROOT, dir).split(path.sep).join('/');
    pkgs[ip] = { dir: rel, imports: imports.split(' ').filter(Boolean), testImports: testImports.split(' ').filter(Boolean), embeds: embeds.split(' ').filter(Boolean).map(e => rel + '/' + e) };
  }
  return pkgs;
}

/** The Go part: { whole: Picks of package dirs, funcs: Map(dir -> Map(func -> reasons)), notes }. */
export function planGo({ files, pkgs, readers, testFiles, readText }) {
  const whole = new Picks(), funcs = new Map(), notes = [];
  const byDir = new Map(Object.entries(pkgs).map(([ip, p]) => [p.dir, ip]));
  const addFuncs = (testFile, reason) => {
    const dir = path.posix.dirname(testFile), names = goTestFuncs(readText(testFile));
    if (!names.length) { whole.add(dir, `${reason} (${path.posix.basename(testFile)} declares no test: its helpers serve the package)`); return; }
    if (!funcs.has(dir)) funcs.set(dir, new Map());
    for (const n of names) { const m = funcs.get(dir); if (!m.has(n)) m.set(n, []); if (m.get(n).length < 3) m.get(n).push(reason); }
  };
  if (files.some(f => /^coral-go\/go\.(mod|sum)$/.test(f))) for (const p of Object.values(pkgs)) whole.add(p.dir, 'go.mod or go.sum changed');
  // Reverse imports: a changed package reaches every package that imports it, at any depth; a package's tests then see it through their imports.
  const importers = new Map();
  for (const [ip, p] of Object.entries(pkgs)) for (const d of p.imports) { if (!importers.has(d)) importers.set(d, new Set()); importers.get(d).add(ip); }
  const changedPkgs = new Map();
  for (const f of files) {
    if (!f.startsWith('coral-go/') || !f.endsWith('.go')) continue;
    const ip = byDir.get(path.posix.dirname(f));
    if (!ip) continue;
    if (f.endsWith('_test.go')) { if (readText(f)) addFuncs(f, `${f} changed`); else whole.add(pkgs[ip].dir, `${f} was removed`); continue; }
    changedPkgs.set(ip, f);
  }
  const reach = new Map(); // importPath -> the changed file that reaches it
  const queue = [...changedPkgs.keys()];
  for (const ip of queue) reach.set(ip, changedPkgs.get(ip));
  while (queue.length) { const ip = queue.shift(); for (const up of importers.get(ip) || []) if (!reach.has(up)) { reach.set(up, reach.get(ip)); queue.push(up); } }
  for (const [ip, p] of Object.entries(pkgs)) {
    if (reach.has(ip)) whole.add(p.dir, changedPkgs.has(ip) ? `${changedPkgs.get(ip)} changed` : `imports a changed package (${reach.get(ip)})`);
    else { const t = p.testImports.find(t => reach.has(t)); if (t) whole.add(p.dir, `its tests import ${t.replace(/^.*\/coral-go\//, '')} (${reach.get(t)})`); }
  }
  // Embedded files (the dashboard in pkg/frontend): the embedding package; outside it, Go tests see the files only through the readers below.
  const embeddedBy = new Map();
  for (const p of Object.values(pkgs)) for (const e of p.embeds) embeddedBy.set(e, p.dir);
  // Readers: source_readers.json, then a grep of the Go tests for the file's name; testdata: the tests of its package that name it.
  const readerRes = Object.entries(readers || {}).map(([t, globs]) => [t, globs.map(globRe)]);
  for (const f of files) {
    if (f.endsWith('.go') && f.startsWith('coral-go/')) continue;
    const e = embeddedBy.get(f) || (f.startsWith(STATIC) || f.startsWith(TEMPLATES) ? 'coral-go/pkg/frontend' : '');
    if (e) whole.add(e, `embeds ${f}`);
    for (const [t, res] of readerRes) if (res.some(r => r.test(f)) && readText(t)) addFuncs(t, `reads ${f} (source_readers.json)`);
    const name = path.posix.basename(f);
    if (name.length >= MIN_NAME && (f.startsWith('coral-go/') || f.startsWith('tests/'))) {
      const td = /^(.*)\/testdata\//.exec(f);
      for (const t of testFiles) {
        if (td && path.posix.dirname(t) !== td[1]) continue;
        if (readText(t).includes(name)) addFuncs(t, `names ${name}`);
      }
      if (td && byDir.has(td[1]) && ![...testFiles].some(t => path.posix.dirname(t) === td[1] && readText(t).includes(name))) whole.add(td[1], `${f} is its testdata (no test names it)`);
    }
  }
  for (const t of testFiles) if (ALWAYS.test(path.posix.basename(t))) addFuncs(t, 'census, golden or pin: always');
  // A package run whole needs no function list; a slow package keeps its function list for a file it only reads.
  for (const dir of whole.list()) funcs.delete(dir);
  for (const dir of [...funcs.keys()]) if (!byDir.has(dir)) { notes.push(`${dir}: not a package of the module (skipped)`); funcs.delete(dir); }
  for (const dir of whole.list()) if (SLOW_PACKAGES.has(dir) && !whole.why.get(dir).some(r => /changed|imports|go\.mod/.test(r))) notes.push(`${dir} runs whole for: ${whole.why.get(dir).join('; ')}`);
  return { whole, funcs, notes };
}

/** The import closure of each file under tests/frontend: suite -> Set(repo paths it reaches through relative imports, any depth). */
export function importClosures(suites, readText, exists) {
  const direct = new Map();
  const imp = f => { if (!direct.has(f)) direct.set(f, importsOf(readText(f)).map(s => resolveImport(f, s, exists)).filter(Boolean)); return direct.get(f); };
  const out = new Map();
  for (const s of suites) {
    const seen = new Set([s]), stack = [s];
    while (stack.length) for (const d of imp(stack.pop())) if (!seen.has(d)) { seen.add(d); stack.push(d); }
    seen.delete(s); out.set(s, seen);
  }
  return out;
}

/** The browser part: Picks of suite files (tests/frontend/<name>). */
/** A plain word or two ("length", "Restore", "New agent") or a generic attribute name ("aria-label", "text/markdown") that matches more suites than this says nothing about the
 * change ("length" matched 2022 of 2741 suites on #24471): it is left out, and the plan says so. A specific name (a class, an id, a file, a sentence) is never left out. */
export const GENERIC = /^[A-Za-z]+( [A-Za-z]+)?$|^(aria|data)-[a-z]+$|^(text|application|image)\/[\w.+-]+$/;
export function noisyLimit(suiteCount) { return Math.max(40, Math.round(suiteCount * 0.02)); }

/** Picks the suites that contain a token, token by token, leaving out a token that matches more than noisyLimit suites. tokens: Map(token -> where it came from). */
export function grepSuites(picks, suites, readText, tokens, reasonOf, notes) {
  const lower = new Map(suites.map(s => [s, readText(s).toLowerCase()]));
  const limit = noisyLimit(suites.length);
  for (const [t, from] of tokens) {
    const needle = t.toLowerCase().replace(/[.:]$/, '');
    const hits = suites.filter(s => lower.get(s).includes(needle));
    if (hits.length > limit && GENERIC.test(t)) { notes.push(`"${t.length > 40 ? t.slice(0, 37) + '...' : t}" (${from}) is in ${hits.length} suites: too common to pick by, left out`); continue; }
    for (const s of hits) picks.add(s, reasonOf(t, from));
  }
}

export function planCdp({ files, diff, suites, map, routes, goDefs, closures, readText, readBase = () => '', toRecorded = () => line => line, removed, notes }) {
  const picks = new Picks();
  const fileMap = (map && map.files) || {}, apiMap = (map && map.api) || {};
  const changedSet = new Set(files);
  const suiteSet = new Set(suites);
  const touched = changedLines(diff), baseTouched = changedBaseLines(diff);
  const fromMap = (set, why) => { for (const s of set) if (suiteSet.has(`tests/frontend/${s}`)) picks.add(`tests/frontend/${s}`, why); }; // a suite the head does not have is not picked
  for (const f of files) {
    const fm = fileMap[f], base = path.posix.basename(f);
    const entries = fm && (/\.css$/.test(f) ? fm.rules : /\.(js|mjs)$/.test(f) ? fm.fns : null);
    const lines = baseTouched.get(f);
    if (fm && entries && lines && readBase(f) !== '') {
      // Function and rule level: each changed line (at the fork point) is moved to the recorded commit's numbering, and the innermost function that ran there, or the CSS
      // rule that matched there, gives its suites. A line changed since the recording, or a JS line at the top level, falls back to the file's suites.
      const move = toRecorded(f), whole = new Set(), uncovered = [];
      for (const n of lines) {
        let at = move(n);
        if (at === null) { // changed since the recording: the nearest unchanged lines above and below, when the same recorded function or rule holds both, hold this one too
          let up = null, down = null;
          for (let k = n - 1; k >= Math.max(1, n - 200) && up === null; k--) up = move(k);
          for (let k = n + 1; k <= n + 200 && down === null; k++) down = move(k);
          const a = up !== null && innermost(entries, up), b = down !== null && innermost(entries, down);
          const css = /\.css$/.test(f);
          if (a && a === b) at = up;
          else if (css || insideFunctions(readBase(f), [n])) { // between two rules (a stylesheet has no top level), or in a function: the suites of what is around it
            const near = [a, b].filter(Boolean);
            if (near.length) { for (const e of near) fromMap(expand(map, e[3], fm.loaded, fm.ran), `${css ? 'matched a rule next to a changed one in' : `ran ${e[2] || 'a function'} next to a changed line in`} ${base} (cdp_file_map)`); }
            else if (css) uncovered.push(n);
            else whole.add('ran');
            continue;
          } else { whole.add('loaded'); continue; }
        }
        const e = innermost(entries, at);
        if (e) { fromMap(expand(map, e[3], fm.loaded, fm.ran), `${/\.css$/.test(f) ? 'matched a rule of' : `ran ${e[2] || 'a function'} in`} ${base} (cdp_file_map)`); continue; }
        if (/\.css$/.test(f)) { uncovered.push(n); continue; } // a rule no suite matched
        if (insideFunctions(readBase(f), [n])) { uncovered.push(n); continue; } // inside a function no suite called
        whole.add('loaded'); // the top level: every suite that loaded the file
      }
      // A line the recording cannot place: inside a function, the suites that ran any of the file's functions; at the top level, every suite that loaded the file.
      if (whole.has('loaded')) fromMap(expand(map, fm.loaded), `loaded ${base} (cdp_file_map: a top-level line)`);
      else if (whole.has('ran')) fromMap(expand(map, fm.ran, fm.loaded), `ran ${base} (cdp_file_map: a line changed since the recording)`);
      if (uncovered.length) notes.push(`${f}: line(s) ${uncovered.slice(0, 6).join(', ')}${uncovered.length > 6 ? ', ...' : ''} ${/\.css$/.test(f) ? 'are in rules no browser suite matched' : 'are in functions no browser suite called'} in the recording`);
    } else if (fm) {
      // A change inside function bodies runs the suites that ran a function of the file; any other change (top level, an image) the suites that loaded it.
      const inside = /\.(js|mjs)$/.test(f) && readText(f) !== '' && insideFunctions(readText(f), touched.get(f) || [1]);
      fromMap(expand(map, inside ? fm.ran : fm.loaded, fm.loaded), `${inside ? 'ran' : 'loaded'} ${base} (cdp_file_map)`);
    }
    else if (map && f.startsWith(STATIC) && /\.(js|mjs|css)$/.test(f)) notes.push(`${f}: no recorded suite used it (new, or no suite loads it); picked by name and by its importers instead`);
    if (suites.includes(f)) picks.add(f, 'changed');
  }
  // Go handlers: a route whose handler a changed file defines, or whose pattern it names, runs the suites that called it in the recording.
  const hit = [];
  for (const [f, defs] of goDefs) for (const r of routes) if (defs.has(r.handler) || readText(f).includes(`"${r.pattern}"`)) hit.push({ ...r, file: f });
  if (hit.length) for (const [call, ss] of Object.entries(apiMap)) for (const r of hit) if (routeMatches(r.method, r.pattern, call)) { fromMap(expand(map, ss), `calls ${r.method} ${r.pattern} (${path.posix.basename(r.file)})`); break; }
  const serverGo = [...goDefs.keys()].filter(f => /^coral-go\/(internal\/server|pkg\/frontend)\//.test(f) && !hit.some(h => h.file === f));
  if (serverGo.length) notes.push(`server Go with no route handler in it: ${serverGo.join(', ')}: its Go tests run; the browser suites it can reach are not known from the map (the release gate runs them all)`);
  // Templates: the suites that name an id, class or data- attribute the change touched.
  const tplLines = [];
  let cur = null;
  for (const l of diff.split('\n')) { if (l.startsWith('+++ ')) { cur = l.slice(4).replace(/^b\//, ''); continue; } if (cur && cur.startsWith(TEMPLATES) && /^[-+]/.test(l) && !l.startsWith('---')) tplLines.push(l.slice(1)); }
  const tpl = templateTokens(tplLines);
  // The net: what affected_suites.mjs reads from the diff (a string, class, id or label it removed), the template tokens, and the changed files' names.
  const short = t => t.length > 50 ? t.slice(0, 47) + '...' : t;
  // A file the map covers already picks every suite that used it; the net reads the rest (Go, templates, files no suite was recorded using).
  const net = new Map([...removed].filter(([, from]) => !fileMap[from]));
  grepSuites(picks, suites, readText, net, (t, from) => `"${short(t)}" (removed from ${path.posix.basename(from)})`, notes);
  grepSuites(picks, suites, readText, new Map(tpl.map(t => [t, 'a template'])), t => `names "${short(t)}" (template change)`, notes);
  grepSuites(picks, suites, readText, new Map(files.filter(f => !/\.(go|md|json)$/.test(f) && path.posix.basename(f).length >= MIN_NAME).map(f => [path.posix.basename(f), f])), t => `names ${t}`, notes);
  for (const s of suites) {
    for (const d of closures.get(s) || []) if (changedSet.has(d)) { picks.add(s, `imports ${path.posix.basename(d)}`); break; }
    if (ALWAYS.test(path.posix.basename(s))) picks.add(s, 'census, golden or pin: always');
  }
  return picks;
}

/** The node part: Picks of test:cloud suites, plus the non-suite checks. */
export function planNode({ files, nodeSuitesList, readers, closures, readText }) {
  const picks = new Picks();
  const changed = new Set(files);
  const readerRes = Object.entries(readers || {}).map(([t, globs]) => [t, globs.map(globRe)]);
  const names = files.map(f => path.posix.basename(f)).filter(n => n.length >= MIN_NAME && !/\.md$/.test(n));
  for (const s of nodeSuitesList) {
    if (changed.has(s)) picks.add(s, 'changed');
    for (const d of closures.get(s) || []) if (changed.has(d)) { picks.add(s, `imports ${d.replace(/^coral-go\/pkg\/frontend\//, '')}`); break; }
    const rr = readerRes.find(([t]) => t === s || t === path.posix.basename(s));
    if (rr) for (const f of files) if (rr[1].some(r => r.test(f))) { picks.add(s, `reads ${path.posix.basename(f)} (source_readers.json)`); break; }
    const text = readText(s);
    for (const n of names) if (text.includes(n)) { picks.add(s, `names ${n}`); break; }
    if (ALWAYS.test(path.posix.basename(s))) picks.add(s, 'census, golden or pin: always');
  }
  return picks;
}

// ---------- the whole plan from the repository ----------

/** The browser and node suites of the working tree, as tests/frontend/suites.mjs classifies them. */
async function suitesHere() {
  const { classifySuites, nodeSuites } = await import(pathToFileURL(path.join(FE, 'suites.mjs')));
  const c = classifySuites(FE);
  return { cdpSuites: [...c.cdp, ...c.server].map(s => `tests/frontend/${s}`), nodeList: nodeSuites(FE).map(s => `tests/frontend/${s}`) };
}

/** The same at an old head (a proof run on a past branch): the suites.mjs rules, read from that commit's files (manual suites are not left out). */
export function suitesAt(tracked, readText) {
  const node = new Set([...readText('tests/frontend/cloud_checks.txt').matchAll(/^\s*node\s+(\S+\.test\.(?:js|mjs))\s*$/gm)].map(m => 'tests/frontend/' + m[1]));
  const all = [...tracked].filter(f => /^tests\/frontend\/[^/]+\.test\.(js|mjs)$/.test(f)).sort();
  const cdpSuites = all.filter(f => !node.has(f) && (/_browser\.test\.(js|mjs)$/.test(f) || f === 'tests/frontend/agent_task_cli.test.js' || /chrome-remote-interface|require\('\.\/helpers\/cdp'\)/.test(readText(f))));
  return { cdpSuites, nodeList: all.filter(f => node.has(f)) };
}

export async function makePlan(base, head) {
  const { forkPoint, files, diff } = branchChanges(base, head);
  const cache = new Map();
  const readText = f => { if (!cache.has(f)) cache.set(f, textAt(head, f)); return cache.get(f); };
  const tracked = new Set((head ? git(['ls-tree', '-r', '--name-only', head]) : git(['ls-files'])).split('\n').filter(Boolean));
  if (!head) for (const f of files) tracked.add(f);
  else { // one git process for every file the plan reads, not one per file
    const wanted = [...tracked].filter(f => /^tests\/frontend\/[^/]+\.(js|mjs|json)$|^tests\/frontend\/helpers\/|_test\.go$|^coral-go\/internal\/server\/router[^/]*\.go$/.test(f) || files.includes(f) || f.startsWith(STATIC));
    for (const [f, t] of textsAt(head, wanted)) cache.set(f, t);
  }
  const exists = f => tracked.has(f) && readText(f) !== '';
  const readersFile = JSON.parse(readText('tests/frontend/source_readers.json') || '{}');
  const notes = [];
  // Go
  const pkgs = goPackages();
  const goTestFiles = [...tracked].filter(f => f.startsWith('coral-go/') && f.endsWith('_test.go') && exists(f));
  const go = planGo({ files, pkgs, readers: readersFile.go, testFiles: goTestFiles, readText });
  notes.push(...go.notes);
  // Suites
  const { cdpSuites, nodeList } = head ? suitesAt(tracked, readText) : await suitesHere();
  const closures = importClosures([...cdpSuites, ...nodeList], readText, exists);
  let map = null;
  // An old head (a proof run on a past branch) has no map of its own: the working tree's map stands in, and the plan says so.
  const mapText = readText('tests/frontend/cdp_file_map.json') || (head ? (() => { try { const t = fs.readFileSync(path.join(FE, 'cdp_file_map.json'), 'utf8'); notes.push(`${head} has no cdp_file_map.json: the working tree's map is used`); return t; } catch { return ''; } })() : '');
  try { map = JSON.parse(mapText); } catch { notes.push('tests/frontend/cdp_file_map.json is missing: the browser picks are the net only (record it with tools/devops/update_cdp_file_map.mjs)'); }
  const routes = [...tracked].filter(f => /^coral-go\/internal\/server\/router[^/]*\.go$/.test(f) && !f.endsWith('_test.go')).flatMap(f => routesOf(readText(f)));
  const goDefs = new Map(files.filter(f => f.startsWith('coral-go/') && f.endsWith('.go') && !f.endsWith('_test.go')).map(f => [f, goFuncsDefined(readText(f))]));
  const { removedTokens } = await import(pathToFileURL(path.join(FE, 'affected_suites.mjs')));
  // The map's lines are the recorded commit's: a fork point that moved on since is read through git's diff between the two.
  const mapped = map ? files.filter(f => map.files && map.files[f] && (map.files[f].fns || map.files[f].rules)) : [];
  const baseTexts = mapped.length ? textsAt(forkPoint, mapped) : new Map();
  const readBase = f => baseTexts.get(f) || '';
  let toRecorded = () => () => null;
  if (mapped.length && map.recorded && map.recorded.commit) {
    try { toRecorded = lineMover(git(['diff', '-U0', '--no-color', '--no-renames', map.recorded.commit, forkPoint, '--', ...mapped])); }
    catch { notes.push(`the map's commit ${map.recorded.commit} is not in this clone: changed files run their whole-file suites`); }
  }
  const cdp = planCdp({ files, diff, suites: cdpSuites, map, routes, goDefs, closures, readText, readBase, toRecorded, removed: removedTokens(diff).tokens, notes });
  const node = planNode({ files, nodeSuitesList: nodeList, readers: readersFile.node, closures, readText });
  return { base, head: head || 'working tree', forkPoint, files, go, cdp, node, notes, map: map ? map.recorded : null, totals: { cdp: cdpSuites.length, node: nodeList.length } };
}

/** The shell commands for each part, run from the repository root. */
export function commands(plan) {
  const out = { go: [], cdp: [], node: [] };
  const wholes = plan.go.whole.list().map(d => './' + d.replace(/^coral-go\//, '')).map(d => d === './coral-go' ? '.' : d);
  for (const g of chunk(wholes, MAX_COMMAND - 200)) out.go.push(`cd coral-go && go test -count=1 ${g.join(' ')}`);
  for (const [dir, fs_] of [...plan.go.funcs].sort()) {
    const names = [...fs_.keys()].sort();
    for (const g of chunk(names, MAX_COMMAND - 300)) out.go.push(`cd coral-go && go test -count=1 -run '^(${g.join('|')})$' ./${dir.replace(/^coral-go\//, '')}`);
  }
  const cdp = plan.cdp.list().map(s => path.posix.basename(s));
  for (const g of chunk(cdp, MAX_COMMAND - 300)) out.cdp.push(`[ -f /ci-pool/coral-tools/env.sh ] && . /ci-pool/coral-tools/env.sh; cd tests/frontend && CORAL_TELEMETRY_DISABLED=1 node run_cdp_suites.mjs --retries 0 --only ${shq(g.join(','))}`);
  const node = ['npm run -s lint:undef', 'node vendor_manifest.mjs', 'git rev-parse --git-dir >/dev/null 2>&1 && node start_bytes_delta.mjs || echo "start_bytes_delta: skipped, no git history in this copy"', ...plan.node.list().map(s => `node ${shq(path.posix.basename(s))}`)];
  for (const g of chunk(node, MAX_COMMAND - 300)) out.node.push(`[ -f /ci-pool/coral-tools/env.sh ] && . /ci-pool/coral-tools/env.sh; cd tests/frontend && rc=0; for c in ${g.map(shq).join(' ')}; do sh -c "$c" || { echo "FAILED: $c"; rc=1; }; done; exit $rc`);
  return out;
}

function printPlan(plan, cmds) {
  const say = s => console.log(s);
  say(`test-branch: ${plan.files.length} changed file(s) since ${plan.forkPoint.slice(0, 10)} (fork point from ${plan.base}), head ${plan.head}`);
  if (plan.map) say(`browser map: recorded ${plan.map.date || '?'} at ${String(plan.map.commit || '?').slice(0, 10)}, ${plan.map.suites || '?'} suites`);
  const show = (title, picks, total) => {
    say(`\n${title}: ${picks.size}${total ? ` of ${total}` : ''}`);
    for (const t of picks.list()) say(`  ${t.replace(/^tests\/frontend\//, '')}  <- ${picks.why.get(t).join('; ')}`);
  };
  show('Go packages run whole', plan.go.whole);
  say(`\nGo tests run by name: ${[...plan.go.funcs.values()].reduce((n, m) => n + m.size, 0)} in ${plan.go.funcs.size} package(s)`);
  for (const [dir, m] of [...plan.go.funcs].sort()) {
    const reasons = new Map();
    for (const [n, why] of m) { const k = why[0]; if (!reasons.has(k)) reasons.set(k, []); reasons.get(k).push(n); }
    say(`  ${dir}`);
    for (const [why, ns] of reasons) say(`    ${ns.length > 4 ? `${ns.slice(0, 4).join(', ')} and ${ns.length - 4} more` : ns.join(', ')}  <- ${why}`);
  }
  show('Browser suites', plan.cdp, plan.totals.cdp);
  show('Node suites (plus lint:undef, vendor_manifest, start_bytes_delta)', plan.node, plan.totals.node);
  if (plan.notes.length) { say('\nNotes:'); for (const n of plan.notes) say(`  - ${n}`); }
  say('\nCommands (from the repository root):');
  for (const part of ['go', 'cdp', 'node']) for (const c of cmds[part]) say(`  [${part}] ${c.length > 300 ? c.slice(0, 297) + '...' : c}`);
}

function planJSON(plan, cmds) {
  const obj = p => Object.fromEntries(p.list().map(t => [t, p.why.get(t)]));
  return { base: plan.base, head: plan.head, forkPoint: plan.forkPoint, files: plan.files, map: plan.map,
    go: { whole: obj(plan.go.whole), byName: Object.fromEntries([...plan.go.funcs].map(([d, m]) => [d, Object.fromEntries(m)])) },
    cdp: obj(plan.cdp), node: obj(plan.node), notes: plan.notes, commands: cmds };
}

// ---------- running ----------

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/** Runs one command, under a resource claim unless local. Resolves to { code, busy }. */
function runOne(cmd, resource, note) {
  return new Promise(resolve => {
    const args = resource ? ['resource', 'claim', resource, '--note', note, '--run', '--', cmd] : null;
    const p = resource ? spawn('coral-board', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] }) : spawn('bash', ['-c', cmd], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
    let busy = false, head = '';
    p.stdout.on('data', d => { process.stdout.write(d); if (head.length < 4000) { head += d; if (/ is busy: you are number \d+ in line/.test(head)) busy = true; } });
    p.on('error', e => { console.error(`could not start: ${e.message}`); resolve({ code: 2, busy: false }); });
    p.on('exit', code => resolve({ code: code ?? 1, busy: busy && code === 3 }));
  });
}

async function runPart(part, cmds, resource, claimTimeoutMin) {
  let failed = 0;
  for (const [i, cmd] of cmds.entries()) {
    const label = `${part} ${i + 1}/${cmds.length}`;
    const start = Date.now();
    console.log(`\n=== START ${label} ${new Date().toISOString().slice(11, 19)}Z on ${resource || 'this computer'}`);
    let r;
    for (;;) {
      r = await runOne(cmd, resource, `test-branch ${label}`);
      if (!r.busy) break;
      if (Date.now() - start > claimTimeoutMin * 60000) { console.error(`${resource} stayed busy for ${claimTimeoutMin} min: gave up on ${label}`); return 3; }
      await sleep(60000); // ask again in a minute; the place in line is kept for 10 minutes
    }
    console.log(`=== END ${label} ${new Date().toISOString().slice(11, 19)}Z exit ${r.code} (${Math.round((Date.now() - start) / 1000)} s)`);
    if (r.code !== 0) failed = r.code === 3 ? 3 : 1;
  }
  return failed;
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (name, dflt) => { const i = argv.indexOf(name); if (i < 0) return dflt; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const flag = name => { const i = argv.indexOf(name); if (i < 0) return false; argv.splice(i, 1); return true; };
  const who = opt('--who', '');
  if (who) { // the map's suites for one file (a repo path or a basename) or one API call, by name
    const map = JSON.parse(fs.readFileSync(path.join(FE, 'cdp_file_map.json'), 'utf8'));
    const files = Object.keys(map.files).filter(f => f === who || path.posix.basename(f) === who);
    for (const f of files) {
      const l = expand(map, map.files[f].loaded), r = expand(map, map.files[f].ran, map.files[f].loaded);
      console.log(`${f}: loaded by ${l.size} suites, ran in ${r.size}`);
      for (const s of [...l].sort()) console.log(`  ${r.has(s) ? 'ran   ' : 'loaded'} ${s}`);
    }
    const calls = Object.keys(map.api).filter(a => a === who || a.endsWith(' ' + who));
    for (const a of calls) { const set = expand(map, map.api[a]); console.log(`${a}: called by ${set.size} suites`); for (const s of [...set].sort()) console.log(`  ${s}`); }
    if (!files.length && !calls.length) { console.error(`${who}: not in tests/frontend/cdp_file_map.json`); process.exit(1); }
    return;
  }
  const head = opt('--head', ''), only = opt('--only', 'go,cdp,node').split(','), timeout = Number(opt('--claim-timeout', '45'));
  const on = { go: opt('--go-on', 'epoch-go'), cdp: opt('--cdp-on', 'epoch-go'), node: opt('--node-on', 'epoch-go') };
  const planOnly = flag('--plan'), json = flag('--json'), local = flag('--local');
  const unknown = argv.filter(a => a.startsWith('-'));
  if (unknown.length || argv.length !== 1 || only.some(p => !['go', 'cdp', 'node'].includes(p))) {
    console.error('usage: tools/devops/test-branch.sh <base> [--head REV] [--plan [--json]] [--only go,cdp,node] [--local] [--go-on R] [--cdp-on R] [--node-on R] [--claim-timeout MIN]\n       tools/devops/test-branch.sh --who <file or "GET /api/...">   (the browser suites the map has for it)');
    if (unknown.length) console.error(`unknown option: ${unknown.join(' ')}`);
    process.exit(2);
  }
  let plan;
  try { plan = await makePlan(argv[0], head); } catch (e) { console.error(`test-branch: ${e.message.split('\n')[0]}`); process.exit(2); }
  const cmds = commands(plan);
  if (json) { console.log(JSON.stringify(planJSON(plan, cmds), null, 1)); if (planOnly) return; } else printPlan(plan, cmds);
  if (planOnly) return;
  if (!local && !head) {
    const dirty = git(['status', '--porcelain', '--', 'coral-go', 'tests']).split('\n').filter(l => l && !/^[MADR] /.test(l));
    if (dirty.length) console.log(`\nNote: a resource run copies tracked and staged files only; ${dirty.length} unstaged or untracked file(s) are not in the copy (git add them, or use --local).`);
  }
  let worst = 0;
  for (const part of ['go', 'cdp', 'node']) {
    if (!only.includes(part) || !cmds[part].length) continue;
    const r = await runPart(part, cmds[part], local ? '' : on[part], timeout);
    if (r > worst) worst = r;
  }
  console.log(`\ntest-branch: ${worst === 0 ? 'every picked test passed' : worst === 3 ? 'a resource stayed busy' : 'a picked test FAILED (see FAILED / exit lines above)'}`);
  process.exit(worst);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
