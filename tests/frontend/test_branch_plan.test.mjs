// tools/devops/test-branch.sh picks the tests a branch touches (task #27659): the pure parts of the plan, on made-up inputs (no git, no go, no Chrome).
import assert from 'node:assert/strict';
import { execFileSync } from './helpers/child_process.js';
import {
  globRe, importsOf, resolveImport, goTestFuncs, routesOf, goFuncsDefined, routeMatches, templateTokens, chunk, changedLines, insideFunctions,
  planGo, planCdp, planNode, importClosures, grepSuites, noisyLimit, GENERIC, ALWAYS, changedBaseLines, lineMover, innermost, shq, revArg,
} from '../../tools/devops/test_branch.mjs';
import { buildMap, expand, writeMap } from '../../tools/devops/update_cdp_file_map.mjs';
import { repoPathOf, apiPathOf, ranBeyondTopLevel } from './helpers/file_map_recorder.mjs';

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('globs', () => {
  assert.ok(globRe('coral-go/pkg/frontend/static/**').test('coral-go/pkg/frontend/static/css/a.css'));
  assert.ok(globRe('coral-go/pkg/frontend/static/*.js').test('coral-go/pkg/frontend/static/a.js'));
  assert.ok(!globRe('coral-go/pkg/frontend/static/*.js').test('coral-go/pkg/frontend/static/css/a.js'));
  assert.ok(!globRe('a.b').test('axb'));
});

t('imports and their resolution', () => {
  const text = `import { a } from './helpers/cdp.js';\nimport './side.mjs';\nconst m = await import('../../coral-go/pkg/frontend/static/state.js');\nconst h = require('./helpers/harness');\nimport x from 'node:fs';\nimport(\`./\${name}.js\`);`;
  assert.deepEqual(importsOf(text).sort(), ['../../coral-go/pkg/frontend/static/state.js', './helpers/cdp.js', './helpers/harness', './side.mjs']);
  const have = new Set(['tests/frontend/helpers/harness.js', 'coral-go/pkg/frontend/static/state.js']);
  assert.equal(resolveImport('tests/frontend/a.test.js', './helpers/harness', f => have.has(f)), 'tests/frontend/helpers/harness.js');
  assert.equal(resolveImport('tests/frontend/a.test.js', '../../coral-go/pkg/frontend/static/state.js', f => have.has(f)), 'coral-go/pkg/frontend/static/state.js');
  assert.equal(resolveImport('tests/frontend/a.test.js', './nope.js', f => have.has(f)), '');
});

t('an import closure reaches any depth', () => {
  const files = { 'tests/frontend/a.test.js': "require('./helpers/h1')", 'tests/frontend/helpers/h1.js': "import './h2.js'", 'tests/frontend/helpers/h2.js': '' };
  const c = importClosures(['tests/frontend/a.test.js'], f => files[f] || '', f => f in files);
  assert.deepEqual([...c.get('tests/frontend/a.test.js')].sort(), ['tests/frontend/helpers/h1.js', 'tests/frontend/helpers/h2.js']);
});

t('Go test functions, routes and definitions', () => {
  assert.deepEqual(goTestFuncs('func TestMain(m *testing.M) {}\nfunc TestA(t *testing.T) {}\nfunc ExampleB() {}\nfunc helper() {}\nfunc FuzzC(f *testing.F) {}'), ['TestA', 'ExampleB', 'FuzzC']);
  assert.deepEqual(routesOf('\tr.Get("/api/board/{project}/messages", bh.List)\n\tr.Post("/api/x", h.Make)\n\tr.Method("PATCH", "/api/y/{id}", h.Edit)'),
    [{ method: 'GET', pattern: '/api/board/{project}/messages', handler: 'List' }, { method: 'POST', pattern: '/api/x', handler: 'Make' }, { method: 'PATCH', pattern: '/api/y/{id}', handler: 'Edit' }]);
  assert.deepEqual([...goFuncsDefined('func (h *H) List(w http.ResponseWriter) {}\nfunc plain() {}\nfunc Gen[T any](x T) {}')].sort(), ['Gen', 'List', 'plain']);
  assert.ok(routeMatches('GET', '/api/board/{project}/messages', 'GET /api/board/:/messages'));
  assert.ok(routeMatches('GET', '/api/board/{project}/messages', 'GET /api/board/coral/messages'));
  assert.ok(!routeMatches('POST', '/api/board/{project}/messages', 'GET /api/board/:/messages'));
  assert.ok(!routeMatches('GET', '/api/board/{project}', 'GET /api/board/:/messages'));
  assert.ok(routeMatches('*', '/api/files/*', 'GET /api/files/a/b'));
});

t('the recorder reads URLs into repository paths and routes', () => {
  assert.equal(repoPathOf('http://127.0.0.1:9/static/b/abc123/css/app.css?v=1'), 'coral-go/pkg/frontend/static/css/app.css');
  assert.equal(repoPathOf('http://127.0.0.1:9/static/inbox_tab.js'), 'coral-go/pkg/frontend/static/inbox_tab.js');
  assert.equal(repoPathOf('http://127.0.0.1:9/static/../etc/passwd'), ''); // URL() folds the dots: the path is outside /static/
  assert.equal(repoPathOf('http://127.0.0.1:9/static/b/x/../../css/a.css'), 'coral-go/pkg/frontend/static/css/a.css'); // folded, and still inside
  assert.equal(repoPathOf('http://127.0.0.1:9/api/sessions'), '');
  assert.equal(repoPathOf('data:text/javascript,1'), '');
  assert.equal(apiPathOf('http://127.0.0.1:9/api/sessions/7f3c2a10-1b2c-4d5e-8f90-abcdef012345/kill?x=1'), '/api/sessions/:/kill');
  assert.equal(apiPathOf('http://127.0.0.1:9/api/board/coral/tasks/42'), '/api/board/coral/tasks/:');
  assert.equal(apiPathOf('http://127.0.0.1:9/static/app.js'), '');
  assert.ok(!ranBeyondTopLevel({ functions: [{ ranges: [{ count: 1 }] }, { ranges: [{ count: 0 }] }] }));
  assert.ok(ranBeyondTopLevel({ functions: [{ ranges: [{ count: 1 }] }, { ranges: [{ count: 1 }] }] }));
});

t('changed lines and whether they are inside a function', () => {
  const diff = 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -3 +3 @@\n-  a\n+  b\n@@ -10,2 +10,0 @@\n-x\n-y\n';
  assert.deepEqual(changedLines(diff).get('x.js'), [3, 10, 11]);
  const js = ["import { a } from './a.js';", 'const LIMIT = {', '  max: 5,', '};', 'export function f(x) {', '  return x + 1;', '}', 'const g = (y) => {', '  return y;', '};', 'export class C {', '  m() { return 1; }', '}'].join('\n');
  assert.equal(insideFunctions(js, [6]), true, 'a function body');
  assert.equal(insideFunctions(js, [9]), true, 'an arrow function body');
  assert.equal(insideFunctions(js, [12]), true, 'a class body');
  assert.equal(insideFunctions(js, [7]), true, "a function's closing brace");
  assert.equal(insideFunctions(js, [3]), false, 'a top-level object is data every loader reads');
  assert.equal(insideFunctions(js, [1]), false, 'an import');
  assert.equal(insideFunctions(js, [5]), false, "a function's own line (its name, its parameters)");
  assert.equal(insideFunctions(js, [6, 3]), false, 'any top-level line makes the change top level');
});

t('the Go part', () => {
  const pkgs = {
    'm/a': { dir: 'coral-go/a', imports: [], testImports: [], embeds: [] },
    'm/b': { dir: 'coral-go/b', imports: ['m/a'], testImports: [], embeds: [] },
    'm/c': { dir: 'coral-go/c', imports: ['m/b'], testImports: [], embeds: [] },
    'm/d': { dir: 'coral-go/d', imports: [], testImports: ['m/c'], embeds: [] },
    'm/e': { dir: 'coral-go/e', imports: [], testImports: [], embeds: [] },
    'm/fe': { dir: 'coral-go/pkg/frontend', imports: [], testImports: [], embeds: ['coral-go/pkg/frontend/static/x.js'] },
    'm/routes': { dir: 'coral-go/internal/server/routes', imports: [], testImports: [], embeds: [] },
  };
  const texts = {
    'coral-go/e/e_test.go': 'func TestE1(t *testing.T) {}\nfunc TestE2(t *testing.T) {}',
    'coral-go/internal/server/routes/w_test.go': 'func TestReadsX(t *testing.T) { read("static/welcome_items.js") }',
    'coral-go/internal/server/routes/other_test.go': 'func TestOther(t *testing.T) {}',
    'coral-go/a/census_test.go': 'func TestCensus(t *testing.T) {}',
    'coral-go/e/helpers_test.go': 'func helper() {}',
  };
  const readText = f => texts[f] || '';
  const testFiles = Object.keys(texts);
  // a code change: the package, every importer at any depth, and a package whose tests import one
  let g = planGo({ files: ['coral-go/a/a.go'], pkgs, readers: {}, testFiles, readText });
  assert.deepEqual(g.whole.list(), ['coral-go/a', 'coral-go/b', 'coral-go/c', 'coral-go/d']);
  assert.match(g.whole.why.get('coral-go/c')[0], /imports a changed package \(coral-go\/a\/a\.go\)/);
  assert.match(g.whole.why.get('coral-go/d')[0], /its tests import m\/c/);
  // a test file: its own tests by name, not the package; a census file: always by name
  g = planGo({ files: ['coral-go/e/e_test.go'], pkgs, readers: {}, testFiles, readText });
  assert.deepEqual(g.whole.list(), []);
  assert.deepEqual([...g.funcs.get('coral-go/e').keys()].sort(), ['TestE1', 'TestE2']);
  assert.ok(g.funcs.get('coral-go/a').has('TestCensus'), 'a census test runs on every branch');
  // a test file with only helpers: the whole package
  g = planGo({ files: ['coral-go/e/helpers_test.go'], pkgs, readers: {}, testFiles, readText });
  assert.deepEqual(g.whole.list(), ['coral-go/e']);
  // a dashboard file: the embedding package whole; the slow routes package only the test that names it (#24471)
  g = planGo({ files: ['coral-go/pkg/frontend/static/welcome_items.js'], pkgs, readers: {}, testFiles, readText });
  assert.deepEqual(g.whole.list(), ['coral-go/pkg/frontend']);
  assert.deepEqual([...g.funcs.get('coral-go/internal/server/routes').keys()], ['TestReadsX']);
  // source_readers.json: a glob reader runs by name
  g = planGo({ files: ['coral-go/pkg/frontend/static/y.js'], pkgs, readers: { 'coral-go/e/e_test.go': ['coral-go/pkg/frontend/static/**'] }, testFiles, readText });
  assert.ok(g.funcs.get('coral-go/e').has('TestE1'));
  // go.mod: everything
  g = planGo({ files: ['coral-go/go.mod'], pkgs, readers: {}, testFiles, readText });
  assert.equal(g.whole.size, Object.keys(pkgs).length);
});

t('the browser part: the map, by where the change is', () => {
  const S = s => `tests/frontend/${s}`;
  const suites = ['a_browser.test.js', 'b_browser.test.js', 'c_browser.test.js', 'settings_html_pin_browser.test.js', 'h_browser.test.js'].map(S);
  const by = new Map([
    ['a_browser.test.js', { loaded: new Set(['coral-go/pkg/frontend/static/inbox.js']), ran: new Set(['coral-go/pkg/frontend/static/inbox.js']), api: new Set(['GET /api/board/:/tasks']) }],
    ['b_browser.test.js', { loaded: new Set(['coral-go/pkg/frontend/static/inbox.js']), ran: new Set(), api: new Set() }],
    ['c_browser.test.js', { loaded: new Set(), ran: new Set(), api: new Set() }],
  ]);
  const map = buildMap(by, { commit: 'abc' });
  const texts = {
    'coral-go/pkg/frontend/static/inbox.js': 'export function row() {\n  return 1;\n}\nexport const N = 3;',
    [S('h_browser.test.js')]: "require('./helpers/thing')",
    'coral-go/internal/server/routes/tasks.go': 'func (h *H) ListTasks(w http.ResponseWriter, r *http.Request) {}',
    [S('c_browser.test.js')]: "await click('Ignore the failed run')",
  };
  const readText = f => texts[f] || '';
  const closures = new Map([[S('h_browser.test.js'), new Set(['tests/frontend/helpers/thing.js'])]]);
  const plan = (files, diff, extra = {}) => planCdp({ files, diff, suites, map, routes: [], goDefs: new Map(), closures, readText, removed: new Map(), notes: [], ...extra });
  // inside a function: the suites that ran it
  let p = plan(['coral-go/pkg/frontend/static/inbox.js'], '+++ b/coral-go/pkg/frontend/static/inbox.js\n@@ -2 +2 @@\n');
  assert.deepEqual(p.list(), [S('a_browser.test.js'), S('settings_html_pin_browser.test.js')]);
  // at the top level: every suite that loaded it
  p = plan(['coral-go/pkg/frontend/static/inbox.js'], '+++ b/coral-go/pkg/frontend/static/inbox.js\n@@ -4 +4 @@\n');
  assert.deepEqual(p.list(), [S('a_browser.test.js'), S('b_browser.test.js'), S('settings_html_pin_browser.test.js')]);
  // a changed helper: its importers at any depth
  p = plan(['tests/frontend/helpers/thing.js'], '');
  assert.ok(p.list().includes(S('h_browser.test.js')));
  // a Go handler: the suites that called its route
  p = plan(['coral-go/internal/server/routes/tasks.go'], '', { routes: [{ method: 'GET', pattern: '/api/board/{project}/tasks', handler: 'ListTasks' }], goDefs: new Map([['coral-go/internal/server/routes/tasks.go', new Set(['ListTasks'])]]) });
  assert.ok(p.list().includes(S('a_browser.test.js')));
  // a removed label in a file the map does not cover: the net
  p = plan(['coral-go/internal/server/routes/x.go'], '', { removed: new Map([['Ignore the failed run', 'coral-go/internal/server/routes/x.go']]) });
  assert.ok(p.list().includes(S('c_browser.test.js')));
  // a removed label in a file the map covers: the map already picked its suites, the net does not grep it
  p = plan(['coral-go/pkg/frontend/static/inbox.js'], '+++ b/coral-go/pkg/frontend/static/inbox.js\n@@ -2 +2 @@\n', { removed: new Map([['Ignore the failed run', 'coral-go/pkg/frontend/static/inbox.js']]) });
  assert.ok(!p.list().includes(S('c_browser.test.js')));
});

t('the browser part: by function and CSS rule, through the lines moved since the recording', () => {
  const S = s => `tests/frontend/${s}`;
  const JS = 'coral-go/pkg/frontend/static/inbox.js', CSS = 'coral-go/pkg/frontend/static/css/inbox.css';
  const js = 'import x from "./x.js";\nexport function row() {\n  const cell = () => {\n    return 1;\n  };\n  return cell();\n}\nexport function other() {\n  return 2;\n}\n';
  const css = '.a { color: red; }\n.b { color: blue; }\n.c { color: green; }\n';
  const off = (text, needle) => text.indexOf(needle);
  const at = (text, from, to) => `${off(text, from)}-${off(text, to) + to.length}`;
  const rec = (fns, rules) => ({ loaded: new Set([JS, CSS]), ran: new Set([JS, CSS]), api: new Set(), fns: new Map([[JS, new Set(fns)]]), rules: new Map([[CSS, new Set(rules)]]) });
  const row = at(js, 'function row', '  return cell();\n}') + ':row', cell = at(js, '() => {', '  }') + ':cell', other = at(js, 'function other', '  return 2;\n}') + ':other';
  const by = new Map([
    ['a_browser.test.js', rec([row, cell], [at(css, '.a', 'red; }')])],
    ['b_browser.test.js', rec([row], [at(css, '.b', 'blue; }')])],
    ['c_browser.test.js', rec([other], [])],
    ['d_browser.test.js', rec([], [])],
  ]);
  const map = buildMap(by, { commit: 'rec', textOf: f => (f === JS ? js : f === CSS ? css : null) });
  assert.deepEqual(map.files[JS].fns.map(e => e.slice(0, 3)), [[2, 7, 'row'], [3, 5, 'cell'], [8, 10, 'other']]);
  assert.deepEqual(map.files[CSS].rules.map(e => e.slice(0, 2)), [[1, 1], [2, 2]]);
  assert.deepEqual(innermost(map.files[JS].fns, 4).slice(0, 3), [3, 5, 'cell']);
  assert.ok(JSON.parse(writeMap(map)).files[JS].fns.length === 3, 'the written map reads back');
  const suites = ['a_browser.test.js', 'b_browser.test.js', 'c_browser.test.js', 'd_browser.test.js'].map(S);
  const plan = (file, diff, toRecorded, forkJs = js) => planCdp({ files: [file], diff, suites, map, routes: [], goDefs: new Map(), closures: new Map(), readText: () => '', readBase: f => (f === JS ? forkJs : css), toRecorded, removed: new Map(), notes: [] });
  const hunk = (f, h) => `--- a/${f}\n+++ b/${f}\n${h}\n`;
  assert.deepEqual(changedBaseLines(hunk(JS, '@@ -4 +4 @@')).get(JS), [4]);
  assert.equal(changedBaseLines(`--- a/${JS}\n+++ b/${JS}\n@@ -4 +4 @@\n-    return 1; // one\n+    return 1; // the first\n`).get(JS), undefined, 'a comment-only edit touches nothing');
  assert.equal(changedBaseLines(`--- a/${JS}\n+++ b/${JS}\n@@ -3,0 +4 @@\n+// a new note\n`).get(JS), undefined, 'an added comment line touches nothing');
  assert.deepEqual(changedBaseLines(`--- a/${JS}\n+++ b/${JS}\n@@ -4 +4 @@\n-    return 1; // one\n+    return 2; // one\n`).get(JS), [4]);
  assert.deepEqual(changedBaseLines(`--- a/${JS}\n+++ b/${JS}\n@@ -4 +4 @@\n-    go('http://x/y');\n+    go('http://x/z');\n`).get(JS), [4], 'a URL in a string is code');
  assert.deepEqual(plan(JS, hunk(JS, '@@ -4 +4 @@')).list(), [S('a_browser.test.js')], 'inside cell(): only the suite that called it');
  assert.deepEqual(plan(JS, hunk(JS, '@@ -6 +6 @@')).list(), [S('a_browser.test.js'), S('b_browser.test.js')], 'in row(), outside cell()');
  assert.deepEqual(plan(JS, hunk(JS, '@@ -1 +1 @@')).list(), suites, 'the top level: every suite that loaded it');
  assert.deepEqual(plan(CSS, hunk(CSS, '@@ -2 +2 @@')).list(), [S('b_browser.test.js')], 'a rule: the suites it matched in');
  assert.deepEqual(plan(CSS, hunk(CSS, '@@ -3 +3 @@')).list(), [], 'a rule no suite matched picks none');
  // the fork point moved on since the recording: two lines were added above, so the fork point's line 6 is the recording's line 4
  const moved = lineMover('+++ b/' + JS + '\n@@ -1,0 +2,2 @@\n');
  assert.equal(moved(JS)(6), 4); assert.equal(moved(JS)(1), 1); assert.equal(moved(JS)(2), null, 'a line changed since the recording');
  assert.deepEqual(plan(JS, hunk(JS, '@@ -6 +6 @@'), moved).list(), [S('a_browser.test.js')]);
  const forkJs = js.replace('\n', '\nconst A = 1;\nconst B = 2;\n'); // the fork point's text: the two added lines are top-level constants
  assert.deepEqual(plan(JS, hunk(JS, '@@ -3 +3 @@'), moved, forkJs).list(), suites, 'a top-level line changed since the recording: every suite that loaded the file');
  const inCell = lineMover('+++ b/' + JS + '\n@@ -4 +4 @@\n'); // the recording's line 4 (in cell) changed since: lines 3 and 5 around it are still cell's
  assert.deepEqual(plan(JS, hunk(JS, '@@ -4 +4 @@'), inCell).list(), [S('a_browser.test.js')], 'a line changed since the recording, between two lines of one function: that function');
  assert.equal(lineMover('+++ b/' + JS + '\n@@ -3,2 +2,0 @@\n')(JS)(5), 7, 'two lines deleted since the recording');
});

t('a common word is left out of the net, a specific name never', () => {
  const suites = Array.from({ length: 100 }, (_, i) => `s${i}_browser.test.js`);
  const readText = () => 'length artifact-viewer-close';
  assert.equal(noisyLimit(100), 40);
  const notes = [];
  const picks = { added: new Set(), add(s) { this.added.add(s); } };
  grepSuites(picks, suites, readText, new Map([['length', 'x.js']]), () => 'r', notes);
  assert.equal(picks.added.size, 0);
  assert.match(notes[0], /too common/);
  grepSuites(picks, suites, readText, new Map([['artifact-viewer-close', 'x.js']]), () => 'r', notes);
  assert.equal(picks.added.size, 100, 'a removed class is specific: every suite that names it runs');
  assert.ok(GENERIC.test('aria-label') && GENERIC.test('New agent') && GENERIC.test('text/markdown') && !GENERIC.test('ir-row-name') && !GENERIC.test('Ignore the failed run of'));
});

t('the node part', () => {
  const p = planNode({ files: ['coral-go/pkg/frontend/static/welcome_items.js'], nodeSuitesList: ['tests/frontend/x.test.mjs', 'tests/frontend/y.test.mjs', 'tests/frontend/prose_census.test.mjs', 'tests/frontend/z.test.mjs'],
    readers: { 'tests/frontend/z.test.mjs': ['coral-go/pkg/frontend/static/*.js'] }, closures: new Map([['tests/frontend/x.test.mjs', new Set(['coral-go/pkg/frontend/static/welcome_items.js'])]]), readText: () => '' });
  assert.deepEqual(p.list(), ['tests/frontend/prose_census.test.mjs', 'tests/frontend/x.test.mjs', 'tests/frontend/z.test.mjs']);
});

t('always: census, golden and pin names', () => {
  for (const yes of ['settings_html_pin_browser.test.js', 'prose_census.test.mjs', 'task_list_golden_browser.test.js', 'walk65_batch_pins.test.mjs', 'hub_shell_census_test.go']) assert.ok(ALWAYS.test(yes), yes);
  for (const no of ['artifact_pinned_cleanup.test.mjs', 'toast_pinned_bar_browser.test.js', 'spinner_browser.test.js']) assert.ok(!ALWAYS.test(no), no);
});

t('the map: suite lists read back', () => {
  const by = new Map();
  for (let i = 0; i < 30; i++) by.set(`s${String(i).padStart(2, '0')}`, { loaded: new Set(['app.js', ...(i < 25 ? ['inbox.js'] : [])]), ran: new Set(i < 3 || i === 7 ? ['inbox.js'] : []), api: new Set([`GET /api/board/team-mx${i}a/tasks`]) });
  const map = buildMap(by);
  assert.equal(map.files['app.js'].loaded, '*', 'every suite is "*"');
  assert.equal(expand(map, map.files['app.js'].loaded).size, 30);
  assert.equal(map.files['inbox.js'].loaded, '0-24');
  assert.equal(map.files['inbox.js'].ran, '0-2,7');
  assert.deepEqual([...expand(map, map.files['inbox.js'].ran, map.files['inbox.js'].loaded)].sort(), ['s00', 's01', 's02', 's07']);
  assert.deepEqual(Object.keys(map.api), ['GET /api/board/:/tasks'], "a made-up board name folds to ':'");
});

t('long commands are split', () => {
  assert.deepEqual(chunk(['aaaa', 'bbbb', 'cccc'], 15).map(g => g.length), [1, 1, 1]);
  assert.deepEqual(chunk(['a', 'b'], 100), [['a', 'b']]);
});

t('a name goes to the shell as one word, and a revision never as an option', () => {
  const sh = cmd => execFileSync('sh', ['-c', cmd], { encoding: 'utf8' });
  for (const name of ["a b.test.mjs", "it's.test.mjs", 'x$(touch y).test.mjs', 'q"`;|&.mjs']) {
    assert.equal(sh(`printf %s ${shq(name)}`), name, `one word: ${name}`);
    // the node part quotes twice: the for list holds the command, sh -c runs it
    assert.equal(sh(`for c in ${shq(`printf %s ${shq(name)}`)}; do sh -c "$c"; done`), name, `through the loop: ${name}`);
  }
  assert.throws(() => revArg('--output=x'), /does not start with "-"/);
  assert.equal(revArg('origin/main'), 'origin/main');
});

console.log(`test_branch_plan: ${n} checks passed`);
