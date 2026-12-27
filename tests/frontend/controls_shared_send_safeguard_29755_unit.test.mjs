// controls.js + send_arrived.js (tasks #29755 & #29763 / Hub #29389 / #29761 / #384660 / #384743):
// - Snapshots computer and access/shared state before waiting for attachment uploads and re-checks before WS/HTTP dispatch.
// - Hub shared agent text with an open WS bypasses composer_send / terminal WS completely and sends 1 HTTP POST;
//   owner and local open-WS behavior is preserved.
// - Missing Hub inventory during upload or deferred dispatch fails closed as unresolved access (cancel, keep draft + attachments, 0 WS, 0 POSTs);
//   local/non-Hub mode is preserved cleanly.
// - Owner 400 session_target_mismatch refetch rechecks current session, computer, and access/inventory immediately before retry
//   (cancels on any drift with 0 retry POST and draft + attachments preserved; retries once if unchanged);
//   shared mismatch remains strictly single-attempt (0 retry POST).
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFileSync } from './helpers/child_process.js';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const TEST_MODE = process.env.CORAL_TEST_MODE || 'cloud';
const LOCAL_MODE = TEST_MODE === 'local';
const CLOUD_NO_SHARE = TEST_MODE === 'cloud-no-share';
const dom = installDom(LOCAL_MODE ? { mode: 'local' } : CLOUD_NO_SHARE ? { mode: 'cloud' } : { mode: 'cloud', boot: { sharedComputers: true } });
if (typeof globalThis.URL.revokeObjectURL !== 'function') globalThis.URL.revokeObjectURL = () => {};

const SRV_A = '11111111-1111-4111-8111-111111111111';
const SRV_B = '22222222-2222-4222-8222-222222222222';
const HEX = 'c'.repeat(64);

const posts = [];
const wsFrames = [];
let sendResponses = [];
let liveSessionsResponse = [];
let serversResponse = [];
let onServersFetch = null;
let onLiveSessionsFetch = null;

class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
        this.url = String(url);
        this.readyState = FakeWebSocket.OPEN;
        this.binaryType = 'arraybuffer';
        FakeWebSocket.last = this;
        queueMicrotask(() => { if (this.readyState === FakeWebSocket.OPEN) this.onopen?.({}); });
    }
    send(raw) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { /* ignore */ }
        if (parsed && (parsed.type === 'composer_send' || parsed.type === 'terminal_input')) {
            wsFrames.push(parsed);
            if (Number.isInteger(parsed.id)) {
                queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'terminal_input_ack', id: parsed.id }) }));
            }
        }
    }
    close() { this.readyState = FakeWebSocket.CLOSED; }
    addEventListener() {}
    removeEventListener() {}
}
FakeWebSocket.last = null;
globalThis.WebSocket = dom.window.WebSocket = FakeWebSocket;

globalThis.fetch = dom.window.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    if (u.endsWith('/api/servers')) {
        if (onServersFetch) {
            const hook = onServersFetch;
            onServersFetch = null;
            await hook();
        }
        return new Response(JSON.stringify({ servers: serversResponse }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/api/sessions/live/') && u.endsWith('/send') && method === 'POST') {
        posts.push({ url: u, body: JSON.parse(init.body || '{}') });
        const next = sendResponses.shift() || { status: 200, body: { status: 'sent' } };
        return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/api/sessions/live') && method === 'GET') {
        if (onLiveSessionsFetch) {
            const hook = onLiveSessionsFetch;
            onLiveSessionsFetch = null;
            await hook();
        }
        return new Response(JSON.stringify({ sessions: liveSessionsResponse, servers: serversResponse }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { state, sessionKey } = await importUi('state');
const { sendCommand, getPendingAttachments } = await importUi('controls');
const { activeUploadPromisesBySession, clearAttachments } = await importUi('image_composer');
const { changedTarget } = await importUi('send_arrived');
const { invalidateServerAccess } = await importUi('server_access');
const { connectTerminalWs, disconnectTerminalWs, isTerminalWsOpen } = await importUi('xterm_renderer');

const input = document.getElementById('command-input');
assert.ok(input, 'command-input exists in app shell');

const makeAttachment = (name = 'shot.png') => ({
    path: '/tmp/' + name,
    filename: name,
    previewUrl: '',
    artifact: { uri: `coral://artifacts/${HEX}`, name },
});

const latestToasts = () => [...document.querySelectorAll('#toast-container .toast, .toast')].map(el => el.textContent.trim());
const clearToasts = () => { for (const el of document.querySelectorAll('#toast-container .toast, .toast')) el.remove(); };
const setDraft = text => { input.value = text; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = (ms = 10) => new Promise(r => setTimeout(r, ms));

const ownedRow = id => ({ id, label: 'Owned Mac', owner: true, shared: false, online: true, status: 'online', access_mode: 'interact', local_mode: 'launch', effective_mode: 'interact' });
const sharedRow = id => ({ id, label: 'Shared Mac', owner: false, shared: true, online: true, status: 'online', access_mode: 'interact', local_mode: 'launch', effective_mode: 'interact' });
const viewRow = id => ({ id, label: 'View Mac', owner: true, shared: false, online: true, status: 'online', access_mode: 'view', local_mode: 'launch', effective_mode: 'view' });

function openSocketFor(session) {
    disconnectTerminalWs();
    wsFrames.length = 0;
    connectTerminalWs(session.name, session.agent_type, session.session_id, session.server || 'local');
    assert.equal(isTerminalWsOpen(), true, 'test terminal WebSocket is open');
}

function resetCase(session, servers, { withOpenWs = false } = {}) {
    disconnectTerminalWs();
    posts.length = 0;
    wsFrames.length = 0;
    sendResponses = [];
    liveSessionsResponse = [];
    serversResponse = servers.slice();
    onServersFetch = null;
    onLiveSessionsFetch = null;
    state.hub = !LOCAL_MODE;
    state.cloud = !LOCAL_MODE;
    state.servers = servers.slice();
    state.serversKnown = !LOCAL_MODE;
    state.currentSession = session;
    state.liveSessions = [session];
    state.sessionInputText = {};
    activeUploadPromisesBySession.clear();
    clearAttachments(session);
    invalidateServerAccess();
    clearToasts();
    setDraft('');
    if (withOpenWs) openSocketFor(session);
}

// ── Local / non-Hub mode sub-run (preserves local WS + HTTP without Hub inventory) ─────────
if (LOCAL_MODE) {
    // Local open WS uses composer_send even when state.servers is empty (no Hub inventory).
    {
        const session = { type: 'live', name: 'local-agent', agent_type: 'claude', session_id: 'sid-local-ws', server: 'local' };
        resetCase(session, [], { withOpenWs: true });
        setDraft('Local open WS message');

        await sendCommand();
        await tick(20);

        assert.equal(wsFrames.length, 1, 'local open WS dispatches 1 composer_send frame');
        assert.equal(wsFrames[0].type, 'composer_send');
        assert.equal(wsFrames[0].data, 'Local open WS message');
        assert.equal(posts.length, 0, 'local open WS sends 0 HTTP POSTs');
        assert.equal(input.value, '', 'local open WS clears draft after ack');
    }

    // Local HTTP POST + 400 mismatch retry succeeds cleanly without Hub server inventory.
    {
        const session = { type: 'live', name: 'local-old', agent_type: 'claude', session_id: 'sid-local-http', server: 'local' };
        resetCase(session, []);
        setDraft('Local HTTP retry');
        liveSessionsResponse = [{ type: 'live', name: 'local-new', agent_type: 'claude', session_id: 'sid-local-http', server: 'local' }];
        sendResponses = [
            { status: 400, body: { code: 'session_target_mismatch', error: 'session target mismatch' } },
            { status: 200, body: { status: 'sent' } },
        ];

        await sendCommand();
        await tick(20);

        assert.equal(posts.length, 2, 'local HTTP 400 mismatch retries once cleanly with empty state.servers');
        assert.ok(posts[0].url.endsWith('/api/sessions/live/local-old/send'));
        assert.ok(posts[1].url.endsWith('/api/sessions/live/local-new/send'));
        assert.equal(input.value, '', 'local HTTP retry clears draft');
    }

    disconnectTerminalWs();
    process.exit(0);
}

// ── Cloud mode with sharing flag OFF (sharedComputersOn() === false) (#29780) ──────────────
if (CLOUD_NO_SHARE) {
    // 1. Remote non-terminal agent absent at both checks while an unrelated computer IS listed -> fail closed!
    for (const [label, withOpenWs, withAtt] of [
        ['text-only open WS', true, false],
        ['text-only HTTP fallback', false, false],
        ['with attachment', false, true],
    ]) {
        const session = { type: 'live', name: 'remote-missing', agent_type: 'claude', session_id: `sid-noshare-${label}`, server: SRV_A };
        resetCase(session, [ownedRow(SRV_B)], { withOpenWs }); // unrelated SRV_B listed; SRV_A absent at both checks!
        const text = `Fail closed (${label})`;
        setDraft(text);
        if (withAtt) getPendingAttachments(session).push(makeAttachment('noshare.png'));

        await sendCommand();
        await tick(20);

        assert.equal(posts.length, 0, `sharing-off absent remote (${label}): sends 0 HTTP POSTs`);
        assert.equal(wsFrames.length, 0, `sharing-off absent remote (${label}): sends 0 WS frames`);
        assert.equal(input.value, text, `sharing-off absent remote (${label}): draft intact`);
        if (withAtt) assert.equal(getPendingAttachments(session).length, 1, `sharing-off absent remote (${label}): attachment intact`);
        assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)), `sharing-off absent remote (${label}): clear cancellation toast`);
    }

    // 2. Cloud mode + 'local' / untagged non-terminal agent (serverRow('local') === null) -> fail closed!
    for (const [label, serverVal] of [['explicit local', 'local'], ['untagged server', undefined]]) {
        const session = { type: 'live', name: 'cloud-local', agent_type: 'claude', session_id: `sid-cloud-local-${label}`, ...(serverVal !== undefined ? { server: serverVal } : {}) };
        resetCase(session, [ownedRow(SRV_B)], { withOpenWs: true });
        setDraft(`No local in cloud (${label})`);
        getPendingAttachments(session).push(makeAttachment('local.png'));

        await sendCommand();
        await tick(20);

        assert.equal(posts.length, 0, `cloud ${label}: sends 0 HTTP POSTs`);
        assert.equal(wsFrames.length, 0, `cloud ${label}: sends 0 WS frames`);
        assert.equal(input.value, `No local in cloud (${label})`, `cloud ${label}: draft intact`);
        assert.equal(getPendingAttachments(session).length, 1, `cloud ${label}: attachment intact`);
        assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)), `cloud ${label}: clear cancellation toast`);
    }

    disconnectTerminalWs();
    process.exit(0);
}

// ── 0a. Hub shared agent text with an open WS -> 1 HTTP POST, 0 WS frames (#29763) ─────────
{
    const session = { type: 'live', name: 'shared-ws-agent', agent_type: 'claude', session_id: 'sid-shared-open-ws', server: SRV_B };
    resetCase(session, [sharedRow(SRV_B)], { withOpenWs: true });
    setDraft('Shared text over HTTP only');
    sendResponses = [{ status: 200, body: { status: 'sent' } }];

    await sendCommand();
    await tick(20);

    assert.equal(wsFrames.length, 0, 'Hub shared agent with open WS sends ZERO composer_send / terminal_input WS frames');
    assert.equal(posts.length, 1, 'Hub shared agent with open WS sends exactly 1 HTTP POST');
    assert.ok(posts[0].url.includes(`/api/remote/${SRV_B}/api/sessions/live/shared-ws-agent/send`), `routed to snapshotted shared computer (${posts[0].url})`);
    assert.equal(posts[0].body.command, 'Shared text over HTTP only');
    assert.equal(input.value, '', 'Hub shared HTTP send clears draft after 200');
}

// ── 0b. Hub owned agent text with an open WS preserves existing WS path (#29763) ───────────
{
    const session = { type: 'live', name: 'owned-ws-agent', agent_type: 'claude', session_id: 'sid-owned-open-ws', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)], { withOpenWs: true });
    setDraft('Owned text over WS');

    await sendCommand();
    await tick(20);

    assert.equal(wsFrames.length, 1, 'Hub owned agent with open WS continues using WS composer_send');
    assert.equal(wsFrames[0].type, 'composer_send');
    assert.equal(wsFrames[0].data, 'Owned text over WS');
    assert.equal(posts.length, 0, 'Hub owned agent with open WS sends 0 HTTP POSTs');
    assert.equal(input.value, '', 'Hub owned WS send clears draft after ack');
}

// ── 1. Changed computer during attachment upload (same session_id) ─────────────────────────
{
    const session = { type: 'live', name: 'agent-a', agent_type: 'claude', session_id: 'sid-comp-change', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A), ownedRow(SRV_B)]);
    setDraft('Keep this draft for A');
    getPendingAttachments(session).push(makeAttachment('a.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    state.currentSession = { ...session, server: SRV_B }; // same session_id, different computer!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'computer change during upload sends zero HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'computer change during upload sends zero WS frames');
    assert.equal(input.value, 'Keep this draft for A', 'draft text preserved after computer change');
    assert.equal(getPendingAttachments(session).length, 1, 'pending attachment preserved after computer change');
    assert.ok(latestToasts().some(t => /computer changed/i.test(t) && /cancelled/i.test(t)), `cancellation toast shown (got: ${JSON.stringify(latestToasts())})`);
}

// ── 2a. Changed shared state (owned -> shared) during attachment upload ────────────────────
{
    const session = { type: 'live', name: 'agent-flip', agent_type: 'claude', session_id: 'sid-flip-to-shared', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)]);
    setDraft('Owned draft before flip');
    getPendingAttachments(session).push(makeAttachment('flip1.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    state.servers = [sharedRow(SRV_A)]; // same session & computer, flipped owned -> shared!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'owned->shared flip during upload sends zero HTTP POSTs');
    assert.equal(input.value, 'Owned draft before flip', 'draft text preserved after owned->shared flip');
    assert.equal(getPendingAttachments(session).length, 1, 'pending attachment preserved after owned->shared flip');
    assert.ok(latestToasts().some(t => /sharing changed/i.test(t) && /cancelled/i.test(t)), `sharing change toast shown (got: ${JSON.stringify(latestToasts())})`);
}

// ── 2b. Changed shared state (shared -> owned) during attachment upload ────────────────────
{
    const session = { type: 'live', name: 'agent-flip2', agent_type: 'claude', session_id: 'sid-flip-to-owned', server: SRV_B };
    resetCase(session, [sharedRow(SRV_B)]);
    setDraft('Shared draft before flip');
    getPendingAttachments(session).push(makeAttachment('flip2.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    state.servers = [ownedRow(SRV_B)]; // flipped shared -> owned!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'shared->owned flip during upload sends zero HTTP POSTs');
    assert.equal(input.value, 'Shared draft before flip', 'draft text preserved after shared->owned flip');
    assert.equal(getPendingAttachments(session).length, 1, 'pending attachment preserved after shared->owned flip');
    assert.ok(latestToasts().some(t => /sharing changed/i.test(t) && /cancelled/i.test(t)));
}

// ── 2c. Shared grant revoked (removed from state.servers) during attachment upload ─────────
{
    const session = { type: 'live', name: 'agent-revoked', agent_type: 'claude', session_id: 'sid-revoked', server: SRV_B };
    resetCase(session, [sharedRow(SRV_B)]);
    setDraft('Draft when grant revoked');
    getPendingAttachments(session).push(makeAttachment('revoked.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    state.servers = []; // grant removed while uploading!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'revoked shared grant during upload sends zero HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'revoked shared grant during upload sends zero WS frames');
    assert.equal(input.value, 'Draft when grant revoked', 'draft preserved when grant revoked');
    assert.equal(getPendingAttachments(session).length, 1, 'attachment preserved when grant revoked');
    assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)), `unresolved toast shown (got: ${JSON.stringify(latestToasts())})`);
}

// ── 2d. No-attachment send where shared state flips during async hubBlocked check ──────────
{
    const session = { type: 'live', name: 'agent-noatt', agent_type: 'claude', session_id: 'sid-noatt-flip', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)], { withOpenWs: true });
    setDraft('Text-only before flip');
    onServersFetch = async () => { state.servers = [sharedRow(SRV_A)]; };

    await sendCommand();

    assert.equal(posts.length, 0, 'text-only send cancelled before dispatch when shared state flips during hubBlocked');
    assert.equal(wsFrames.length, 0, 'zero WS frames when shared state flips during hubBlocked');
    assert.equal(input.value, 'Text-only before flip', 'draft preserved on pre-dispatch cancellation');
    assert.ok(latestToasts().some(t => /sharing changed/i.test(t) && /cancelled/i.test(t)));
}

// ── 2e. Owned server disappears from Hub inventory during upload -> fail closed (#29763) ───
{
    const session = { type: 'live', name: 'agent-inv-drop', agent_type: 'claude', session_id: 'sid-inv-drop', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)]);
    setDraft('Draft when inventory drops');
    getPendingAttachments(session).push(makeAttachment('drop.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    state.servers = []; // target server disappears from Hub inventory while uploading!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'missing inventory during upload sends 0 HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'missing inventory during upload sends 0 WS frames');
    assert.equal(input.value, 'Draft when inventory drops', 'draft preserved on missing inventory during upload');
    assert.equal(getPendingAttachments(session).length, 1, 'attachment preserved on missing inventory during upload');
    assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)));
}

// ── 2f. Missing Hub inventory ALREADY absent at start of upload -> fail closed (#29763) ────
{
    const session = { type: 'live', name: 'agent-inv-missing-up', agent_type: 'claude', session_id: 'sid-inv-missing-up', server: SRV_A };
    resetCase(session, []); // missing inventory from the start!
    setDraft('Draft with missing inventory');
    getPendingAttachments(session).push(makeAttachment('missing.png'));
    const up = deferred();
    activeUploadPromisesBySession.set(session.session_id, [up.promise]);

    const pending = sendCommand();
    await tick();
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'already-missing Hub inventory during upload sends 0 HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'already-missing Hub inventory during upload sends 0 WS frames');
    assert.equal(input.value, 'Draft with missing inventory', 'draft preserved when inventory is missing');
    assert.equal(getPendingAttachments(session).length, 1, 'attachment preserved when inventory is missing');
    assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)));
}

// ── 2g. Missing Hub inventory at deferred dispatch (with open WS) -> fail closed (#29763) ──
{
    // Subcase 1: missing from the start at deferred dispatch with open WS.
    const session1 = { type: 'live', name: 'agent-inv-defer1', agent_type: 'claude', session_id: 'sid-inv-defer1', server: SRV_A };
    resetCase(session1, [], { withOpenWs: true });
    setDraft('Deferred missing inventory 1');

    await sendCommand();
    await tick();

    assert.equal(posts.length, 0, 'missing inventory at deferred dispatch sends 0 HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'missing inventory at deferred dispatch sends 0 WS frames');
    assert.equal(input.value, 'Deferred missing inventory 1', 'draft preserved when inventory missing at dispatch');
    assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)));

    // Subcase 2: present at start, removed during async hubBlocked before WS/HTTP dispatch.
    const session2 = { type: 'live', name: 'agent-inv-defer2', agent_type: 'claude', session_id: 'sid-inv-defer2', server: SRV_A };
    resetCase(session2, [ownedRow(SRV_A)], { withOpenWs: true });
    setDraft('Deferred missing inventory 2');
    onServersFetch = async () => { state.servers = []; };

    await sendCommand();
    await tick();

    assert.equal(posts.length, 0, 'inventory vanishing during hubBlocked sends 0 HTTP POSTs');
    assert.equal(wsFrames.length, 0, 'inventory vanishing during hubBlocked sends 0 WS frames');
    assert.equal(input.value, 'Deferred missing inventory 2', 'draft preserved when inventory vanishes before dispatch');
    assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)));

    // Subcase 3 (#29780): Cloud mode + 'local' / untagged non-terminal agent (serverRow('local') === null) fails closed.
    for (const [label, serverVal] of [['explicit local', 'local'], ['untagged server', undefined]]) {
        const session3 = { type: 'live', name: 'cloud-local-shared', agent_type: 'claude', session_id: `sid-cloud-local-sh-${label}`, ...(serverVal !== undefined ? { server: serverVal } : {}) };
        resetCase(session3, [ownedRow(SRV_A)], { withOpenWs: true });
        setDraft(`Cloud ${label} draft`);
        getPendingAttachments(session3).push(makeAttachment('cl.png'));

        await sendCommand();
        await tick();

        assert.equal(posts.length, 0, `cloud shared-on ${label}: 0 HTTP POSTs`);
        assert.equal(wsFrames.length, 0, `cloud shared-on ${label}: 0 WS frames`);
        assert.equal(input.value, `Cloud ${label} draft`, `cloud shared-on ${label}: draft intact`);
        assert.equal(getPendingAttachments(session3).length, 1, `cloud shared-on ${label}: attachment intact`);
        assert.ok(latestToasts().some(t => /could not be verified/i.test(t) && /cancelled/i.test(t)));
    }
}

// ── 3. Unchanged target sends succeed (owned & shared, with & without attachments) ─────────
for (const [label, serverId, rowFn, withAtt] of [
    ['owned+attachment', SRV_A, ownedRow, true],
    ['owned text-only', SRV_A, ownedRow, false],
    ['shared+attachment', SRV_B, sharedRow, true],
    ['shared text-only', SRV_B, sharedRow, false],
]) {
    const session = { type: 'live', name: 'agent-ok', agent_type: 'claude', session_id: `sid-ok-${label}`, server: serverId };
    resetCase(session, [rowFn(serverId)]);
    setDraft(`Hello ${label}`);
    if (withAtt) getPendingAttachments(session).push(makeAttachment('ok.png'));
    sendResponses = [{ status: 200, body: { status: 'sent' } }];

    await sendCommand();
    await tick();

    assert.equal(posts.length, 1, `${label}: sends exactly once`);
    assert.ok(posts[0].url.includes(`/api/remote/${serverId}/api/sessions/live/agent-ok/send`), `${label}: routed to target computer (${posts[0].url})`);
    assert.ok(posts[0].body.command.includes(`Hello ${label}`), `${label}: carries draft text`);
    if (withAtt) assert.ok(posts[0].body.command.includes(`coral://artifacts/${HEX}`), `${label}: carries attachment artifact link`);
    assert.equal(input.value, '', `${label}: draft cleared after 200`);
    assert.equal(getPendingAttachments(session).length, 0, `${label}: attachments cleared after 200`);
}

// ── 4a. Shared target refusal (400 session_target_mismatch) NEVER retries ──────────────────
{
    const session = { type: 'live', name: 'shared-old', agent_type: 'claude', session_id: 'sid-shared-noretry', server: SRV_B };
    resetCase(session, [sharedRow(SRV_B)]);
    setDraft('Do not retry on shared');
    getPendingAttachments(session).push(makeAttachment('shared.png'));
    liveSessionsResponse = [{ type: 'live', name: 'shared-renamed', agent_type: 'claude', session_id: 'sid-shared-noretry', server: SRV_B }];
    sendResponses = [
        { status: 400, body: { code: 'session_target_mismatch', error: 'session target mismatch' } },
        { status: 200, body: { status: 'sent' } },
    ];

    await sendCommand();
    await tick(20);

    assert.equal(posts.length, 1, 'shared target sends ZERO retry POSTs on 400 session_target_mismatch');
    assert.ok(posts[0].url.includes('/shared-old/send'), 'only initial target was attempted');
    assert.equal(input.value, 'Do not retry on shared', 'draft restored after shared target refusal');
    assert.equal(getPendingAttachments(session).length, 1, 'attachment restored after shared target refusal');
}

// ── 4b. Owned unchanged-target 400 session_target_mismatch still retries once ──────────────
{
    const session = { type: 'live', name: 'owned-old', agent_type: 'claude', session_id: 'sid-owned-retry', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)]);
    setDraft('Retry once on owned');
    liveSessionsResponse = [{ type: 'live', name: 'owned-new', agent_type: 'claude', session_id: 'sid-owned-retry', server: SRV_A }];
    sendResponses = [
        { status: 400, body: { code: 'session_target_mismatch', error: 'session target mismatch' } },
        { status: 200, body: { status: 'sent' } },
    ];

    await sendCommand();
    await tick(20);

    assert.equal(posts.length, 2, 'owned target retries once after 400 session_target_mismatch');
    assert.ok(posts[0].url.includes(`/api/remote/${SRV_A}/api/sessions/live/owned-old/send`));
    assert.ok(posts[1].url.includes(`/api/remote/${SRV_A}/api/sessions/live/owned-new/send`));
    assert.equal(input.value, '', 'owned retry succeeded and cleared draft');
}

// ── 4c. changedTarget directly refuses shared, view-only, and missing Hub inventory ────────
{
    const mk400 = () => new Response(JSON.stringify({ code: 'session_target_mismatch' }), { status: 400, headers: { 'Content-Type': 'application/json' } });

    state.servers = [ownedRow(SRV_A)];
    assert.equal(await changedTarget(mk400(), 'sid-direct', SRV_A, 'old', 'claude', { shared: true }), null, 'changedTarget refuses retry when shared: true');

    // Mid-refetch flip to shared
    state.servers = [ownedRow(SRV_A)];
    serversResponse = [sharedRow(SRV_A)];
    liveSessionsResponse = [{ type: 'live', name: 'new-name', agent_type: 'claude', session_id: 'sid-mid-flip', server: SRV_A }];
    assert.equal(await changedTarget(mk400(), 'sid-mid-flip', SRV_A, 'old-name', 'claude', { shared: false }), null, 'changedTarget refuses retry if server flips to shared during refetch');

    // Mid-refetch flip to view-only
    state.servers = [ownedRow(SRV_A)];
    serversResponse = [viewRow(SRV_A)];
    liveSessionsResponse = [{ type: 'live', name: 'new-name', agent_type: 'claude', session_id: 'sid-mid-view', server: SRV_A }];
    assert.equal(await changedTarget(mk400(), 'sid-mid-view', SRV_A, 'old-name', 'claude', { shared: false }), null, 'changedTarget refuses retry if server flips to view-only during refetch');

    // Mid-refetch missing Hub inventory
    state.servers = [ownedRow(SRV_A)];
    serversResponse = [];
    liveSessionsResponse = [{ type: 'live', name: 'new-name', agent_type: 'claude', session_id: 'sid-mid-missing', server: SRV_A }];
    assert.equal(await changedTarget(mk400(), 'sid-mid-missing', SRV_A, 'old-name', 'claude', { shared: false }), null, 'changedTarget refuses retry if Hub inventory disappears during refetch');
}

// ── 4d-4h. Owner 400 mismatch refetch drift -> 0 retry POST, draft + attachments kept (#29763)
for (const [label, driftFn, toastRe, staysHere] of [
    ['session changed during refetch',
        s => { state.currentSession = { ...s, session_id: 'sid-other-session', name: 'other-agent' }; },
        /session changed.*cancelled/i, false],
    ['computer changed during refetch',
        s => { state.currentSession = { ...s, server: SRV_B }; },
        /computer changed.*cancelled/i, false],
    ['access flipped to shared during refetch',
        () => { state.servers = [sharedRow(SRV_A)]; serversResponse = [sharedRow(SRV_A)]; },
        /sharing changed.*cancelled/i, true],
    ['access flipped to view-only during refetch',
        () => { state.servers = [viewRow(SRV_A)]; serversResponse = [viewRow(SRV_A)]; },
        /access changed.*cancelled/i, true],
    ['Hub inventory disappeared during refetch',
        () => { state.servers = []; serversResponse = []; },
        /could not be verified.*cancelled/i, true],
]) {
    const session = { type: 'live', name: 'owned-old', agent_type: 'claude', session_id: `sid-drift-${label}`, server: SRV_A };
    resetCase(session, [ownedRow(SRV_A), ownedRow(SRV_B)]);
    const draftText = `Keep draft on ${label}`;
    setDraft(draftText);
    getPendingAttachments(session).push(makeAttachment('drift.png'));
    liveSessionsResponse = [{ type: 'live', name: 'owned-new', agent_type: 'claude', session_id: session.session_id, server: SRV_A }];
    sendResponses = [
        { status: 400, body: { code: 'session_target_mismatch', error: 'session target mismatch' } },
        { status: 200, body: { status: 'sent' } },
    ];
    onLiveSessionsFetch = async () => driftFn(session);

    await sendCommand();
    await tick(20);

    assert.equal(posts.length, 1, `${label}: sends 0 retry POSTs (only initial POST)`);
    assert.ok(posts[0].url.includes('/owned-old/send'), `${label}: only initial POST ran`);
    assert.equal(getPendingAttachments(session).length, 1, `${label}: attachment restored intact`);
    const key = sessionKey(session);
    assert.equal(state.sessionInputText[key], draftText, `${label}: saved session draft restored intact`);
    if (staysHere) assert.equal(input.value, draftText, `${label}: composer input restored intact`);
    assert.ok(latestToasts().some(t => toastRe.test(t)), `${label}: cancellation toast shown (got: ${JSON.stringify(latestToasts())})`);
}

disconnectTerminalWs();

// Run Cloud sharing-off sub-check (sharedComputersOn() === false) and local/non-Hub sub-check.
for (const mode of ['cloud-no-share', 'local']) {
    execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        env: { ...process.env, CORAL_TEST_MODE: mode },
        stdio: 'inherit',
    });
}

console.log('controls_shared_send_safeguard_29755_unit: ok');
