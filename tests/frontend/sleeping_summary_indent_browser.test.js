// The sidebar's "N sleeping agents" line (Operator, 2026-11-19, from a shot): it sat at team indent in a grey box, so it read as another team. It is one of the team's agent rows: its moon where an agent's status dot is,
// its words where an agent's name is, and no box of its own at rest. 1280 px, through agent_view_harness: a team with one awake agent and four asleep (they fold into the line).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, sleep, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await sleep(350); // sleep-ok: the page settles before a screenshot
            fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            // Desktop Projects folder keeps the moon-line summary; desktop Teams keeps asleepFold (#27886).
            window.__m.add('indent-proj', 'L', 2, { sleeping: false, session_id: 'proj-lead' });
            for (let i = 1; i <= 4; i++) window.__m.add('indent-proj', 'G', 2, { sleeping: true, sleep_reason: 'coral_stopped', session_id: 'proj-s-' + i });
            window.__m.add('lead', 'L', 2, { sleeping: false, board_project: 'indent-team' });
            for (const n of ['s-1', 's-2', 's-3', 's-4']) window.__m.add(n, 'G', 2, { sleeping: true, sleep_reason: 'coral_stopped', board_project: 'indent-team' });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); return true; })()`);
        await ev(`(() => { const b = document.querySelector('#live-sessions-list .desktop-team-fold'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        await sleep(600); // sleep-ok: the list draws over frames
        const m = await ev(`(() => { const L = '#live-sessions-list ', x = (el, sel) => { const e = el && el.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().left) : null; };
            const cx = (el, sel) => { const e = el && el.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return Math.round(r.left + r.width / 2); };
            const row = document.querySelector(L + '> .session-group-item:not(.sleeping)'), sum = document.querySelector(L + '> .sleeping-summary-row:not(.archived-summary-row)');
            const teamFold = document.querySelector(L + '.desktop-team-agents .sleeping-summary-row:not(.archived-summary-row)');
            const teamBtn = teamFold?.querySelector('button[data-on-click="group-sleeping-expand"]');
            return { dot: x(row, '.session-dot'), dotCx: cx(row, '.session-dot'), name: x(row, '.session-label'), moon: x(sum, 'svg'), moonCx: cx(sum, 'svg'), label: x(sum, '.sleeping-summary-label'), rowLeft: Math.round(row.getBoundingClientRect().left), sumLeft: Math.round(sum.getBoundingClientRect().left), bg: getComputedStyle(sum).backgroundColor, text: sum.textContent.trim(),
                teamBg: teamFold ? getComputedStyle(teamFold).backgroundColor : null, teamTitle: teamBtn ? teamBtn.title : '', teamText: teamFold ? teamFold.textContent.replace(/\\s+/g, ' ').trim() : '' }; })()`);
        console.log(JSON.stringify(m));
        await shot('sleeping-summary-indent');
        assert.equal(m.text, '4 sleeping agents, all after Coral restarted');
        assert.ok(Math.abs(m.moonCx - m.dotCx) <= 2, `the moon sits centred where an agent's dot does: moonCx ${m.moonCx}, dotCx ${m.dotCx}`);
        assert.ok(Math.abs(m.label - m.name) <= 2, `the words sit where an agent's name does: label ${m.label}, name ${m.name}`);
        assert.ok(/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(m.bg), `no box at rest: ${m.bg}`);
        assert.equal(m.teamText, 'Sleeping 4');
        assert.equal(m.teamTitle, 'Sleeping 4, all after Coral restarted in indent-team');
        assert.ok(/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(m.teamBg), `team asleepFold has no box at rest: ${m.teamBg}`);
        console.log('PASS the sleeping-agents line is indented like the folder\'s agent rows and has no box at rest (and team asleepFold preserves restart title)');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
