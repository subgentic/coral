// Task #23102 (Fable on stage2 8f2f245fe5): a long agent name beside the row's "queued" status chip was cut in its middle ("Fron…Developer"): the split name (#4624) shrank its head and
// kept its last word. With a status chip on the row the name takes the room up to the chip and is cut at its end ("Frontend Devel…"); the chip keeps its own width. A row with no chip
// keeps the split. CORAL_SCREENSHOT_DIR saves a shot of each width. At 1280 px (the sidebar) and 390 px (the phone's list); invented rows. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const fs = require('node:fs');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const NAME = 'Frontend Developer Teams', PHONE_NAME = 'Frontend Developer'; // Fable's shot: "Fron…Developer"; the 1280 name is long enough to overrun the line since the rows' indent shrank (task #23884)
    const row = (id, extra = {}) => ({ session_id: id, name: 'harbor-' + id, display_name: NAME, agent_type: 'claude', board_project: 'harbor-web', working_directory: '/work/harbor', repo_name: 'harbor', working: true, ...extra });
    const ROWS = [
        row('q', { working: false, board_task: { id: 2, title: 'Build the pricing page layout', status: 'pending' } }), // queued: the chip; not working, since a working agent's state outranks a pending task's chip (#27972)
        row('p', { board_task: { id: 3, title: 'Test the trial button on a phone', status: 'in_progress' } }), // on a task, no chip: the split stays
    ];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [tag, w, h, mobile, list] of [['1280', 1280, 800, false, '#live-sessions-list'], ['390', 390, 844, true, '#mobile-session-list']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`try { localStorage.removeItem('coral-show-task'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); } catch (e) {} true`);
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(mobile ? ROWS.map(r => ({ ...r, display_name: PHONE_NAME })) : ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await openDesktopTeams(ev); // #27886: the desktop list is Teams; open its rosters
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            await waitFor(`!!document.querySelector('${list} .session-group-item[data-session-id="q"] .status-queued')`, `${tag}: the queued row and its chip`, 8000);
            await ev(framesJs(3));
            const shots = process.env.CORAL_SCREENSHOT_DIR; // a shot before the checks, so a red base still gives its before shot
            if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/chip-name-${tag}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: { x: 0, y: 0, width: Math.min(w, 420), height: 420, scale: 2 } })).data, 'base64')); }
            const m = await ev(`(() => { const r = document.querySelector('${list} .session-group-item[data-session-id="q"]'), label = r.querySelector('.session-label'), chip = r.querySelector('.status-queued');
                const l = label.getBoundingClientRect(), c = chip.getBoundingClientRect(), cs = getComputedStyle(label);
                // a cut inside the name (the split's head "Fron…") is a descendant narrower than its text; the label's own end ellipsis is the one allowed cut
                const inner = [...label.querySelectorAll('span')].filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.className);
                return { inner, endCut: label.scrollWidth > label.clientWidth + 1, ellipsis: cs.textOverflow, lines: Math.round(l.height / parseFloat(cs.lineHeight)),
                    gap: Math.round(c.left - l.right), chipCut: chip.scrollWidth > chip.clientWidth + 1, chipW: Math.round(c.width), chipText: chip.textContent }; })()`);
            // the chip's own width: a copy in its own row (the row's chip style), out of the flow
            const natural = await ev(`(() => { const o = document.querySelector('${list} .session-group-item[data-session-id="q"] .status-queued'), c = o.cloneNode(true); c.style.cssText = 'position:absolute;visibility:hidden'; o.after(c); const w = Math.round(c.getBoundingClientRect().width); c.remove(); return w; })()`);
            console.log(`${tag}: ` + JSON.stringify(m));
            assert.deepEqual(m.inner, [], `${tag}: the name is not cut inside (no "Fron…Developer"): ${JSON.stringify(m)}`);
            if (!mobile) {
                assert.ok(m.endCut && m.ellipsis === 'ellipsis' && m.lines === 1, `${tag}: a name too long for its line is cut at its end, on one line: ${JSON.stringify(m)}`);
                assert.ok(m.gap >= 0 && m.gap <= 8, `${tag}: the name takes the room up to the chip: ${JSON.stringify(m)}`);
            }
            assert.ok(!m.chipCut && m.chipText === 'queued' && Math.abs(m.chipW - natural) <= 1, `${tag}: the chip keeps its own width (${natural}): ${JSON.stringify(m)}`);
            if (!mobile) {
                const p = await ev(`(() => { const r = document.querySelector('${list} .session-group-item[data-session-id="p"]'); return { split: !!r.querySelector('.session-label-split .sln-tail'), chip: !!r.querySelector('.status-queued') }; })()`);
                assert.deepEqual(p, { split: true, chip: false }, `${tag}: a row with no chip keeps the split name (#4624): ${JSON.stringify(p)}`);
            }
        }
        console.log('sidebar_chip_name_end_browser: ok');
    } finally { try { client.close(); } catch {} }
})().catch(e => { console.error(e); process.exit(1); });
