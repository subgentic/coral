// The page's long timers must not keep a node test alive after its checks (task #27576, goal #460): render.js's module-level 30 s timer (#26921) made 32 test:cloud
// checks idle 30 s each (1323 s run, 986 s of it waiting, task #27566). helpers/app_timers.mjs un-refs a timer of 10 s or more that the page's code starts; this checks
// (1) which timers it un-refs, (2) that a real jsdom test importing render.js ends in seconds, and (3) that every test:cloud check loads it.
//   node app_timers.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from './helpers/child_process.js';
import { LONG_MS, calledFromApp } from './helpers/app_timers.mjs';
import { checkEnv, APP_TIMERS } from './run_cloud_checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// 1. Which timers: a long one the page starts is un-ref'd; a short timeout, and any timer the test starts itself, stay ref'd (a test waiting on its own timer keeps waiting).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-timers-'));
try {
  const page = path.join(tmp, 'coral-go', 'pkg', 'frontend', 'static');
  fs.mkdirSync(page, { recursive: true });
  fs.writeFileSync(path.join(page, 'page_timers.js'), 'export const later = ms => setTimeout(() => {}, ms);\nexport const every = ms => setInterval(() => {}, ms);\n');
  const m = await import(pathToFileURL(path.join(page, 'page_timers.js')).href);
  const made = [];
  const keep = t => (made.push(t), t);
  assert.equal(keep(m.later(30000)).hasRef(), false, 'a 30 s timer the page starts does not hold node open');
  assert.equal(keep(m.every(30000)).hasRef(), false, 'nor a 30 s interval');
  assert.equal(keep(m.every(1000)).hasRef(), false, 'the Teams path Hub join display clock does not hold node open (#27886)');
  assert.equal(keep(setInterval(() => {}, 1000)).hasRef(), true, "the test's own short interval stays ref'd");
  assert.equal(keep(m.later(LONG_MS)).hasRef(), false, `${LONG_MS} ms is long`);
  assert.equal(keep(m.later(LONG_MS - 1)).hasRef(), true, 'a short page timer stays as it is');
  assert.equal(keep(setTimeout(() => {}, 30000)).hasRef(), true, "the test's own long timer stays ref'd");
  for (const t of made) { clearTimeout(t); clearInterval(t); }
  assert.equal(typeof (await import('node:util')).promisify(setTimeout), 'function', 'util.promisify(setTimeout) still works');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
assert.equal(calledFromApp('Error\n    at wrapped (x)\n    at file:///C:/a/coral-go/pkg/frontend/static/render.js:167:1'), true, 'a Windows file URL');
assert.equal(calledFromApp('Error\n    at wrapped (x)\n    at C:\\a\\coral-go\\pkg\\frontend\\static\\render.js:167:1'), true, 'a Windows path');
assert.equal(calledFromApp('Error\n    at wrapped (x)\n    at file:///a/tests/frontend/x.test.mjs:3:1\n    at file:///a/coral-go/pkg/frontend/static/render.js:1:1'), false, 'only the frame that called counts');

// 2. A real Teams render (render.js's 30 s timeout and Hub join's 1 s interval) ends in seconds with and without the runner's NODE_OPTIONS.
const probe = `await import('./live_list_compact_ask.test.mjs'); console.log('imported');`; // real desktop Teams render, including its page-owned 1 s Hub join interval (#27886)
for (const env of [{ ...process.env, NODE_OPTIONS: '' }, checkEnv({ ...process.env, NODE_OPTIONS: '' })]) {
  const start = Date.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: here, encoding: 'utf8', env, timeout: 25000 });
  const secs = (Date.now() - start) / 1000;
  assert.ok(secs < 15 && !r.signal, `a jsdom test that imports render.js ran ${secs.toFixed(1)} s${r.signal ? ' and was killed' : ''}: a page timer holds node open`);
  assert.equal(r.status, 0, `the probe ran: ${r.stderr}`);
  assert.match(r.stdout, /imported/);
}

// 3. Every test:cloud check loads it: the runner's environment adds it once, beside any NODE_OPTIONS already set.
assert.equal(checkEnv({ NODE_OPTIONS: '' }).NODE_OPTIONS, `--import ${APP_TIMERS}`);
assert.equal(checkEnv({ NODE_OPTIONS: '--max-old-space-size=4096' }).NODE_OPTIONS, `--max-old-space-size=4096 --import ${APP_TIMERS}`);
assert.equal(checkEnv(checkEnv({})).NODE_OPTIONS, `--import ${APP_TIMERS}`, 'not added twice');

console.log('PASS app timers: the page\'s long timers do not keep a node test alive');
