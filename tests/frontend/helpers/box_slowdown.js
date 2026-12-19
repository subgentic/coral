'use strict';
// The long-task budget of the Inbox Goals perf suites, scaled by how slow the box is right now (task #27652).
// Those suites throttle the page's CPU 4x, and the throttle multiplies whatever CPU contention the machine has: the same busy refresh is a 90 ms task
// on a quiet epoch and a 280 ms one while 8 shards and other agents' runs share it. So the suite times a fixed loop on the page's main thread (same
// throttle, same machine, a few short tasks spread over a second) and scales the budget by that loop's time over its time on a quiet epoch:
// never below 1x (a fast box keeps the plain budget) and at most 2x (a real regression on a quiet box still fails: 300 ms over 200).

const LOOP = 400000; // about 24 ms at CPU x4 on epoch: under the 50 ms long-task line, so a sample is never counted as one
const QUIET_MS = 24; // the lowest median of that loop on epoch at CPU x4 (24.1 to 28.8 ms at load 0.67 per core, task #27652): a quieter box is 1x
const MAX_FACTOR = 2;

// The box's own quiet speed (task #27979): the lowest median this suite has timed on it. A box faster than epoch (the mini) is quiet well under
// QUIET_MS, so measured against epoch's number it read 1x while contention slowed it and the busy refresh went from 125 to 307 ms. The reference
// is the lower of the two: a box never seen quicker than epoch keeps epoch's number.
let fastest = Infinity;
const LOOP_JS = `{const a=performance.now();let x=1;for(let i=0;i<${LOOP};i++)x=(x*48271+i)%2147483647;window.__boxSlowdownSink=x;t.push(performance.now()-a);}`;
const median = t => [...t].sort((a, b) => a - b)[t.length >> 1];
const keep = t => { if (!t.length) return 0; const m = median(t); fastest = Math.min(fastest, m); return m; }; // a median, not one lucky sample: a quiet box stays 1x

/** The median time of the fixed loop on the page, in ms: `samples` short tasks, 100 ms apart. */
async function loopMs(ev, samples = 7) {
    return keep(await ev(`(async()=>{const t=[];for(let s=0;s<${samples};s++){await new Promise(r=>setTimeout(r,100)); /* sleep-ok: samples spread over the window, each its own task */
${LOOP_JS}}return t;})()`));
}

/** Times the loop every 250 ms while the measured work runs (task #27979): a slowdown that starts and ends inside a run is seen by neither loopMs around it. */
function startSampling(ev) {
    return ev(`(()=>{const t=[],w={t,on:true};window.__boxSampler=w;(async()=>{while(w.on){await new Promise(r=>setTimeout(r,250)); /* sleep-ok: one short sample every 250 ms */ if(w.on)${LOOP_JS}}})();return true;})()`);
}
/** Stops the sampler; the median of its samples, in ms (0 when it took none). */
async function stopSampling(ev) {
    return keep(await ev(`(()=>{const w=window.__boxSampler;if(!w)return [];w.on=false;window.__boxSampler=null;return w.t;})()`));
}

/** factor = clamp(ms / ref, 1, MAX_FACTOR), ref the lower of QUIET_MS and the lowest median seen; budget = base * factor. */
function scaledBudget(base, ms) {
    const ref = Math.min(QUIET_MS, fastest);
    const factor = Math.min(MAX_FACTOR, Math.max(1, ms / ref));
    return { factor: Math.round(factor * 100) / 100, budget: Math.round(base * factor), loopMs: Math.round(ms * 10) / 10, quietMs: Math.round(ref * 10) / 10 };
}

/** Times the loop now and prints the factor and the scaled budget (BOX_SLOWDOWN ...). */
async function boxBudget(ev, base, label = '') {
    const b = scaledBudget(base, await loopMs(ev));
    console.log('BOX_SLOWDOWN ' + JSON.stringify({ label, ...b }));
    return b;
}

/**
 * The verdict over a busy suite's runs, each `{ maxTask, budget }` (task #27979). The busy refresh is real work (readGoals drawing the Goals table: about
 * 70 ms at CPU x4 on a quiet epoch), and on a shared box one run in a few has that same task stretched past 200 ms: the profile shows the same functions, with
 * the main thread off the CPU for 30 to 60 ms inside it. The loop above, timed before and after the run, does not see a burst that short. So the
 * median run must be within its budget (a slower refresh is slow in every run and still fails at the plain 200 ms), and no run may pass twice its budget.
 */
function busyVerdict(runs) {
    const ratios = runs.map(r => r.maxTask / r.budget).sort((a, b) => a - b), median = ratios[ratios.length >> 1]; // the upper middle of an even count
    const over = runs.filter(r => r.maxTask > 2 * r.budget);
    return { ok: runs.length > 0 && median <= 1 && !over.length, median: Math.round(median * 100) / 100, over };
}

module.exports = { boxBudget, scaledBudget, loopMs, startSampling, stopSampling, busyVerdict, QUIET_MS, MAX_FACTOR, resetFastest: () => { fastest = Infinity; } };
