// Task #28568 (the Operator, 2026-12-22): a click on the Orchestrator row always opens the Orchestrator. It no longer folds the team's workers into a "4 ready" line (was #22045 at 1280, and the
// phone's workers line, task #24570), so On a task / No task / Sleeping stay listed under it whatever is clicked. Task #24570's phone case is kept: after Back, while the row is still the selected one,
// a tap opens the chat again. The team header folds the whole team, and each group folds on its own heading.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server; the agents are the harness's stand-ins (no agent runs). CORAL_SCREENSHOT_DIR keeps a shot of each step.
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
    // The Orchestrator and six workers: two on a task, three without one, one asleep. Four or more awake workers was where the old fold began.
    const scene = () => ev(`(() => { window.__rows = {}; T.state.liveSessions = []; window.__m.agents = {};
        window.__m.add('Orchestrator', 'O', 1, { sleeping: false, board_project: 'shop' });
        for (let i = 1; i <= 6; i++) window.__m.add('worker-' + i, 'W', 1, { sleeping: i === 6, board_project: 'shop' });
        for (const s of T.state.liveSessions) Object.assign(s, { working: s.name !== 'worker-6', staleness_seconds: s.name === 'Orchestrator' ? 0 : 60, board_task: /^worker-[12]$/.test(s.name) ? { id: 40 + Number(s.name.slice(-1)), title: 'Ship it' } : null });
        window.__rows = Object.fromEntries(T.state.liveSessions.map(s => [s.name, { ...s }]));
        const base = window.__m.entry.__base || window.__m.entry, answer = a => (window.__rows[a.name] ? { ...window.__rows[a.name] } : base.call(window.__m, a)); answer.__base = base; window.__m.entry = answer;
        T.render.renderLiveSessions(T.state.liveSessions); return T.state.liveSessions.length; })()`);
    const load = async (w, h, mobile, byTask) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'liveListLoaded');
        await ev(`try { localStorage.removeItem('coral-status-folded'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', '${byTask}'); localStorage.setItem('coral-show-model', 'false'); } catch (e) {} true`);
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'liveListLoaded');
        await scene();
        if (mobile) await ev(`(async()=>{const base=window.__coralStatic||'/static/';const {importOnce}=await import(base+'import_once.js');await importOnce('./desktop_teams.js');await importOnce('./active_teams.js');await (await import(base+'mobile.js')).syncMobileAgentList();const b=document.querySelector('#mobile-session-list .desktop-team-fold[data-team="shop"]');if(b?.getAttribute('aria-expanded')==='false')b.click();return true;})()`);
    };
    // What the team shows under the Orchestrator: its awake workers' rows, the group headings, and any sign of the old fold.
    const look = (root, orchSel) => ev(`(() => { const row = document.querySelector(${JSON.stringify(orchSel)}), box = row && row.closest('ul, ol') || document.querySelector(${JSON.stringify(root)});
        const shown = e => !!e && e.getClientRects().length > 0;
        return { current: T.state.currentSession ? T.state.currentSession.name : null,
            awake: [...box.querySelectorAll('.session-group-item[data-name^="worker-"]')].filter(shown).filter(e => e.dataset.name !== 'worker-6').length,
            heads: [...box.querySelectorAll('.status-sub')].filter(shown).map(e => e.textContent.replace(/\\s+/g, ' ').trim()),
            sum: !!document.querySelector(${JSON.stringify(root)} + ' .status-workers-sum'), ready: /\\b\\d+ ready\\b/.test(box.textContent),
            expanded: row ? row.getAttribute('aria-expanded') : 'no row', click: row ? row.getAttribute('data-on-click') : null, fold: row ? row.hasAttribute('data-fold') : null }; })()`);
    const plain = (label, x) => { // the Orchestrator row is an ordinary row: no fold state, the normal open action, no "N ready" line
        check(`${label}: the Orchestrator row is no fold control`, x.expanded === null && !x.fold && !!x.click && x.click !== 'status-orch-open', JSON.stringify(x));
        check(`${label}: no "N ready" workers line`, !x.sum && !x.ready, JSON.stringify(x));
    };
    const heads = (label, x, want) => check(`${label}: the headings are ${want.join(', ')}`, want.every(w => x.heads.some(h => h.toLowerCase().startsWith(w.toLowerCase()))), JSON.stringify(x));
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // ── 1280, Group by task on: On a task / No task / Sleeping stay through two clicks on the Orchestrator ──
        const D = '.sidebar', DORCH = `${D} .desktop-team-agents .session-group-item[data-name="Orchestrator"]`;
        const openTeam = async () => {
            await waitFor(`!!document.querySelector('${D} .desktop-team-fold')`, '1280: the team row', 10000);
            await ev(`(() => { const b = document.querySelector('${D} .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
            await waitFor(`!!document.querySelector('${DORCH}')`, '1280: the team', 10000);
        };
        await load(1280, 900, false, true);
        await openTeam();
        await waitFor(`[...document.querySelectorAll('${D} .status-sub')].some(e => /on a task/i.test(e.textContent))`, '1280: the On a task heading', 10000);
        let d = await look(D, DORCH);
        heads('1280 by task, before a click', d, ['On a task', 'No task', 'Sleeping']); plain('1280 by task, before a click', d);
        check('1280 by task, before a click: all five awake workers are listed', d.awake === 5, JSON.stringify(d));
        await shot('orch-click-1280-task-1');
        await tap(DORCH);
        await waitFor(`!!T.state.currentSession && T.state.currentSession.name === 'Orchestrator'`, '1280: the first click opens the Orchestrator', 8000);
        await tap(DORCH); // the Operator's case: a click on the row that is already selected
        await ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
        d = await look(D, DORCH); await shot('orch-click-1280-task-2-second-click');
        check('1280 by task: the second click keeps the Orchestrator open', d.current === 'Orchestrator', JSON.stringify(d));
        heads('1280 by task, after a click on the selected row', d, ['On a task', 'No task', 'Sleeping']); plain('1280 by task, after a click on the selected row', d);
        check('1280 by task, after a click on the selected row: all five awake workers stay listed', d.awake === 5, JSON.stringify(d));

        // ── 1280, Group by task off: the workers that used to fold into "5 ready" stay listed ──
        await load(1280, 900, false, false);
        await openTeam();
        d = await look(D, DORCH);
        check('1280: before a click all five awake workers are listed', d.awake === 5, JSON.stringify(d)); plain('1280 before a click', d);
        await tap(DORCH);
        await waitFor(`!!T.state.currentSession && T.state.currentSession.name === 'Orchestrator'`, '1280: the first click opens the Orchestrator', 8000);
        await tap(DORCH);
        await ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
        d = await look(D, DORCH); await shot('orch-click-1280-2-second-click');
        check('1280: a click on the selected row keeps it open and the workers listed', d.current === 'Orchestrator' && d.awake === 5, JSON.stringify(d)); plain('1280 after a click on the selected row', d);
        heads('1280 after a click on the selected row', d, ['Sleeping']);

        // ── phone 390: the row opens the chat, also after Back while selected; the workers stay listed ──
        const L = '#mobile-agent-list', ORCH = `${L} .desktop-team-row .session-group-item[data-name="Orchestrator"]`;
        const listShown = () => ev(`(() => { const l = document.querySelector('${L}'); return !!l && getComputedStyle(l).display !== 'none'; })()`);
        await load(390, 844, true, false);
        await waitFor(`!!document.querySelector('${ORCH}')`, '390: the team with its Orchestrator', 10000);
        let p = await look(L, ORCH);
        check('390: all five awake workers are listed under the Orchestrator', p.awake === 5, JSON.stringify(p)); plain('390', p);
        await shot('orch-tap-390-1-list');
        await tap(ORCH);
        await waitFor(`!!T.state.currentSession && T.state.currentSession.name === 'Orchestrator'`, '390: the first tap opens the Orchestrator', 8000);
        check('390: the first tap opens the Orchestrator chat', !(await listShown()));
        await ev(`window.mobileBack(); true`);
        await waitFor(`getComputedStyle(document.querySelector('${L}')).display !== 'none' && !!document.querySelector('${ORCH}')`, '390: Back shows the list', 8000);
        p = await look(L, ORCH); await shot('orch-tap-390-2-back');
        check('390: after Back the workers are still listed', p.awake === 5, JSON.stringify(p));
        await tap(ORCH); // task #24570: the row is still the selected one; a tap opens the chat again
        await waitFor(`getComputedStyle(document.querySelector('${L}')).display === 'none'`, '390: the second tap opens the chat', 8000);
        check('390: a tap on the selected Orchestrator after Back opens its chat', (await ev(`T.state.currentSession ? T.state.currentSession.name : null`)) === 'Orchestrator');

        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: a click on the Orchestrator row (selected or not) opens it and never folds the workers into an "N ready" line; On a task / No task / Sleeping stay at 1280, and the phone row opens the chat after Back`);
    } finally {
        await ev(`try { localStorage.removeItem('coral-status-folded'); localStorage.removeItem('coral-group-team'); localStorage.removeItem('coral-group-task'); } catch (e) {} true`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
