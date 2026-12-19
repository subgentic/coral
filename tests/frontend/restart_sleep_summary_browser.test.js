// After Coral restarts, its agents come back asleep (sleep_reason "coral_stopped"); a returning person must be told that, not shown a bare grey "2 sleeping agents" (#10057, Beta Tester #10044 point 2).
// Since #10062 up to three asleep in a team are rows (a returning person sees the agent, not a bare line): each has the Asleep mark (its word "Asleep since Coral restarted" when Coral stopped it; a Sleeping chip until #22105) with its own Wake; four or more
// fold into the sidebar's line, "4 sleeping agents, all after Coral restarted", with no Wake button on it (#10814: each agent wakes from its own row). An ordinary sleep stays a row. 1280 and 390 px. Drives Chrome over CDP through agent_view_harness.js (mocked live list and wake) against the isolated dev server.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    const results = [];
    let LIST = '#live-sessions-list'; // a phone's Agents page is its own copy of the list (mobile.js)
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await sleep(350); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }; // sleep-ok: a picture waits for the paint
    const rows = () => ev(`[...document.querySelectorAll(${JSON.stringify(LIST)} + ' .sleeping-summary-row:not(.archived-summary-row)')].map(r => { const b = r.querySelector('.sleeping-wake'), t = r.querySelector('button[data-on-click="group-sleeping-expand"]'); const rc = b && b.getBoundingClientRect(); return { text: (r.querySelector('.sleeping-summary-label') || r).textContent.replace(/\\s+/g, ' ').trim(), title: t ? t.title : '', aria: t ? t.getAttribute('aria-label') : '', wake: b ? b.textContent.trim() : null, wakeLabel: b ? b.getAttribute('aria-label') : null, wakeH: rc ? Math.round(rc.height) : 0, wakeShown: !!rc && rc.width > 0, rowW: Math.round(r.getBoundingClientRect().width), right: rc ? Math.round(r.getBoundingClientRect().right - rc.right) : null, group: r.dataset.group || (t ? t.dataset.group : '') }; })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/phone_agents_mode').SOURCE }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`; LIST = mobile ? '#mobile-session-list' : '#live-sessions-list';
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.setItem('coral-teams-show-all', 'true'); true`); // napping-team is all asleep, so it is behind the Asleep row unless that is open (task #26576)
            await ev(`(() => {
                window.__m.add('lead', 'L', 2, { sleeping: false, board_project: 'restart-team' });
                window.__m.add('dev-a', 'A', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'restart-team' });
                window.__m.add('dev-b', 'B', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'restart-team' });
                window.__m.add('nap-c', 'C', 2, { sleeping: true, board_project: 'napping-team' });
                window.__m.add('mix-up', 'M', 2, { sleeping: false, board_project: 'mixed-team' });
                window.__m.add('mix-d', 'D', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'mixed-team' });
                window.__m.add('mix-e', 'E', 2, { sleeping: true, board_project: 'mixed-team' });
                window.__m.add('big-lead', 'B', 2, { sleeping: false, board_project: 'big-team' });
                for (const n of ['big-1', 'big-2', 'big-3', 'big-4']) window.__m.add(n, 'G', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'big-team' });
                if (!${mobile}) {
                    window.__m.add('proj-big', 'P', 2, { sleeping: false, session_id: 'proj-lead' });
                    for (let i = 1; i <= 4; i++) window.__m.add('proj-big', 'P', 2, { sleeping: true, sleep_reason: 'coral_stopped', session_id: 'proj-s-' + i });
                }
                window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            if (!mobile) {
                await ev(`(() => { while (document.querySelector('#live-sessions-list .desktop-team-fold[aria-expanded="false"]')) document.querySelector('#live-sessions-list .desktop-team-fold[aria-expanded="false"]').click(); return true; })()`);
            }
            await sleep(600); // sleep-ok: the list draws over frames
            let r = await rows();
            const byGroup = g => r.find(x => (x.group || '').includes(g));
            const group = g => ev(`[...document.querySelectorAll(${JSON.stringify(LIST)} + ' .session-group-item')].filter(li => (li.dataset.group || '').includes(${JSON.stringify(g)})).map(li => { const b = li.querySelector('.session-name-row > .btn[data-mode="wake"]'), c = li.querySelector('.session-dot'); return { name: li.dataset.sessionId, asleep: li.classList.contains('sleeping'), chip: c ? c.getAttribute('aria-label') : '', chipTitle: c ? c.title : '', wake: b ? b.getAttribute('aria-label') : null }; })`);
            if (!mobile) {
                // Desktop Teams (#27886): asleepFold carries the restart explanation in title/aria-label; expanding reveals the rows.
                const rFold = byGroup('restart-team'), nFold = byGroup('napping-team'), mFold = byGroup('mixed-team'), bFold = byGroup('big-team'), pFold = byGroup('proj-big');
                check(`${tag}: restart-team asleepFold explains restart`, rFold && rFold.title === 'Sleeping 2, all after Coral restarted in restart-team' && rFold.aria === rFold.title && rFold.wake === null, JSON.stringify(rFold));
                check(`${tag}: napping-team asleepFold has no restart title`, nFold && nFold.title === 'Sleeping 1 in napping-team', JSON.stringify(nFold));
                check(`${tag}: mixed-team asleepFold counts restarted subset`, mFold && mFold.title === 'Sleeping 2, 1 after Coral restarted in mixed-team', JSON.stringify(mFold));
                check(`${tag}: big-team four asleep fold with restart explanation and no Wake button (#10814)`, bFold && bFold.title === 'Sleeping 4, all after Coral restarted in big-team' && bFold.wake === null, JSON.stringify(bFold));
                check(`${tag}: desktop Projects folder four asleep after restart fold into the summary line (#10814)`, pFold && pFold.text === '4 sleeping agents, all after Coral restarted' && pFold.wake === null, JSON.stringify(pFold));
                await ev(`(() => { for (const g of ['restart-team', 'napping-team', 'mixed-team']) { const b = document.querySelector('#live-sessions-list button[data-on-click="group-sleeping-expand"][data-group="' + g + '"]'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); } return true; })()`);
                await waitFor(`['restart-team', 'napping-team', 'mixed-team'].every(g => document.querySelector('#live-sessions-list .session-group-item.sleeping[data-group="' + g + '"]'))`, `${tag}: expanded sleeping rows drawn`, 5000);
                const restart = await group('restart-team'), nap = await group('napping-team'), mixed = await group('mixed-team');
                check(`${tag}: expanded restart-team shows two Sleeping since Coral restarted rows, each with Wake`, restart.filter(x => x.asleep).length === 2 && restart.filter(x => x.asleep).every(x => x.chip === 'Asleep since Coral restarted' && x.chipTitle === 'Asleep since Coral restarted' && /^Wake /.test(x.wake || '')), JSON.stringify(restart));
                check(`${tag}: expanded napping-team ordinary sleep has no restart title`, nap.length === 1 && nap[0].asleep && nap[0].chip === 'Asleep' && nap[0].chipTitle === 'Asleep' && !!nap[0].wake, JSON.stringify(nap));
                check(`${tag}: expanded mixed-team has a row for each`, mixed.length === 3 && mixed.filter(x => x.asleep).length === 2, JSON.stringify(mixed));
            } else {
                // #10062: up to three asleep in a team are rows, each with its Sleeping chip (titled when Coral stopped it) and its own Wake; four or more fold into the summary, which says how many came back asleep and wakes those
                const restart = await group('restart-team'), nap = await group('napping-team'), mixed = await group('mixed-team');
                check(`${tag}: two agents asleep after a restart are rows, each Sleeping since Coral restarted, each with its Wake`, restart.filter(x => x.asleep).length === 2 && restart.filter(x => x.asleep).every(x => x.chip === 'Asleep since Coral restarted' && x.chipTitle === 'Asleep since Coral restarted' && /^Wake /.test(x.wake || '')) && !byGroup('restart-team'), JSON.stringify(restart));
                check(`${tag}: an ordinary sleep is a row too, with no restart title`, nap.length === 1 && nap[0].asleep && nap[0].chip === 'Asleep' && nap[0].chipTitle === 'Asleep' && !!nap[0].wake, JSON.stringify(nap));
                check(`${tag}: a group with both has a row for each`, mixed.length === 3 && mixed.filter(x => x.asleep).length === 2, JSON.stringify(mixed));
                const big = byGroup('big-team');
                check(`${tag}: four asleep after a restart still fold, and say so, with no Wake button on the line (#10814)`, big && big.text === '4 sleeping agents, all after Coral restarted' && big.wake === null, JSON.stringify(big));
            }
            await shot(`restart-sleep-summary-${w}`);
            await ev(`window.__m.requests.length = 0; document.querySelector(${JSON.stringify(LIST)} + ' .session-group-item.sleeping[data-session-id="dev-a-id"] .session-name-row > .btn[data-mode="wake"]').click(); true`);
            await waitFor(`window.__m.requests.filter(q => q.kind === 'wake').length >= 1`, 'the wake', 6000);
            const reqs = await ev(`window.__m.requests.filter(q => q.kind === 'wake').map(q => q.agent).sort()`);
            check(`${tag}: a row's Wake wakes that agent only`, JSON.stringify(reqs) === JSON.stringify(['dev-a']), JSON.stringify(reqs));
            if (!mobile) await ev(`for (const g of ['restart-team', 'napping-team', 'mixed-team']) localStorage.removeItem('coral-sleeping-expanded:' + g); true`);
        }
    } finally { await client.close(); }
    if (results.some(x => !x)) { console.error(`${results.filter(x => !x).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} restart-sleep checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
