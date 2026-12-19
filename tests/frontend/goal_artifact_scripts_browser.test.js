// A built page can be tried from the goal page the way it can from the review sheet (task #25096, the v2.1.31 phone walk M6): the goal's file pane offers the same
// Allow scripts control, and allowing runs the file in the same sandbox (artifact_host.html, sandbox="allow-scripts allow-forms"), trusted for this exact version only.
// The plain preview's notice says what is off in words a phone can act on (no "Download the file for the original"). At 1280 and 390.
// Real Chrome against an isolated Coral. The artifact, trust, versions and comments routes are stubbed; the real goal pane, artifact_preview.js, artifact_scripts.js and artifact_host.html.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const TODO_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Todo</title></head>
<body><h1>Todo</h1><input id="inp" placeholder="Add item"><button id="add">Add</button><ul id="list"></ul>
<script>document.getElementById('add').addEventListener('click', function () { var li = document.createElement('li'); li.textContent = document.getElementById('inp').value; document.getElementById('list').appendChild(li); });
document.body.setAttribute('data-ready', 'true');</script></body></html>`;
const HEX = crypto.createHash('sha256').update(TODO_HTML).digest('hex');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const childFrame = async expr => { // the file's own document, inside artifact_host.html's frame
        const host = (await client.Target.getTargets()).targetInfos.find(t => t.type === 'iframe' && /artifact_host\.html/.test(t.url));
        if (!host) return undefined;
        const { sessionId } = await client.Target.attachToTarget({ targetId: host.targetId, flatten: true });
        try {
            await client.send('Page.enable', {}, sessionId);
            const child = ((await client.send('Page.getFrameTree', {}, sessionId)).frameTree.childFrames || [])[0];
            if (!child) return undefined;
            const { executionContextId } = await client.send('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'probe-' + Date.now() }, sessionId);
            return (await client.send('Runtime.evaluate', { contextId: executionContextId, expression: expr, returnByValue: true }, sessionId)).result.value;
        } finally { await client.Target.detachFromTarget({ sessionId }).catch(() => {}); }
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => {
                window.__trust = new Set(); const body = ${JSON.stringify(TODO_HTML)};
                const orig = window.fetch.bind(window);
                const json = o => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET';
                    const t = /\\/api\\/artifacts\\/([a-f0-9]{64})\\/trust-preview/.exec(url);
                    if (t) { if (method === 'PUT') window.__trust.add(t[1]); if (method === 'DELETE') window.__trust.delete(t[1]); return json({ id: t[1], trusted: window.__trust.has(t[1]) }); }
                    if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/(versions|comments|reviews?)/.test(url)) return json(/comments/.test(url) ? { comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} } : []);
                    if (/\\/api\\/artifacts\\/[a-f0-9]{64}(\\?|$)/.test(url)) return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } }));
                    return orig(u, o); };
                const host = document.createElement('aside'); host.id = 'goal-file-pane-test'; host.className = 'goal-detail'; host.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg-primary);overflow:auto';
                document.body.append(host);
                return true;
            })()`);
            await ev(`import(${S} + 'goal_artifacts.js').then(m => { m.openArtifactInPane({ uri: 'coral://artifacts/${HEX}', name: 'todo.html', media_type: 'text/html', size: ${TODO_HTML.length}, created_at: new Date().toISOString(), version: 1 }, { team: 'demo', host: document.getElementById('goal-file-pane-test') }); return true; })`);
            const P = '#goal-file-pane-test';
            await waitFor(`!!document.querySelector('${P} .artifact-linked-preview iframe')`, at + 'the HTML preview in the goal pane', 15000);
            await waitFor(`[...document.querySelectorAll('${P} button')].some(b => b.textContent.trim() === 'Allow scripts' && b.getClientRects().length > 0)`, at + 'the goal pane offers Allow scripts, as the review sheet does (M6)', 10000); // the trust is read after the plain preview draws
            const plain = await ev(`(() => { const n = document.querySelector('${P} .artifact-linked-notice'), a = [...document.querySelectorAll('${P} button')].find(b => b.textContent.trim() === 'Allow scripts' && b.getClientRects().length > 0), r = a?.getBoundingClientRect();
                return { notice: n ? n.firstChild.nodeValue || n.textContent : '', ask: !!a, h: r ? r.height : 0, frameSandbox: document.querySelector('${P} .artifact-linked-preview iframe').getAttribute('sandbox') }; })()`);
            await shot(`goal-file-scripts-off-${w}`);
            assert.ok(plain.ask, at + 'the goal pane offers Allow scripts, as the review sheet does (M6): ' + JSON.stringify(plain));
            if (mobile) assert.ok(plain.h >= 40, at + 'Allow scripts is a touch target: ' + plain.h);
            assert.equal(plain.frameSandbox, '', at + 'until allowed the file is drawn with scripts off (an empty sandbox)');
            assert.doesNotMatch(plain.notice, /Download the file/, at + 'no advice a phone cannot follow: ' + plain.notice);
            assert.match(plain.notice, /Scripts are off in this preview/, at + 'the notice says scripts are off: ' + plain.notice);
            assert.match(plain.notice, /do not work yet\. Allow scripts to try it\./, at + 'a file with scripts says plainly that its buttons do not work until scripts are allowed, so the app does not just look dead beside Approve (task #28054, agy walk #28041 finding 9): ' + plain.notice);
            await ev(`[...document.querySelectorAll('${P} button')].find(b => b.textContent.trim() === 'Allow scripts' && b.getClientRects().length > 0).click(); true`);
            await waitFor(`!!document.querySelector('${P} .artifact-scripts-bar')`, at + 'the Scripts are on bar', 10000);
            const on = await ev(`(() => { const f = document.querySelector('${P} .artifact-linked-preview iframe'); return { src: f.getAttribute('src') || '', sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow') }; })()`);
            assert.match(on.src, /artifact_host\.html/, at + 'the file runs in the review sheet\'s host page: ' + JSON.stringify(on));
            assert.equal(on.sandbox, 'allow-scripts allow-forms', at + 'the same sandbox, nothing more: ' + JSON.stringify(on));
            assert.equal(on.allow, '', at + 'no device access');
            assert.deepEqual(await ev(`[...window.__trust]`), [HEX], at + 'trust is this exact version of the file');
            let ready;
            for (let i = 0; i < 100 && ready !== 'true'; i++) { ready = await childFrame(`document.body && document.body.getAttribute('data-ready')`); if (ready !== 'true') await sleep(50); }
            assert.equal(ready, 'true', at + 'the page ran its script');
            await childFrame(`(() => { document.getElementById('inp').value = 'Buy milk'; document.getElementById('add').click(); return true; })()`);
            assert.equal(await childFrame(`document.querySelectorAll('#list li').length`), 1, at + 'the page can be tried: Add adds an item');
            await shot(`goal-file-scripts-on-${w}`);
            await ev(`document.querySelector('${P} .artifact-scripts-off').click(); true`);
            await waitFor(`!document.querySelector('${P} .artifact-scripts-bar') && [...document.querySelectorAll('${P} button')].some(b => b.textContent.trim() === 'Allow scripts')`, at + 'Turn off puts the offer back', 10000);
            assert.deepEqual(await ev(`[...window.__trust]`), [], at + 'Turn off forgets the trust');
        }
        console.log('PASS the goal page offers Allow scripts like the review sheet: same sandbox, this version only, phone words, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
