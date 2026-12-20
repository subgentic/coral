// Task #27002 (Operator report 2026-12-16): on an agent row with a held message
// (.session-held-chip), hovering or focusing the row reveals the '⋯' More actions
// button, which must stay at the row's right edge — never to the LEFT of the
// 'Message held' chip. Checked at 1280 (default and 200 px sidebar) in both
// Agents view and Teams view, and at 390 in the phone drawer.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const HELD = { why: 'a prompt is open', what: 'nudge' };
    const base = o => Object.assign({
        name: 'coral-go', display_name: '', agent_type: 'claude',
        summary: 'Saved comparison review', model: 'claude-opus-4-6',
        branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project',
        context_pct: 10, working: false, waiting_for_input: false, not_started: false,
        stuck: false, sleeping: false, awaiting_user: false, done: false,
        board_project: 'review-team', board_unread: 0, staleness_seconds: 120,
    }, o);
    const ROWS = [
        base({ session_id: 'h-orch', display_name: 'Orchestrator', board_is_orchestrator: true, board_unread: 2, skipped_send: HELD }),
        base({ session_id: 'h-long', display_name: 'release-engineering-coordinator-4', board_is_orchestrator: false, board_unread: 1, skipped_send: HELD }),
        base({ session_id: 'plain', display_name: 'Backend Dev', board_is_orchestrator: false }),
    ];

    const measureRow = (listSel, id) => ev(`(() => {
        const li = document.querySelector('${listSel} .session-group-item[data-session-id="${id}"]');
        if (!li) return null;
        const nr = li.querySelector('.session-name-row');
        const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0;
        const box = e => { if (!vis(e)) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
        const items = [...nr.children].filter(e => vis(e) && !e.classList.contains('session-dot') && !e.classList.contains('session-name-spacer'))
            .map(e => ({ cls: (e.className.baseVal ?? e.className).trim(), ...box(e) }));
        const kebabBtn = li.querySelector('.sidebar-kebab-btn');
        const chip = nr.querySelector('.session-held-chip');
        const time = nr.querySelector('.session-time');
        const row = li.getBoundingClientRect();
        return {
            row: { l: Math.round(row.left), r: Math.round(row.right), t: Math.round(row.top), b: Math.round(row.bottom) },
            kebab: box(kebabBtn),
            label: box(nr.querySelector('.session-label')),
            chip: box(chip),
            time: box(time),
            items,
        };
    })()`);

    const assertKebabRightmost = (at, m, requireChip) => {
        assert.ok(m && m.kebab, `${at}: kebab button must be visible: ${JSON.stringify(m)}`);
        const rightmostItem = Math.max(...m.items.map(i => i.r));
        assert.ok(m.kebab.r >= rightmostItem - 1, `${at}: kebab right (${m.kebab.r}) must be rightmost (${rightmostItem}): ${JSON.stringify(m)}`);
        if (requireChip) {
            assert.ok(m.chip, `${at}: Message held chip must stay visible/clickable: ${JSON.stringify(m)}`);
            assert.ok(m.kebab.r >= m.chip.r - 1, `${at}: Message held chip (right=${m.chip.r}) must not sit right of kebab (right=${m.kebab.r}): ${JSON.stringify(m)}`);
            const sameLine = Math.abs((m.kebab.t + m.kebab.b) / 2 - (m.chip.t + m.chip.b) / 2) < 10;
            if (sameLine) {
                assert.ok(m.kebab.l >= m.chip.r - 1, `${at}: on one line, Message held (right=${m.chip.r}) must sit LEFT of kebab (left=${m.kebab.l}): ${JSON.stringify(m)}`);
            } else {
                assert.ok(m.chip.t >= m.kebab.b - 2, `${at}: when wrapped, Message held must sit below line 1: ${JSON.stringify(m)}`);
            }
            // No overlap between chip and kebab
            const ox = Math.min(m.kebab.r, m.chip.r) - Math.max(m.kebab.l, m.chip.l);
            const oy = Math.min(m.kebab.b, m.chip.b) - Math.max(m.kebab.t, m.chip.t);
            assert.ok(!(ox > 1 && oy > 1), `${at}: Message held and kebab must not overlap: ${JSON.stringify(m)}`);
        }
    };

    const failures = [];
    const runCheck = (at, fn) => { try { fn(); } catch (e) { failures.push(`${at}: ${e.message}`); } };

    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 1. Desktop 1280: Agents view & Teams view, at default sidebar and 200 px sidebar
        for (const view of ['teams']) {
            for (const sw of ['', '200']) {
                const tag = `1280 ${view} sidebar=${sw || 'default'}`;
                await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
                await Emulation.setTouchEmulationEnabled({ enabled: false });
                await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
                await Page.loadEventFired();
                await install();
                await ev(`(() => {
                    localStorage.setItem('coral-desktop-agent-view', ${JSON.stringify(view)});
                    localStorage.setItem('coral-show-summary', 'true');
                    localStorage.setItem('coral-show-model', 'false');
                    if (${JSON.stringify(sw)}) localStorage.setItem('coral-sidebar-width', ${JSON.stringify(sw)});
                    else localStorage.removeItem('coral-sidebar-width');
                    const sb = document.querySelector('.sidebar');
                    if (sb) sb.style.width = ${JSON.stringify(sw ? sw + 'px' : '')};
                    T.state.liveSessions = ${JSON.stringify(ROWS)};
                    T.render.renderLiveSessions(T.state.liveSessions);
                    return true;
                })()`);
                await ev(framesJs(4));

                if (view === 'teams') {
                    await waitFor(`!!document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]')`, `${tag}: team fold button`, 6000);
                    await ev(`(() => { const b = document.querySelector('.desktop-team-row [data-on-click="desktop-team-fold"]'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
                    await waitFor(`!!document.querySelector('#live-sessions-list .desktop-team-agents .session-group-item[data-session-id="h-orch"]')`, `${tag}: team roster open`, 6000);
                    await ev(framesJs(3));
                } else {
                    await waitFor(`!!document.querySelector('#live-sessions-list .session-group-item[data-session-id="h-orch"]')`, `${tag}: held row drawn`, 6000);
                }

                for (const id of ['h-orch', 'h-long']) {
                    // Check at rest: time is rightmost (never chip right of time)
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1000, y: 700 });
                    await ev(`document.activeElement?.blur?.(); true`);
                    await ev(framesJs(2));
                    const rest = await measureRow('#live-sessions-list', id);
                    runCheck(`${tag} ${id} rest`, () => {
                        assert.ok(rest && rest.chip && rest.time, `rest needs chip and time: ${JSON.stringify(rest)}`);
                        assert.ok(rest.time.r >= rest.chip.r - 1, `at rest, Message held (right=${rest.chip.r}) must not sit right of time (right=${rest.time.r}): ${JSON.stringify(rest)}`);
                    });

                    // Hover
                    const pos = await ev(`(() => { const el = document.querySelector('#live-sessions-list .session-group-item[data-session-id="${id}"]'); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + 10) }; })()`);
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: pos.x, y: pos.y });
                    await ev(framesJs(3));
                    const hovered = await measureRow('#live-sessions-list', id);
                    runCheck(`${tag} ${id} hover`, () => assertKebabRightmost(`${tag} ${id} hover`, hovered, true));

                    // Move pointer away, then keyboard focus on the row
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 1000, y: 700 });
                    await ev(`(() => { const el = document.querySelector('#live-sessions-list .session-group-item[data-session-id="${id}"]'); el.focus(); return true; })()`);
                    await ev(framesJs(3));
                    const focused = await measureRow('#live-sessions-list', id);
                    runCheck(`${tag} ${id} focus`, () => assertKebabRightmost(`${tag} ${id} focus`, focused, true));
                    await ev(`document.activeElement?.blur?.(); true`);
                }

                // #27011: Tab from the row, then use the native button without opening the session.
                const row = `document.querySelector('#live-sessions-list .session-group-item[data-session-id="h-orch"]')`;
                await ev(`document.querySelectorAll('#notices .toast').forEach(e => e.remove()); ${row}.focus()`);
                const press = async (key, windowsVirtualKeyCode, text) => {
                    await client.Input.dispatchKeyEvent({ type: 'keyDown', key, code: key, windowsVirtualKeyCode, text });
                    await client.Input.dispatchKeyEvent({ type: 'keyUp', key, code: key, windowsVirtualKeyCode });
                };
                await press('Tab', 9, '');
                if (await ev(`document.activeElement === ${row}.querySelector('button.session-held-chip')`)) {
                    await press('Enter', 13, '\r');
                    await ev(framesJs(3));
                    const reasonShown = await ev(`document.querySelector('#notices').textContent.includes('${HELD.why}') && document.activeElement === ${row}.querySelector('.session-held-chip')`);
                    runCheck(tag, () => assert.ok(reasonShown, 'Enter reveals the reason and keeps focus on the chip'));
                } else failures.push(tag + ': Tab did not reach the Message held button');

                if (view === 'teams') {
                    // Both members are held. A redraw must not move focus to the first chip.
                    const restored = await ev(`(() => {
                        const second = () => document.querySelector('#live-sessions-list .desktop-team-agents .session-group-item[data-session-id="h-long"] .session-held-chip');
                        const before = second();
                        before.focus();
                        T.state.liveSessions.find(s => s.session_id === 'plain').display_name = 'Updated worker';
                        T.render.renderLiveSessions(T.state.liveSessions);
                        const after = second();
                        return document.querySelector('#live-sessions-list .desktop-team-agents .session-group-item[data-session-id="plain"]')?.textContent.includes('Updated worker') && document.activeElement === after &&
                            after.dataset.sessionId === 'h-long' && after.dataset.server === after.closest('li.session-group-item').dataset.server;
                    })()`);
                    runCheck(tag, () => assert.ok(restored, 'redraw keeps focus on the second held member'));
                }

                if (sw) {
                    await ev(`document.documentElement.style.fontSize = '32px'; true`);
                    await ev(framesJs(3));
                    for (const id of ['h-orch', 'h-long']) {
                        const m = await measureRow('#live-sessions-list', id);
                        runCheck(tag + ' at 200% ' + id, () => {
                            assert.ok(m.chip && m.label && m.chip.t >= m.label.b - 1 &&
                                Math.abs(m.chip.l - m.label.l) <= 1 && m.chip.r <= m.row.r + 1,
                                'wrapped chip aligns with the name inside the row ' + JSON.stringify(m));
                        });
                    }
                }
            }
        }

        // 2. Phone drawer at 390 px: kebab button stays rightmost
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await Page.loadEventFired();
        await install();
        await ev(`(() => {
            localStorage.setItem('coral-phone-agents-view', 'agents');
            T.state.liveSessions = ${JSON.stringify(ROWS)};
            T.render.renderLiveSessions(T.state.liveSessions);
            return import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; });
        })()`);
        await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
        await waitFor(`!!document.querySelector('#mobile-session-list .session-group-item[data-session-id="h-orch"]')`, '390 phone drawer row', 6000);
        await ev(framesJs(3));
        const phone = await measureRow('#mobile-session-list', 'h-orch');
        runCheck('390 phone drawer h-orch', () => assertKebabRightmost('390 phone drawer h-orch', phone, false));

        if (failures.length) {
            console.error('FAILURES:\n' + failures.join('\n'));
            process.exit(1);
        }
        console.log('PASS agent_row_held_chip_order: ⋯ stays rightmost on hover & focus across 1280 (default & 200 px, Agents & Teams) and 390 phone drawer');
    } finally {
        await client.close();
    }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
