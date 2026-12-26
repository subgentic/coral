// Unit tests for Cloud Hub HTML artifact script gating (#29573, Hub #21602, #381897, #381911, #381926, #381937):
// - local mode unchanged
// - cloud mode requires BOTH bootConfig().artifact_scripts === true AND serverRow(server)?.owner === true (and !shared)
// - disabled copy: "Scripts are not available through the Hub."
// - non-owner copy: "Only the owner can turn scripts on." (even when digest is trusted; zero trust-preview requests)
// - owner availability after WS inventory refresh (coral_update populates/changes state.servers -> viewer updates cleanly)
// - cloud offer note: "Scripts cannot use your Hub account. They may still reach the internet through browser features we cannot block."
// - HubDeviceSign.prepare exact contract (9cf51be9682136c8f25fc2078a97762a1759a576):
//   - {mode:'signed', headers:{'Coral-Device-Key','Coral-Device-Sig','Coral-Device-Ts','Coral-Device-Nonce'}, label} -> sent once (no retry/unsigned fallback)
//   - {mode:'unsigned', note:'unsigned'} -> PUT sends nothing + exact pairing copy; DELETE sends unsigned DELETE once
//   - {mode:'blocked', reason} -> sends nothing + fixed HubDeviceSign.LINES[reason]
//   - failureOf(status, body) -> surfaces HubDeviceSign.LINES[code] when present, else exact fallback copy
// - View source -> HTML preview round-trip preserves cloud gating
// - artifact_host.html static contract checks (#o= origin, ancestorOrigins, parentOrigin pinning, independent SHA-256 hex check, scripts:false plain nested sandbox)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installDom, importUi, STATIC } from './helpers/jsdom_env.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
installDom({ mode: 'cloud' });

let seq = 0;
async function loadServerBase(bootObj) {
    const boot = document.getElementById('coral-boot');
    boot.textContent = JSON.stringify(bootObj);
    return import(pathToFileURL(STATIC + 'server_base.js').href + '?case=' + (++seq));
}

const { state } = await import(pathToFileURL(STATIC + 'state.js').href);
const OWNER_SRV = '11111111-1111-4111-8111-111111111111';
const OWNER_NOCAP_SRV = '12121212-1212-4121-8121-121212121212';
const OWNER_FALSE_SRV = '13131313-1313-4131-8131-131313131313';
const OWNER_STR_SRV = '14141414-1414-4141-8141-141414141414';
const OWNER_NUM_SRV = '15151515-1515-4151-8151-151515151515';
const OWNER_NULL_SRV = '16161616-1616-4161-8161-161616161616';
const OWNER_OFFLINE_SRV = '17171717-1717-4171-8171-171717171717';
const SHARED_SRV = '22222222-2222-4222-8222-222222222222';
const BOTH_SRV = '33333333-3333-4333-8333-333333333333';
const UNKNOWN_SRV = '44444444-4444-4444-8444-444444444444';
const STR_OWNER_SRV = '55555555-5555-4555-8555-555555555555';

state.servers = [
    { id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true },
    { id: OWNER_NOCAP_SRV, label: 'MineNoCap', owner: true, status: 'online' },
    { id: OWNER_FALSE_SRV, label: 'MineFalse', owner: true, status: 'online', trust_preview_signed: false },
    { id: OWNER_STR_SRV, label: 'MineStr', owner: true, status: 'online', trust_preview_signed: 'true' },
    { id: OWNER_NUM_SRV, label: 'MineNum', owner: true, status: 'online', trust_preview_signed: 1 },
    { id: OWNER_NULL_SRV, label: 'MineNull', owner: true, status: 'online', trust_preview_signed: null },
    { id: OWNER_OFFLINE_SRV, label: 'MineOffline', owner: true, status: 'offline', online: false, trust_preview_signed: true },
    { id: SHARED_SRV, label: 'Shared', owner: false, shared: true, status: 'online', trust_preview_signed: true },
    { id: BOTH_SRV, label: 'Both', owner: true, shared: true, status: 'online', trust_preview_signed: true },
    { id: UNKNOWN_SRV, label: 'Unknown', status: 'online', trust_preview_signed: true },
    { id: STR_OWNER_SRV, label: 'StrOwner', owner: 'true', status: 'online', trust_preview_signed: true },
];

// 1. Local mode: always allowed regardless of bootConfig().artifact_scripts
{
    const sb = await loadServerBase({ mode: 'local' });
    assert.equal(sb.isCloud(), false);
    assert.equal(sb.artifactScriptsOn(), true, 'local mode enables artifact scripts');
    assert.equal(sb.artifactScriptsAllowed('local'), true, 'local mode allows local server');
    assert.equal(sb.artifactScriptsAllowed(SHARED_SRV), true, 'local mode behavior unchanged');
}

// 2. Cloud mode with artifact_scripts absent / false / non-boolean: fail closed
for (const bootObj of [
    { mode: 'cloud' },
    { mode: 'cloud', artifact_scripts: false },
    { mode: 'cloud', artifact_scripts: 'true' },
    { mode: 'cloud', artifact_scripts: 1 },
    { mode: 'cloud', artifact_scripts: null },
    { mode: 'cloud', artifact_scripts: {} },
]) {
    const sb = await loadServerBase(bootObj);
    assert.equal(sb.isCloud(), true);
    assert.equal(sb.artifactScriptsOn(), false, 'fail closed for ' + JSON.stringify(bootObj));
    assert.equal(sb.artifactScriptsAllowed(OWNER_SRV), false, 'owner disallowed when capability off: ' + JSON.stringify(bootObj));
}

// 3. Cloud mode with artifact_scripts: true requires strict owner context AND strict trust_preview_signed === true
{
    const sb = await loadServerBase({ mode: 'cloud', artifact_scripts: true });
    assert.equal(sb.artifactScriptsOn(), true, 'capability enabled when artifact_scripts === true');
    assert.equal(sb.artifactScriptsAllowed(OWNER_SRV), true, 'owned live computer with trust_preview_signed===true allowed');
    assert.equal(sb.artifactScriptsAllowed(OWNER_NOCAP_SRV), false, 'owned computer missing trust_preview_signed refused');
    assert.equal(sb.artifactScriptsAllowed(OWNER_FALSE_SRV), false, 'owned computer with trust_preview_signed:false refused');
    assert.equal(sb.artifactScriptsAllowed(OWNER_STR_SRV), false, 'owned computer with trust_preview_signed:"true" refused');
    assert.equal(sb.artifactScriptsAllowed(OWNER_NUM_SRV), false, 'owned computer with trust_preview_signed:1 refused');
    assert.equal(sb.artifactScriptsAllowed(OWNER_NULL_SRV), false, 'owned computer with trust_preview_signed:null refused');
    assert.equal(sb.artifactScriptsAllowed(OWNER_OFFLINE_SRV), false, 'offline owned computer refused even with trust_preview_signed:true');
    assert.equal(sb.artifactScriptsAllowed(SHARED_SRV), false, 'shared computer refused even with trust_preview_signed:true');
    assert.equal(sb.artifactScriptsAllowed(BOTH_SRV), false, 'shared+owner contradictory row refused');
    assert.equal(sb.artifactScriptsAllowed(UNKNOWN_SRV), false, 'missing owner field refused');
    assert.equal(sb.artifactScriptsAllowed(STR_OWNER_SRV), false, 'non-boolean owner refused');
    assert.equal(sb.artifactScriptsAllowed('99999999-9999-4999-8999-999999999999'), false, 'unknown server id refused');
    assert.equal(sb.artifactScriptsAllowed('local'), false, 'local server refused in cloud mode');
    assert.equal(sb.artifactScriptsAllowed(''), false, 'empty server refused in cloud mode');
    assert.equal(sb.artifactScriptsAllowed(undefined), false, 'undefined server refused in cloud mode');
}

// 4. DOM rendering + HubDeviceSign flow in cloud mode with artifact_scripts: true
const HTML = '<h1>Cloud</h1><p id="o">idle</p><script>document.getElementById("o").textContent = "RAN";</script>';
const HEX = crypto.createHash('sha256').update(HTML).digest('hex');

document.getElementById('coral-boot').textContent = JSON.stringify({ mode: 'cloud', artifact_scripts: true });
const { renderArtifact } = await import(pathToFileURL(STATIC + 'artifact_preview.js').href);
const { writeTrustResult } = await import(pathToFileURL(STATIC + 'artifact_scripts.js').href);
const { loadArtifactInventory } = await import(pathToFileURL(STATIC + 'artifact_source.js').href);
const api = await importUi('api');
const { artifactScriptsAllowed } = await import(pathToFileURL(STATIC + 'server_base.js').href);
const ws = await import(pathToFileURL(STATIC + 'websocket.js').href);
const calls = [];
const signerCalls = [];
let signerMode = 'signed'; // 'signed' | 'unsigned' | 'blocked'
let blockedReason = 'changed';
let failureCode = null;
let trustStatus = 200;
let trustErrorBody = null;
let trustValue = false;
let trustDelayGate = null;
let httpServersResponse = null;
let httpServersGate = null;
let httpLiveResponse = null;
let httpLiveGate = null;
const SIGNED_HEADERS = {
    'Coral-Device-Key': 'kid-1',
    'Coral-Device-Sig': 'sig-1',
    'Coral-Device-Ts': '1700000000',
    'Coral-Device-Nonce': 'nonce-1',
};
globalThis.HubDeviceSign = {
    LINES: {
        label: 'Computer name is unavailable for signing.',
        changed: 'This computer changed its key. Pair this browser again.',
        body: 'Request could not be signed.',
        sign: 'Signing failed in this browser.',
        not_trusted: 'This browser is no longer trusted by the computer.',
        clock: 'Check the clock on this browser and the computer.',
        stale: 'That signed request expired. Try again.',
    },
    async prepare(server, label, action, method, reqPath, bodyBytes) {
        signerCalls.push({ server, label, action, method, reqPath, byteLength: bodyBytes?.byteLength });
        if (signerMode === 'unsigned') return { mode: 'unsigned', note: 'unsigned' };
        if (signerMode === 'blocked') return { mode: 'blocked', reason: blockedReason };
        return { mode: 'signed', headers: { ...SIGNED_HEADERS }, label };
    },
    failureOf(status, body) {
        if (failureCode) return failureCode;
        return body?.sign_failure || null;
    },
};

globalThis.fetch = window.fetch = async (url, opts) => {
    const u = String(url), method = (opts?.method || 'GET').toUpperCase();
    calls.push({ method, url: u, headers: opts?.headers || null });
    if (u.endsWith('/trust-preview')) {
        if (trustDelayGate) { const gate = trustDelayGate; trustDelayGate = null; await gate; }
        if ((method === 'PUT' || method === 'DELETE') && trustStatus !== 200) {
            return new Response(JSON.stringify(trustErrorBody || { error: 'forbidden', sign_failure: failureCode }), { status: trustStatus, headers: { 'Content-Type': 'application/json' } });
        }
        if (method === 'PUT') trustValue = true;
        if (method === 'DELETE') trustValue = false;
        return new Response(JSON.stringify({ id: HEX, trusted: trustValue }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.endsWith('/api/servers') && httpServersResponse !== null) {
        const body = httpServersResponse;
        if (httpServersGate) { const g = httpServersGate; httpServersGate = null; await g; }
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/api/sessions/live') && httpLiveResponse !== null) {
        const body = httpLiveResponse;
        if (httpLiveGate) { const g = httpLiveGate; httpLiveGate = null; await g; }
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('/meta') || u.includes('/opened')) return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.includes(`/api/artifacts/${HEX}`)) {
        return new Response(HTML, { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'inline; filename="demo.html"' } });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const flush = () => new Promise(r => setTimeout(r, 30));

// 4a. Non-owner with artifact_scripts: true and even a pre-trusted digest -> stays plain preview, exact copy, zero trust-preview requests
{
    calls.length = 0; signerCalls.length = 0;
    trustValue = true;
    const body = document.createElement('div');
    document.body.append(body);
    await renderArtifact(body, `coral://artifacts/${HEX}`, { server: SHARED_SRV, filename: 'demo.html', mediaType: 'text/html', scripts: true }, {
        isStale: () => false,
        renderContent: (el, text) => { el.innerHTML = `<pre>${text}</pre>`; },
        openEntry() {},
        setMeta() {},
    });
    await flush();
    assert.equal(calls.filter(c => c.url.includes('trust-preview')).length, 0, 'non-owner never queries trust-preview');
    assert.equal(body.querySelector('.artifact-scripts-ask'), null, 'non-owner sees no Allow scripts button');
    assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'non-owner never runs scripts even for trusted digest');
    assert.equal(body.querySelector('iframe')?.getAttribute('sandbox'), '', 'non-owner stays in empty sandbox');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Only the owner can turn scripts on.');
    const viewSrc = body.querySelector('.artifact-html-source-btn');
    assert.ok(viewSrc, 'View source button present');
    viewSrc.click();
    const back = body.querySelector('.artifact-html-back');
    assert.ok(back, 'back button present in source view');
    back.click();
    await flush();
    assert.equal(calls.filter(c => c.url.includes('trust-preview')).length, 0, 'non-owner round-trip still makes zero trust-preview requests');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Only the owner can turn scripts on.');
    body.remove();
}

// 4a2. Mixed computers: owned WITHOUT trust_preview_signed (and non-boolean values) -> plain preview, neutral copy (never claims outdated), zero trust-preview calls, View source round-trip
for (const [label, srv] of [
    ['missing trust_preview_signed', OWNER_NOCAP_SRV],
    ['false trust_preview_signed', OWNER_FALSE_SRV],
    ['string "true"', OWNER_STR_SRV],
    ['number 1', OWNER_NUM_SRV],
    ['null', OWNER_NULL_SRV],
]) {
    calls.length = 0; signerCalls.length = 0;
    trustValue = true;
    const body = document.createElement('div');
    document.body.append(body);
    await renderArtifact(body, `coral://artifacts/${HEX}`, { server: srv, filename: 'demo.html', mediaType: 'text/html', scripts: true }, {
        isStale: () => false,
        renderContent: (el, text) => { el.innerHTML = `<pre>${text}</pre>`; },
        openEntry() {},
        setMeta() {},
    });
    await flush();
    assert.equal(calls.filter(c => c.url.includes('trust-preview')).length, 0, `${label}: zero automatic trust-preview calls`);
    assert.equal(body.querySelector('.artifact-scripts-ask'), null, `${label}: no Allow scripts button`);
    assert.equal(body.querySelector('.artifact-scripts-bar'), null, `${label}: stays plain preview even when digest trusted`);
    assert.equal(body.querySelector('iframe')?.getAttribute('sandbox'), '', `${label}: empty sandbox`);
    const line = body.querySelector('.artifact-scripts-line')?.textContent || '';
    assert.equal(line, 'Scripts are not available through the Hub.', `${label}: neutral unavailable copy`);
    assert.ok(!/update|outdated/i.test(line), `${label}: does not claim computer is outdated`);
    if (srv === OWNER_NOCAP_SRV) {
        body.querySelector('.artifact-html-source-btn').click();
        body.querySelector('.artifact-html-back').click();
        await flush();
        assert.equal(calls.filter(c => c.url.includes('trust-preview')).length, 0, 'disabled owned round-trip sends zero trust-preview calls');
        assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');
    }
    body.remove();
}

// 4b. WS row replacement, disconnect clearing stale trust_preview_signed, stale async readTrust/PUT ignored, and reconnect recovery
{
    calls.length = 0;
    trustValue = true;
    state.hub = true;
    state.servers = [];
    const ac = new AbortController();
    const body = document.createElement('div');
    document.body.append(body);
    await renderArtifact(body, `coral://artifacts/${HEX}`, { server: OWNER_SRV, filename: 'demo.html', mediaType: 'text/html', scripts: true }, {
        signal: ac.signal,
        isStale: () => false,
        renderContent: (el, text) => { el.innerHTML = `<pre>${text}</pre>`; },
        openEntry() {},
        setMeta() {},
    });
    await flush();
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Only the owner can turn scripts on.', 'before WS inventory, ownership unknown fails closed');
    assert.equal(body.querySelector('.artifact-scripts-ask'), null);

    // Owned row without trust_preview_signed -> neutral unavailable copy, zero trust-preview calls
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
    await flush();
    assert.equal(calls.filter(c => c.url.includes('trust-preview')).length, 0, 'owned row without trust_preview_signed sends zero trust-preview calls');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');

    // Owned row WITH trust_preview_signed: true -> runs trusted scripted frame
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
    await flush();
    assert.ok(body.querySelector('.artifact-scripts-bar'), 'scripted frame active when owner + trust_preview_signed === true');

    // WS row replacement omits trust_preview_signed -> clears stale true, stops active scripted frame immediately
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
    await flush();
    assert.equal(state.servers.find(s => s.id === OWNER_SRV)?.trust_preview_signed, undefined, 'replacement row clears stale trust_preview_signed');
    assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'active scripted frame stopped on replacement');
    assert.equal(body.querySelector('iframe')?.getAttribute('sandbox'), '', 'reverted to plain empty sandbox');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');

    // Stale async readTrust completing AFTER capability is cleared -> ignored
    let releaseRead;
    trustDelayGate = new Promise(r => { releaseRead = r; });
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
    await flush();
    // Before readTrust resolves, clear capability via replacement row
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
    releaseRead();
    await flush();
    assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'stale readTrust reply ignored after capability cleared');
    assert.equal(body.querySelector('.artifact-scripts-ask'), null, 'stale readTrust does not draw offer after capability cleared');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');

    // Stale async PUT completing AFTER capability is cleared -> ignored
    trustValue = false;
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
    await flush();
    const ask = body.querySelector('.artifact-scripts-ask');
    assert.ok(ask, 'offer restored when trust_preview_signed:true returns');
    let releasePut;
    trustDelayGate = new Promise(r => { releasePut = r; });
    trustStatus = 200; signerMode = 'signed';
    ask.click();
    await flush();
    // Clear capability while PUT is still in flight
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
    releasePut();
    await flush();
    assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'stale PUT reply ignored after capability cleared');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');

    // WS disconnect (close) clears stale trust_preview_signed:true and stops active scripted frame; reconnect recovers
    trustValue = true;
    const fakeWs = new EventTarget();
    fakeWs.close = () => {};
    const OrigWS = globalThis.WebSocket;
    globalThis.WebSocket = function () { return fakeWs; };
    try {
        ws.connectCoralWs();
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
        await flush();
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'scripted frame active before WS disconnect');
        fakeWs.dispatchEvent(new Event('close'));
        await flush();
        assert.equal(state.servers.find(s => s.id === OWNER_SRV)?.trust_preview_signed, undefined, 'WS disconnect cleared stale trust_preview_signed');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'WS disconnect stopped active scripted frame');
        assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');
        // Reconnect restores trust_preview_signed:true -> recovers cleanly
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
        await flush();
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'reconnect with trust_preview_signed:true recovers scripted frame');

        // Loss of live state (status !== 'online', even if trust_preview_signed:true is still set) clears readiness and stops active frame immediately
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'reconnecting', trust_preview_signed: true }], sessions: [] });
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'status !== online clears readiness even if trust_preview_signed:true present');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'loss of live state stopped active scripted frame');
        assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Scripts are not available through the Hub.');

        // Cross-node HTTP vs WS reconciliation (#382137):
        // (i) HTTP GET /api/servers (omitting field) -> WS (trust_preview_signed: true) -> ready without reconnect
        state.servers = []; state.serversKnown = false;
        httpServersResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, online: true }] };
        await loadArtifactInventory();
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'HTTP omitting field keeps plain preview');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null);
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), true, 'subsequent WS trust_preview_signed:true enables without reconnect');
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'viewer recovered automatically when WS arrived');

        // (ii) WS (trust_preview_signed: true) -> delayed HTTP GET /api/servers AND delayed HTTP GET /api/sessions/live (omitting field) -> MUST NOT erase WS readiness
        // Start HTTP before WS update
        state.servers = []; state.serversKnown = false;
        let releaseSrvHttp, releaseLiveHttp;
        httpServersResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, online: true }] };
        httpServersGate = new Promise(r => { releaseSrvHttp = r; });
        httpLiveResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] };
        httpLiveGate = new Promise(r => { releaseLiveHttp = r; });
        const pendingSrv = loadArtifactInventory();
        const pendingLive = api.loadLiveSessions();
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
        await flush();
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'WS enabled scripted frame before delayed HTTP arrived');
        releaseSrvHttp(); releaseLiveHttp();
        await Promise.all([pendingSrv, pendingLive]);
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), true, 'delayed HTTP omitting field did NOT erase newer WS readiness');
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'active scripted frame stayed running after delayed HTTP');

        // Also when HTTP GET /api/sessions/live starts AFTER WS (same epoch, cross-node HTTP omits field) -> preserves live WS trust_preview_signed:true
        httpLiveResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] };
        await api.loadLiveSessions();
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), true, 'same-epoch cross-node HTTP resync omitting field preserves live WS readiness');
        assert.ok(body.querySelector('.artifact-scripts-bar'), 'active scripted frame stayed running after cross-node HTTP resync');

        // (iii) Disconnect between HTTP request start and HTTP response arrival -> MUST NOT restore obsolete trust_preview_signed:true
        // Sub-case A: GET /api/sessions/live started while connected -> WS disconnects -> delayed HTTP returns stale trust_preview_signed:true
        const fakeWsA = new EventTarget(); fakeWsA.close = () => {};
        globalThis.WebSocket = function () { return fakeWsA; };
        ws.connectCoralWs();
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] });
        await flush();
        let releaseStaleLive;
        httpLiveResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true }], sessions: [] };
        httpLiveGate = new Promise(r => { releaseStaleLive = r; });
        const staleLiveReq = api.loadLiveSessions();
        fakeWsA.dispatchEvent(new Event('close'));
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'WS disconnect cleared readiness immediately');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'WS disconnect stopped active frame immediately');
        releaseStaleLive();
        await staleLiveReq;
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'delayed HTTP after disconnect did NOT restore obsolete trust_preview_signed:true');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null, 'scripted frame stayed stopped after delayed HTTP');

        // Sub-case B: GET /api/servers started before serversKnown -> WS disconnects in flight -> delayed HTTP returns stale trust_preview_signed:true -> stripped!
        const fakeWs2 = new EventTarget(); fakeWs2.close = () => {};
        globalThis.WebSocket = function () { return fakeWs2; };
        ws.connectCoralWs();
        state.servers = []; state.serversKnown = false;
        let releaseStaleSrv;
        httpServersResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, online: true, trust_preview_signed: true }] };
        httpServersGate = new Promise(r => { releaseStaleSrv = r; });
        const staleSrvReq = loadArtifactInventory();
        fakeWs2.dispatchEvent(new Event('close'));
        releaseStaleSrv();
        await staleSrvReq;
        await flush();
        assert.equal(state.servers.find(s => s.id === OWNER_SRV)?.trust_preview_signed, undefined, 'delayed GET /api/servers across disconnect stripped obsolete trust_preview_signed:true');
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'delayed GET /api/servers across disconnect stays plain');

        // (iv) Missing in both HTTP and WS -> stays plain
        httpServersResponse = { servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, online: true }] };
        state.servers = []; state.serversKnown = false;
        await loadArtifactInventory();
        ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
        await flush();
        assert.equal(artifactScriptsAllowed(OWNER_SRV), false, 'missing in both HTTP and WS stays plain');
        assert.equal(body.querySelector('.artifact-scripts-bar'), null);
        httpServersResponse = null; httpLiveResponse = null;
    } finally {
        globalThis.WebSocket = OrigWS;
        state.coralWs = null;
    }

    ac.abort();
    body.remove();
    state.servers = [
        { id: OWNER_SRV, label: 'Mine', owner: true, status: 'online', trust_preview_signed: true },
        { id: OWNER_NOCAP_SRV, label: 'MineNoCap', owner: true, status: 'online' },
        { id: SHARED_SRV, label: 'Shared', owner: false, shared: true, status: 'online', trust_preview_signed: true },
    ];
}

// 4c. Owner PUT signing: unsigned -> zero PUT + pairing copy; blocked -> zero PUT + LINES[reason]; signed 403 -> ONE PUT + failureOf/LINES or fallback copy
{
    calls.length = 0; signerCalls.length = 0;
    trustValue = false; trustStatus = 403; failureCode = null; signerMode = 'unsigned';
    const body = document.createElement('div');
    document.body.append(body);
    await renderArtifact(body, `coral://artifacts/${HEX}`, { server: OWNER_SRV, filename: 'demo.html', mediaType: 'text/html', scripts: true }, {
        isStale: () => false,
        renderContent: (el, text) => { el.innerHTML = `<pre>${text}</pre>`; },
        openEntry() {},
        setMeta() {},
    });
    await flush();
    const ask = body.querySelector('.artifact-scripts-ask');
    assert.ok(ask, 'owner sees Allow scripts button');
    assert.ok(!/no web requests/.test(ask.title), 'cloud offer tooltip does not promise absolute network isolation');

    // Unsigned PUT -> zero PUT requests over the network, exact pairing copy
    ask.click();
    await flush();
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0, 'unsigned PUT sends ZERO network requests');
    assert.equal(body.querySelector('.artifact-scripts-msg')?.textContent, 'Pair this browser on the computer to turn scripts on.');
    assert.deepEqual(signerCalls.at(-1), {
        server: OWNER_SRV, label: 'Mine', action: 'trust-preview', method: 'PUT',
        reqPath: `/api/artifacts/${HEX}/trust-preview`, byteLength: 0,
    }, 'HubDeviceSign.prepare received exact argument order');

    // Blocked PUT -> zero PUT requests, fixed HubDeviceSign.LINES[reason]
    signerMode = 'blocked'; blockedReason = 'changed';
    ask.click();
    await flush();
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0, 'blocked PUT sends ZERO network requests');
    assert.equal(body.querySelector('.artifact-scripts-msg')?.textContent, globalThis.HubDeviceSign.LINES.changed);

    // Signed PUT failing with 403 (failureOf -> null) -> sends ONE signed PUT with exact 4 headers, exact fallback copy
    signerMode = 'signed'; failureCode = null;
    ask.click();
    await flush();
    const puts1 = calls.filter(c => c.method === 'PUT');
    assert.equal(puts1.length, 1, 'failed signed PUT sends exactly ONE request (no retry, no unsigned fallback)');
    assert.deepEqual(puts1[0].headers, SIGNED_HEADERS, 'signed PUT carries exact 4 Coral-Device-* headers');
    assert.equal(body.querySelector('.artifact-scripts-msg')?.textContent, 'Could not turn scripts on. Nothing was changed.');

    // Signed PUT failing with failureOf -> 'clock' -> surfaces HubDeviceSign.LINES.clock, single request
    calls.length = 0; failureCode = 'clock'; trustErrorBody = null;
    ask.click();
    await flush();
    assert.equal(calls.filter(c => c.method === 'PUT').length, 1, 'failureOf PUT sends exactly ONE request');
    assert.equal(body.querySelector('.artifact-scripts-msg')?.textContent, globalThis.HubDeviceSign.LINES.clock);

    // Signed PUT returning 409 update_needed (both code and error shapes) -> exact copy, zero retries
    for (const errBody of [{ code: 'update_needed' }, { error: 'update_needed' }]) {
        calls.length = 0; failureCode = null; trustStatus = 409; trustErrorBody = errBody;
        ask.click();
        await flush();
        assert.equal(calls.filter(c => c.method === 'PUT').length, 1, '409 update_needed sends exactly ONE PUT (zero retries)');
        assert.equal(
            body.querySelector('.artifact-scripts-msg')?.textContent,
            'Update Coral on this computer to use Run scripts. Nothing was changed.'
        );
    }
    trustErrorBody = null;
    body.remove();
}

// 4d. Cloud DELETE signing rules (#381926/#381937) + explicit disable preserved even when trust_preview_signed is absent (#29588): paired sends ONE signed DELETE (no unsigned fallback); unsigned sends ONE unsigned DELETE; blocked sends NOTHING
{
    calls.length = 0; signerCalls.length = 0;
    signerMode = 'signed'; trustStatus = 500; failureCode = null;
    const failedDel = await writeTrustResult(HEX, OWNER_SRV, false);
    assert.deepEqual(failedDel, { trusted: null, message: '' });
    const dels1 = calls.filter(c => c.method === 'DELETE');
    assert.equal(dels1.length, 1, 'failed signed DELETE sends exactly ONE request (no retry, no unsigned fallback)');
    assert.deepEqual(dels1[0].headers, SIGNED_HEADERS, 'paired DELETE carries exact 4 Coral-Device-* headers');
    assert.equal(signerCalls.at(-1).method, 'DELETE');

    // Explicit DELETE still works on an owned row lacking trust_preview_signed (while PUT is refused with zero requests)
    calls.length = 0; signerMode = 'signed'; trustStatus = 200; failureCode = null;
    const noCapPut = await writeTrustResult(HEX, OWNER_NOCAP_SRV, true);
    assert.deepEqual(noCapPut, { trusted: null, message: '' });
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0, 'PUT blocked with zero network requests when trust_preview_signed absent');
    const noCapDel = await writeTrustResult(HEX, OWNER_NOCAP_SRV, false);
    assert.deepEqual(noCapDel, { trusted: false, message: '' }, 'explicit DELETE still works even when trust_preview_signed absent');
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 1, 'explicit DELETE sends one request');

    calls.length = 0; trustStatus = 500; failureCode = 'not_trusted';
    const failDelCode = await writeTrustResult(HEX, OWNER_SRV, false);
    assert.deepEqual(failDelCode, { trusted: null, message: globalThis.HubDeviceSign.LINES.not_trusted });
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 1, 'failureOf DELETE sends exactly ONE request');

    calls.length = 0; failureCode = null; signerMode = 'blocked'; blockedReason = 'sign';
    const blockedDel = await writeTrustResult(HEX, OWNER_SRV, false);
    assert.deepEqual(blockedDel, { trusted: null, message: globalThis.HubDeviceSign.LINES.sign });
    assert.equal(calls.filter(c => c.method === 'DELETE').length, 0, 'blocked DELETE sends ZERO requests');

    calls.length = 0; signerMode = 'unsigned'; trustStatus = 200;
    const unpairedDel = await writeTrustResult(HEX, OWNER_SRV, false);
    assert.deepEqual(unpairedDel, { trusted: false, message: '' }, 'unpaired DELETE succeeds via unsigned DELETE');
    const dels2 = calls.filter(c => c.method === 'DELETE');
    assert.equal(dels2.length, 1, 'unpaired DELETE sends exactly ONE unsigned request');
    assert.equal(dels2[0].headers, null, 'unpaired DELETE sends no device-sign headers');
}

// 5. Static verification of artifact_host.html security contract (#381897)
{
    const hostHtml = fs.readFileSync(path.join(here, '../../coral-go/pkg/frontend/static/artifact_host.html'), 'utf8');
    assert.ok(hostHtml.includes('var PLAIN_CSP ='), 'artifact_host.html defines PLAIN_CSP');
    assert.ok(!/PLAIN_CSP\s*=\s*"[^"]*script-src/.test(hostHtml), 'PLAIN_CSP omits script-src');
    assert.ok(hostHtml.includes("f.setAttribute('sandbox', '')"), 'scripts:false uses empty sandbox');
    assert.ok(hostHtml.includes("new URLSearchParams(hash).get('o')"), 'artifact_host.html parses #o= origin fragment');
    assert.ok(hostHtml.includes('location.ancestorOrigins'), 'artifact_host.html checks ancestorOrigins as second check');
    assert.ok(hostHtml.includes('parentOrigin = e.origin'), 'artifact_host.html pins parentOrigin');
    assert.ok(hostHtml.includes('window.parent.postMessage(m, parentOrigin)'), 'host replies only to pinned parentOrigin');
    assert.ok(hostHtml.includes('sha256Hex(m.html)'), 'artifact_host.html independently verifies SHA-256 digest');
    assert.ok(hostHtml.includes('m.hex = loadedHex'), 'host includes hex on host->parent messages');
    const hostNoComments = hostHtml.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '');
    assert.ok(!hostNoComments.includes('allow-same-origin'), 'artifact_host.html code never grants allow-same-origin');
    assert.ok(!/window\.parent\.postMessage\([^)]*,\s*['"]\*['"]\)/.test(hostNoComments.replace(/function childShim[\s\S]*?\n  \}/, '')), 'host never posts to parent with wildcard origin *');
}

console.log('PASS artifact_scripts_cloud_gating: boot capability, owner gate, WS owner refresh, HubDeviceSign PUT/DELETE contract, exact cloud copy, View source round-trip, host contract');
