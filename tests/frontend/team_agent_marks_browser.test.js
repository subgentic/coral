// #27635: the expanded team reserves a quiet slot between turns. Exercise both row renderers and the actual chat.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs, coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect({ phoneView: 'teams' });
    const shot = require('./helpers/browser_shot')(Page);
    const failures = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `
            localStorage.setItem('coral-desktop-agent-view', 'teams');
            localStorage.setItem('coral-group-team', 'true');
            localStorage.setItem('coral-live-view-mode', 'chat');
            localStorage.removeItem('coral-phone-agents-view');
            localStorage.removeItem('coral-status-folded');
        ` });
        for (const width of [1280, 390]) {
            const mobile = width === 390;
            await Emulation.setDeviceMetricsOverride({ width, height: mobile ? 844 : 900, mobile, deviceScaleFactor: 1 });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await ev(`(async () => {
                await import((window.__coralStatic || '/static/') + 'status_groups.js');
                const m = window.__m, entry = m.entry.bind(m);
                m.agents = {};
                const states = {
                    Lead: {}, Builder: { working: true }, Writer: { working: true, compacting: true },
                    Tester: { waiting_for_input: true, waiting_kind: 'permission' },
                    Reviewer: { board_task: { id: 7, title: 'Review the update' } }, Planner: { sleeping: true }
                };
                m.entry = a => ({ ...entry(a), ...states[a.name], summary: a.name === 'Reviewer' ? 'Waiting for the build' : 'Review the update' });
                for (const name of Object.keys(states)) m.add(name, name, 3, { board_project: 'atlas-team', board_is_orchestrator: name === 'Lead', sleeping: name === 'Planner' });
                T.state.liveSessions = Object.values(m.agents).map(m.entry);
                T.render.renderLiveSessions(T.state.liveSessions);
                document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
                return true;
            })()`);
            const root = mobile ? '#mobile-session-list .desktop-team-agents' : '#live-sessions-list .desktop-team-agents';
            const toggle = mobile ? '#mobile-session-list .desktop-team-fold' : '#live-sessions-list .desktop-team-fold';
            const sleepToggle = '.sleeping-summary-row button';
            await waitFor(`!!document.querySelector('${toggle}')`, 'team header', 8000);
            if (!await ev(`!!document.querySelector('${root}')`)) await ev(`document.querySelector('${toggle}').click(); true`);
            await waitFor(`!!document.querySelector('${root} ${sleepToggle}')`, 'sleeping group', 6000);
            await ev(`document.querySelector('${root} ${sleepToggle}[aria-expanded="false"]')?.click(); true`);
            await waitFor(`document.querySelector('${root} [data-session-id="Planner-id"]')?.getClientRects().length > 0`, 'expanded agents', 6000);
            await ev(framesJs(3));
            await shot('marks-' + width);
            const data = await ev(`(() => {
                const root = document.querySelector('${root}');
                const token = name => {
                    const probe = document.createElement('span');
                    probe.style.color = 'var(--' + name + ')';
                    root.append(probe);
                    const color = getComputedStyle(probe).color;
                    probe.remove();
                    return color;
                };
                const row = name => {
                    const r = root.querySelector('[data-session-id="' + name + '-id"]');
                    const mark = r.querySelector('.session-dot, .phone-agent-mark');
                    const css = mark && getComputedStyle(mark);
                    return { x: r.querySelector('.session-label, strong').getBoundingClientRect().left,
                        label: mark?.getAttribute('aria-label'), tip: mark?.title,
                        bg: css?.backgroundColor, border: css?.borderTopWidth, moon: mark && getComputedStyle(mark, '::before').content };
                };
                return { work: token('working'), need: token('warning'), rows: ['Lead','Builder','Writer','Tester','Reviewer','Planner'].map(row) };
            })()`);
            const [idle, work, compact, need, waiting, sleep] = data.rows;
            if (work.bg !== data.work || compact.bg !== data.work || need.bg !== data.need || !sleep.moon?.includes('☾') ||
                [idle, waiting].some(r => r.label !== 'Awake, waiting' || r.tip !== r.label || r.border !== (width === 390 ? '3px' : '0px') || r.bg !== (width === 390 ? 'rgb(152, 152, 159)' : 'rgba(0, 0, 0, 0)') || r.x !== work.x)) {
                failures.push({ width, data });
            }
            await Emulation.setEmulatedMedia({ features: [{ name: 'forced-colors', value: 'active' }] });
            try {
                const shapes = await ev(`(() => {
                    const root = document.querySelector('${root}');
                    const css = name => getComputedStyle(root.querySelector('[data-session-id="' + name + '-id"] :is(.session-dot, .phone-agent-mark)'));
                    return [css('Builder').borderRadius, css('Tester').borderRadius, css('Tester').transform];
                })()`);
                assert.equal(shapes[0], '50%', 'Working stays round in forced colors');
                assert.equal(shapes[1], '0px', 'Needs you has square corners');
                assert.notEqual(shapes[2], 'none', 'Needs you is rotated to a diamond');
            } finally { await Emulation.setEmulatedMedia({ features: [] }); }
            await select('Builder');
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'pending_messages.js');
                m.syncWorkingIndicator(document.getElementById('live-history-messages'), T.state.currentSession); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.chat-status-dot i')].some(i => i.getClientRects().length && getComputedStyle(i).visibility === 'visible')`, 'working chat', 8000);
            await shot('marks-chat-' + width);
            if (!await ev(`[...document.querySelectorAll('.chat-status-dot i')].every(i => getComputedStyle(i).backgroundColor === '${data.work}')`)) failures.push({ width, chat: 'wrong pulse color' });
        }
        assert.deepEqual(failures, []);
        console.log('PASS team_agent_marks desktop and phone, working chat');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
