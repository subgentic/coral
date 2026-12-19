// Task #27890 (the Operator's pick B from the task #27880 preview): the desktop Teams list draws no line between teams and no hairline
// above an open team's On a task / No task / Sleeping headings, keeps today's spacing (8 px + 6 px between teams), and its status dot is
// 7 px (was 9), on the old dot's centre, for team and Projects rows alike, still 3:1 against the list. 1280, light and dark.
const assert = require('assert');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const TEAMS = [['alpha-team', 4, 2, 1], ['beta-team', 1, 0, 0], ['gamma-team', 3, 1, 0]]; // [team, members, on a task, asleep]
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'true'); localStorage.removeItem('coral-status-folded'); return true; })()`);
        for (const theme of ['light', 'dark']) {
            const at = `1280 ${theme}`;
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { document.documentElement.setAttribute('data-theme', '${theme}'); window.__m.agents = {};
                const meta = {};
                for (const [team, n, onTask, asleep] of ${JSON.stringify(TEAMS)}) for (let i = 0; i < n; i++) {
                    const name = team + '-' + i;
                    window.__m.add(name, name[0], 3, { board_project: team, display_name: i ? 'Dev ' + i : 'Orchestrator', board_is_orchestrator: i === 0, sleeping: false });
                    meta[name] = { task: i < onTask, sleep: i >= n - asleep };
                }
                window.__m.add('solo-helper', 'S', 3, { display_name: 'solo-helper', sleeping: false });
                T.state.liveSessions = Object.values(window.__m.agents).map(a => { const m = meta[a.name] || {}; return { ...window.__m.entry(a), working: a.name === 'alpha-team-0', sleeping: !!m.sleep, board_task: m.task ? { id: 117, title: 'A task' } : null }; });
                T.render.renderLiveSessions(T.state.liveSessions);
                document.querySelector('#live-sessions-list').closest('.sidebar-section')?.classList.remove('collapsed'); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-sessions-list.desktop-teams-list .desktop-team-row').length === ${TEAMS.length} && !!document.querySelector('.desktop-solo-section')`, `${at}: three teams and the solo section`, 8000);
            await ev(`(() => { document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]').click(); return true; })()`);
            await waitFor(`document.querySelectorAll('.desktop-team-row .desktop-team-agents :is(.status-sub, .status-head)').length >= 2`, `${at}: alpha-team opens with its headings`, 4000);
            await ev(framesJs(4));
            const m = await ev(`(() => {
                const line = e => { const c = getComputedStyle(e); return parseFloat(c.borderTopWidth) > 0 && c.borderTopStyle !== 'none'; };
                const rows = [...document.querySelectorAll('.desktop-team-row')], heads = [...document.querySelectorAll('.desktop-team-agents :is(.status-sub, .status-head)')];
                const gap = getComputedStyle(rows[1]);
                const dots = [...document.querySelectorAll('#live-sessions-list .session-group-item .session-dot[class*="mk-"]')].filter(d => d.getClientRects().length).map(d => {
                    const r = d.getBoundingClientRect(), row = d.closest('.session-group-item'), nr = row.querySelector('.session-name-row').getBoundingClientRect();
                    return { solo: !d.closest('.desktop-team-agents'), w: r.width, h: r.height, cx: r.left + r.width / 2 - row.getBoundingClientRect().left, dy: (r.top + r.height / 2) - (nr.top + nr.height / 2), work: d.classList.contains('mk-work'), bg: getComputedStyle(d).backgroundColor };
                });
                let bgEl = document.querySelector('#live-sessions-list'), bg = 'rgba(0, 0, 0, 0)';
                while (bgEl && /rgba\\(0, 0, 0, 0\\)|transparent/.test(bg = getComputedStyle(bgEl).backgroundColor)) bgEl = bgEl.parentElement;
                return { teamLines: rows.filter(line).length, headLines: heads.filter(line).length, heads: heads.length, gap: [gap.marginTop, gap.paddingTop], dots, listBg: bg };
            })()`);
            assert.equal(m.teamLines, 0, `${at}: no line between teams ` + JSON.stringify(m));
            assert.equal(m.headLines, 0, `${at}: no hairline above the ${m.heads} headings in an open team`);
            assert.deepEqual(m.gap, ['8px', '6px'], `${at}: the space between teams is today's`);
            assert.ok(m.dots.some(d => !d.solo) && m.dots.some(d => d.solo), `${at}: dots on team and Projects rows ` + JSON.stringify(m.dots));
            for (const d of m.dots) {
                assert.deepEqual([d.w, d.h], [7, 7], `${at}: a 7 px status dot ` + JSON.stringify(d));
                assert.ok(Math.abs(d.cx - 16) <= 0.5, `${at}: the dot sits on the 9 px dot's centre (11.5 + 4.5 px in) ` + JSON.stringify(d));
                assert.ok(Math.abs(d.dy) <= 1.5, `${at}: the dot is centred on the name's line ` + JSON.stringify(d));
            }
            const work = m.dots.find(d => d.work);
            assert.ok(work, `${at}: a working dot is shown`);
            const lum = c => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
            const [a, b] = [lum(work.bg), lum(m.listBg)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
            assert.ok(ratio >= 3, `${at}: the working dot is 3:1 against the list (${ratio.toFixed(2)}: ${work.bg} on ${m.listBg})`);
            console.log(`  ok ${at}: no lines, 8+6 px between teams, ${m.dots.length} dots 7 px, working dot ${ratio.toFixed(2)}:1`);
        }
        console.log('PASS teams_no_dividers');
    } catch (e) { console.error('FAIL', e && e.stack || e); process.exitCode = 1; } finally {
        await client.close();
    }
})();
