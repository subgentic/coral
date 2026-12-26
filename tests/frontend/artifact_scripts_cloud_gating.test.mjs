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
import { installDom, STATIC } from './helpers/jsdom_env.mjs';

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
const SHARED_SRV = '22222222-2222-4222-8222-222222222222';
const BOTH_SRV = '33333333-3333-4333-8333-333333333333';
const UNKNOWN_SRV = '44444444-4444-4444-8444-444444444444';
const STR_OWNER_SRV = '55555555-5555-4555-8555-555555555555';

state.servers = [
    { id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' },
    { id: SHARED_SRV, label: 'Shared', owner: false, shared: true, status: 'online' },
    { id: BOTH_SRV, label: 'Both', owner: true, shared: true, status: 'online' },
    { id: UNKNOWN_SRV, label: 'Unknown', status: 'online' },
    { id: STR_OWNER_SRV, label: 'StrOwner', owner: 'true', status: 'online' },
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

// 3. Cloud mode with artifact_scripts: true requires strict owner context
{
    const sb = await loadServerBase({ mode: 'cloud', artifact_scripts: true });
    assert.equal(sb.artifactScriptsOn(), true, 'capability enabled when artifact_scripts === true');
    assert.equal(sb.artifactScriptsAllowed(OWNER_SRV), true, 'owned computer allowed');
    assert.equal(sb.artifactScriptsAllowed(SHARED_SRV), false, 'shared computer refused');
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
const ws = await import(pathToFileURL(STATIC + 'websocket.js').href);
const calls = [];
const signerCalls = [];
let signerMode = 'signed'; // 'signed' | 'unsigned' | 'blocked'
let blockedReason = 'changed';
let failureCode = null;
let trustStatus = 200;
let trustValue = false;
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
        if ((method === 'PUT' || method === 'DELETE') && trustStatus !== 200) {
            return new Response(JSON.stringify({ error: 'forbidden', sign_failure: failureCode }), { status: trustStatus, headers: { 'Content-Type': 'application/json' } });
        }
        if (method === 'PUT') trustValue = true;
        if (method === 'DELETE') trustValue = false;
        return new Response(JSON.stringify({ id: HEX, trusted: trustValue }), { status: 200, headers: { 'Content-Type': 'application/json' } });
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

// 4b. Owner availability after WS inventory refresh (state.servers initially empty -> coral_update arrives with owner:true -> offer appears; then owner:false -> reverts to non-owner)
{
    calls.length = 0;
    trustValue = false;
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
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' }], sessions: [] });
    await flush();
    assert.ok(body.querySelector('.artifact-scripts-ask'), 'after WS inventory refresh confirms owner:true, Allow scripts offer appears');
    assert.equal(
        body.querySelector('.artifact-scripts-line')?.textContent,
        'Scripts cannot use your Hub account. They may still reach the internet through browser features we cannot block.'
    );
    ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: OWNER_SRV, label: 'Mine', owner: false, shared: true, status: 'online' }], sessions: [] });
    await flush();
    assert.equal(body.querySelector('.artifact-scripts-ask'), null, 'ownership loss reverts to plain preview');
    assert.equal(body.querySelector('.artifact-scripts-line')?.textContent, 'Only the owner can turn scripts on.');
    ac.abort();
    body.remove();
    state.servers = [
        { id: OWNER_SRV, label: 'Mine', owner: true, status: 'online' },
        { id: SHARED_SRV, label: 'Shared', owner: false, shared: true, status: 'online' },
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
    calls.length = 0; failureCode = 'clock';
    ask.click();
    await flush();
    assert.equal(calls.filter(c => c.method === 'PUT').length, 1, 'failureOf PUT sends exactly ONE request');
    assert.equal(body.querySelector('.artifact-scripts-msg')?.textContent, globalThis.HubDeviceSign.LINES.clock);
    body.remove();
}

// 4d. Cloud DELETE signing rules (#381926/#381937): paired sends ONE signed DELETE (no unsigned fallback); unsigned sends ONE unsigned DELETE; blocked sends NOTHING
{
    calls.length = 0; signerCalls.length = 0;
    signerMode = 'signed'; trustStatus = 500; failureCode = null;
    const failedDel = await writeTrustResult(HEX, OWNER_SRV, false);
    assert.deepEqual(failedDel, { trusted: null, message: '' });
    const dels1 = calls.filter(c => c.method === 'DELETE');
    assert.equal(dels1.length, 1, 'failed signed DELETE sends exactly ONE request (no retry, no unsigned fallback)');
    assert.deepEqual(dels1[0].headers, SIGNED_HEADERS, 'paired DELETE carries exact 4 Coral-Device-* headers');
    assert.equal(signerCalls.at(-1).method, 'DELETE');

    calls.length = 0; failureCode = 'not_trusted';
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
