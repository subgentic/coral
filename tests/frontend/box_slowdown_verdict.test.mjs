// busyVerdict (helpers/box_slowdown.js), the Inbox Goals busy suites' budget over their runs (task #27979): one run stretched by a box burst passes, a slower page fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { busyVerdict } = createRequire(import.meta.url)('./helpers/box_slowdown.js');
const runs = (...ms) => ms.map(maxTask => ({ maxTask, budget: 200 }));

test('one run stretched past the budget by the box passes (mini 211/70/73, epoch 226/80/75 on 2026-12-19)', () => {
    assert.equal(busyVerdict(runs(211, 70, 73)).ok, true);
    assert.equal(busyVerdict(runs(75, 226, 80)).ok, true);
});
test('a refresh over 200 ms in most runs fails at the plain budget', () => {
    assert.equal(busyVerdict(runs(210, 205, 70)).ok, false);
    assert.equal(busyVerdict(runs(201, 230, 260)).ok, false);
});
test('any run over twice its budget fails, even with the others quick', () => {
    const v = busyVerdict(runs(70, 401, 72));
    assert.equal(v.ok, false);
    assert.equal(v.over.length, 1);
});
test('the budget each run carries (scaled by the box) is what the median is taken against', () => {
    assert.equal(busyVerdict([{ maxTask: 300, budget: 320 }, { maxTask: 310, budget: 330 }, { maxTask: 90, budget: 200 }]).ok, true);
    assert.equal(busyVerdict([{ maxTask: 300, budget: 280 }, { maxTask: 310, budget: 300 }, { maxTask: 90, budget: 200 }]).ok, false);
});
test('an even count takes the upper middle, and no runs is not a pass', () => {
    assert.equal(busyVerdict(runs(70, 210)).ok, false);
    assert.equal(busyVerdict([]).ok, false);
});
