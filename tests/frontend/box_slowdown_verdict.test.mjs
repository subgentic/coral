// busyVerdict and scaledBudget (helpers/box_slowdown.js), the Inbox Goals busy suites' budget over their runs (task #27979): one run stretched by a box burst passes, a slower page fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { busyVerdict, scaledBudget, loopMs, stopSampling, resetFastest, QUIET_MS } = createRequire(import.meta.url)('./helpers/box_slowdown.js');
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

// A fake page: ev answers the loop's samples (ms) the way the page's script would.
const page = samples => async () => samples;
test('a box faster than epoch is measured against its own quiet median (the mini read 1x while its refresh went 125 to 307 ms)', async () => {
    resetFastest();
    assert.equal(scaledBudget(200, QUIET_MS).factor, 1, 'never timed: epoch\'s number');
    await loopMs(page([11, 12, 13, 12, 30, 12, 12]));
    assert.equal(scaledBudget(200, 12).factor, 1, 'quiet at its own speed: the plain budget');
    assert.equal(scaledBudget(200, 18).budget, 300, 'the same box half again slower: 1.5x');
    assert.equal(scaledBudget(200, 60).budget, 400, 'never past 2x');
});
test('the reference is a median, not one lucky sample, and a box slower than epoch keeps epoch\'s number', async () => {
    resetFastest();
    assert.equal(await stopSampling(page([5, 30, 31, 30, 32])), 30);
    assert.equal(scaledBudget(200, 30).budget, 250, 'reference 24 (epoch), not the 5 ms sample');
    assert.equal(await stopSampling(page([])), 0, 'no samples: 0, and the reference is unchanged');
    assert.equal(scaledBudget(200, 24).factor, 1);
});
