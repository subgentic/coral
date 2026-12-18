// The CDP runner's queue order (#3916): longest first from recorded durations; CI's parts of about equal recorded time (#4605); a suite with no recorded duration counts as the median; ties,
// and a missing or broken durations file, keep alphabetical order; durations come from a results.json's passing first attempts.
//   node suite_order.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { durationsFile, runDurations, loadDurations, orderLongestFirst, durationsFromResults, partsByDuration } from './suite_order.mjs';

const tests = ['a.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'e.test.js', 'f.test.js'];
assert.deepEqual(orderLongestFirst(tests, {}), tests, 'no durations: alphabetical');
assert.deepEqual(orderLongestFirst(tests, { 'b.test.js': 'slow', 'zzz': 5 }), tests, 'no usable numbers: alphabetical');
assert.deepEqual(orderLongestFirst(tests, { 'a.test.js': 1, 'b.test.js': 9, 'c.test.js': 4, 'd.test.js': 4, 'e.test.js': 20, 'f.test.js': 2 }),
    ['e.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'f.test.js', 'a.test.js'], 'longest first, ties alphabetical');
// c has no recorded duration: it counts as the median of the known ones (here 4), so it sits between the 9 and the 2.
assert.deepEqual(orderLongestFirst(tests, { 'a.test.js': 1, 'b.test.js': 9, 'd.test.js': 4, 'e.test.js': 20, 'f.test.js': 2 }),
    ['e.test.js', 'b.test.js', 'c.test.js', 'd.test.js', 'f.test.js', 'a.test.js'], 'an unrecorded suite counts as the median');
assert.deepEqual(orderLongestFirst(['x.test.js'], { 'x.test.js': 3 }), ['x.test.js']);
const input = tests.slice(); orderLongestFirst(input, { 'f.test.js': 99 });
assert.deepEqual(input, tests, 'the input array is not changed');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-order-'));
// #14722: a Windows run reads suite_durations.windows.json when it is there; every other platform, and Windows without the file, reads suite_durations.json.
assert.equal(durationsFile(dir, 'win32'), path.join(dir, 'suite_durations.json'), 'Windows without its own file: the shared one');
fs.writeFileSync(path.join(dir, 'suite_durations.windows.json'), '{}');
assert.equal(durationsFile(dir, 'win32'), path.join(dir, 'suite_durations.windows.json'), 'Windows with its own file reads it');
assert.equal(durationsFile(dir, 'linux'), path.join(dir, 'suite_durations.json'), 'Linux never reads the Windows file');
assert.equal(durationsFile(dir, 'darwin'), path.join(dir, 'suite_durations.json'), 'the Mac never reads the Windows file');
fs.unlinkSync(path.join(dir, 'suite_durations.windows.json'));
// Task #27620: the Windows file lags the suites (refreshed 12-05, 1748 of about 2740), and a suite missing from it counted as the median (2.7 s), so
// windows-tests part 7 got a 154 s suite and five more of 40 to 74 s 'for free' and hit its 45-min limit. On Windows a suite missing from the Windows
// file takes its Linux time; one in both takes the Windows time; other platforms read only the shared file.
fs.writeFileSync(path.join(dir, 'suite_durations.json'), JSON.stringify({ 'new.test.js': 150, 'both.test.js': 10 }));
assert.deepEqual(runDurations(dir, 'win32'), { 'new.test.js': 150, 'both.test.js': 10 }, 'Windows without its own file: the shared times');
fs.writeFileSync(path.join(dir, 'suite_durations.windows.json'), JSON.stringify({ 'both.test.js': 14, 'win.test.js': 3 }));
assert.deepEqual(runDurations(dir, 'win32'), { 'new.test.js': 150, 'both.test.js': 14, 'win.test.js': 3 }, 'Windows: its own times, the Linux time for a suite missing from them');
assert.deepEqual(runDurations(dir, 'linux'), { 'new.test.js': 150, 'both.test.js': 10 }, 'Linux reads only the shared file');
fs.unlinkSync(path.join(dir, 'suite_durations.windows.json')); fs.unlinkSync(path.join(dir, 'suite_durations.json'));
try {
    assert.deepEqual(loadDurations(path.join(dir, 'missing.json')), {}, 'a missing file is no durations');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{not json'); assert.deepEqual(loadDurations(path.join(dir, 'bad.json')), {}, 'a broken file is no durations');
    fs.writeFileSync(path.join(dir, 'arr.json'), '[1,2]'); assert.deepEqual(loadDurations(path.join(dir, 'arr.json')), {}, 'an array is not durations');
    fs.writeFileSync(path.join(dir, 'ok.json'), '{"a.test.js": 2.5}'); assert.deepEqual(loadDurations(path.join(dir, 'ok.json')), { 'a.test.js': 2.5 });
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

assert.deepEqual(durationsFromResults([
    { test: 'a.test.js', attempts: [{ status: 'pass', secs: '12.34' }] },
    { test: 'b.test.js', attempts: [{ status: 'fail', secs: '3.0' }, { status: 'pass', secs: '9.0' }] }, // failed first: not a duration
    { test: 'c.test.js', attempts: [{ status: 'timeout', secs: '120.0' }] },
    { test: 'strict: d.test.js', attempts: [{ status: 'pass', secs: '1.04' }] }, // the strict phase's run is not the queue's
    { test: 'sequence: a.test.js > b.test.js', attempts: [] },
    { test: 'e.test.js', attempts: [{ status: 'pass', secs: 'x' }] },
    null,
]), { 'a.test.js': 12.3 }, 'main-queue passing first attempts only, one decimal');
assert.deepEqual(durationsFromResults({ results: [{ test: 'z.test.js', attempts: [{ status: 'pass', secs: '2' }] }] }), { 'z.test.js': 2 }, 'a { results } wrapper works');
assert.deepEqual(durationsFromResults(null), {});

// CI's --part K/N (#4605): every suite in exactly one part, parts of about equal time, the same split on every call.
assert.deepEqual(partsByDuration(tests, {}, 3), [['a.test.js', 'd.test.js'], ['b.test.js', 'e.test.js'], ['c.test.js', 'f.test.js']],
    'no durations: the K-th of every N in name order, as before');
// e (20) to part 1, b (9) to part 2, c (4) to part 3, d (4) to part 3 (4 < 9), f (2) to part 3 (8 < 9), a (1) to part 2 (9 < 10).
assert.deepEqual(partsByDuration(tests, { 'a.test.js': 1, 'b.test.js': 9, 'c.test.js': 4, 'd.test.js': 4, 'e.test.js': 20, 'f.test.js': 2 }, 3),
    [['e.test.js'], ['b.test.js', 'a.test.js'], ['c.test.js', 'd.test.js', 'f.test.js']], 'longest first into the lightest part');
// c is unrecorded and counts as the median (4), exactly as in the queue order.
assert.deepEqual(partsByDuration(tests, { 'a.test.js': 1, 'b.test.js': 9, 'd.test.js': 4, 'e.test.js': 20, 'f.test.js': 2 }, 3),
    [['e.test.js'], ['b.test.js', 'a.test.js'], ['c.test.js', 'd.test.js', 'f.test.js']], 'an unrecorded suite counts as the median');
{
    // A realistic spread: 290 suites, 6 parts. Each suite once, and no part more than 5% over the even share.
    const many = Array.from({ length: 290 }, (_, i) => `s${String(i).padStart(3, '0')}.test.js`);
    const durs = {}; many.forEach((t, i) => { if (i % 7) durs[t] = 0.5 + ((i * 37) % 97) / 3; });
    const parts = partsByDuration(many, durs, 6);
    assert.deepEqual(parts.flat().sort(), many, 'every suite in exactly one part');
    const known = Object.values(durs).sort((a, b) => a - b), med = known[Math.floor(known.length / 2)];
    const sum = p => p.reduce((s, t) => s + (t in durs ? durs[t] : med), 0);
    const share = parts.reduce((s, p) => s + sum(p), 0) / 6;
    for (const p of parts) assert.ok(sum(p) <= share * 1.05, `a part has ${sum(p).toFixed(1)} s against an even share of ${share.toFixed(1)} s`);
    assert.deepEqual(partsByDuration(many, durs, 6), parts, 'the same split on every call');
    assert.deepEqual(partsByDuration(many, durs, 1), [orderLongestFirst(many, durs)], 'one part is every suite');
}
console.log('suite_order: ok');
