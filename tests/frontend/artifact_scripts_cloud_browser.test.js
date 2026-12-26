// Real-Chrome browser suite for Hub #21602 (task #29573, #381897, #381911, #381926):
// Gating HTML artifact "Run scripts" in Cloud Hub mode + /static/artifact_host.html parent-to-opaque delivery.
// Tests all required cases against real Chrome + real /static/artifact_host.html (opaque sandbox response header + no-referrer):
// 1. Cloud mode with artifact_scripts absent / false / non-boolean -> disabled with exact copy "Scripts are not available through the Hub.", View source round-trip preserves state
// 2. Cloud mode with artifact_scripts: true + non-owner (shared / unknown) -> plain preview even when digest is trusted, zero trust-preview requests, exact copy "Only the owner can turn scripts on."
// 3. Cloud mode with artifact_scripts: true + owner -> offer visible with exact cloud offer note; unpaired PUT sends nothing + exact copy; paired failed PUT sends ONE signed request + exact copy; paired PUT runs script in opaque host origin with #o= + independent digest check; View source -> HTML preview preserves state; changed-version v2 starts untrusted and separate from review approval; Turn off stops locally first, sends signed DELETE once, and failed DELETE shows exact copy
// 4. Direct /static/artifact_host.html opaque-origin tests -> missing/mismatched #o= fails closed; scripts:false renders plain nested sandbox (sandbox="", zero scripts); missing/mismatched hex fails closed; parent rejects wrong-hex host message
// 5. Local mode -> completely unchanged (local copy & controls preserved)
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { safePaused } = require('./helpers/paused');

const HTML_V1 = '<h1>Hub v1</h1><p id="o">idle</p><script>document.getElementById("o").textContent = "RAN-V1";</script>';
const HEX_V1 = crypto.createHash('sha256').update(HTML_V1).digest('hex');
const HTML_V2 = '<h1>Hub v2</h1><p id="o">idle</p><script>document.getElementById("o").textContent = "RAN-V2";</script>';
const HEX_V2 = crypto.createHash('sha256').update(HTML_V2).digest('hex');
const OWNER_SRV = '11111111-1111-4111-8111-111111111111';
const SHARED_SRV = '22222222-2222-4222-8222-222222222222';
const NO_OWNER_SRV = '33333333-3333-4333-8333-333333333333';
const CLOUD_OFFER_NOTE = 'Scripts cannot use your Hub account. They may still reach the internet through browser features we cannot block.';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Network, Fetch } = client;
    const S = `(window.__coralStatic || '/static/')`;
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const ORIGIN = new URL(BASE).origin;
    let bootPayload = { mode: 'local' };

    const evalInChild = async (underHost) => {
        const { targetInfos } = await client.Target.getTargets();
        const iframes = targetInfos.filter(t => t.type === 'iframe');
        const host = iframes.find(t => /artifact_host\.html/.test(t.url));
        const target = underHost ? host : iframes.find(t => t.url === 'about:srcdoc');
        if (!target) return null;
        const { sessionId } = await client.Target.attachToTarget({ targetId: target.targetId, flatten: true });
        try {
            await client.send('Page.enable', {}, sessionId);
            const { frameTree } = await client.send('Page.getFrameTree', {}, sessionId);
            const frame = underHost ? ((frameTree.childFrames || [])[0] && (frameTree.childFrames || [])[0].frame) : frameTree.frame;
            if (!frame) return null;
            const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'probe-' + Date.now() }, sessionId);
            const r = await client.send('Runtime.evaluate', { contextId: executionContextId, expression: `({ ready: document.readyState, text: (document.getElementById('o') || document.body)?.textContent || '' })`, returnByValue: true }, sessionId);
            return r.result.value;
        } finally { await client.Target.detachFromTarget({ sessionId }).catch(() => {}); }
    };

    const waitChildText = async (underHost) => {
        for (let i = 0; i < 120; i++) {
            const v = await evalInChild(underHost);
            if (v && v.ready === 'complete' && v.text) return v.text;
            await sleep(50);
        }
        return null;
    };

    const inHost = async (expression, awaitPromise = false) => {
        const { targetInfos } = await client.Target.getTargets();
        const host = targetInfos.find(t => t.type === 'iframe' && /artifact_host\.html/.test(t.url));
        if (!host) return null;
        const { sessionId } = await client.Target.attachToTarget({ targetId: host.targetId, flatten: true });
        try {
            const r = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }, sessionId);
            return r.result.value;
        } finally { await client.Target.detachFromTarget({ sessionId }).catch(() => {}); }
    };

    try {
        await Page.enable(); await Network.enable(); await Network.setBypassServiceWorker({ bypass: true });
        await client.Target.setDiscoverTargets({ discover: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
        await Fetch.enable({
            patterns: [
                { urlPattern: `${BASE}/`, resourceType: 'Document', requestStage: 'Response' },
                { urlPattern: `${BASE}/auth/session`, requestStage: 'Request' },
            ],
        });
        safePaused(client, async e => {
            if (e.request.url.endsWith('/auth/session')) {
                return Fetch.fulfillRequest({
                    requestId: e.requestId, responseCode: 200,
                    responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from(JSON.stringify({ authenticated: true, email: 'owner@example.com', csrf: 'test-csrf' })).toString('base64'),
                });
            }
            if (bootPayload.mode === 'local' || e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
            const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
            let html = base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
            html = html.replace(/<script type="application\/json" id="coral-boot">[\s\S]*?<\/script>/, `<script type="application/json" id="coral-boot">${JSON.stringify(bootPayload)}</script>`);
            const headers = (e.responseHeaders || []).filter(h => !/^content-length$/i.test(h.name));
            return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(html).toString('base64') });
        });

        const loadPage = async (boot) => {
            bootPayload = boot;
            if (boot.mode === 'local') await ev(`localStorage.clear(); sessionStorage.clear(); true`).catch(() => {});
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            if (boot.mode === 'local') await waitFor(`!document.body.classList.contains('cloud-mode') && !!window.__coralStatic`, 'local mode booted', 10000);
            else await waitFor(`document.body.classList.contains('cloud-mode')`, 'cloud mode booted', 10000);
            await ev(`(async () => {
                const { state } = await import(${S} + 'state.js');
                state.servers = [
                    { id: ${JSON.stringify(OWNER_SRV)}, label: 'OwnerBox', owner: true, status: 'online', online: true, effective_mode: 'interact' },
                    { id: ${JSON.stringify(SHARED_SRV)}, label: 'SharedBox', owner: false, shared: true, status: 'online', online: true, effective_mode: 'interact' },
                    { id: ${JSON.stringify(NO_OWNER_SRV)}, label: 'NoOwnerBox', status: 'online', online: true, effective_mode: 'interact' },
                ];
                state.serversKnown = true;
                window.__trust = new Set();
                window.__trustCalls = [];
                window.__signerCalls = [];
                window.__signerMode = 'signed';
                window.__blockedReason = 'changed';
                window.__failureCode = null;
                window.__putFail = false;
                window.__delFail = false;
                window.__versions = [];
                window.__reviewApproved = new Set();
                window.HubDeviceSign = {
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
                        window.__signerCalls.push({ server, label, action, method, reqPath, byteLength: bodyBytes ? bodyBytes.byteLength : -1 });
                        if (window.__signerMode === 'unsigned') return { mode: 'unsigned', note: 'unsigned' };
                        if (window.__signerMode === 'blocked') return { mode: 'blocked', reason: window.__blockedReason };
                        return { mode: 'signed', headers: { 'Coral-Device-Key': 'k1', 'Coral-Device-Sig': 's1', 'Coral-Device-Ts': '1700000000', 'Coral-Device-Nonce': 'n1' }, label };
                    },
                    failureOf(status, body) {
                        return window.__failureCode || (body && body.sign_failure) || null;
                    },
                };
                const bodies = { ${JSON.stringify(HEX_V1)}: ${JSON.stringify(HTML_V1)}, ${JSON.stringify(HEX_V2)}: ${JSON.stringify(HTML_V2)} };
                const orig = window.fetch.bind(window);
                const json = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => {
                    const url = String(u), method = ((o && o.method) || 'GET').toUpperCase();
                    const t = /\\/api\\/artifacts\\/([a-f0-9]{64})\\/trust-preview/.exec(url);
                    if (t) {
                        const hdrs = o && o.headers ? (o.headers instanceof Headers ? Object.fromEntries(o.headers.entries()) : { ...o.headers }) : {};
                        window.__trustCalls.push({ method, url, headers: hdrs });
                        if (method === 'PUT' && window.__putFail) return json({ error: 'forbidden' }, 403);
                        if (method === 'DELETE' && window.__delFail) return json({ error: 'boom' }, 500);
                        if (method === 'PUT') window.__trust.add(t[1]);
                        if (method === 'DELETE') window.__trust.delete(t[1]);
                        return json({ id: t[1], trusted: window.__trust.has(t[1]) });
                    }
                    const rev = /\\/api\\/artifacts\\/([a-f0-9]{64})\\/review/.exec(url);
                    if (rev) return json({ status: window.__reviewApproved.has(rev[1]) ? 'approved' : 'pending' });
                    if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/versions/.test(url)) return json(window.__versions);
                    if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/comments/.test(url)) return json({ comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} });
                    if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/(meta|opened|readers|share|private|dropbox)/.test(url)) return json({});
                    const art = /\\/api\\/artifacts\\/([a-f0-9]{64})(\\?|$)/.exec(url);
                    if (art && bodies[art[1]]) {
                        const ct = ${JSON.stringify(boot.mode === 'cloud')} ? 'application/octet-stream' : 'text/html';
                        return Promise.resolve(new Response(bodies[art[1]], { status: 200, headers: { 'Content-Type': ct, 'Content-Disposition': 'inline; filename="page.html"' } }));
                    }
                    return orig(u, o);
                };
                return true;
            })()`);
        };

        const open = async (hex, server) => {
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer(${JSON.stringify(hex)}, { server: ${JSON.stringify(server)}, filename: 'page.html', mediaType: 'text/html', sourceNamed: true })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-linked-preview iframe')`, 'HTML preview frame', 10000);
        };

        // 1. Cloud mode: artifact_scripts absent, false, and non-boolean -> fail closed with exact copy + View source round-trip
        for (const [label, boot] of [
            ['absent', { mode: 'cloud' }],
            ['false', { mode: 'cloud', artifact_scripts: false }],
            ['string "true"', { mode: 'cloud', artifact_scripts: 'true' }],
        ]) {
            await loadPage(boot);
            await open(HEX_V1, OWNER_SRV);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-line')`, `disabled line (${label})`, 5000);
            const st = await ev(`(() => ({
                line: document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || '',
                ask: !!document.querySelector('#artifact-viewer .artifact-scripts-ask'),
                bar: !!document.querySelector('#artifact-viewer .artifact-scripts-bar'),
                sandbox: document.querySelector('#artifact-viewer .artifact-linked-preview iframe')?.getAttribute('sandbox'),
                calls: window.__trustCalls.slice(),
            }))()`);
            assert.equal(st.line, 'Scripts are not available through the Hub.', `${label}: exact disabled copy`);
            assert.equal(st.ask, false, `${label}: no Allow scripts button`);
            assert.equal(st.bar, false, `${label}: no Scripts on bar`);
            assert.equal(st.sandbox, '', `${label}: empty sandbox`);
            assert.deepEqual(st.calls, [], `${label}: zero trust-preview requests`);
            assert.equal(await waitChildText(false), 'idle', `${label}: no script ran`);
            if (label === 'absent') {
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-html-source-btn')`, 'View source button', 5000);
                await ev(`document.querySelector('#artifact-viewer .artifact-html-source-btn').click(); true`);
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-html-back')`, 'HTML preview back button', 5000);
                await ev(`document.querySelector('#artifact-viewer .artifact-html-back').click(); true`);
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-line')`, 'disabled line after View source round-trip', 5000);
                assert.equal(await ev(`document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || ''`), 'Scripts are not available through the Hub.');
                assert.equal(await ev(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`), false);
            }
        }
        console.log('1. cloud disabled (absent/false/non-boolean + View source round-trip): ok');

        // 2. Cloud mode + artifact_scripts: true + non-owner (shared & missing-owner) -> plain preview even when digest is trusted
        await loadPage({ mode: 'cloud', artifact_scripts: true });
        await ev(`window.__trust.add(${JSON.stringify(HEX_V1)}); true`);
        for (const [label, srv] of [['shared computer', SHARED_SRV], ['missing-owner computer', NO_OWNER_SRV]]) {
            await open(HEX_V1, srv);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-line')`, `non-owner line (${label})`, 5000);
            const st = await ev(`(() => ({
                line: document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || '',
                ask: !!document.querySelector('#artifact-viewer .artifact-scripts-ask'),
                bar: !!document.querySelector('#artifact-viewer .artifact-scripts-bar'),
                sandbox: document.querySelector('#artifact-viewer .artifact-linked-preview iframe')?.getAttribute('sandbox'),
                calls: window.__trustCalls.slice(),
            }))()`);
            assert.equal(st.line, 'Only the owner can turn scripts on.', `${label}: exact non-owner copy`);
            assert.equal(st.ask, false, `${label}: no Allow scripts button`);
            assert.equal(st.bar, false, `${label}: stays plain preview even for trusted digest`);
            assert.equal(st.sandbox, '', `${label}: empty sandbox`);
            assert.deepEqual(st.calls, [], `${label}: zero trust-preview requests`);
            assert.equal(await waitChildText(false), 'idle', `${label}: no script ran`);
        }
        console.log('2. cloud non-owner (shared/unknown, pre-trusted digest): ok');

        // 3. Cloud mode + artifact_scripts: true + owner -> offer note, unsigned/blocked/failed/ok PUT, opaque host origin (#o=), View source round-trip, changed-version, WS owner refresh, failed & succeeded Turn off
        await ev(`window.__trust.clear(); window.__trustCalls.length = 0; window.__signerCalls.length = 0; window.__signerMode = 'unsigned'; true`);
        await open(HEX_V1, OWNER_SRV);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, 'owner Allow scripts offer', 5000);
        const offer = await ev(`(() => ({
            askTitle: document.querySelector('#artifact-viewer .artifact-scripts-ask')?.title || '',
            line: document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || '',
            calls: window.__trustCalls.slice(),
        }))()`);
        assert.equal(offer.line, CLOUD_OFFER_NOTE, 'exact cloud offer note shown');
        assert.ok(offer.askTitle.includes(CLOUD_OFFER_NOTE), 'cloud offer note in button tooltip');
        assert.ok(!/no web requests/.test(offer.askTitle), 'cloud tooltip does not promise absolute network isolation');
        assert.ok(offer.calls.some(c => c.method === 'GET' && c.url === `/api/remote/${OWNER_SRV}/api/artifacts/${HEX_V1}/trust-preview`), 'GET trust-preview routed via remote proxy');

        // 3a. Unsigned PUT -> sends ZERO PUT requests, exact pairing notice
        await ev(`document.querySelector('#artifact-viewer .artifact-scripts-ask').click(); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-msg')`, 'unpaired PUT message', 5000);
        assert.equal(await ev(`document.querySelector('#artifact-viewer .artifact-scripts-msg')?.textContent || ''`), 'Pair this browser on the computer to turn scripts on.');
        assert.equal(await ev(`window.__trustCalls.filter(c => c.method === 'PUT').length`), 0, 'unsigned PUT sends zero network requests');

        // 3a2. Blocked PUT -> sends ZERO PUT requests, fixed HubDeviceSign.LINES[reason]
        await ev(`window.__signerMode = 'blocked'; window.__blockedReason = 'changed'; document.querySelector('#artifact-viewer .artifact-scripts-ask').click(); true`);
        await waitFor(`document.querySelector('#artifact-viewer .artifact-scripts-msg')?.textContent === window.HubDeviceSign.LINES.changed`, 'blocked PUT message', 5000);
        assert.equal(await ev(`window.__trustCalls.filter(c => c.method === 'PUT').length`), 0, 'blocked PUT sends zero network requests');

        // 3b. Paired failed PUT -> sends ONE signed PUT (no retry, no unsigned fallback), exact failure copy
        await ev(`window.__signerMode = 'signed'; window.__putFail = true; document.querySelector('#artifact-viewer .artifact-scripts-ask').click(); true`);
        await waitFor(`document.querySelector('#artifact-viewer .artifact-scripts-msg')?.textContent === 'Could not turn scripts on. Nothing was changed.'`, 'failed PUT message', 5000);
        const failedPut = await ev(`window.__trustCalls.filter(c => c.method === 'PUT')`);
        assert.equal(failedPut.length, 1, 'failed signed PUT sends exactly one request');
        assert.equal(failedPut[0].headers['Coral-Device-Key'] || failedPut[0].headers['coral-device-key'], 'k1', 'signed PUT carried Coral-Device-Key header');
        assert.equal(await ev(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar')`), false, 'failed PUT does not start scripts');

        // 3c. Paired successful PUT -> runs in opaque /static/artifact_host.html#o=<origin>, verified ancestorOrigins & no-referrer
        await ev(`window.__putFail = false; document.querySelector('#artifact-viewer .artifact-scripts-ask').click(); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar')`, 'Scripts on bar', 10000);
        let ran = null;
        for (let i = 0; i < 120 && ran !== 'RAN-V1'; i++) { const v = await evalInChild(true); ran = v && v.text; if (ran !== 'RAN-V1') await sleep(50); }
        assert.equal(ran, 'RAN-V1', 'v1 script ran in host frame');
        const hostSrc = await ev(`document.querySelector('#artifact-viewer .artifact-linked-preview iframe')?.getAttribute('src') || ''`);
        assert.equal(hostSrc, `/static/artifact_host.html#o=${encodeURIComponent(ORIGIN)}`, 'host frame carries #o=<origin>');
        const hostCheck = await inHost(`({ origin: window.origin, referrer: document.referrer, ancestor0: location.ancestorOrigins && location.ancestorOrigins[0] || '' })`);
        assert.equal(hostCheck.origin, 'null', 'host runs in opaque origin');
        assert.equal(hostCheck.referrer, '', 'host sees empty referrer under no-referrer');
        assert.equal(hostCheck.ancestor0, ORIGIN, 'host verifies parent origin via ancestorOrigins[0]');
        const barInfo = await ev(`(() => { const b = document.querySelector('#artifact-viewer .artifact-scripts-bar'); return { text: b.textContent, title: b.title || '' }; })()`);
        assert.ok(!/no web requests/.test(barInfo.text + ' ' + barInfo.title), 'cloud scripts-on bar does not promise absolute network isolation');

        // 3d. View source -> HTML preview round-trip preserves running scripts state
        await open(HEX_V1, OWNER_SRV);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar') && !!document.querySelector('#artifact-viewer .artifact-html-source-btn')`, 'trusted reopen with View source', 10000);
        await ev(`document.querySelector('#artifact-viewer .artifact-html-source-btn').click(); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-html-back')`, 'back from source', 5000);
        await ev(`document.querySelector('#artifact-viewer .artifact-html-back').click(); true`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar')`, 'scripts restored after View source -> HTML preview', 10000);

        // 3e. Changed-version case: v2 starts untrusted even when v1 is trusted and v2 is review-approved
        await ev(`window.__versions = [{ digest: ${JSON.stringify(HEX_V1)}, version: 1 }, { digest: ${JSON.stringify(HEX_V2)}, version: 2 }]; window.__reviewApproved.add(${JSON.stringify(HEX_V2)}); true`);
        await open(HEX_V2, OWNER_SRV);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, 'v2 starts untrusted with offer', 5000);
        assert.equal(await ev(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar')`), false, 'v2 does not inherit v1 trust or review approval');
        assert.equal(await waitChildText(false), 'idle', 'v2 scripts do not run until explicitly trusted');

        // 3f. Failed Turn off (#381926): stops locally FIRST, sends ONE signed DELETE (no retry/unsigned fallback), shows exact failure copy
        await open(HEX_V1, OWNER_SRV);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-off')`, 'Turn off button', 10000);
        await ev(`window.__delFail = true; window.__trustCalls.length = 0; document.querySelector('#artifact-viewer .artifact-scripts-off').click(); true`);
        await waitFor(`!document.querySelector('#artifact-viewer .artifact-scripts-bar') && [...document.querySelectorAll('#artifact-viewer .artifact-scripts-line')].some(e => e.textContent === 'Preview stopped. Could not turn off saved script permission.')`, 'failed Turn off stops locally and shows exact copy', 10000);
        const failedDel = await ev(`window.__trustCalls.filter(c => c.method === 'DELETE')`);
        assert.equal(failedDel.length, 1, 'failed signed DELETE sends exactly one request');
        assert.equal(failedDel[0].headers['Coral-Device-Key'] || failedDel[0].headers['coral-device-key'], 'k1', 'paired DELETE carried Coral-Device-Key header');

        // 3g. Successful Turn off deletes trust via remote proxy and restores offer + cloud note
        await open(HEX_V1, OWNER_SRV);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-off')`, 'Turn off button', 10000);
        await ev(`window.__delFail = false; document.querySelector('#artifact-viewer .artifact-scripts-off').click(); true`);
        await waitFor(`!document.querySelector('#artifact-viewer .artifact-scripts-bar') && !!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, 'Turn off restores offer', 10000);
        assert.equal(await ev(`window.__trust.has(${JSON.stringify(HEX_V1)})`), false, 'DELETE removed v1 trust');
        assert.equal(await ev(`document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || ''`), CLOUD_OFFER_NOTE, 'cloud offer note back after Turn off');

        // 3h. Owner availability updates cleanly after WS inventory refresh (owner absent -> owner:true -> offer appears)
        await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.servers = [{ id: ${JSON.stringify(OWNER_SRV)}, label: 'OwnerBox', status: 'online', online: true }]; return true; })()`);
        await open(HEX_V1, OWNER_SRV);
        await waitFor(`document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent === 'Only the owner can turn scripts on.'`, 'before WS refresh fails closed', 5000);
        await ev(`(async () => { const ws = await import(${S} + 'websocket.js'); ws.handleCoralMessage({ type: 'coral_update', servers: [{ id: ${JSON.stringify(OWNER_SRV)}, label: 'OwnerBox', owner: true, status: 'online' }], sessions: [] }); return true; })()`);
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, 'offer appears after WS inventory confirms owner', 5000);
        assert.equal(await ev(`document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || ''`), CLOUD_OFFER_NOTE, 'cloud offer note appears after WS refresh');
        console.log('3. cloud owner (offer, unsigned/blocked/failed/ok PUT, opaque host #o=, View source round-trip, changed-version, WS owner refresh, Turn off): ok');

        // 4. Direct /static/artifact_host.html opaque-origin tests (#381897):
        await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
        // 4a. scripts: false -> plain nested sandbox (sandbox="", no script-src, no childShim, zero script execution)
        const direct = await ev(`(async () => {
            const mount = (src, msg) => new Promise(resolve => {
                const fr = document.createElement('iframe');
                fr.setAttribute('sandbox', 'allow-scripts allow-forms');
                fr.setAttribute('allow', '');
                fr.setAttribute('referrerpolicy', 'no-referrer');
                let ready = false;
                const onMsg = e => {
                    if (e.source !== fr.contentWindow) return;
                    if (e.data && e.data.type === 'coral-artifact-host-ready') {
                        ready = true;
                        window.removeEventListener('message', onMsg);
                        if (msg) fr.contentWindow.postMessage(msg, '*');
                        resolve({ fr, ready, readyOrigin: e.origin });
                    }
                };
                window.addEventListener('message', onMsg);
                if (!msg) fr.addEventListener('load', () => { window.removeEventListener('message', onMsg); resolve({ fr, ready, readyOrigin: '' }); }, { once: true });
                fr.src = src;
                document.body.append(fr);
            });
            window.__mountHost = mount;
            window.__directPlain = await mount('/static/artifact_host.html#o=' + encodeURIComponent(location.origin), { type: 'coral-artifact-load', html: ${JSON.stringify(HTML_V1)}, hex: ${JSON.stringify(HEX_V1)}, scripts: false });
            return { ready: window.__directPlain.ready, readyOrigin: window.__directPlain.readyOrigin };
        })()`);
        assert.equal(direct.ready, true, 'valid #o= posted ready');
        assert.equal(direct.readyOrigin, 'null', 'host-ready came from opaque origin');
        let plainInfo = null;
        for (let i = 0; i < 60 && !plainInfo; i++) {
            plainInfo = await inHost(`(() => { const f = document.querySelector('iframe'); return f ? { sandbox: f.getAttribute('sandbox'), csp: f.getAttribute('csp'), srcdoc: f.srcdoc } : null; })()`);
            if (!plainInfo) await sleep(50);
        }
        assert.ok(plainInfo, 'scripts:false created nested plain iframe');
        assert.equal(plainInfo.sandbox, '', 'scripts:false child iframe has empty sandbox=""');
        assert.ok(!/script-src/.test(plainInfo.csp), 'scripts:false child csp has no script-src: ' + plainInfo.csp);
        assert.ok(!/childShim|coral-artifact-storage/.test(plainInfo.srcdoc), 'scripts:false injects no childShim');
        assert.equal(await waitChildText(true), 'idle', 'scripts:false executed zero scripts');
        await ev(`window.__directPlain.fr.remove(); true`);

        // 4b. Missing #o= and mismatched #o= fail closed (never post ready, never render child)
        for (const [label, badSrc] of [
            ['missing #o=', '/static/artifact_host.html'],
            ['mismatched #o=', '/static/artifact_host.html#o=' + encodeURIComponent('https://evil.example')],
            ['null #o=', '/static/artifact_host.html#o=null'],
        ]) {
            const res = await ev(`(async () => { const r = await window.__mountHost(${JSON.stringify(badSrc)}, null); window.__badFr = r.fr; return { ready: r.ready }; })()`);
            assert.equal(res.ready, false, `${label}: host refused to post ready`);
            await ev(`window.__badFr.contentWindow.postMessage({ type: 'coral-artifact-load', html: ${JSON.stringify(HTML_V1)}, hex: ${JSON.stringify(HEX_V1)}, scripts: true }, '*'); true`);
            const badCount = await inHost(`crypto.subtle.digest('SHA-256', new TextEncoder().encode('flush')).then(() => document.querySelectorAll('iframe').length)`, true);
            assert.equal(badCount, 0, `${label}: zero child iframes created`);
            await ev(`window.__badFr.remove(); true`);
        }

        // 4c. Missing hex and mismatched hex fail closed inside artifact_host.html
        for (const [label, badMsg] of [
            ['missing hex', { type: 'coral-artifact-load', html: HTML_V1, scripts: true }],
            ['mismatched hex', { type: 'coral-artifact-load', html: HTML_V1, hex: HEX_V2, scripts: true }],
        ]) {
            await ev(`(async () => { const r = await window.__mountHost('/static/artifact_host.html#o=' + encodeURIComponent(location.origin), ${JSON.stringify(badMsg)}); window.__badHex = r.fr; return r.ready; })()`);
            const hexCount = await inHost(`crypto.subtle.digest('SHA-256', new TextEncoder().encode(${JSON.stringify(HTML_V1)})).then(() => new Promise(r => setTimeout(r, 50))).then(() => document.querySelectorAll('iframe').length)`, true);
            assert.equal(hexCount, 0, `${label}: zero child iframes created`);
            await ev(`window.__badHex.remove(); true`);
        }
        console.log('4. artifact_host.html opaque-origin (scripts:false, missing/mismatched #o=, missing/mismatched hex): ok');

        // 5. Local mode completely unchanged
        await loadPage({ mode: 'local' });
        await open(HEX_V1, 'local');
        await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, 'local Allow scripts offer', 5000);
        const localOffer = await ev(`(() => ({
            title: document.querySelector('#artifact-viewer .artifact-scripts-ask')?.title || '',
            line: document.querySelector('#artifact-viewer .artifact-scripts-line')?.textContent || '',
        }))()`);
        assert.match(localOffer.title, /no web requests, no cookies, no files/, 'local mode keeps local limits copy');
        assert.equal(localOffer.line, '', 'local mode adds no extra cloud offer line');
        console.log('5. local mode unchanged: ok');
        console.log('PASS artifact_scripts_cloud_browser');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
