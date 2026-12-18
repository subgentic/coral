'use strict';
// The long-task budget of the Inbox Goals perf suites, scaled by how slow the box is right now (task #27652).
// Those suites throttle the page's CPU 4x, and the throttle multiplies whatever CPU contention the machine has: the same busy refresh is a 90 ms task
// on a quiet epoch and a 280 ms one while 8 shards and other agents' runs share it. So the suite times a fixed loop on the page's main thread (same
// throttle, same machine, a few short tasks spread over a second) and scales the budget by that loop's time over its time on a quiet epoch:
// never below 1x (a fast box keeps the plain budget) and at most 2x (a real regression on a quiet box still fails: 300 ms over 200).

const LOOP = 400000; // about 24 ms at CPU x4 on epoch: under the 50 ms long-task line, so a sample is never counted as one
const QUIET_MS = 24; // the lowest median of that loop on epoch at CPU x4 (24.1 to 28.8 ms at load 0.67 per core, task #27652): a quieter box is 1x
const MAX_FACTOR = 2;

/** The median time of the fixed loop on the page, in ms: `samples` short tasks, 100 ms apart. */
async function loopMs(ev, samples = 7) {
    return ev(`(async()=>{const t=[];for(let s=0;s<${samples};s++){await new Promise(r=>setTimeout(r,100)); /* sleep-ok: samples spread over the window, each its own task */
const a=performance.now();let x=1;for(let i=0;i<${LOOP};i++)x=(x*48271+i)%2147483647;window.__boxSlowdownSink=x;t.push(performance.now()-a);}
t.sort((a,b)=>a-b);return t[t.length>>1];})()`);
}

/** factor = clamp(ms / QUIET_MS, 1, MAX_FACTOR); budget = base * factor. */
function scaledBudget(base, ms) {
    const factor = Math.min(MAX_FACTOR, Math.max(1, ms / QUIET_MS));
    return { factor: Math.round(factor * 100) / 100, budget: Math.round(base * factor), loopMs: Math.round(ms * 10) / 10, quietMs: QUIET_MS };
}

/** Times the loop now and prints the factor and the scaled budget (BOX_SLOWDOWN ...). */
async function boxBudget(ev, base, label = '') {
    const b = scaledBudget(base, await loopMs(ev));
    console.log('BOX_SLOWDOWN ' + JSON.stringify({ label, ...b }));
    return b;
}

module.exports = { boxBudget, scaledBudget, loopMs, QUIET_MS, MAX_FACTOR };
