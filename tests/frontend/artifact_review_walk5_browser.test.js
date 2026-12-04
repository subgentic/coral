// Beta walk 5 (task #23400), the review dialog at 1280 and 390, light and dark:
//  5. one file, one name: a file whose earlier version had another name says so beside its own name in the title ("· was QA candidate.md"), and a file that kept its name says nothing more;
//  6. scripts: one control, named Allow scripts, in one place (the notice's button and the ⋯ menu say the same words), and allowing them does not move the page under the pointer.
// Real Chrome against an isolated Coral; the artifact, versions, comments and trust routes are stubbed (helpers/artifact_versions_stub.js and a todo page).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Todo</title><style>body{font-family:sans-serif;padding:16px}</style></head>
<body><h1>To-do list</h1><input id="inp" placeholder="What needs doing?"><button id="add">Add task</button><ul id="list"></ul>
<script>document.getElementById('add').addEventListener('click', function () { var li = document.createElement('li'); li.textContent = document.getElementById('inp').value; document.getElementById('list').appendChild(li); });</script></body></html>`;
const HEX = crypto.createHash('sha256').update(PAGE).digest('hex');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    let tag = '';
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 300)); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/walk5-${n}-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const close = () => ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 844, true]]) for (const theme of ['light', 'dark']) {
            tag = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.setItem('coral-theme', '${theme}'); document.documentElement.setAttribute('data-theme', '${theme}'); true`);

            // 5. One file, one name. The stub's three versions are all release-plan.md: nothing more is said. Then v1 was uploaded as QA candidate.md: the title says so.
            await ev(STUB);
            const openPlan = async () => { await close(); await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md' })).then(() => true)`); await waitFor(`!!document.querySelector('#artifact-viewer .av-current')`, `${tag}: the version bar`, 10000); };
            await openPlan();
            assert.equal(await ev(`!!document.querySelector('#artifact-viewer .artifact-viewer-aka')`), false, `${tag}: a file that kept its name says no other name`);
            await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => /\\/versions/.test(String(u)) ? f(u, o).then(r => r.json()).then(rows => new Response(JSON.stringify(rows.map(x => x.version === 1 ? { ...x, name: 'QA candidate.md' } : x)), { status: 200, headers: { 'Content-Type': 'application/json' } })) : f(u, o); return true; })()`);
            await openPlan();
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-aka')`, `${tag}: the title names the earlier name`, 6000);
            const title = await ev(`(() => { const t = document.querySelector('#artifact-viewer .artifact-viewer-title'); return { name: t.querySelector('.artifact-viewer-title-name').textContent, aka: t.querySelector('.artifact-viewer-aka').textContent, all: t.textContent }; })()`);
            assert.equal(title.name, 'release-plan.md', `${tag}: the file's own name stays the title: ${JSON.stringify(title)}`);
            assert.equal(title.aka, ' · was QA candidate.md', `${tag}: and its earlier name is said beside it: ${JSON.stringify(title)}`);
            await shot('one-name');
            await close();

            // 6. Scripts: one control, Allow scripts, and the page stays where it is when they are allowed.
            await ev(`(() => { window.__trust = new Set(); const page = ${JSON.stringify(PAGE)}; const real = window.fetch;
                const json = (o, s = 200) => Promise.resolve(new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET';
                    if (!url.includes('${HEX}')) return real(u, o);
                    if (/trust-preview/.test(url)) { if (method === 'PUT') window.__trust.add('${HEX}'); if (method === 'DELETE') window.__trust.delete('${HEX}'); return json({ id: '${HEX}', trusted: window.__trust.has('${HEX}'), remembered: true }); }
                    if (/\\/(versions|comments)/.test(url)) return json(/comments/.test(url) ? { comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} } : []);
                    return Promise.resolve(new Response(page, { status: 200, headers: { 'Content-Type': 'text/html' } })); };
                return true; })()`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${HEX}', { filename: 'index.html', mediaType: 'text/html', sourceNamed: false })).then(() => true)`);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-ask')`, `${tag}: the scripts offer`, 10000);
            const words = await ev(`(() => { const d = document.querySelector('#artifact-viewer'); const seen = e => !!e && !e.hidden && e.getClientRects().length > 0; return { ask: d.querySelector('.artifact-scripts-ask').textContent.trim(), askSeen: seen(d.querySelector('.artifact-scripts-ask')), menu: d.querySelector('.artifact-viewer-scripts-item')?.textContent.trim() || '' }; })()`);
            assert.deepEqual(words, { ask: 'Allow scripts', askSeen: true, menu: 'Allow scripts' }, `${tag}: one control, Allow scripts, said the same on the preview and in the ⋯ menu: ${JSON.stringify(words)}`);
            await shot('scripts-off');
            await ev(`document.querySelector('#artifact-viewer .artifact-scripts-ask').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-go')`, `${tag}: the confirmation`, 5000);
            const before = await ev(`(() => { const d = document.querySelector('#artifact-viewer'); const named = [...d.querySelectorAll('button')].filter(b => b.getClientRects().length && /scripts/i.test(b.textContent)).map(b => b.textContent.trim()); return { named, frame: Math.round(d.querySelector('.artifact-linked-preview iframe').getBoundingClientRect().top), go: (r => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }))(d.querySelector('.artifact-scripts-go').getBoundingClientRect()) }; })()`);
            assert.deepEqual(before.named, ['Allow scripts'], `${tag}: while it asks, one Allow scripts button shows: ${JSON.stringify(before)}`);
            await shot('scripts-ask');
            await ev(`document.querySelector('#artifact-viewer .artifact-scripts-go').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer .artifact-scripts-bar') && !!document.querySelector('#artifact-viewer .artifact-scripts-bar ~ iframe, #artifact-viewer .artifact-linked-preview iframe')`, `${tag}: scripts on`, 10000);
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the bar and the frame settle
            const after = await ev(`Math.round(document.querySelector('#artifact-viewer .artifact-linked-preview iframe, #artifact-viewer .artifact-scripts-bar ~ iframe').getBoundingClientRect().top)`);
            assert.ok(Math.abs(after - before.frame) <= 2, `${tag}: allowing scripts does not move the page under the pointer: the frame was at ${before.frame}, now ${after}`);
            await shot('scripts-on');
            await close();
        }
        console.log('PASS walk 5 review dialog: one name per file, one Allow scripts control, no jump');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
