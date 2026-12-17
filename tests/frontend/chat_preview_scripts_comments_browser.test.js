// An HTML file opened from a chat (task #27320, the Operator: "no way to enable scripts in preview", "also, it has no comments option"): the chat's file preview offers Allow scripts under the
// #14730 rules and has Comments, as the single-artifact viewer does. Before the fix the chat preview drew the HTML without the scripts option, and its comments never showed for a file drawn
// in a frame (they only attached to text). Real Chrome against an isolated Coral, a mock agent's page, the artifact, trust and comments routes stubbed in the page; 1280 and 390 px.
// Checks: the plain frame and the offer, nothing trusted yet; Comments shows, opens the file's comment and offers a comment on the whole document; Allow scripts trusts THIS digest and the
// View source and back keep Comments on the whole document; file runs in the host frame (scripts, never same-origin) with the bar outside it; Comments stays.
const crypto = require('node:crypto');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const HTML = '<h1>Jump hunt</h1><p id="o">idle</p><script>document.getElementById("o").textContent = "RAN";</script>';
const HEX = crypto.createHash('sha256').update(HTML).digest('hex');
const NAME = 'jump-hunt-2.html';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shown = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && !e.hidden && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`localStorage.setItem('coral-preview-pane-dock', 'column'); localStorage.removeItem('coral-artifact-comments-open'); localStorage.removeItem('coral-artifact-comments-open-review'); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveListLoaded', 'settings');
            await ev(`window.__m.add('hp-agent', 'H', 3, { sleeping: false }); window.selectLiveSession('hp-agent', 'claude', 'hp-agent-id', 'local'); true`);
            await waitFor('window.__rendered().length > 0', `${tag}: the agent chat`, 10000);
            await ev(`(() => {
                const real = window.fetch, hex = ${JSON.stringify(HEX)}, body = ${JSON.stringify(HTML)}, name = ${JSON.stringify(NAME)};
                window.__trust = new Set(); window.__trustCalls = [];
                const json = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } }));
                const comment = { id: 1, parent_id: null, anchor: { whole: true }, body: 'Please check the jumps.', author: { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: '2026-12-16T00:00:00Z', deleted: false, mine: true, can: { reply: true, edit: true, delete: true, resolve: true } };
                window.fetch = (input, opts) => {
                    const u = new URL(input?.url || input, location.href), method = (opts && opts.method) || 'GET', root = '/api/artifacts/' + hex;
                    if (!u.pathname.startsWith(root)) return real(input, opts);
                    const rest = u.pathname.slice(root.length);
                    if (rest === '/trust-preview') { window.__trustCalls.push(method); if (method === 'PUT') window.__trust.add(hex); if (method === 'DELETE') window.__trust.delete(hex); return json({ id: hex, trusted: window.__trust.has(hex) }); }
                    if (rest === '/comments') return json({ comments: [comment], locked: false, you: { kind: 'owner', name: 'Operator', can_comment: true, reason: '', can_lock: true }, limits: { body: 8192, quote: 2048, comments: 500 } });
                    if (rest === '/review-drafts') return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (rest === '/versions') return json([]);
                    if (rest === '/tags') return json({ tags: ['read'] });
                    if (rest === '/reveal') return json({ local_operator: false });
                    if (rest === '') return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/html', 'Content-Disposition': 'inline; filename="' + name + '"' } }));
                    return json({ error: 'not here' }, 404);
                };
                return true;
            })()`);
            await ev(`window.openFilePreview('coral://artifacts/${HEX}'); true`); // the entry point a tap on a file in the chat reaches
            await waitFor(`!!document.querySelector('#preview-body .artifact-linked-preview iframe')`, `${tag}: the HTML preview`, 10000);

            // 1. the plain frame and the offer: nothing trusted, nothing ran
            const offered = await waitFor(shown('#preview-body .artifact-scripts-ask'), `${tag}: the Allow scripts offer`, 5000).then(() => true, () => false);
            check(`${tag}: the chat preview offers Allow scripts for the HTML file`, offered, await ev(`(document.querySelector('#preview-body .artifact-linked-notice') || {}).textContent || 'no notice'`));
            check(`${tag}: and runs nothing before it is allowed`, await ev(`!document.querySelector('#preview-body .artifact-scripts-bar') && !window.__trust.size && !window.__trustCalls.includes('PUT')`));

            // 2. Comments: one toggle in the toolbar; it opens the file's comment and a comment on the whole document
            const toggle = await waitFor(shown('#preview-toolbar .ac-toggle'), `${tag}: the Comments toggle`, 5000).then(() => true, () => false);
            check(`${tag}: the chat preview has a Comments toggle`, toggle && await ev(`document.querySelectorAll('#preview-toolbar .ac-toggle').length === 1`));
            if (toggle) {
                await ev(`document.querySelector('#preview-toolbar .ac-toggle').click(); true`);
                const opened = await waitFor(`document.querySelector('#preview-toolbar .ac-toggle').getAttribute('aria-expanded') === 'true' && /Please check the jumps/.test((document.querySelector('#preview-main .ac-panel') || {}).textContent || '')`, `${tag}: the comments open`, 6000).then(() => true, () => false);
                check(`${tag}: Comments opens the file's comment`, opened, await ev(`((document.querySelector('#preview-main .ac-panel') || {}).textContent || '').slice(0, 160)`));
                check(`${tag}: and offers a comment on the whole document`, await ev(shown('#preview-main .ac-panel .ac-whole')));
                await ev(`document.querySelector('#preview-toolbar .ac-toggle').click(); true`);
                await waitFor(`document.querySelector('#preview-toolbar .ac-toggle').getAttribute('aria-expanded') === 'false'`, `${tag}: the comments close`, 6000);
            }

            // 3. View source and back (before scripts: a file running its scripts has no View source): the comments stay on the whole document
            const src = await ev(`(() => { const b = [...document.querySelectorAll('#preview-body button, #preview-toolbar button')].find(x => /View source/i.test(x.textContent)); if (!b) return false; b.click(); return true; })()`);
            if (src) {
                await waitFor(`!!document.querySelector('#preview-body .artifact-html-back')`, `${tag}: the source`, 6000);
                await ev(`document.querySelector('#preview-body .artifact-html-back').click(); true`);
                await waitFor(`!!document.querySelector('#preview-body .artifact-linked-preview iframe')`, `${tag}: back to the frame`, 6000);
                check(`${tag}: back from View source, Comments is still there`, await waitFor(shown('#preview-toolbar .ac-toggle'), `${tag}: Comments after Back`, 4000).then(() => true, () => false));
            } else check(`${tag}: View source is offered`, false);
            // 4. Allow scripts trusts this digest; the file runs in the host frame, with the bar outside it
            if (offered) {
                await ev(`document.querySelector('#preview-body .artifact-scripts-ask').click(); true`);
                const on = await waitFor(`!!document.querySelector('#preview-body .artifact-scripts-bar') && !!document.querySelector('#preview-body .artifact-linked-preview iframe[src*="artifact_host.html"]')`, `${tag}: scripts on`, 10000).then(() => true, () => false);
                const frame = await ev(`(() => { const f = document.querySelector('#preview-body .artifact-linked-preview iframe[src*="artifact_host.html"]'); return f ? { sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow') } : null; })()`);
                check(`${tag}: Allow scripts trusts this version and runs it in the host frame`, on && trusted(await ev(`[...window.__trust]`)) && frame && /(^| )allow-scripts( |$)/.test(frame.sandbox) && !/allow-same-origin/.test(frame.sandbox) && frame.allow === '', JSON.stringify(frame));
                check(`${tag}: Comments stays with scripts on`, await ev(shown('#preview-toolbar .ac-toggle')));
                // turn them off again: the next width starts from an untrusted file
                await ev(`window.__trust.clear(); true`);
            }

        }
    } finally { await client.close(); }
    function trusted(list) { return Array.isArray(list) && list.length === 1 && list[0] === HEX; }
    if (results.some(x => !x)) { console.error(`${results.filter(x => !x).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} chat preview checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
