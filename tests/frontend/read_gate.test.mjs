// Task #25528: through a Hub the Analytics Overview's four token-usage reads got "429 hub_busy" on the third (the tunnel lets one person run two searches at once). The page keeps inside the cap
// (read_gate.js): at most two at once, and the tunnel's own 429 is waited out and read once more. A fake limiter stands in for the tunnel: it answers 429 to a third read in flight.
import assert from 'node:assert/strict';
import { gateRead, gatedPath, GATE_LIMIT, MAX_WAIT_MS, DEFAULT_WAIT_MS } from '../../coral-go/pkg/frontend/static/read_gate.js';

const resp = (status, headers = {}) => ({ status, ok: status < 400, headers: { get: k => headers[k] ?? null } });
const tick = () => new Promise(r => setTimeout(r, 5));

function limiter(cap) { // the tunnel: more than cap in flight is a 429 hub_busy for the connector
    const s = { inFlight: 0, peak: 0, refused: 0, served: 0 };
    s.read = async () => { s.inFlight++; s.peak = Math.max(s.peak, s.inFlight); try { await tick(); if (s.inFlight > cap) { s.refused++; return resp(429, { 'X-Coral-Limit': 'connector', 'Retry-After': '1' }); } s.served++; return resp(200); } finally { s.inFlight--; } };
    return s;
}

assert.equal(GATE_LIMIT, 2);
for (const p of ['/api/token-usage', '/api/token-usage/summary?since=1', '/api/token-usage/by-branch', '/api/token-usage?board_name=x']) assert.ok(gatedPath(p), p);
for (const p of ['/api/analytics/waste', '/api/token-usage-other', '/api/sessions/history/search', '/x/api/token-usage']) assert.ok(!gatedPath(p), p);

{ // without the gate the fake limiter refuses the third of four at once (the bug)
    const lim = limiter(2); const out = await Promise.all([1, 2, 3, 4].map(() => lim.read()));
    assert.ok(out.some(r => r.status === 429), 'the fake limiter refuses a third read in flight');
}
{ // with the gate: four reads at once, every one is answered 200, never more than two in flight, nothing refused
    const lim = limiter(2); const sleeps = [];
    const out = await Promise.all([1, 2, 3, 4].map(() => gateRead('m1', lim.read, async ms => { sleeps.push(ms); })));
    assert.deepEqual(out.map(r => r.status), [200, 200, 200, 200]);
    assert.ok(lim.peak <= 2, `at most two in flight (${lim.peak})`); assert.equal(lim.refused, 0); assert.deepEqual(sleeps, []);
}
{ // a 429 from the tunnel (a limit shared with another tab) is waited out for its Retry-After and read once more
    let n = 0; const sleeps = [];
    const r = await gateRead('m2', async () => (++n === 1 ? resp(429, { 'X-Coral-Limit': 'connector', 'Retry-After': '2' }) : resp(200)), async ms => { sleeps.push(ms); });
    assert.equal(r.status, 200); assert.equal(n, 2); assert.deepEqual(sleeps, [2000]);
}
{ // no Retry-After: a short default; a long one is capped; a second 429 is given as it is (no loop)
    let n = 0; const sleeps = [];
    const busy = h => async () => { n++; return resp(429, { 'X-Coral-Limit': 'connector', ...h }); };
    let r = await gateRead('m3', busy({}), async ms => { sleeps.push(ms); });
    assert.equal(r.status, 429); assert.equal(n, 2, 'read once more, not again'); assert.deepEqual(sleeps, [DEFAULT_WAIT_MS]);
    n = 0; await gateRead('m3', busy({ 'Retry-After': '120' }), async ms => { sleeps.push(ms); }); assert.equal(sleeps[1], MAX_WAIT_MS);
}
{ // another 429 (the Hub's overload, an action's limit) and other answers are given as they are, at once
    for (const r0 of [resp(429, { 'X-Coral-Limit': 'action' }), resp(429), resp(500), resp(200)]) {
        let n = 0; const r = await gateRead('m4', async () => { n++; return r0; }, async () => { throw new Error('must not wait'); });
        assert.equal(r, r0); assert.equal(n, 1);
    }
}
{ // a read that throws gives its place back: the next in line still runs; computers keep separate gates
    const order = [];
    const bad = gateRead('m5', async () => { throw new Error('offline'); }); const ok = gateRead('m5', async () => { order.push('ok'); return resp(200); });
    await assert.rejects(bad, /offline/); assert.equal((await ok).status, 200);
    let held = 0, other = 0; const a = [1, 2].map(() => gateRead('m6', async () => { held++; await tick(); return resp(200); }));
    const b = gateRead('m7', async () => { other = held; return resp(200); }); await Promise.all([...a, b]);
    assert.ok(other >= 1, 'another computer is not queued behind m6');
}
console.log('PASS the Overview stays inside the tunnel\'s two searches at once and waits out a hub_busy once');

// Task #25536: every Analytics read of /api/token-usage goes through readFrom/readNow (analytics_machine.js), so they share one gate per computer. A reader that calls serverFetch on a token-usage route itself would
// count against the tunnel's cap of two without waiting its turn. (token_usage_ui.js reads one session's or team's own figures, one at a time, off the Analytics page.)
{
    const { readdirSync, readFileSync } = await import('node:fs');
    const dir = new URL('../../coral-go/pkg/frontend/static/', import.meta.url);
    const bad = [];
    for (const f of readdirSync(dir).filter(n => n.endsWith('.js') && n !== 'token_usage_ui.js')) {
        readFileSync(new URL(f, dir), 'utf8').split('\n').forEach((line, i) => { if (/\bserverFetch\([^)]*\/api\/token-usage/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) bad.push(`${f}:${i + 1}`); });
    }
    assert.deepEqual(bad, [], 'a token-usage read that bypasses the gate: use readFrom from analytics_machine.js');
    console.log('PASS every Analytics token-usage read goes through the gate');
}
