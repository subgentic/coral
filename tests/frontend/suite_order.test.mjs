// The CDP runner's queue order (#3916): longest first from recorded durations; CI's parts of about equal recorded time (#4605); a suite with no recorded duration counts as the median; ties,
// and a missing or broken durations file, keep alphabetical order; durations come from a results.json's passing first attempts.
//   node suite_order.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { durationsFile, loadDurations, orderLongestFirst, durationsFromResults, partsByDuration, fixedParts, hashPart, loadGateParts, manifestOf } from './suite_order.mjs';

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

// Fixed gate parts (task #27573): with a manifest, taking a suite out or adding one moves no other suite; v2.1.50 lost two gates when
// removing two suites re-cut every part by recorded time (#27568).
{
    const names = Array.from({ length: 60 }, (_, i) => `s${String(i).padStart(2, '0')}.test.js`);
    const durs = Object.fromEntries(names.map((t, i) => [t, (i * 37) % 23 + 1]));
    const n = 4;
    const manifest = manifestOf(partsByDuration(names, durs, n), n);
    const partOf = split => Object.fromEntries(split.flatMap((p, k) => p.map(t => [t, k + 1])));
    const base = partOf(fixedParts(names, durs, n, manifest));
    assert.deepEqual(base, manifest.suites, 'with a manifest every listed suite is in its stored part');
    assert.equal(Object.keys(base).length, names.length, 'every suite in exactly one part');
    // The old rule moves suites when one is removed; the fixed one does not.
    const fewer = names.filter(t => t !== 's07.test.js' && t !== 's31.test.js');
    const oldMoved = Object.entries(partOf(partsByDuration(fewer, durs, n))).filter(([t, k]) => partOf(partsByDuration(names, durs, n))[t] !== k).length;
    assert.ok(oldMoved > 0, 'by recorded time, removing two suites moves others (the v2.1.50 reshuffle this fixes)');
    const after = partOf(fixedParts(fewer, durs, n, manifest));
    for (const t of fewer) assert.equal(after[t], base[t], `${t} stays in its part when two suites are removed`);
    // A new suite goes to the part its name hashes to and moves nothing; changed durations move nothing either.
    const more = [...names, 'zz_new.test.js'].sort();
    const added = partOf(fixedParts(more, { ...durs, 'zz_new.test.js': 500, 's00.test.js': 900 }, n, manifest));
    assert.equal(added['zz_new.test.js'], hashPart('zz_new.test.js', n), 'an unlisted suite goes to its name hash part');
    for (const t of names) assert.equal(added[t], base[t], `${t} stays in its part when a suite is added and durations change`);
    // Each part keeps the order of the input; a manifest for another number of parts (Windows' 8) falls back to the split by time.
    for (const p of fixedParts(names, durs, n, manifest)) assert.deepEqual(p, names.filter(t => p.includes(t)), 'a part keeps the input order');
    assert.deepEqual(fixedParts(names, durs, 3, manifest), partsByDuration(names, durs, 3), 'a manifest for 4 parts is not used for 3');
    assert.deepEqual(fixedParts(names, durs, n, null), partsByDuration(names, durs, n), 'no manifest: by recorded time, as before');
    for (const t of names) { const k = hashPart(t, 12); assert.ok(Number.isInteger(k) && k >= 1 && k <= 12); assert.equal(hashPart(t, 12), k, 'the hash depends on the name alone'); }
    // A malformed manifest is not used.
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-parts-'));
    try {
        const w = (name, v) => { const f = path.join(d2, name); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); return f; };
        assert.equal(loadGateParts(path.join(d2, 'missing.json')), null);
        assert.equal(loadGateParts(w('a.json', '{x')), null);
        assert.equal(loadGateParts(w('b.json', { parts: 4, suites: { 'a.test.js': 5 } })), null, 'a part beyond N');
        assert.equal(loadGateParts(w('c.json', { parts: 4, suites: { 'a.test.js': 0 } })), null, 'part 0');
        assert.equal(loadGateParts(w('d.json', { parts: 4, suites: [] })), null, 'suites must be an object');
        assert.deepEqual(loadGateParts(w('e.json', { parts: 4, suites: { 'a.test.js': 2 } })), { parts: 4, suites: { 'a.test.js': 2 } });
    } finally { fs.rmSync(d2, { recursive: true, force: true }); }
    // The checked-in manifest, when there is one, is well formed and made for the gate's number of parts.
    const real = path.join(import.meta.dirname, 'gate_parts.json');
    if (fs.existsSync(real)) {
        const m = loadGateParts(real);
        assert.ok(m, 'gate_parts.json is well formed');
        const yml = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'cdp-gate.yml'), 'utf8');
        const matrixParts = (yml.match(/name: "part \d+\/(\d+)"/g) || []).length;
        assert.equal(m.parts, matrixParts, `gate_parts.json is for ${m.parts} parts and cdp-gate.yml has ${matrixParts}`);
    }
}
console.log('suite_order fixed parts: ok');
