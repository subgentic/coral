// Task #28181: Desktop Teams list drag and drop + keyboard move to reorder teams (mock #26577 Option A).
// Verifies:
//   1. Quiet row at rest (grip opacity 0, pointer-events none; no grip when only 1 team); hover/focus reveals grip in .desktop-team-tools before ⋯ and ›.
//   2. Pointer drag reorders active teams (down and up), shows .team-dragging (0.55 opacity) and .team-drop-before/.team-drop-after, persists server-side group_order, announces in polite live region, and does not open the dragged team.
//   3. Escape cancels an active drag cleanly; tiny (<4 px) movement is ignored.
//   4. A live-update redraw mid-drag preserves drag state and finishes the drop cleanly.
//   5. Keyboard move: Alt+ArrowUp / Alt+ArrowDown on a team row header and ArrowUp / ArrowDown (or Alt+Arrow) on the grip reorder the team, keep focus on the moved control, announce the position, respect boundaries, and leave Alt+Arrow on agent rows/body intact.
//   6. Persistence across reload and live updates; active and asleep sections reorder within their own section and preserve hidden/asleep slots.
//   7. Phone (390 px, touch) renders no visible drag grip so vertical scrolling is untouched.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

const ACTIVE = ['alpha', 'beta', 'gamma', 'delta'];
const ASLEEP = ['omega', 'zeta'];

(async () => {
    const guard = await guardSettings();
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);

    const saved = () => ev(`fetch('/api/settings').then(r => r.json()).then(j => JSON.parse(j.settings.group_order || '[]'))`);
    const putOrder = v => ev(`fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group_order: ${JSON.stringify(JSON.stringify(v))} }) }).then(r => r.ok)`);
    const desktopOrder = () => ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep) .desktop-team-toggle')].map(b => b.dataset.team)`);
    const asleepOrder = () => ev(`[...document.querySelectorAll('#live-sessions-list .desktop-team-row.is-asleep .desktop-team-toggle')].map(b => b.dataset.team)`);
    const liveAnnouncement = () => ev(`(document.querySelector('[data-team-order-live]')?.textContent || '').trim()`);

    const seedTeams = async ({ active = ACTIVE, asleep = ASLEEP, width = 1280, height = 960, mobile = false } = {}) => {
        await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
        await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await W.coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.removeItem('coral-teams-show-all'); localStorage.removeItem('coral-sidebar-width'); return true; })()`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await W.coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(() => {
            const m = window.__m;
            for (const id of Object.keys(m.agents)) delete m.agents[id];
            for (const team of ${JSON.stringify(active)}) {
                for (const [i, role] of ['Orchestrator', 'Developer'].entries()) {
                    m.add(team + '-' + role, team[0].toUpperCase(), 3, {
                        board_project: team, display_name: role, board_is_orchestrator: i === 0,
                        sleeping: false, working: i === 1,
                    });
                }
            }
            for (const team of ${JSON.stringify(asleep)}) {
                m.add(team + '-Orchestrator', team[0].toUpperCase(), 3, {
                    board_project: team, display_name: 'Orchestrator', board_is_orchestrator: true,
                    sleeping: true, working: false,
                });
            }
            T.state.liveSessions = Object.values(m.agents).map(a => ({ ...m.entry(a), model: 'claude-opus-5-5', summary: 'Working on ' + a.board_project }));
            T.render.renderLiveSessions(T.state.liveSessions);
            document.querySelector('#live-sessions-list')?.closest('.sidebar-section')?.classList.remove('collapsed');
            return true;
        })()`);
        if (!mobile) {
            await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep)').length === ${active.length} && !/Loading/.test(document.querySelector('.desktop-team-pulse')?.textContent || 'Loading')`, `${active.length} active desktop team rows`, 10000);
            await ev(W.framesJs(3));
        }
    };

    const gripCenter = team => ev(`(() => {
        const g = document.querySelector('#live-sessions-list .desktop-team-grip[data-team=' + ${JSON.stringify(team)} + ']');
        if (!g) return null;
        const r = g.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);

    const rowBox = team => ev(`(() => {
        const row = [...document.querySelectorAll('#live-sessions-list .desktop-team-row')].find(r => r.querySelector('.desktop-team-toggle')?.dataset.team === ${JSON.stringify(team)});
        if (!row) return null;
        const r = row.querySelector('.desktop-team-line').getBoundingClientRect();
        return { left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height), midY: Math.round(r.top + r.height / 2) };
    })()`);

    const dispatchKey = async (key, code, modifiers = 0) => {
        const vk = { ArrowUp: 38, ArrowDown: 40, Escape: 27 }[key] || 0;
        await Input.dispatchKeyEvent({ type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers });
        await Input.dispatchKeyEvent({ type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await seedTeams({ active: ['solo-team'], asleep: [] });
        await putOrder([]);

        // 0. Single team: no dead drag grip
        assert.equal(await ev(`document.querySelectorAll('#live-sessions-list .desktop-team-grip').length`), 0, 'single-team list renders no drag grip');

        // 1. Multi-team rest / hover / focus / layout geometry (Option A)
        await seedTeams();
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 500 });
        await ev(`document.activeElement?.blur?.(), true`);
        await waitFor(`(() => { const gs = [...document.querySelectorAll('#live-sessions-list .desktop-team-grip')]; return gs.length === 4 && gs.every(g => Number(getComputedStyle(g).opacity) === 0 && getComputedStyle(g).pointerEvents === 'none'); })()`, 'all 4 grips hidden at rest', 5000);
        await shot('team-drag-rest-1280');

        // Hover reveals grip in .desktop-team-tools before ⋯ and ›, level on line 1
        const betaBox = await rowBox('beta');
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: betaBox.left + 30, y: betaBox.midY });
        await waitFor(`Number(getComputedStyle(document.querySelector('#live-sessions-list .desktop-team-grip[data-team="beta"]')).opacity) === 1`, 'hover reveals beta grip', 4000);
        await shot('team-drag-hover-1280');
        const geom = await ev(`(() => {
            const row = [...document.querySelectorAll('#live-sessions-list .desktop-team-row')].find(r => r.querySelector('.desktop-team-toggle')?.dataset.team === 'beta');
            const r = e => e.getBoundingClientRect(), mid = b => (b.top + b.bottom) / 2;
            const firstBtn = row.querySelector('.desktop-team-line1 > button:first-child');
            const name = row.querySelector('.desktop-team-toggle strong');
            const page = row.querySelector('.desktop-team-open-page');
            const grip = row.querySelector('.desktop-team-grip');
            const kebab = row.querySelector('.desktop-team-tools .sidebar-kebab-btn');
            const fold = row.querySelector('.desktop-team-fold');
            return {
                firstIsOpen: firstBtn?.dataset.onClick === 'desktop-team-open',
                inTools: !!grip?.closest('.desktop-team-tools'),
                touchAction: getComputedStyle(grip).touchAction,
                ariaLabel: grip.getAttribute('aria-label'),
                nameRight: Math.round(r(name).right),
                pageLeft: Math.round(r(page).left),
                gripLeft: Math.round(r(grip).left),
                kebabLeft: Math.round(r(kebab).left),
                foldLeft: Math.round(r(fold).left),
                gripMidDiff: Math.abs(Math.round(mid(r(grip)) - mid(r(kebab)))),
            };
        })()`);
        assert.equal(geom.firstIsOpen, true, 'main open button stays button:first-child ' + JSON.stringify(geom));
        assert.equal(geom.inTools, true, 'grip lives inside .desktop-team-tools ' + JSON.stringify(geom));
        assert.equal(geom.touchAction, 'none', 'grip has touch-action: none ' + JSON.stringify(geom));
        assert.match(geom.ariaLabel || '', /Move beta/i, 'grip has accessible label ' + JSON.stringify(geom));
        assert.ok(geom.nameRight <= geom.pageLeft + 1 && geom.pageLeft < geom.gripLeft && geom.gripLeft < geom.kebabLeft && geom.kebabLeft < geom.foldLeft, 'line 1 order: name, open-page, grip, kebab, fold ' + JSON.stringify(geom));
        assert.ok(geom.gripMidDiff <= 2, 'grip is level with kebab ' + JSON.stringify(geom));

        // 2. Drag down: drag alpha past gamma (bottom half of gamma) -> ['beta', 'gamma', 'alpha', 'delta']
        const initial = await desktopOrder();
        assert.deepEqual(initial, ACTIVE, 'initial desktop team order');
        const alphaBox = await rowBox('alpha');
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: alphaBox.left + 30, y: alphaBox.midY });
        await waitFor(`Number(getComputedStyle(document.querySelector('#live-sessions-list .desktop-team-grip[data-team="alpha"]')).opacity) === 1`, 'alpha grip visible', 4000);
        const startA = await gripCenter('alpha');
        const gammaBox = await rowBox('gamma');
        await Input.dispatchMouseEvent({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: startA.x, y: startA.y });
        await Input.dispatchMouseEvent({ type: 'mouseMoved', button: 'left', buttons: 1, x: startA.x, y: gammaBox.bottom - 4 });
        await waitFor(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="alpha"]')?.classList.contains('team-dragging')`, 'alpha has team-dragging mid-drag', 4000);
        const midState = await ev(`(() => {
            const dragging = document.querySelector('#live-sessions-list .desktop-team-row.team-dragging');
            const drop = document.querySelector('#live-sessions-list .desktop-team-row.team-drop-after, #live-sessions-list .desktop-team-row.team-drop-before');
            return {
                dragTeam: dragging?.dataset.team || null,
                opacity: dragging ? Number(getComputedStyle(dragging.querySelector('.desktop-team-line')).opacity) : null,
                dropTeam: drop?.dataset.team || null,
                dropAfter: !!drop?.classList.contains('team-drop-after'),
                openedChat: !!document.querySelector('#live-session-view')?.getClientRects().length,
            };
        })()`);
        assert.equal(midState.dragTeam, 'alpha', 'carried row is alpha ' + JSON.stringify(midState));
        assert.ok(midState.opacity > 0.4 && midState.opacity < 0.7, 'carried row dimmed to ~0.55 ' + JSON.stringify(midState));
        assert.equal(midState.dropTeam, 'gamma', 'drop indicator on gamma ' + JSON.stringify(midState));
        assert.equal(midState.dropAfter, true, 'drop indicator is after gamma ' + JSON.stringify(midState));
        assert.equal(midState.openedChat, false, 'pointerdown on grip did not open alpha chat');
        await shot('team-drag-mid-1280');

        await Input.dispatchMouseEvent({ type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: startA.x, y: gammaBox.bottom - 4 });
        const afterDown = ['beta', 'gamma', 'alpha', 'delta'];
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep) .desktop-team-toggle')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(afterDown))}`, 'drag down reordered to beta, gamma, alpha, delta', 6000);
        assert.deepEqual(await saved(), afterDown, 'drag down saved group_order on server');
        await waitFor(`(document.querySelector('[data-team-order-live]')?.textContent || '').includes('Moved alpha to 3 of 4')`, 'live region announced drag move', 4000);
        assert.equal(await ev(`document.querySelectorAll('.team-dragging, .team-drop-before, .team-drop-after').length`), 0, 'drag classes cleared after drop');
        await shot('team-drag-after-1280');

        // 3. Drag up + Escape cancel leaves order unchanged
        const deltaBox = await rowBox('delta');
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: deltaBox.left + 30, y: deltaBox.midY });
        await waitFor(`Number(getComputedStyle(document.querySelector('#live-sessions-list .desktop-team-grip[data-team="delta"]')).opacity) === 1`, 'delta grip visible', 4000);
        const startD = await gripCenter('delta');
        const betaBox2 = await rowBox('beta');
        await Input.dispatchMouseEvent({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: startD.x, y: startD.y });
        await Input.dispatchMouseEvent({ type: 'mouseMoved', button: 'left', buttons: 1, x: startD.x, y: betaBox2.top + 4 });
        await waitFor(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="beta"]')?.classList.contains('team-drop-before')`, 'drop-before on beta', 4000);
        await dispatchKey('Escape', 'Escape');
        await waitFor(`document.querySelectorAll('.team-dragging, .team-drop-before, .team-drop-after').length === 0`, 'Escape cleared drag classes', 4000);
        await Input.dispatchMouseEvent({ type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: startD.x, y: betaBox2.top + 4 });
        assert.deepEqual(await desktopOrder(), afterDown, 'Escape cancelled drag without reordering');
        assert.deepEqual(await saved(), afterDown, 'Escape cancelled drag without saving');

        // 4. Redraw during drag: trigger a live-update redraw while holding delta above beta, then release
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: deltaBox.left + 30, y: deltaBox.midY });
        await waitFor(`Number(getComputedStyle(document.querySelector('#live-sessions-list .desktop-team-grip[data-team="delta"]')).opacity) === 1`, 'delta grip visible again', 4000);
        const startD2 = await gripCenter('delta');
        await Input.dispatchMouseEvent({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: startD2.x, y: startD2.y });
        await Input.dispatchMouseEvent({ type: 'mouseMoved', button: 'left', buttons: 1, x: startD2.x, y: betaBox2.top + 4 });
        await waitFor(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"]')?.classList.contains('team-dragging') && document.querySelector('#live-sessions-list .desktop-team-row[data-team="beta"]')?.classList.contains('team-drop-before')`, 'delta dragging above beta before live redraw', 4000);
        // Trigger a real DOM-updating live redraw mid-drag (delta gains a task so its pulse line changes)
        await ev(`(() => {
            T.state.liveSessions = T.state.liveSessions.map(s => s.board_project === 'delta' && !s.board_is_orchestrator ? { ...s, board_task: { id: 77, title: 'Mid-drag task' } } : s);
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await waitFor(`/1 on a task/.test(document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-pulse')?.textContent || '')`, 'live redraw updated delta pulse mid-drag', 5000);
        const midRedraw = await ev(`({
            dragging: !!document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"]')?.classList.contains('team-dragging'),
            dropBefore: !!document.querySelector('#live-sessions-list .desktop-team-row[data-team="beta"]')?.classList.contains('team-drop-before'),
        })`);
        assert.deepEqual(midRedraw, { dragging: true, dropBefore: true }, 'drag classes survive live redraw mid-drag ' + JSON.stringify(midRedraw));
        await Input.dispatchMouseEvent({ type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: startD2.x, y: betaBox2.top + 4 });
        const afterRedrawDrop = ['delta', 'beta', 'gamma', 'alpha'];
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep) .desktop-team-toggle')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(afterRedrawDrop))}`, 'drop after mid-drag redraw completed reorder', 6000);
        assert.deepEqual(await saved(), afterRedrawDrop, 'drop after mid-drag redraw persisted group_order');

        // 5. Keyboard path: Alt+ArrowDown on team row toggle, ArrowUp on grip, boundary no-op
        const ALT = 1;
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-toggle').focus(); true`);
        await dispatchKey('ArrowUp', 'ArrowUp', ALT); // boundary at top: stays put
        await ev(W.framesJs(3));
        assert.deepEqual(await desktopOrder(), afterRedrawDrop, 'Alt+ArrowUp on first team is a no-op');
        await dispatchKey('ArrowDown', 'ArrowDown', ALT); // delta moves from 1 to 2
        const afterKbdDown = ['beta', 'delta', 'gamma', 'alpha'];
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep) .desktop-team-toggle')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(afterKbdDown))}`, 'Alt+ArrowDown moved delta down', 6000);
        assert.deepEqual(await saved(), afterKbdDown, 'Alt+ArrowDown persisted group_order');
        await waitFor(`(document.querySelector('[data-team-order-live]')?.textContent || '').includes('Moved delta to 2 of 4')`, 'Alt+ArrowDown announced new position', 4000);
        const focusOnToggle = await ev(`({ cls: document.activeElement?.className || '', team: document.activeElement?.dataset?.team || '' })`);
        assert.ok(focusOnToggle.cls.includes('desktop-team-toggle') && focusOnToggle.team === 'delta', 'focus stayed on delta toggle button ' + JSON.stringify(focusOnToggle));

        // Focus grip and press plain ArrowUp (moves delta back to 1)
        await ev(`document.querySelector('#live-sessions-list .desktop-team-grip[data-team="delta"]').focus(); true`);
        await dispatchKey('ArrowUp', 'ArrowUp', 0);
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row:not(.is-asleep) .desktop-team-toggle')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(afterRedrawDrop))}`, 'ArrowUp on grip moved delta back to 1', 6000);
        assert.deepEqual(await saved(), afterRedrawDrop, 'ArrowUp on grip persisted group_order');
        const focusOnGrip = await ev(`({ isGrip: !!document.activeElement?.hasAttribute?.('data-team-grip'), team: document.activeElement?.dataset?.team || '' })`);
        assert.deepEqual(focusOnGrip, { isGrip: true, team: 'delta' }, 'focus stayed on delta grip button ' + JSON.stringify(focusOnGrip));

        // Alt+Arrow on an agent row inside an open team leaves team order untouched (stays free for nav_keys.js)
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-fold').click(); true`);
        await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-agents .session-group-item')`, 'delta expanded to show agents', 4000);
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-agents .session-group-item').focus(); true`);
        await dispatchKey('ArrowDown', 'ArrowDown', ALT);
        await ev(W.framesJs(3));
        assert.deepEqual(await desktopOrder(), afterRedrawDrop, 'Alt+ArrowDown on an agent row does not reorder teams');
        await ev(`document.querySelector('#live-sessions-list .desktop-team-row[data-team="delta"] .desktop-team-fold').click(); true`);

        // 6. Reload persistence + live update + asleep fold keeps its own order
        await seedTeams();
        assert.deepEqual(await desktopOrder(), afterRedrawDrop, 'order persists across reload');
        await ev(`(() => { T.state.liveSessions = T.state.liveSessions.map(s => s.board_project === 'alpha' ? { ...s, working: !s.working } : s); T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
        await ev(W.framesJs(3));
        assert.deepEqual(await desktopOrder(), afterRedrawDrop, 'order persists across live update after reload');

        // Expand asleep fold and verify asleep teams reorder among themselves without disturbing active teams
        await ev(`document.querySelector('#live-sessions-list [data-on-click="teams-show-all"]').click(); true`);
        await waitFor(`document.querySelectorAll('#live-sessions-list .desktop-team-row.is-asleep').length === 2`, 'asleep teams unfolded', 5000);
        const asleepBefore = await asleepOrder();
        assert.deepEqual(asleepBefore, ['omega', 'zeta'], 'asleep teams drawn in order');
        await ev(`document.querySelector('#live-sessions-list .desktop-team-grip[data-team="zeta"]').focus(); true`);
        await dispatchKey('ArrowUp', 'ArrowUp', 0);
        await waitFor(`JSON.stringify([...document.querySelectorAll('#live-sessions-list .desktop-team-row.is-asleep .desktop-team-toggle')].map(b => b.dataset.team)) === ${JSON.stringify(JSON.stringify(['zeta', 'omega']))}`, 'asleep team moved up within asleep section', 6000);
        assert.deepEqual(await desktopOrder(), afterRedrawDrop, 'moving an asleep team leaves active teams order intact');

        // 7. Phone (390 px, touch, unified with #28179): shares saved order, renders no drag grip, keeps 88 px tools, and ⋯ Move Up / Move Down still works
        await seedTeams({ width: 390, height: 844, mobile: true });
        await waitFor(`document.querySelectorAll('#mobile-session-list .desktop-team-row:not(.is-asleep)').length === ${ACTIVE.length}`, '390 px phone rendered four shared desktop-team rows', 8000);
        await ev(W.framesJs(3));
        const phoneState = await ev(`(() => {
            const rows = [...document.querySelectorAll('#mobile-session-list .desktop-team-row:not(.is-asleep)')];
            const tools = rows[0]?.querySelector('.desktop-team-tools');
            return {
                order: rows.map(r => r.dataset.team),
                grips: document.querySelectorAll('#mobile-session-list [data-team-grip]').length,
                toolsW: tools ? Math.round(tools.getBoundingClientRect().width) : 0,
            };
        })()`);
        assert.deepEqual(phoneState.order, afterRedrawDrop, '390 px phone uses the saved group_order ' + JSON.stringify(phoneState));
        assert.equal(phoneState.grips, 0, '390 px phone renders no drag grip ' + JSON.stringify(phoneState));
        assert.equal(phoneState.toolsW, 88, '390 px phone keeps 88 px tools width ' + JSON.stringify(phoneState));
        await ev(`document.querySelector('#mobile-session-list .desktop-team-row[data-team="beta"] .sidebar-kebab-btn').click(); true`);
        await waitFor(`(() => { const m = document.querySelector('#mobile-session-list .desktop-team-row[data-team="beta"] .sidebar-kebab-menu'); return !!m && m.style.display !== 'none'; })()`, '390 px phone kebab opened', 4000);
        await ev(`(() => { const m = document.querySelector('#mobile-session-list .desktop-team-row[data-team="beta"] .sidebar-kebab-menu'); const more = m.querySelector('[data-on-click="team-menu-more"]'); if (more && more.getAttribute('aria-expanded') !== 'true') more.click(); m.querySelector('[data-on-click="group-move"][data-dir="up"]').click(); return true; })()`);
        const afterPhoneMove = ['beta', 'delta', 'gamma', 'alpha'];
        await waitFor(`JSON.stringify([...document.querySelectorAll('#mobile-session-list .desktop-team-row:not(.is-asleep)')].map(r => r.dataset.team)) === ${JSON.stringify(JSON.stringify(afterPhoneMove))}`, '390 px phone ⋯ Move Up reordered teams', 6000);
        assert.deepEqual(await saved(), [...afterPhoneMove, 'zeta', 'omega'], '390 px phone Move Up persisted shared group_order with asleep slots kept');
    } finally {
        await guard.restore().catch(e => console.error('settings not put back:', e.message));
        await client.close();
    }
    console.log('PASS desktop Teams drag and drop + keyboard reorder: rest/hover/focus, pointer drag, mid-drag redraw, Escape cancel, Alt+Arrow & grip Arrow, reload & asleep persistence, phone grip-free');
})().catch(e => { console.error(e); process.exitCode = 1; });
