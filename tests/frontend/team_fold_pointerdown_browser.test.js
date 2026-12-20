// Task #28347: clicking .desktop-team-fold during a live SSE redraw between pointerdown and
// mouseup/click must still toggle aria-expanded and render ul.desktop-team-agents, while a
// normal mouse click, keyboard Enter/Space, Ctrl+click, right-click, touch tap, and quietMember
// fold-sticking all behave cleanly without double-toggling. 1280, desktop Teams view.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { foldTeams, team, isOpenJs, selectedJs, redrawJs } = require('./helpers/teams_fold_setup');

(async () => {
    const h = await connect(), { client, ev, waitFor } = h;
    const foldBtn = t => `${team(t)}.querySelector('[data-on-click="desktop-team-fold"]')`;
    const foldCenter = t => ev(`(() => { const r = ${foldBtn(t)}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const foldState = t => ev(`(() => { const row = ${team(t)}, b = ${foldBtn(t)}; return { open: row.classList.contains('is-open'), expanded: b.getAttribute('aria-expanded'), agents: row.querySelectorAll('ul.desktop-team-agents > li.session-group-item').length }; })()`);

    try {
        await foldTeams(h);

        // 1. Live SSE redraw between pointerdown and mouseup replaces .desktop-team-fold:
        //    the fold toggle MUST still succeed (aria-expanded="true" and ul.desktop-team-agents rendered).
        const s0 = await foldState('alpha-team');
        assert.deepEqual(s0, { open: false, expanded: 'false', agents: 0 }, 'alpha-team starts collapsed');

        await ev(`(window.__foldBefore = ${foldBtn('alpha-team')}, true)`);
        const p1 = await foldCenter('alpha-team');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p1.x, y: p1.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p1.x, y: p1.y, button: 'left', buttons: 1, clickCount: 1 });
        // Simulate a live SSE update (an agent picks up a task while a new session arrives below
        // Teams) so morphHtml replaces .desktop-team-row / .desktop-team-fold at the exact same
        // coordinates before mouseReleased arrives — reproducing the dropped click on unmodified main.
        const replaced = await ev(`(() => {
            window.__m.add('Solo Live', 'S', 3, { display_name: 'Solo Live', sleeping: false });
            T.state.liveSessions = Object.values(window.__m.agents).map(a => {
                const e = window.__m.entry(a);
                return a.name === 'Alpha Dev' ? { ...e, board_task: { id: 28347 } } : e;
            });
            T.render.renderLiveSessions(T.state.liveSessions);
            return !window.__foldBefore.isConnected;
        })()`);
        assert.equal(replaced, true, 'live redraw between pointerdown and mouseup replaced the fold button node');
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: p1.x, y: p1.y, button: 'left', buttons: 0, clickCount: 1 });
        await ev(framesJs(3));

        const s1 = await foldState('alpha-team');
        assert.equal(s1.open, true, 'alpha-team opens even when live redraw runs between pointerdown and mouseup');
        assert.equal(s1.expanded, 'true', 'aria-expanded flips to true after interrupted fold click');
        assert.equal(s1.agents, 2, 'ul.desktop-team-agents renders both members');

        // 2. Normal mouse click (no redraw between press and release) toggles ONCE (no double-toggle).
        const p2 = await foldCenter('alpha-team');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p2.x, y: p2.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p2.x, y: p2.y, button: 'left', buttons: 1, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: p2.x, y: p2.y, button: 'left', buttons: 0, clickCount: 1 });
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: false, expanded: 'false', agents: 0 }, 'normal mouse click collapses once without double-toggling');

        const p3 = await foldCenter('alpha-team');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p3.x, y: p3.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p3.x, y: p3.y, button: 'left', buttons: 1, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: p3.x, y: p3.y, button: 'left', buttons: 0, clickCount: 1 });
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: true, expanded: 'true', agents: 2 }, 'second normal mouse click expands once without double-toggling');

        // 3. Ctrl+click (Mac context-menu press) and right-click on .desktop-team-fold do NOT toggle.
        const p4 = await foldCenter('alpha-team');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p4.x, y: p4.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p4.x, y: p4.y, button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 600, buttons: 1, modifiers: 2 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: 900, y: 600, button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
        await ev(framesJs(2));
        assert.equal((await foldState('alpha-team')).open, true, 'Ctrl+press on fold button does not toggle');

        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p4.x, y: p4.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p4.x, y: p4.y, button: 'right', buttons: 2, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: p4.x, y: p4.y, button: 'right', buttons: 0, clickCount: 1 });
        await ev(framesJs(2));
        assert.equal((await foldState('alpha-team')).open, true, 'right-click on fold button does not toggle');

        // 4. Keyboard Enter and Space (detail === 0) each toggle ONCE right after mouse activity.
        await ev(`(${foldBtn('alpha-team')}.focus(), true)`);
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
        await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: false, expanded: 'false', agents: 0 }, 'keyboard Enter collapses once');

        await ev(`(${foldBtn('alpha-team')}.focus(), true)`);
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
        await client.Input.dispatchKeyEvent({ type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: true, expanded: 'true', agents: 2 }, 'keyboard Space expands once');

        // 5. Touch pointerdown is ignored (no scroll-start fold), and the subsequent click toggles once
        //    — including on a team that was just clicked with a mouse (stale foldDownKey cleared on touch).
        assert.equal((await foldState('docs-team')).open, false, 'docs-team starts collapsed');
        await ev(`(() => { ${foldBtn('docs-team')}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'touch' })); return true; })()`);
        await ev(framesJs(2));
        assert.equal((await foldState('docs-team')).open, false, 'touch pointerdown does not prematurely toggle fold');
        await ev(`(() => { ${foldBtn('docs-team')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); return true; })()`);
        await ev(framesJs(3));
        assert.deepEqual(await foldState('docs-team'), { open: true, expanded: 'true', agents: 2 }, 'touch click toggles fold once');

        // Same-team touch tap right after prior mouse fold on alpha-team:
        await ev(`(() => { ${foldBtn('alpha-team')}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'touch' })); return true; })()`);
        await ev(framesJs(2));
        assert.equal((await foldState('alpha-team')).open, true, 'touch pointerdown on alpha-team does not prematurely toggle');
        await ev(`(() => { ${foldBtn('alpha-team')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); return true; })()`);
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: false, expanded: 'false', agents: 0 }, 'touch click on alpha-team collapses once after earlier mouse fold');
        await ev(`(() => { ${foldBtn('alpha-team')}.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'touch' })); ${foldBtn('alpha-team')}.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); return true; })()`);
        await ev(framesJs(3));
        assert.deepEqual(await foldState('alpha-team'), { open: true, expanded: 'true', agents: 2 }, 'second touch tap re-expands alpha-team');

        // 6. quietMember semantics remain identical on pointerdown fold: selecting a worker and folding
        //    with a real mouse press sticks through a live redraw.
        await ev(`([...${team('alpha-team')}.querySelectorAll('li.session-group-item[data-session-id]')].find(r => r.textContent.includes('Alpha Dev')).click(), true)`);
        await waitFor(`${selectedJs} === 'Alpha Dev'`, 'Alpha Dev is selected', 4000);
        const p5 = await foldCenter('alpha-team');
        await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p5.x, y: p5.y });
        await client.Input.dispatchMouseEvent({ type: 'mousePressed', x: p5.x, y: p5.y, button: 'left', buttons: 1, clickCount: 1 });
        await client.Input.dispatchMouseEvent({ type: 'mouseReleased', x: p5.x, y: p5.y, button: 'left', buttons: 0, clickCount: 1 });
        await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('alpha-team')), false, 'mouse fold collapses team with selected worker');
        await ev(redrawJs);
        await ev(framesJs(3));
        assert.equal(await ev(isOpenJs('alpha-team')), false, 'mouse fold sticks across a subsequent live redraw');
    } finally { await client.close(); }
    console.log('PASS Teams view: desktop-team-fold handles pointerdown across live redraws without double-toggling mouse, keyboard, or touch');
})().catch(e => { console.error(e); process.exit(1); });
