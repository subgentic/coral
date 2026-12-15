// The affected-suites finder (#17652): a diff that rewords text lists the suites that still assert the old words, and leaves out the ones that do not; a changed helper lists its importers.
import { spawnSync } from './helpers/child_process.js';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { removedTokens, affected, tokensOf, revArg, escapeRe } from './affected_suites.mjs';

const diff = `diff --git a/coral-go/pkg/frontend/static/modes.js b/coral-go/pkg/frontend/static/modes.js
--- a/coral-go/pkg/frontend/static/modes.js
+++ b/coral-go/pkg/frontend/static/modes.js
@@ -3 +3 @@
-const hint = 'Auto mode decides for you';
+const hint = 'Auto mode asks first';
-const keep = 'Stays the same';
+const keep = 'Stays the same'; // note
diff --git a/tests/frontend/helpers/wait.js b/tests/frontend/helpers/wait.js
--- a/tests/frontend/helpers/wait.js
+++ b/tests/frontend/helpers/wait.js
@@ -1 +1 @@
-x
+y
diff --git a/tests/frontend/own_browser.test.js b/tests/frontend/own_browser.test.js
--- a/tests/frontend/own_browser.test.js
+++ b/tests/frontend/own_browser.test.js
@@ -1 +1 @@
-'Auto mode decides for you'
+'Auto mode asks first'
`;
const t = removedTokens(diff);
assert.deepEqual([...t.tokens.keys()], ['Auto mode decides for you'], 'the reworded string is removed; the unchanged one and the test file are not');
assert.deepEqual(t.helpers, ['tests/frontend/helpers/wait.js']);
const suites = new Map([
    ['tests/frontend/cli_dialogs_browser.test.js', "assert(text.includes('Auto mode decides for you'))"],
    ['tests/frontend/other_browser.test.js', "const { coralReady } = require('./helpers/wait');"],
    ['tests/frontend/unrelated_browser.test.js', "assert(1)"],
]);
const hit = affected(t, suites);
assert.deepEqual([...hit.keys()], ['tests/frontend/cli_dialogs_browser.test.js', 'tests/frontend/other_browser.test.js'], 'the asserting suite and the helper importer; not the unrelated one');
assert.match(hit.get('tests/frontend/other_browser.test.js')[0], /imports tests\/frontend\/helpers\/wait\.js/);
assert.deepEqual(tokensOf('<button class="btn btn-small sched-more-btn" aria-label="More for x">Turn off now</button>').sort(), ['More for x', 'Turn off now', 'btn btn-small sched-more-btn', 'btn-small', 'sched-more-btn'].filter(s => s.length >= 6).sort());
// #16357: the diff removed 'Everything, with safety checks.' and two suites said it lower-cased inside a longer sentence
const re = affected({ tokens: new Map([['Everything, with safety checks.', 'permission_flags.js']]), helpers: [] }, new Map([['tests/frontend/a_browser.test.js', "'Auto mode: everything, with safety checks.'"]]));
assert.deepEqual([...re.keys()], ['tests/frontend/a_browser.test.js'], 'a case difference and a longer sentence still match');
// Security on #17652 (#17737): a revision that starts with '-' is refused (git would take it as an option), and a helper's name is a literal inside the RegExp
assert.throws(() => revArg('--output=/tmp/x'), /refusing/);
assert.throws(() => revArg('-p'), /refusing/);
assert.equal(revArg('origin/main'), 'origin/main');
assert.equal(revArg(undefined), undefined);
assert.equal(escapeRe('a.b(c)+[d]'), 'a\\.b\\(c\\)\\+\\[d\\]');
const odd = affected({ tokens: new Map(), helpers: ['tests/frontend/helpers/wa(it.js'] }, new Map([['tests/frontend/x_browser.test.js', "require('./helpers/wa(it')"], ['tests/frontend/y_browser.test.js', "require('./helpers/wait')"]]));
assert.deepEqual([...odd.keys()], ['tests/frontend/x_browser.test.js'], 'a helper name with a regexp character neither throws nor matches loosely');
const bad = spawnSync(process.execPath, [fileURLToPath(new URL('./affected_suites.mjs', import.meta.url)), '--output=/tmp/affected-should-not-exist'], { encoding: 'utf8' });
assert.equal(bad.status, 2, 'the script exits 2 on an option-shaped revision'); assert.match(bad.stderr, /refusing/);
console.log('PASS the affected-suites finder lists what a reworded string breaks');

// A removed bare word in a Go file is not a page string (task #25343: "success" listed 96 browser suites for a Go-only change); a message and a machine code still are.
{
  const goDiff = `--- a/coral-go/internal/board/task_workflow.go
+++ b/coral-go/internal/board/task_workflow.go
@@ -1,3 +1,3 @@
-	outcome := "success"
-	code := "session_token_required"
-	msg := "Task output names are checked"
+	outcome := "ok"
+	code := "token_gone"
+	msg := "Outputs are checked"
`;
  assert.deepEqual([...removedTokens(goDiff).tokens.keys()].sort(), ['Task output names are checked', 'session_token_required'], 'a Go diff keeps messages and codes and drops the bare word');
  const jsDiff = goDiff.replaceAll('.go', '.js');
  assert.ok(removedTokens(jsDiff).tokens.has('success'), 'a .js file keeps every token: the rule is for Go only');
}
{
  // task #25838: a removed JS method call is no CSS selector. ".append(" with a "{" later on the line (subject({ ... })) read as the class "append" and listed 557 suites
  const callDiff = `--- a/coral-go/pkg/frontend/static/goal_decisions.js
+++ b/coral-go/pkg/frontend/static/goal_decisions.js
@@ -1,3 +1,1 @@
-                group.append(...taskRows(st.tasks, subject({ goalTitle: g.title, files: st.items })));
-    const box = el('div', 'goal-decision-gone'); box.id = 'goal-decision-old-id';
-.goal-decision-stale .ir-row:hover, .goal-decision-old[data-x="y"] > p { color: red; }
+                group.hidden = !expanded;
`;
  const got = removedTokens(callDiff).tokens;
  for (const word of ['append', 'taskRows', 'subject']) assert.ok(!got.has(word), `a removed call ".${word}(" is not a selector token`);
  for (const t of ['goal-decision-gone', 'goal-decision-old-id', 'goal-decision-stale', 'goal-decision-old']) assert.ok(got.has(t), `a distinctive class, id or selector still counts: ${t}`);
  const suites = new Map([['tests/frontend/a_browser.test.js', 'el.append(x); arr.push(y)'], ['tests/frontend/b_browser.test.js', "await page.$('#goal-decision-old-id')"]]);
  assert.deepEqual([...affected(removedTokens(callDiff), suites).keys()], ['tests/frontend/b_browser.test.js'], 'only the suite that names the removed id is listed, not every suite that calls append');
  assert.deepEqual(tokensOf('.cni-note, .cni-only-reject .cni-answer:hover { color: red }').sort(), ['cni-answer', 'cni-note', 'cni-only-reject'], 'a CSS rule line still yields its classes');
  assert.ok(tokensOf("const to = row.querySelector(`tr[data-key=\"${k}\"] .dt-primary, .sl-row .ir-name`); if (to) {").includes('dt-primary'), 'a class in a querySelector string still counts');
  assert.ok(!tokensOf("load('goal_ledger_rows.js', { fresh: true })").includes('ledger_rows'), 'a file name in a string is no class');
  assert.deepEqual(tokensOf('.goal-row:not(.is-folded) > .goal-head:has(.ir-side) { gap: 4px }').sort(), ['goal-head', 'goal-row', 'ir-side', 'is-folded'], 'a selector with :not() or :has() still yields its classes');
}
console.log('ok affected_suites (method calls are not selectors, task #25838)');

// Task #26672: a common UI word ("Waiting") removed from server_ssh_setup.js lists the SSH suites, not every suite that says the word.
{
  const { commonWord, pageWords } = await import('./affected_suites.mjs');
  assert.ok(commonWord('Waiting') && !commonWord('Waiting for the key') && !commonWord('waiting') && !commonWord('session_token_required'), 'only one capitalised word is a common word');
  assert.deepEqual(pageWords('coral-go/pkg/frontend/static/server_ssh_setup.js'), ['server_ssh_setup', 'ssh']);
  const tk = { tokens: new Map([['Waiting', 'coral-go/pkg/frontend/static/server_ssh_setup.js']]), helpers: [] };
  const hit = affected(tk, new Map([
    ['tests/frontend/a11y_130_browser.test.js', "assert(label === 'Waiting')"],
    ['tests/frontend/active_teams_browser.test.js', "'Waiting for a reply'"],
    ['tests/frontend/server_ssh_setup_windows_browser.test.js', "require('../pkg/frontend/static/server_ssh_setup.js'); 'Waiting'"],
    ['tests/frontend/computer_ssh_browser.test.js', "await openSsh(); expect('Waiting')"],
  ]));
  assert.deepEqual([...hit.keys()], ['tests/frontend/server_ssh_setup_windows_browser.test.js', 'tests/frontend/computer_ssh_browser.test.js'], 'the SSH suites, not a11y_* or active_teams');
  const msg = affected({ tokens: new Map([['Waiting for the key', 'coral-go/pkg/frontend/static/server_ssh_setup.js']]), helpers: [] }, new Map([['tests/frontend/a11y_130_browser.test.js', "'Waiting for the key'"]]));
  assert.equal(msg.size, 1, 'a whole message still matches any suite that says it');
  console.log('PASS a common word maps to the suites of its own page');
}
