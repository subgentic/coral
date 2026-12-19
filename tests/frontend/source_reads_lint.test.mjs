// A test that reads the dashboard's page source (coral-go/...) is not caught by "which browser suite covers this screen": a change to that file
// can break it with no browser involved (the 151 node tests that readFileSync page source, task #24938's audit). So each such test is listed in
// source_readers.json with the coral-go paths it names, and the submit rule reads that map to say which of these tests an author's change
// can break. Task #24958 (JS half of audit item 7).
//   node source_reads_lint.test.mjs           check: a test that reads coral-go/ and is not in the map fails (so does a map entry whose test no longer does)
//   node source_reads_lint.test.mjs --update  write the map from the tests (a new entry is the listing the check asks for)
//   node source_reads_lint.test.mjs --affected <changed file>...   print the listed tests that name any of those files (what the submit rule runs)
// A test "reads page source" when it calls readFileSync/readFile/readdirSync/readdir/statSync/existsSync and a string in it names coral-go/. The map keeps `root` (the
// strings naming coral-go) and `files` (the source file names the test mentions): a hint for the submit rule, not an exact file list.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutManual } from './suites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MAP = path.join(here, 'source_readers.json');
const READS = /\b(?:readFileSync|readFile|readdirSync|readdir|createReadStream|statSync|existsSync)\s*\(/;
const NAMES = /(['"`])([^'"`\n]*coral-go[^'"`\n]*)\1/g;
const STATIC = /\bstatic\b|pkg\/frontend|site_docs|agent_docs/;
// A path written as separate arguments, path.join(here, '..', '..', 'coral-go', 'pkg', 'frontend', 'static'), names coral-go/pkg/frontend/static, not all of coral-go
// (task #25343: 22 census tests listed as "coral-go/**" made every Go-only change demand their suites).
const SPLIT = /(['"`])coral-go\1((?:\s*,\s*(['"`])[\w.@-]+\3)+)/g;
/** What a test that builds a Go program from coral-go (it reads no source) takes in. Written by hand: no regexp can tell which packages a binary links. */
export const BUILD_INPUTS = {
  // builds cmd/coral-agent and runs it against the test server's agent task routes
  'agent_task_cli.test.js': ['coral-go/cmd/coral-agent/**', 'coral-go/internal/taskcli/**', 'coral-go/internal/cliauth/**', 'coral-go/internal/clierr/**', 'coral-go/internal/clihelp/**', 'coral-go/internal/clitext/**',
    'coral-go/internal/server/router.go', 'coral-go/internal/server/routes/agent_tasks.go', 'coral-go/internal/server/routes/tasks.go'],
};

const FILE = /(['"`])((?:[\w@.\/-]*\/)?[\w.-]+\.(?:m?js|css|html|go|md|json|txt))\1/g;
const REPO = path.resolve(here, '../..');
const SRC_DIRS = ['coral-go/pkg/frontend/static', 'coral-go/site_docs', 'coral-go/agent_docs'];
const walk = d => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]) : [];
let byBase = null;
/** The repo-relative page-source paths for a bare file name found under the static, site_docs and agent_docs trees (one match only: a name that exists twice is not guessed). */
function resolveBase(base) {
  byBase ||= new Map(SRC_DIRS.flatMap(d => walk(path.join(REPO, d))).map(p => path.relative(REPO, p)).reduce((m, p) => { const b = p.split('/').pop(); (m.get(b) || m.set(b, []).get(b)).push(p); return m; }, new Map()));
  const all = byBase.get(base) || []; return all.length === 1 ? all[0] : null;
}

/** The page source a test reads, as repo-relative paths ("dir/**" for a folder it walks), or null when it does not read coral-go/ source. A test that names source files gets those files;
 *  one that names none (it walks a folder) gets the folder it names. */
export function sourceReads(text) {
  if (!READS.test(text)) return null;
  const split = [...text.matchAll(SPLIT)].map(m => 'coral-go/' + [...m[2].matchAll(/(['"`])([\w.@-]+)\1/g)].map(x => x[2]).join('/'));
  let roots = [...new Set([...text.matchAll(NAMES)].map(m => m[2].replace(/^(?:\.\.\/)+/, '').replace(/^\.\//, '')))].sort();
  if (split.length) roots = [...new Set([...roots.filter(r => r !== 'coral-go' && r !== 'coral-go/'), ...split])].sort(); // the bare 'coral-go' is only the first argument of a longer path
  if (!roots.length) return null;
  const named = [...new Set([...text.matchAll(FILE)].map(m => m[2]).filter(n => !/^(?:\.\.\/)*(?:fixtures|helpers)\//.test(n) && !n.startsWith('node:')))];
  const files = new Set();
  // a name built at run time (templates/cloud/${page}.html) never equals a changed file: it is the folder it sits in (task #27579)
  const placeholder = p => p.includes('${') ? p.slice(0, p.lastIndexOf('/', p.indexOf('${'))) + '/**' : p;
  for (const n of named) { const p = n.replace(/^(?:\.\.\/)+/, '').replace(/^\.\//, ''); if (p.startsWith('coral-go/')) files.add(placeholder(p)); else { const r = resolveBase(p.split('/').pop()); if (r) files.add(r); } }
  for (const r of roots) { if (/\.[a-z]+$/.test(r)) files.add(placeholder(r)); }
  if (files.size) return [...files].sort();
  return roots.filter(r => r !== 'coral-go' && r !== 'coral-go/').map(r => r.replace(/\/$/, '') + '/**').concat(roots.some(r => r === 'coral-go' || r === 'coral-go/') ? ['coral-go/**'] : []).sort();
}

const tests = () => fs.readdirSync(here).filter(f => /\.test\.m?js$/.test(f) && f !== path.basename(fileURLToPath(import.meta.url))).sort();
export function current() {
  const out = {};
  for (const f of tests()) { const n = BUILD_INPUTS[f] || sourceReads(fs.readFileSync(path.join(here, f), 'utf8')); if (n && n.length) out[f] = n; }
  return out;
}

/** The listed tests that read any of `files` (repo-relative paths): a path equal to the file, or a "dir/**" holding it. */
export function affected(nodeMap, files) {
  const hit = new Set();
  for (const [t, paths] of Object.entries(nodeMap)) for (const file of files) {
    const f = file.replace(/^\.\//, '');
    if (paths.some(p => p.endsWith('/**') ? f.startsWith(p.slice(0, -2)) : p === f)) hit.add(t);
  }
  return [...hit].sort();
}

/** source_readers.json is shared: { go: {...} (the Go side, task #24959), node: {...} (this lint) }. Only `node` is read and written here. */
const readMap = () => (fs.existsSync(MAP) ? JSON.parse(fs.readFileSync(MAP, 'utf8')) : {});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = current();
  const at = process.argv.indexOf('--affected');
  if (at > 0) { console.log(withoutManual(here, affected(readMap().node || {}, process.argv.slice(at + 1))).kept.join('\n')); process.exit(0); } // a cdp-manual suite is never owed (task #27920)
  if (process.argv.includes('--update')) {
    fs.writeFileSync(MAP, JSON.stringify({ ...readMap(), node: now }, null, 2) + '\n'); // keeps the `go` section
    console.log(`source_readers.json: ${Object.keys(now).length} tests read page source`);
    process.exit(0);
  }
  const listed = readMap().node || {};
  const problems = [];
  for (const f of Object.keys(now)) if (!listed[f]) problems.push(`${f} reads coral-go/ source (${now[f].join(', ')}) and is not in source_readers.json: list it with node source_reads_lint.test.mjs --update, so the submit rule can tell an author their change can break it`);
  for (const f of Object.keys(listed)) if (!now[f]) problems.push(`${f} is in source_readers.json but no longer reads coral-go/ source (or is gone): node source_reads_lint.test.mjs --update`);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  // the matcher itself
  assert.deepEqual(sourceReads("const t = fs.readFileSync(path.join(here, `../../coral-go/pkg/frontend/templates/cloud/${page}.html`), 'utf8');"), ['coral-go/pkg/frontend/templates/cloud/**'], 'a name built at run time is its folder');
  assert.deepEqual(sourceReads(`const t = fs.readFileSync(path.join(here, '../../coral-go/pkg/frontend/static/app.js'), 'utf8');`), ['coral-go/pkg/frontend/static/app.js'], 'a read of a coral-go file');
  assert.deepEqual(sourceReads(`const d = fs.readdirSync(path.join(here, '../../coral-go/pkg/frontend/static'));`), ['coral-go/pkg/frontend/static/**'], 'a folder walk lists the folder');
  assert.deepEqual(sourceReads(`const r = path.join(here, '..', '..', 'coral-go', 'pkg', 'frontend', 'static'); fs.readdirSync(r);`), ['coral-go/pkg/frontend/static/**'], 'a path written as separate arguments names its folder, not all of coral-go (#25343)');
  assert.deepEqual(affected({ 'x.test.mjs': ['coral-go/pkg/frontend/static/**'], 'agent_task_cli.test.js': BUILD_INPUTS['agent_task_cli.test.js'] }, ['coral-go/internal/board/store.go', 'coral-go/cmd/coral-board/task.go']), [], 'a Go-only change to the board or its CLI names neither (#25343)');
  assert.deepEqual(affected({ 'agent_task_cli.test.js': BUILD_INPUTS['agent_task_cli.test.js'] }, ['coral-go/cmd/coral-agent/main.go']), ['agent_task_cli.test.js'], 'a change to the CLI it builds names it');
  assert.equal(sourceReads(`fs.readFileSync(path.join(here, 'fixtures/x.json'))`), null, 'a fixture read is not page source');
  assert.equal(sourceReads(`const u = 'coral-go/pkg';`), null, 'a name with no read is not a read');
  const m = { 'a.test.js': ['coral-go/pkg/frontend/static/**'], 'b.test.js': ['coral-go/pkg/frontend/static/docs_link.js'], 'c.test.js': ['coral-go/pkg/frontend/static/nav.js'] };
  assert.deepEqual(affected(m, ['coral-go/pkg/frontend/static/nav.js']), ['a.test.js', 'c.test.js'], 'a changed file hits the test that names it and the test that walks its folder');
  assert.deepEqual(affected(m, ['coral-go/pkg/frontend/static/docs_link.js']), ['a.test.js', 'b.test.js'], 'and not a test that names another file');
  console.log(`source_reads_lint: ok (${Object.keys(now).length} tests that read page source are listed in source_readers.json)`);
}
