// task #22931: a held Operator reply says Queued even when the agent has replied before (it said Replied), and a thread at its reply limit says so. Same stubs as artifact_comment_queued_browser (#14860).
// (#14860) A comment held for a busy agent says so: "Queued for <agent>, delivers when it's free", then Sent to it once the server has delivered it (ask.queued off).
// Style of artifact_comment_read_status_browser (#14129, the Operator: "I'd like this to tell me when the agent has read the message"): Sent to A -> Read by A, <time> (the server saw the agent's own read call
// return the comment: asks[].read_at) -> A replied. Never "unread": a view with no read_at (a guest's, or an older server's) says only Sent. The line moves on by itself while the panel is open (the panel's own poll).
// 1280 and 390 px. The comments are stubbed at the page's fetch, with the asks the server's view carries. Isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const HEX = 'f'.repeat(64);
const MD = ['# Plan', '', 'A plan to read.', ''].join('\n');
const ago = ms => new Date(Date.now() - ms).toISOString();
const ASK = (agent, extra = {}) => ({ agent, open: true, replies: 0, seen: false, nudged: false, ...extra });
const COMMENTS = [
    { id: 3, parent_id: null, anchor: { whole: true }, body: 'Is the ground gone?', asks: [ASK('Writer Q', { queued: true, replies: 3, seen: true, read_at: ago(15 * 60000) })] },
    { id: 4, parent_id: 3, anchor: { whole: true }, body: 'Yes: it is coral all the way down.', author: { kind: 'agent', issuer: 'a', subject: 's', name: 'Writer Q' }, mine: false },
    { id: 5, parent_id: 3, anchor: { whole: true }, body: 'Instead of ground we should have the entire thing be coral', asks: [] },
    { id: 6, parent_id: null, anchor: { whole: true }, body: 'Keep going.', asks: [ASK('Writer R', { replies: 5, limit_reached: true })] },
].map((c, i) => ({ ...c, author: c.author || { kind: 'owner', issuer: 'local', subject: 'Operator' }, created_at: ago((20 - i) * 60000) }));

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.clear(); globalThis.__coralCommentsPollMs = 300; window.__cs = ${JSON.stringify(COMMENTS)}; (() => { const real = window.fetch, json = (o, s = 200) => Promise.resolve(new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (url.includes('/api/artifacts/${HEX}/comments') && m === 'GET') return json({ comments: window.__cs.map(c => ({ ...c, deleted: false, mine: true, can: { reply: true, edit: false, delete: false, resolve: true } })), locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} });
                    if (url.includes('/api/artifacts/${HEX}')) return Promise.resolve(new Response(${JSON.stringify(MD)}, { status: 200, headers: { 'Content-Type': 'text/markdown' } }));
                    return real(u, o); }; return true; })()`);
            await ev(`(async () => { const v = await import(${S} + 'artifact_viewer.js'); v.openArtifactViewer(${JSON.stringify(HEX)}, { filename: 'plan.md', board: 'ask-team' }); return true; })()`);
            await waitFor(`!!document.querySelector('.ac-toggle')`, `${at}the comments toggle`, 8000);
            await ev(`(() => { const t = document.querySelector('.ac-toggle'); if (t && t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
            await waitFor(`document.querySelectorAll('#artifact-viewer .ac-card').length >= 2`, `${at}the threads`, 8000);
            const line = id => ev(`(document.querySelector('#artifact-viewer .ac-card[data-id="${id}"] .ac-ask-status')?.textContent || '').replace(/\\s+/g, ' ').trim()`);
            check(await line(3) === "Queued for Writer Q, delivers when it's free", `${at}a held Operator reply says Queued although the agent replied before: ` + JSON.stringify(await line(3)));
            check(!/replied|Read by/.test(await line(3)), `${at}and not "replied" or "Read by": ` + JSON.stringify(await line(3)));
            check(/The agent has reached its reply limit here$/.test(await line(6)), `${at}a thread at its limit says so: ` + JSON.stringify(await line(6)));
            await ev(`window.__cs[0].asks[0].queued = false; true`); // the agent became free: the server delivered it
            await waitFor(`!/Queued/.test((document.querySelector('#artifact-viewer .ac-card[data-id="3"] .ac-ask-status')?.textContent || ''))`, `${at}the line leaves Queued by itself`, 8000);
            check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), `${at}no horizontal overflow`);
        }
    } finally { await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS a held Operator reply says Queued after the agent replied, and a thread at the limit says so');
})().catch(e => { console.error(e); process.exit(1); });
