// Task #27239 round 1 (QA Reviewer 2's MUST): a Needs you row is kept on a redraw when its inputs are the same, and whether its agent is running is one of them. A file row ("To review")
// drawn while its uploader is not running has an agent circle that opens nothing; once the uploader runs, the next redraw gives the circle the agent's chat (data-agent-link), and when the
// uploader starts again under a new session the link follows it. At 1280 and 390, the uploader's ask-free file only, so no other part of the row changes with the agent.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, NAME = 'Uploader draft.md';
    const circle = `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(NAME)}))?.querySelector('.ir-agent')`;
    // a redraw as the page makes one: a question comes in (the list is drawn again in place, and an unchanged row is kept)
    const redraw = async () => { const n = await ev(`window.__asks.push({ kind: 'ask', board: 'kept-team', board_label: 'kept-team', id: window.__asks.length + 1, asker: 'Asker', text: 'Question ' + (window.__asks.length + 1), at: new Date().toISOString() }); window.__asks.length`);
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-question').length >= ${n}`, `question ${n} drawn`, 10000); await ev(framesJs(6)); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.setItem('coral-inbox-group-mode','none');localStorage.setItem('coral-inbox-group-review-goal','false');" });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { const original = window.fetch, team = 'kept-team', hex = n => n.toString(16).padStart(64, '0'), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
                window.__asks = []; const files = [{ team, id: hex(1), name: ${JSON.stringify(NAME)}, media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - 9 * 86400000).toISOString(), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/' + hex(1), produced_by: 'Uploader', session_id: '' }];
                window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname;
                    if (p.endsWith('/review-drafts')) return json({ drafts_supported: false, drafts: [], count: 0, revision: 0, can_write: false, can_send: false });
                    if (p === '/api/team-artifacts') return json(window.__reviewFixturePage(u, location.href, { [team]: files }));
                    if (p === '/api/operator-asks') return json(JSON.parse(JSON.stringify(window.__asks)));
                    if (p.startsWith('/api/board/' + team + '/artifacts')) return json({ project: team, artifacts: [], has_more: false });
                    return original(url, o); };
                T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); return true; })()`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => import(${S} + 'inbox_reviews.js')).then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`!!(${circle})`, `${w}: the file row and its agent circle`, 15000);
            const read = () => ev(`(() => { const c = ${circle}; return { link: c?.dataset.agentLink || '' }; })()`);
            const off = await read();
            if (off.link) failures.push(`${w}: the uploader is not running, yet the circle opens ${off.link}`);
            await ev(`window.__m.add('uploader', 'U', 2, { sleeping: false, board_project: 'kept-team', board_subscriber_id: 'Uploader', session_id: 'up-1' }); true`);
            await redraw();
            const on = await read();
            if (on.link !== 'up-1') failures.push(`${w}: the uploader runs and the list was drawn again, yet the circle opens ${JSON.stringify(on.link)} (want "up-1")`);
            // the uploader starts again under a new session: the next redraw links the new one
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.filter(s => s.session_id !== 'up-1'); delete window.__m.agents['up-1']; window.__m.add('uploader', 'U', 2, { sleeping: false, board_project: 'kept-team', board_subscriber_id: 'Uploader', session_id: 'up-2' }); true`);
            await redraw();
            const again = await read();
            if (again.link !== 'up-2') failures.push(`${w}: the uploader restarted as up-2, yet the circle opens ${JSON.stringify(again.link)}`);
            console.log(`MEASURE ${w}: ${JSON.stringify({ off, on, again })}`);
        }
        assert.deepEqual(failures, [], failures.join('\n'));
    } finally { await client.close(); }
    console.log('PASS a kept Needs you row follows whether its agent is running');
})().catch(e => { console.error(e); process.exitCode = 1; });
