// controls.js + send_arrived.js (task #29755 / Hub #29389 / #384660):
// - Snapshots computer and shared state before waiting for attachment uploads and re-checks before WS/HTTP dispatch.
// - Cancels send, keeps draft + attachments, shows cancellation toast, and sends nothing if computer or shared state changes.
// - Preserves normal unchanged-target sends (both owned and shared, with and without attachments).
// - Prevents auto-retry via changedTarget on shared targets (zero second POST, draft + attachments preserved),
//   while preserving owned unchanged-target retry behavior.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'cloud', boot: { sharedComputers: true } });
if (typeof globalThis.URL.revokeObjectURL !== 'function') globalThis.URL.revokeObjectURL = () => {};

const SRV_A = '11111111-1111-4111-8111-111111111111';
const SRV_B = '22222222-2222-4222-8222-222222222222';
const HEX = 'c'.repeat(64);

const posts = [];
let sendResponses = [];
let liveSessionsResponse = [];
let serversResponse = [];
let onServersFetch = null;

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
        return new Response(JSON.stringify({ sessions: liveSessionsResponse, servers: serversResponse }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const { state } = await importUi('state');
const { sendCommand, getPendingAttachments } = await importUi('controls');
const { activeUploadPromisesBySession, clearAttachments } = await importUi('image_composer');
const { changedTarget } = await importUi('send_arrived');
const { invalidateServerAccess } = await importUi('server_access');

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

const ownedRow = id => ({ id, label: 'Owned Mac', owner: true, shared: false, online: true, status: 'online', access_mode: 'interact', local_mode: 'launch', effective_mode: 'interact' });
const sharedRow = id => ({ id, label: 'Shared Mac', owner: false, shared: true, online: true, status: 'online', access_mode: 'interact', local_mode: 'launch', effective_mode: 'interact' });

function resetCase(session, servers) {
    posts.length = 0;
    sendResponses = [];
    liveSessionsResponse = [];
    serversResponse = servers.slice();
    onServersFetch = null;
    state.hub = true;
    state.cloud = true;
    state.servers = servers.slice();
    state.serversKnown = true;
    state.currentSession = session;
    state.liveSessions = [session];
    activeUploadPromisesBySession.clear();
    clearAttachments(session);
    invalidateServerAccess();
    clearToasts();
    setDraft('');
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
    await new Promise(r => setTimeout(r, 10));
    state.currentSession = { ...session, server: SRV_B }; // same session_id, different computer!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'computer change during upload sends zero HTTP POSTs');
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
    await new Promise(r => setTimeout(r, 10));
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
    await new Promise(r => setTimeout(r, 10));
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
    await new Promise(r => setTimeout(r, 10));
    state.servers = []; // grant removed while uploading!
    up.resolve(true);
    await pending;

    assert.equal(posts.length, 0, 'revoked shared grant during upload sends zero HTTP POSTs');
    assert.equal(input.value, 'Draft when grant revoked', 'draft preserved when grant revoked');
    assert.equal(getPendingAttachments(session).length, 1, 'attachment preserved when grant revoked');
    assert.ok(latestToasts().some(t => /sharing changed/i.test(t) && /cancelled/i.test(t)));
}

// ── 2d. No-attachment send where shared state flips during async hubBlocked check ──────────
{
    const session = { type: 'live', name: 'agent-noatt', agent_type: 'claude', session_id: 'sid-noatt-flip', server: SRV_A };
    resetCase(session, [ownedRow(SRV_A)]);
    setDraft('Text-only before flip');
    onServersFetch = async () => { state.servers = [sharedRow(SRV_A)]; };

    await sendCommand();

    assert.equal(posts.length, 0, 'text-only send cancelled before dispatch when shared state flips during hubBlocked');
    assert.equal(input.value, 'Text-only before flip', 'draft preserved on pre-dispatch cancellation');
    assert.ok(latestToasts().some(t => /sharing changed/i.test(t) && /cancelled/i.test(t)));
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
    await new Promise(r => setTimeout(r, 10));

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
    await new Promise(r => setTimeout(r, 20));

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
    await new Promise(r => setTimeout(r, 20));

    assert.equal(posts.length, 2, 'owned target retries once after 400 session_target_mismatch');
    assert.ok(posts[0].url.includes(`/api/remote/${SRV_A}/api/sessions/live/owned-old/send`));
    assert.ok(posts[1].url.includes(`/api/remote/${SRV_A}/api/sessions/live/owned-new/send`));
    assert.equal(input.value, '', 'owned retry succeeded and cleared draft');
}

// ── 4c. changedTarget directly refuses shared flag AND mid-refetch flip to shared ──────────
{
    const resp400 = new Response(JSON.stringify({ code: 'session_target_mismatch' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    state.servers = [ownedRow(SRV_A)];
    const blockedFlag = await changedTarget(resp400, 'sid-direct', SRV_A, 'old', 'claude', { shared: true });
    assert.equal(blockedFlag, null, 'changedTarget refuses retry when shared: true');

    // Now test mid-refetch flip to shared: initially owned, becomes shared when loadLiveSessions runs.
    state.servers = [ownedRow(SRV_A)];
    serversResponse = [sharedRow(SRV_A)];
    liveSessionsResponse = [{ type: 'live', name: 'new-name', agent_type: 'claude', session_id: 'sid-mid-flip', server: SRV_A }];
    const resp400b = new Response(JSON.stringify({ code: 'session_target_mismatch' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    const blockedMidFlip = await changedTarget(resp400b, 'sid-mid-flip', SRV_A, 'old-name', 'claude', { shared: false });
    assert.equal(blockedMidFlip, null, 'changedTarget refuses retry if server flips to shared during live-session refetch');
}

console.log('controls_shared_send_safeguard_29755_unit: ok');
