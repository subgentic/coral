// Task #26557: the Operator raises the search level of an agent that only JOINED a board (it is on no launched team: GET /api/teams/detail/<board> is 404, it has no member row), from the Agents tab's agent page and from the agent's
// Info tab, at 1280 and at 390 px with 200% text; the dialog's levels say that All includes files (artifacts) and that Its team is this board only; a touch target is 44 px; the level is saved with {session_id, level}.
// The team detail, availability, board levels, info and the PUT are stood in.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { TOUCH_AREA } = require('./helpers/touch_area');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'tsad-' + Date.now().toString(36), SID = 'orch-26557-sid';
    const STUB = `(() => { const real = window.fetch; window.__puts = []; window.__rows = [];
        const json = (o, status) => Promise.resolve(new Response(JSON.stringify(o), { status: status || 200, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET';
            if (method === 'GET' && /\\/api\\/teams\\/detail\\/[^/?]+$/.test(url)) return json({ error: 'team not found' }, 404);
            if (method === 'GET' && /\\/api\\/board\\/[^/?]+\\/status/.test(url)) return json({ team: ${JSON.stringify(B)}, board: ${JSON.stringify(B)}, exists: true, summary: { total: 1, available: 1 }, unassigned_tasks: [], artifacts_rev: 1, agents: [{ subscriber_id: 'orch', name: 'Orchestrator', role: 'Orchestrator', session_id: ${JSON.stringify(SID)}, agent_type: 'claude', availability: 'available', available: true, tasks: [], open_tasks: 0 }] });
            if (method === 'GET' && /\\/api\\/board-search-access\\?board=/.test(url)) return json({ board: ${JSON.stringify(B)}, agents: window.__rows });
            if (method === 'GET' && /\\/api\\/search-access\\/log/.test(url)) return json({ rows: [] });
            if (method === 'PUT' && /\\/api\\/board-search-access$/.test(url)) { const b = JSON.parse(o.body); window.__puts.push(b); window.__rows = b.level === 'own' ? [] : [{ session_id: b.session_id, board: ${JSON.stringify(B)}, agent: 'Orchestrator', level: b.level }]; return json({ ok: true, session_id: b.session_id, level: b.level }); }
            if (method === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/info/.test(url)) return json({ agent_name: 'Orchestrator', agent_type: 'claude', working_directory: '/w', log_path: '/l' });
            return real(u, o); }; return true; })()`;
const shoot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); } };
    const dlg = js => ev(`(() => { const d = document.getElementById('search-access-dialog'); return d && d.open ? (${js}) : null; })()`);
    const tall = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const a = (${TOUCH_AREA})(e); return { w: Math.round(a.w), h: Math.round(a.h) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile, fs] of [[1280, false, 16], [390, true, 32]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            if (w === 1280) assert.equal(await ev(`fetch('/api/board/${B}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'orch', job_title: 'Orchestrator', session_name: 'orch-s' }) }).then(r => r.status)`), 200);
            await ev(`document.documentElement.style.fontSize = '${fs}px'; window.__coralReady.startup('liveList', 'liveListLoaded', 'settings')`);
            // the Agents tab: the agent page offers Search access although the team has no member rows
            await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: 'agents' }); true`);
            await waitFor(`document.querySelectorAll('#team-panel-agents .ir-row').length >= 1`, `${w}: the agent`, 15000);
            await ev(`document.querySelector('#team-panel-agents .ir-row .ir-title').click(); true`);
            await waitFor(`!!document.querySelector('.team-agent-page')`, `${w}: the agent page`, 6000);
            await waitFor(`[...document.querySelectorAll('.team-agent-page .goals-pinbar button')].some(b => /Search access/.test(b.textContent))`, `${w}: Search access on the page of an agent on a joined board`, 6000);
            const box = await ev(`(() => { const b = [...document.querySelectorAll('.team-agent-page .goals-pinbar button')].find(b => /Search access/.test(b.textContent)), a = (${TOUCH_AREA})(b); return { w: Math.round(a.w), h: Math.round(a.h) }; })()`);
            assert.ok(!mobile || (box.h >= 43.5 && box.w >= 43.5), `${w}: the control is a 44 px target on a phone: ${JSON.stringify(box)}`);
            await ev(`[...document.querySelectorAll('.team-agent-page .goals-pinbar button')].find(b => /Search access/.test(b.textContent)).click(); true`);
            await waitFor(`document.getElementById('search-access-dialog')?.open`, `${w}: the dialog`, 4000);
            assert.ok(await dlg(`/files \\(artifacts\\)/.test(d.querySelector('input[value=all]').closest('label').textContent)`), `${w}: All says it includes files (artifacts)`);
            assert.ok(await dlg(`/this board only/.test(d.querySelector('input[value=team]').closest('label').textContent)`), `${w}: Its team says a joined board is its board only`);
            const rowsTall = await dlg(`[...d.querySelectorAll('label.search-access-level')].every(l => l.getBoundingClientRect().height >= 43.5)`);
            assert.ok(!mobile || rowsTall, `${w}: each level is a 44 px target on a phone`);
            await ev(`document.querySelector('#search-access-dialog input[value=all]').click(); true`); await shoot(`dialog-${w}`);
            await ev(`document.querySelector('#search-access-dialog .modal-footer .btn-primary').click(); true`);
            await waitFor(`!document.getElementById('search-access-dialog').open && window.__puts.length === 1`, `${w}: Save closes it`, 4000);
            assert.deepEqual(await ev(`window.__puts[0]`), { session_id: SID, level: 'all' }, `${w}: saved against the session, not a member id`);
            await waitFor(`/Search: all teams/.test(document.querySelector('.team-agent-page')?.textContent || '')`, `${w}: the page shows the new level`, 6000);
            await shoot(`agent-page-${w}`);
            // the agent's Info tab: the same control where the Operator manages the agent
            await ev(`window.__m.add('Orchestrator', 'O', 12, { sleeping: false, session_id: ${JSON.stringify(SID)}, board_project: ${JSON.stringify(B)} }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.session_id === ${JSON.stringify(SID)})`, `${w}: the live agent`, 10000);
            await ev(`window.selectLiveSession('Orchestrator', 'claude', ${JSON.stringify(SID)}, 'local'); true`);
            await ev(`window.toggleAgenticPanel?.(true); window.switchAgenticTab?.('info', 'top'); true`);
            await waitFor(`!document.getElementById('info-row-search')?.hidden`, `${w}: Search access in the Info tab`, 10000);
            assert.match(await ev(`document.getElementById('info-search-level').textContent`), /All teams/, `${w}: the Info tab says the level`);
            // Measure only once the Info tab is the open one: at 390 under load it was still hidden ({w:0,h:0}) when measured.
            await waitFor(`document.getElementById('info-search-open').getBoundingClientRect().height > 0`, `${w}: the Info tab is the open one`, 6000).catch(async () => { await ev(`document.getElementById('agentic-tab-info').click(); true`); await waitFor(`document.getElementById('info-search-open').getBoundingClientRect().height > 0`, `${w}: the Info tab, by its button`, 6000); });
            const info = await tall('#info-search-open');
            assert.ok(info && (!mobile || (info.h >= 43.5 && info.w >= 43.5)), `${w}: the Info control is a 44 px target on a phone: ${JSON.stringify(info)}`);
            await ev(`document.getElementById('info-row-search').scrollIntoView({ block: 'center' }); true`);
            await shoot(`info-tab-${w}`);
            await ev(`document.getElementById('info-search-open').click(); true`);
            await waitFor(`document.getElementById('search-access-dialog')?.open`, `${w}: the dialog from the Info tab`, 4000);
            assert.equal(await dlg(`d.querySelector('input[value=all]').checked`), true, `${w}: it opens at the saved level`);
            await ev(`document.getElementById('search-access-dialog').close(); window.__puts.length = 0; window.__rows = []; true`);
            console.log(`   ${w}: ok`);
        }
        console.log('PASS Search access for an agent on a joined board');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
