/* Reads through a Coral Hub that the tunnel counts as searches (task #25528). Every /api/token-usage read is a "search" there: four at once for the whole Hub and TWO at once for one person,
 * so the Analytics Overview's four reads (summary, timeseries, by-team, by-branch) got a 429 hub_busy on the third about one run in three. The caps are a security limit and are not raised: the page
 * keeps inside them. gateRead() runs at most LIMIT reads of a gate at once (the rest wait their turn), and a 429 that is the tunnel's own limit (X-Coral-Limit: connector) is waited out for its
 * Retry-After and read once more: the card keeps showing it is loading and never shows the error. No imports: a plain function over the fetch it is given. */
export const GATE_LIMIT = 2; // the tunnel's per-person cap for searches
export const MAX_WAIT_MS = 5000; // a Retry-After longer than this is not waited for: the answer is given as it is
export const DEFAULT_WAIT_MS = 1000; // when the 429 names no Retry-After

/** The tunnel's search route (the paths the gate is for): the token-usage reads. */
export const gatedPath = path => /^\/api\/token-usage(?:[/?]|$)/.test(String(path));

const queues = new Map(); // gate name -> { active, waiting: [] }
const slot = name => { let q = queues.get(name); if (!q) { q = { active: 0, waiting: [] }; queues.set(name, q); } return q; };

/** Waits for a place among the gate's LIMIT, runs fn, and hands the place on (to the next in line) when fn settles. */
function inTurn(name, fn) {
    const q = slot(name);
    const run = () => { q.active++; return Promise.resolve().then(fn).finally(() => { q.active--; const next = q.waiting.shift(); if (next) next(); }); };
    return q.active < GATE_LIMIT ? run() : new Promise((resolve, reject) => q.waiting.push(() => run().then(resolve, reject)));
}

const waitMs = resp => { const s = Number(resp.headers && resp.headers.get && resp.headers.get('Retry-After')); return Number.isFinite(s) && s > 0 ? Math.min(Math.round(s * 1000), MAX_WAIT_MS) : DEFAULT_WAIT_MS; };

/** True for the tunnel's own limit on the connector (hub_busy), the one answer worth waiting out; any other 429 (the Hub's overload, an action's limit) is given as it is. */
export const isConnectorBusy = resp => !!resp && resp.status === 429 && !!resp.headers && resp.headers.get && resp.headers.get('X-Coral-Limit') === 'connector';

/** doFetch() is one read; gate names whose reads share the cap (one computer through the Hub); sleep is for tests. */
export function gateRead(name, doFetch, sleep = ms => new Promise(r => setTimeout(r, ms))) {
    return inTurn(name, async () => {
        const first = await doFetch();
        if (!isConnectorBusy(first)) return first;
        await sleep(waitMs(first));
        return doFetch(); // once more, in the same place: the answer is the page's, whatever it is
    });
}
