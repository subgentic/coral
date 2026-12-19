// Every suite in this folder has exactly one runner (see suites.mjs), so none is silently skipped (#3405).
//   node suite_census.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifySuites, problems, namesSuite, withoutManual } from './suites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// The real folder: no problems.
const c = classifySuites(here);
assert.deepEqual(problems(c), [], problems(c).join('\n'));
assert.ok(c.cdp.length > 0 && c.node.includes('suite_census.test.mjs'));
// A suite marked `// cdp-manual:` is in no list a full run is built from (task #25765), and every file with the marker is in `manual`.
for (const f of fs.readdirSync(here).filter(n => /\.test\.(js|mjs)$/.test(n) && !n.startsWith('._'))) {
  const marked = /^\/\/ cdp-manual: .+$/m.test(fs.readFileSync(path.join(here, f), 'utf8').split('\n').slice(0, 40).join('\n'));
  if (marked) {
    assert.ok(f in c.manual, `${f} is marked manual but classifySuites does not list it in manual`);
    assert.ok(!c.cdp.includes(f) && !c.server.includes(f) && !c.node.includes(f), `${f} is marked manual but a full run would select it`);
  } else assert.ok(!(f in c.manual), `${f} is in manual without the marker`);
}
assert.ok(Object.keys(c.manual).length >= 1 && 'polled_screen_scroll_sweep_browser.test.js' in c.manual, 'the sweep stays manual');
assert.deepEqual(Object.keys(c.manual).filter(f => !fs.existsSync(path.join(here, f))), [], 'manual names a file that is not there');

// A fake folder: each kind of problem is reported.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-census-'));
try {
  const write = (f, s = '') => fs.writeFileSync(path.join(tmp, f), s);
  write('cloud_checks.txt', '# a comment\nnpm run lint\nnode plain.test.js\nnode both_browser.test.js\nnode gone.test.mjs\n');
  write('plain.test.js');
  write('named_browser.test.mjs');
  // Split so this file itself doesn't contain the phrase (it would then count as a CDP suite too).
  write('imports.test.js', `const CDP = require('chrome-remote-${'interface'}');`);
  write('both_browser.test.js');
  write('orphan.test.js', '// no runner');
  write('agent_task_cli.test.js');
  write('probe_browser.test.js', '// the probe\n// cdp-manual: run it by hand with --only probe\n');
  write('late_browser.test.js', Array(45).fill('//').join('\n') + '\n// cdp-manual: too late to count\n');
  write('helper.js', '// not a suite');
  write('._x.test.js', 'AppleDouble bytes'); // a Mac tarball's metadata file: not a suite, changes nothing
  write('._y_browser.test.js', 'AppleDouble bytes');
  const f = classifySuites(tmp);
  assert.deepEqual(f.node, ['plain.test.js']);
  assert.deepEqual(f.cdp, ['imports.test.js', 'late_browser.test.js', 'named_browser.test.mjs']);
  assert.deepEqual(f.manual, { 'probe_browser.test.js': 'run it by hand with --only probe' });
  assert.equal(f.cdpByName, 2);
  assert.deepEqual(f.server, ['agent_task_cli.test.js']);
  assert.deepEqual(f.unclassified, ['orphan.test.js']);
  assert.deepEqual(f.conflicts, ['both_browser.test.js (cdp + node)']);
  assert.deepEqual(f.missing, ['gone.test.mjs']);
  assert.equal(problems(f).length, 3);
  // a list handed to an author leaves the manual suite out, in any of the three ways a list names a suite (task #27920)
  assert.deepEqual(withoutManual(tmp, ['tests/frontend/probe_browser.test.js', 'named_browser.test.mjs']), { kept: ['named_browser.test.mjs'], manual: ['tests/frontend/probe_browser.test.js'] });
  assert.deepEqual(withoutManual(tmp, ['probe_browser', 'late_browser']).manual, ['probe_browser'], 'a bare name, as --only takes it');
  // the runner adds a manual suite back only for an --only entry that names it exactly, never by a substring of a broad list
  for (const e of ['probe', 'probe_browser', 'probe_browser.test.js']) assert.ok(namesSuite(e, 'probe_browser.test.js'), e);
  for (const e of ['prob', 'browser', 'probe_', '']) assert.ok(!namesSuite(e, 'probe_browser.test.js'), `"${e}" does not name it`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`PASS suite census: ${c.cdp.length} CDP, ${c.server.length} server, ${c.node.length} node; none unclassified`);
