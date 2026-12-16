// Task #26577 (rev 2, Operator comment #1729: "Let's leave this out for now. We can keep the move up move down in the menu."):
// No drag and drop, no grip. Move up / Move down in the team menu reorders teams using one shared `group_order`
// across the Agents sidebar Teams view (desktop_teams.js), the classic Agents list (list_order.js / group_cards.js),
// and the Inbox Teams folder (teams_list.js). First item has Move up disabled; last item has Move down disabled.
// Survives reload and live updates. Focus stays on the moved team's menu button and the new position is announced.
// Tested at 1280 and 390 on an isolated dev server. Settings are put back exactly as found in finally (helpers/settings_guard.js): under the runner a `group_order` row the suite
// added is deleted again, so no later suite sees it and the runner prints no LEAK line (task #27106; a PUT of [] left the row).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

const TEAMS = ['alpha', 'beta', 'gamma', 'delta'];

(async () => {
    const guard = await guardSettings(); // before anything saves group_order
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = W.bind(ev);
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;

    const saved = () => ev(`fetch('/api/settings').then(r => r.json()).then(j => JSON.parse(j.settings.group_order || '[]'))`);
    const putOrder = v => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: ${JSON.stringify(JSON.stringify(v))} }) }).then(r => r.ok)`);
    const desktopOrder = () => ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team)`);
    const classicOrder = () => ev(`[...document.querySelectorAll('#live-sessions-list li.session-team-group > .session-group-header[data-group-name]')].map(h => h.dataset.groupName)`);
    const inboxOrder = () => ev(`[...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].map(r => r.dataset.team)`);
    const liveAnnouncement = () => ev(`(document.querySelector('[data-team-order-live]')?.textContent || '').trim()`);

    const seedDesktopTeams = async (view = 'teams') => {
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 960, deviceScaleFactor: 1, mobile: false });
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await W.coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', ${JSON.stringify(view)}); localStorage.setItem('coral-group-by-team', 'true'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await W.coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(() => {
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            for (const team of ${JSON.stringify(TEAMS)}) {
                for (const [i, role] of ['Orchestrator', 'Developer'].entries()) {
                    m.add(team + '-' + role, team[0].toUpperCase(), 3, {
                        board_project: team,
                        display_name: role,
                        board_is_orchestrator: i === 0,
                        sleeping: false,
                        working: i === 1,
                    });
                }
            }
            T.state.liveSessions = Object.values(m.agents).map(a => ({ ...m.entry(a), model: 'claude-opus-5-5', summary: 'Working on ' + a.board_project }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
            return true;
        })()`);
        if (view === 'teams') {
            await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row').length === ${TEAMS.length} && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, 'four desktop team rows rendered', 10000);
        } else {
            await waitFor(`document.querySelectorAll('#live-sessions-list li.session-team-group > .session-group-header').length === ${TEAMS.length}`, 'four classic team headers rendered', 10000);
        }
        await ev(W.framesJs(3));
    };

    const openTeamKebabMore = async (rowSelector) => {
        await ev(`(() => { document.querySelector(${JSON.stringify(rowSelector)}).querySelector('.sidebar-kebab-btn').click(); return true; })()`);
        await waitFor(`(() => { const m = document.querySelector(${JSON.stringify(rowSelector)})?.querySelector('.sidebar-kebab-btn')?.nextElementSibling; return !!m && m.style.display !== 'none' && m.style.visibility !== 'hidden'; })()`, 'sidebar menu visible', 5000);
        return ev(`(() => {
            const menu = document.querySelector(${JSON.stringify(rowSelector)}).querySelector('.sidebar-kebab-btn').nextElementSibling;
            const more = menu.querySelector('[data-on-click="team-menu-more"]');
            if (more && more.getAttribute('aria-expanded') !== 'true') more.click();
            const up = menu.querySelector('[data-on-click="group-move"][data-dir="up"]');
            const down = menu.querySelector('[data-on-click="group-move"][data-dir="down"]');
            return { upDisabled: !!up?.disabled, downDisabled: !!down?.disabled, upText: up?.textContent.trim(), downText: down?.textContent.trim() };
        })()`);
    };

    const openInboxTeams = async (width, mobile) => {
        await Emulation.setDeviceMetricsOverride({ width, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile });
        await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await W.coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(() => {
            const orig = window.fetch, now = Date.now(), live = ${JSON.stringify(TEAMS)}, all = [...live, 'archived-sprint'];
            const sessions = all.map((id, i) => ({
                session_id: 'board:' + id, type: 'group', title: id, board_label: id, source_type: 'board',
                message_count: 4, subscriber_count: 2, starred: false,
                updated_at: new Date(now - (i + 1) * 60000).toISOString(),
                last_timestamp: new Date(now - (i + 1) * 60000).toISOString(),
            }));
            const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => {
                const url = new URL(String(u && u.url || u), location.origin);
                if (url.pathname === '/api/sessions/history/counts') return json({ all: 0, group: all.length, notes: 0, active: 0, starred: 0, archived: 0, by_agent_type: {}, tags: [] });
                if (url.pathname === '/api/sessions/history') { const g = url.searchParams.get('type') === 'group'; return json({ sessions: g ? sessions : [], total: g ? all.length : 0, page: 1, page_size: 50 }); }
                if (url.pathname === '/api/board/projects') return json(all.map(p => ({ project: p, board_id: p, board_label: p, subscriber_count: 2, message_count: 4, goals_brief: { open: 1, seq: 1 }, ...(p === 'archived-sprint' ? { archived: true, archived_at: '2026-11-17T10:00:00Z', goals_kept: 1 } : {}) })));
                return orig(u, o);
            };
            T.state.liveSessions = live.flatMap(team => ['Orchestrator', 'Developer'].map((role, i) => ({
                session_id: team + '-' + i, name: role, display_name: role, agent_type: 'claude', server: 'local',
                board_project: team, board_subscriber_id: role, sleeping: false, archived: false, working: i === 1,
                status: i === 1 ? 'working' : 'idle', waiting_for_input: false,
            })));
            return true;
        })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats-group')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]').length === ${TEAMS.length}`, 'four live team rows in Inbox Teams folder', 12000);
        await waitFor(`!!document.querySelector('#group-table-view [data-list="teams-archived"]')`, 'archived team section drawn', 8000).catch(() => {});
        await ev(W.framesJs(3));
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await seedDesktopTeams('teams');
        await putOrder([]);
        await seedDesktopTeams('teams');

        // 1. Desktop Teams view (1280): no grip, boundary disabled states, Move Down works, focus + announce + live update + reload
        assert.equal(await ev(`document.querySelectorAll('.team-grip').length`), 0, '1280 Teams view: no drag grip');
        const initial = await desktopOrder();
        assert.deepEqual([...initial].sort(), [...TEAMS].sort(), '1280 Teams view: all four teams drawn ' + JSON.stringify(initial));

        const firstState = await openTeamKebabMore(`#live-sessions-list .desktop-team-row:nth-of-type(2)`); // nth-of-type(1) is .desktop-teams-section
        assert.deepEqual([firstState.upDisabled, firstState.downDisabled], [true, false], '1280 Teams view: first team has Move Up disabled and Move Down enabled ' + JSON.stringify(firstState));
        await shot('team-order-before-1280');

        const lastState = await openTeamKebabMore(`#live-sessions-list .desktop-team-row:nth-of-type(${TEAMS.length + 1})`);
        assert.deepEqual([lastState.upDisabled, lastState.downDisabled], [false, true], '1280 Teams view: last team has Move Up enabled and Move Down disabled ' + JSON.stringify(lastState));

        // Move first team down
        await openTeamKebabMore(`#live-sessions-list .desktop-team-row:nth-of-type(2)`);
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row:nth-of-type(2) [data-on-click="group-move"][data-dir="down"]').click(); true`);
        const afterDown = [initial[1], initial[0], initial[2], initial[3]];
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(afterDown))}`, '1280 Teams view: Move Down reordered the rows', 6000);
        assert.deepEqual(await saved(), afterDown, '1280 Teams view: group_order saved on server');
        await waitFor(`(document.querySelector('[data-team-order-live]')?.textContent || '').includes(${JSON.stringify(`Moved ${initial[0]} to 2 of 4`)})`, '1280 Teams view: live region announces moved position', 4000);
        const focusedAfterDesktop = await ev(`(() => { const a = document.activeElement; return { isKebab: !!a?.classList?.contains('sidebar-kebab-btn'), team: a?.closest?.('.desktop-team-row')?.querySelector('[data-on-click="desktop-team-open"]')?.dataset.team || null }; })()`);
        assert.deepEqual(focusedAfterDesktop, { isKebab: true, team: initial[0] }, '1280 Teams view: focus stays on the moved team menu button ' + JSON.stringify(focusedAfterDesktop));

        // Live update preserves the saved order
        await ev(`(() => { T.state.liveSessions = T.state.liveSessions.map(s => s.board_project === ${JSON.stringify(initial[3])} ? { ...s, working: !s.working } : s); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await ev(W.framesJs(3));
        assert.deepEqual(await desktopOrder(), afterDown, '1280 Teams view: order survives a live update');

        // Reload preserves the saved order and updates boundary disabled states
        await seedDesktopTeams('teams');
        assert.deepEqual(await desktopOrder(), afterDown, '1280 Teams view: order survives a reload');
        const newFirstState = await openTeamKebabMore(`#live-sessions-list .desktop-team-row:nth-of-type(2)`);
        assert.deepEqual([newFirstState.upDisabled, newFirstState.downDisabled], [true, false], '1280 Teams view: new first team has Move Up disabled after reload');
        await shot('team-order-after-1280');

        // 2. Classic Agents list (1280): shares the exact same order, respects boundaries, moves and focuses menu button
        await seedDesktopTeams('agents');
        assert.deepEqual(await classicOrder(), afterDown, '1280 classic Agents list: shares the saved group_order');
        const classicFirst = await openTeamKebabMore(`#live-sessions-list li.session-team-group:nth-of-type(1)`);
        assert.deepEqual([classicFirst.upDisabled, classicFirst.downDisabled], [true, false], '1280 classic Agents list: first team Move Up disabled');
        await ev(`document.querySelector('#live-sessions-list li.session-team-group:nth-of-type(1) [data-on-click="group-move"][data-dir="down"]').click(); true`);
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list li.session-team-group > .session-group-header[data-group-name]')].map(h => h.dataset.groupName)) === ${JSON.stringify(JSON.stringify(initial))}`, '1280 classic Agents list: Move Down reordered back to initial', 6000);
        assert.deepEqual(await saved(), initial, '1280 classic Agents list: saved shared group_order');
        const focusedAfterClassic = await ev(`(() => { const a = document.activeElement; return { isKebab: !!a?.classList?.contains('sidebar-kebab-btn'), team: a?.closest?.('.session-group-header')?.dataset.groupName || null }; })()`);
        assert.deepEqual(focusedAfterClassic, { isKebab: true, team: afterDown[0] }, '1280 classic Agents list: focus stays on the moved team menu button ' + JSON.stringify(focusedAfterClassic));

        // 3. Inbox Teams folder (1280): reads shared order, no grip, first/last disabled, Move up focuses .ir-more & announces, fresh menu state on reopen
        await putOrder(afterDown);
        await openInboxTeams(1280, false);
        assert.equal(await ev(`document.querySelectorAll('.team-grip').length`), 0, '1280 Inbox Teams: no drag grip');
        assert.deepEqual(await inboxOrder(), afterDown, '1280 Inbox Teams: uses the same shared group_order');
        const readInboxMenu = async (teamKey) => {
            await ev(`(() => { const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === ${JSON.stringify(teamKey)}); row.querySelector('.ir-more').click(); return true; })()`);
            await waitFor(`(() => { const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === ${JSON.stringify(teamKey)}); return row?.querySelector('.ir-more')?.getAttribute('aria-expanded') === 'true'; })()`, 'inbox row menu open', 5000);
            return ev(`(() => {
                const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === ${JSON.stringify(teamKey)});
                const menu = document.getElementById(row.querySelector('.ir-more').getAttribute('aria-controls'));
                return [...(menu ? menu.querySelectorAll('[role="menuitem"]') : [])].filter(i => i.getClientRects().length).map(i => ({ text: i.textContent.trim(), disabled: !!i.disabled, h: Math.round(i.getBoundingClientRect().height) }));
            })()`);
        };
        const clickInboxMenuItem = async (teamKey, label) => ev(`(() => {
            const row = [...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].find(r => r.dataset.team === ${JSON.stringify(teamKey)});
            const menu = document.getElementById(row.querySelector('.ir-more').getAttribute('aria-controls'));
            [...menu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent.trim() === ${JSON.stringify(label)}).click();
            return true;
        })()`);
        const inboxFirst = await readInboxMenu(afterDown[0]);
        assert.equal(inboxFirst.find(i => i.text === 'Move up')?.disabled, true, '1280 Inbox Teams: first row Move up disabled ' + JSON.stringify(inboxFirst));
        assert.equal(inboxFirst.find(i => i.text === 'Move down')?.disabled, false, '1280 Inbox Teams: first row Move down enabled');
        await ev(`document.body.click(); true`);
        const inboxLast = await readInboxMenu(afterDown[3]);
        assert.equal(inboxLast.find(i => i.text === 'Move up')?.disabled, false, '1280 Inbox Teams: last row Move up enabled');
        assert.equal(inboxLast.find(i => i.text === 'Move down')?.disabled, true, '1280 Inbox Teams: last row Move down disabled');
        await ev(`document.body.click(); true`);

        // Click Move up on row 1 (afterDown[1] = initial[0])
        await readInboxMenu(afterDown[1]);
        await clickInboxMenuItem(afterDown[1], 'Move up');
        await waitFor(`JSON.stringify([...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].map(r => r.dataset.team)) === ${JSON.stringify(JSON.stringify(initial))}`, '1280 Inbox Teams: Move up reordered rows', 6000);
        assert.deepEqual(await saved(), initial, '1280 Inbox Teams: saved group_order');
        await waitFor(`(document.querySelector('[data-team-order-live]')?.textContent || '').includes(${JSON.stringify(`Moved ${afterDown[1]} to 1 of 4`)})`, '1280 Inbox Teams: live region announces moved position', 4000);
        const focusedAfterInbox1280 = await ev(`(() => { const a = document.activeElement; return { isMore: !!a?.classList?.contains('ir-more'), team: a?.closest?.('.ir-row')?.dataset.team || null }; })()`);
        assert.deepEqual(focusedAfterInbox1280, { isMore: true, team: afterDown[1] }, '1280 Inbox Teams: focus stays on the moved row menu button ' + JSON.stringify(focusedAfterInbox1280));
        // Re-opening menu on the newly-first row reflects disabled Move up (no stale cached menu)
        const reopenedFirst = await readInboxMenu(afterDown[1]);
        assert.equal(reopenedFirst.find(i => i.text === 'Move up')?.disabled, true, '1280 Inbox Teams: reopened menu on new first row disables Move up');

        // 4. Phone (390): Inbox Teams folder menu Move up / Move down, 44 px targets, focus + announce + persists across reload
        await openInboxTeams(390, true);
        assert.deepEqual(await inboxOrder(), initial, '390 phone Inbox Teams: keeps the saved shared order');
        await shot('team-order-inbox-before-390');
        const phoneMenu = await readInboxMenu(initial[1]);
        const phoneUp = phoneMenu.find(i => i.text === 'Move up');
        const phoneDown = phoneMenu.find(i => i.text === 'Move down');
        assert.ok(phoneUp && !phoneUp.disabled && phoneUp.h >= 43, '390 phone: Move up is enabled and >= 44 px ' + JSON.stringify(phoneUp));
        assert.ok(phoneDown && !phoneDown.disabled && phoneDown.h >= 43, '390 phone: Move down is enabled and >= 44 px ' + JSON.stringify(phoneDown));
        await clickInboxMenuItem(initial[1], 'Move up');
        await waitFor(`JSON.stringify([...document.querySelectorAll('#group-table-view [data-list="teams"] > .ir-row[data-team]')].map(r => r.dataset.team)) === ${JSON.stringify(JSON.stringify(afterDown))}`, '390 phone: Move up reordered rows', 6000);
        assert.deepEqual(await saved(), afterDown, '390 phone: saved group_order');
        await waitFor(`(document.querySelector('[data-team-order-live]')?.textContent || '').includes(${JSON.stringify(`Moved ${initial[1]} to 1 of 4`)})`, '390 phone: live region announces moved position', 4000);
        const focusedAfterPhone = await ev(`(() => { const a = document.activeElement; return { isMore: !!a?.classList?.contains('ir-more'), team: a?.closest?.('.ir-row')?.dataset.team || null }; })()`);
        assert.deepEqual(focusedAfterPhone, { isMore: true, team: initial[1] }, '390 phone: focus stays on the moved row menu button ' + JSON.stringify(focusedAfterPhone));
        await openInboxTeams(390, true);
        assert.deepEqual(await inboxOrder(), afterDown, '390 phone: order persists across a reload');
        await shot('team-order-inbox-after-390');

        // 5. Hidden/asleep team keeps its slot and non-string entries are ignored safely
        await putOrder([null, 42, 'ghost', ...afterDown]);
        await seedDesktopTeams('teams');
        assert.deepEqual(await desktopOrder(), afterDown, 'hidden team + non-string entries ignored safely');
        await openTeamKebabMore(`#live-sessions-list .desktop-team-row:nth-of-type(2)`);
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row:nth-of-type(2) [data-on-click="group-move"][data-dir="down"]').click(); true`);
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row [data-on-click="desktop-team-open"]')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(initial))}`, 'move with hidden team on saved list', 6000);
        assert.deepEqual(await saved(), ['ghost', ...initial], 'hidden team keeps its top slot and non-strings are stripped');
    } finally {
        await guard.restore().catch(e => console.error('settings not put back:', e.message));
        await client.close();
    }
    console.log('PASS team menu Move up / Move down: shared group_order across Teams view, classic Agents list, and Inbox Teams folder at 1280 & 390, disabled boundaries, focus, live announce, reload & live updates');
})().catch(e => { console.error(e); process.exitCode = 1; });
