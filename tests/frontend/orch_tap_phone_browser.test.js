// Task #24570 (the Operator, through coral-hub: "clicking the orchestrator opens and closes the stacked agents, but on mobile it's already selected so I can't actually open the agent itself"): on a phone the
// Orchestrator row of a team with folded workers (4 or more) always opens the agent, also after Back, when the row is still the selected one. The workers fold and open from their own line under the row
// ("5 working"), which stays while they are open. At 1280 nothing changes: the first click selects the row, a click on the selected row opens or closes the workers (#22045), and the line shows only while folded.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server; the agents are the harness's stand-ins (no agent runs). CORAL_SCREENSHOT_DIR keeps a shot of each step at 390.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); // This suite exercises individual agent rows.

    const { Input } = client;
    const { coralReady } = require('./helpers/wait').bind(ev);
    const found = [];
    let checks = 0;
    const check = (label, ok, detail) => { checks++; if (!ok) found.push(`${label}${detail === undefined ? '' : ' - ' + detail}`); };
    const shot = require('./helpers/browser_shot')(Page);
    // A real press at the element's centre, once it is steady on two frames and is what is under that point.
    const tap = async sel => {
        const box = JSON.parse(await ev(`(async () => { const find = () => document.querySelector(${JSON.stringify(sel)}); if (!find()) return 'null'; find().scrollIntoView({ block: 'center' });
            let last = '', steady = false, ok = false, x = 0, y = 0;
            for (let i = 0; i < 60 && !(steady && ok); i++) { await ${framesJs(1)}; const e = find(); if (!e) continue; const r = e.getBoundingClientRect(), now = [r.x, r.y, r.width, r.height].join(','); steady = now === last; last = now;
                x = r.x + r.width / 2; y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); ok = r.width > 0 && (hit === e || e.contains(hit)); }
            return JSON.stringify({ x, y, steady, ok }); })()`));
        if (!box || !box.ok) throw new Error(`${sel} is not under its own point: ${JSON.stringify(box)}`);
        for (const type of ['mousePressed', 'mouseReleased']) await Input.dispatchMouseEvent({ type, x: box.x, y: box.y, button: 'left', clickCount: 1 });
    };
    const scene = () => ev(`(() => { window.__rows = {}; T.state.liveSessions = []; window.__m.agents = {};
        window.__m.add('Orchestrator', 'O', 1, { sleeping: false, board_project: 'shop' });
        for (let i = 1; i <= 5; i++) window.__m.add('worker-' + i, 'W', 1, { sleeping: false, board_project: 'shop' });
        for (const s of T.state.liveSessions) Object.assign(s, { working: true, staleness_seconds: s.name === 'Orchestrator' ? 0 : 60 });
        window.__rows = Object.fromEntries(T.state.liveSessions.map(s => [s.name, { ...s }]));
        const base = window.__m.entry.__base || window.__m.entry, answer = a => (window.__rows[a.name] ? { ...window.__rows[a.name] } : base.call(window.__m, a)); answer.__base = base; window.__m.entry = answer;
        T.render.renderLiveSessions(T.state.liveSessions); return T.state.liveSessions.length; })()`);
    const load = async (w, h, mobile) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'liveListLoaded');
        await ev(`try { localStorage.removeItem('coral-status-folded'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); localStorage.setItem('coral-show-model', 'false'); } catch (e) {} true`);
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'liveListLoaded');
        await scene();
        if (mobile) await ev(`(async()=>{const base=window.__coralStatic||'/static/';const {importOnce}=await import(base+'import_once.js');await importOnce('./desktop_teams.js');await importOnce('./active_teams.js');await (await import(base+'mobile.js')).syncMobileAgentList();const b=document.querySelector('#mobile-session-list .desktop-team-fold[data-team="shop"]');if(b?.getAttribute('aria-expanded')==='false')b.click();return true;})()`);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // ── phone 390 ──
        const L = '#mobile-agent-list', ORCH = `${L} .desktop-team-row .session-group-item[data-name="Orchestrator"]`, SUM = `${L} .status-workers-sum button`;
        const phone = () => ev(`(() => { const list = document.querySelector('${L}'), row = document.querySelector('${ORCH}'), sum = document.querySelector('${SUM}');
            return { listShown: !!list && getComputedStyle(list).display !== 'none', current: T.state.currentSession ? T.state.currentSession.name : null, active: !!row && row.classList.contains('active'),
                workers: document.querySelectorAll('${L} .desktop-team-row .session-group-item[data-name^="worker-"]').length, sum: sum ? sum.getAttribute('aria-expanded') : null, rowExpanded: row ? row.getAttribute('aria-expanded') : null }; })()`);
        await load(390, 844, true);
        await waitFor(`!!document.querySelector('${ORCH}') && !!document.querySelector('${SUM}')`, '390: the team with its workers folded under the orchestrator', 10000);
        let p = await phone();
        check('390: the workers start folded, with their line under the orchestrator', p.workers === 0 && p.sum === 'false', JSON.stringify(p));
        await shot('orch-tap-390-1-list');
        await tap(ORCH);
        await waitFor(`!!T.state.currentSession && T.state.currentSession.name === 'Orchestrator'`, '390: the first tap opens the Orchestrator', 8000);
        p = await phone(); check('390: the first tap opens the Orchestrator chat', p.current === 'Orchestrator' && !p.listShown, JSON.stringify(p));
        await ev(`window.mobileBack(); true`);
        await waitFor(`getComputedStyle(document.querySelector('${L}')).display !== 'none' && !!document.querySelector('${ORCH}')`, '390: Back shows the list', 8000);
        p = await phone(); await shot('orch-tap-390-2-back');
        check('390: after Back the workers are still folded', p.workers === 0, JSON.stringify(p));
        // the Operator's case: the row is still the selected one; a tap must open the chat again, not fold or open the workers
        await tap(ORCH);
        await waitFor(`getComputedStyle(document.querySelector('${L}')).display === 'none' || document.querySelectorAll('${L} .desktop-team-row .session-group-item[data-name^="worker-"]').length > 0`, '390: the second tap does something', 8000);
        p = await phone(); await shot('orch-tap-390-3-second-tap');
        check('390: a tap on the Orchestrator after Back opens its chat (it was selected, and the tap only folded the workers)', p.current === 'Orchestrator' && !p.listShown, JSON.stringify(p));
        check('390: the tap does not open the workers', p.workers === 0, JSON.stringify(p));
        check('390: the Orchestrator row is not a fold control (no aria-expanded on it)', p.rowExpanded === null, JSON.stringify(p));
        await ev(`window.mobileBack(); true`);
        await waitFor(`getComputedStyle(document.querySelector('${L}')).display !== 'none' && !!document.querySelector('${SUM}')`, '390: Back again', 8000);
        // the workers' own line folds and opens them, and stays while they are open
        await tap(SUM);
        await waitFor(`document.querySelectorAll('${L} .desktop-team-row .session-group-item[data-name^="worker-"]').length === 5`, '390: the line opens the five workers', 8000);
        p = await phone(); await shot('orch-tap-390-4-workers-open');
        check('390: open, the line stays under the orchestrator and says it is open', p.sum === 'true' && p.listShown && p.current === 'Orchestrator', JSON.stringify(p));
        check('390: the line is a finger target, 44 px high', await ev(`document.querySelector('${SUM}').getBoundingClientRect().height >= 44`), await ev(`document.querySelector('${SUM}').getBoundingClientRect().height`));
        await tap(SUM);
        await waitFor(`document.querySelectorAll('${L} .desktop-team-row .session-group-item[data-name^="worker-"]').length === 0`, '390: the line folds them again', 8000);
        p = await phone(); check('390: folded again by the line', p.sum === 'false', JSON.stringify(p));

        // ── 1280: unchanged (#22045) ──
        const D = '.sidebar', DORCH = `${D} .desktop-team-agents .session-group-item[data-name="Orchestrator"]`;
        const desk = () => ev(`(() => { const row = document.querySelector('${DORCH}'); return { current: T.state.currentSession ? T.state.currentSession.name : null, expanded: row ? row.getAttribute('aria-expanded') : null,
            workers: document.querySelectorAll('${D} .desktop-team-agents .session-group-item[data-name^="worker-"]').length, sum: !!document.querySelector('${D} .status-workers-sum') }; })()`);
        await load(1280, 900, false);
        await waitFor(`!!document.querySelector('${D} .desktop-team-fold')`, '1280: the team row', 10000);
        await ev(`(() => { const b = document.querySelector('${D} .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        await waitFor(`!!document.querySelector('${DORCH}')`, '1280: the team', 10000);
        let d = await desk();
        check('1280: folded, with the line and aria-expanded false on the row', d.expanded === 'false' && d.sum && d.workers === 0, JSON.stringify(d));
        await tap(DORCH);
        await waitFor(`!!T.state.currentSession && T.state.currentSession.name === 'Orchestrator'`, '1280: the first click selects the Orchestrator', 8000);
        d = await desk(); check('1280: the first click opens the agent and keeps the workers folded', d.workers === 0 && d.expanded === 'false', JSON.stringify(d));
        await tap(DORCH);
        await waitFor(`document.querySelectorAll('${DORCH.replace('[data-name="Orchestrator"]', '[data-name^="worker-"]')}').length === 5`, '1280: a click on the selected row opens the workers', 8000);
        d = await desk(); check('1280: a click on the selected row opens the workers; the line goes', d.expanded === 'true' && !d.sum && d.workers === 5, JSON.stringify(d));
        await tap(DORCH);
        await waitFor(`!!document.querySelector('${D} .status-workers-sum')`, '1280: a click folds them again', 8000);
        d = await desk(); check('1280: a click on the selected row folds them again', d.expanded === 'false' && d.workers === 0, JSON.stringify(d));

        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: on a 390 phone the Orchestrator row always opens the agent, also after Back while it is selected, and the workers fold and open from their own line; at 1280 the selected row still folds and opens them`);
    } finally {
        await ev(`try { localStorage.removeItem('coral-status-folded'); localStorage.removeItem('coral-group-team'); localStorage.removeItem('coral-group-task'); } catch (e) {} true`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
