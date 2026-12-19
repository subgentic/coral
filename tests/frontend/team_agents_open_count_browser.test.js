// Task #28048 (Claude beta walk #28040, finding 6): the Team page's Agents table read "Free: nothing to do0". In the default row size its fields flow in one line after the name with no column
// heads, so the Tasks count ran into the Doing words: a bare "0" for an agent with none, a bare "1" for one task. The default size says the count in words ("1 open", as the phone does) and draws
// no 0; Compact keeps the numeric Tasks column under its head.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev), team = 'open-count-' + Date.now().toString(36);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        for (const size of ['', 'compact']) {
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev); await seed(ev, team);
            await ev(`(() => { ${size ? `document.documentElement.dataset.rowSize = '${size}';` : `delete document.documentElement.dataset.rowSize;`} const real = window.fetch; window.fetch = (u, o) => {
                if (new URL(String(u), location.href).pathname === '/api/board/${team}/status') return Promise.resolve(new Response(JSON.stringify({ agents: [
                    { name: 'Orchestrator', subscriber_id: 'Orchestrator', session_id: 'sid-1', agent_type: 'claude', availability: 'busy', open_tasks: 1, task_since: new Date(Date.now() - 60000).toISOString(), tasks: [{ id: 1, title: 'Please make me a small packing list web app', status: 'in_progress' }] },
                    { name: 'Lead', subscriber_id: 'Lead', session_id: 'sid-2', agent_type: 'claude', availability: 'available', reason: 'Free: nothing to do', open_tasks: 0, tasks: [] },
                ] }), { status: 200, headers: { 'content-type': 'application/json' } })); return real(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, team); await goTab(ev, settle, 'Agents');
            await waitFor(`document.querySelectorAll('.agents-row').length === 2`, 'the two agents ' + (size || 'default'));
            const r = await ev(`(() => { const row = n => [...document.querySelectorAll('.agents-row')].find(r => r.querySelector('.ir-name').textContent === n), shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                const cell = n => row(n).querySelector('[data-col=open]'), seen = n => { const c = cell(n); return shown(c) ? c.innerText.replace(/\\s+/g, ' ').trim() : ''; };
                return { lead: seen('Lead'), orch: seen('Orchestrator'), leadText: row('Lead').innerText.replace(/\\s+/g, ' '), head: shown([...document.querySelectorAll('.agents-rows .ir-mode-head [data-col=open], .agents-rows .ir-head [data-col=open]')].find(shown)) }; })()`);
            if (size === 'compact') {
                assert.equal(r.orch, '1', 'Compact: the Tasks column holds the number ' + JSON.stringify(r));
                assert.equal(r.lead, '0', 'Compact: an agent with none shows 0 under the Tasks head ' + JSON.stringify(r));
                assert.ok(r.head, 'Compact: the Tasks head is shown ' + JSON.stringify(r));
            } else {
                assert.equal(r.orch, '1 open', 'default size: the count is said in words ' + JSON.stringify(r));
                assert.equal(r.lead, '', 'default size: no bare 0 after the Doing words ' + JSON.stringify(r));
                assert.ok(!/do0\b/.test(r.leadText), 'default size: "nothing to do" has no 0 stuck to it ' + JSON.stringify(r));
            }
            console.log('PASS the Tasks count at 1440, ' + (size || 'default') + ' row size');
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
