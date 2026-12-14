// Task #25989 (keyboard walk task #25964): opening an agent by keyboard put the focus on the page body, the message box was 34 to 39 Tabs away and what was typed before
// that was lost. Now, at 1280:
//  1. Option/Alt+Down opens the next agent and its message box takes the keyboard; the next Option/Alt+Down (from the empty box) moves on again, and Up comes back.
//  2. Jump to (an agent picked with Enter) leaves the keyboard in the message box.
//  3. Letters typed with nothing focused on an agent's page go into its message box, the first one too; a letter is not taken from a focused control.
//  4. A mouse open is unchanged: a click on the sidebar's row puts the cursor in the box as before, and an open from a link (no options) leaves the focus where it was.
// Drives Chrome over CDP through agent_view_harness.js; run_cdp_suites.mjs finds CDP suites by that name.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { waitStable } = require('./helpers/wait');

const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const check = (p) => p.catch(e => problems.push(e.message.slice(0, 240)));
    const key = async (k, code, vk, modifiers = 0, text) => {
        await Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text, unmodifiedText: text } : {}) });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const ALT = 1;
    const focused = () => ev(`(() => { const a = document.activeElement; return a ? (a.id || a.tagName) : ''; })()`);
    const current = () => ev(`(window.T.state.currentSession || {}).name || ''`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE });
        await Page.loadEventFired();
        await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat');
            for (const n of ['ko-a', 'ko-b', 'ko-c']) window.__m.add(n, n.slice(-1).toUpperCase(), 3, { sleeping: false });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        // the page's first live-list load can draw over the rows drawn above: draw them again until all three show
        await waitFor(`(() => { const n = ['ko-a', 'ko-b', 'ko-c'].filter(x => document.querySelector('.sidebar .session-group-item[data-name="' + x + '"]')).length; if (n < 3) window.T.render.renderLiveSessions(window.T.state.liveSessions); return n === 3; })()`, 'the three sidebar rows', 8000);
        await ev(`window.selectLiveSession('ko-a', 'claude', 'ko-a-id', 'local'); true`);
        await waitFor(`(window.T.state.currentSession || {}).name === 'ko-a' && !!document.getElementById('command-input') && !document.getElementById('command-input').disabled`, 'ko-a open', 8000);
        const order = await ev(`[...document.querySelectorAll('.sidebar .session-group-item[data-session-id]')].filter(r => r.getClientRects().length && r.dataset.name).map(r => r.dataset.name)`);
        const after = n => order[(order.indexOf(n) + 1) % order.length], before = n => order[(order.indexOf(n) - 1 + order.length) % order.length];

        console.log('1. Option/Alt+Down from the page opens the next agent with its message box focused; again from the empty box moves on; Up comes back');
        await ev(`document.activeElement && document.activeElement.blur(); true`);
        const first = after('ko-a');
        await key('ArrowDown', 'ArrowDown', 40, ALT);
        await check(waitFor(`(window.T.state.currentSession || {}).name === ${JSON.stringify(first)}`, `Alt+Down opens ${first}`, 5000));
        await check(waitFor(`document.activeElement && document.activeElement.id === 'command-input'`, 'Alt+Down: the message box has the keyboard', 3000));
        const second = after(first);
        await key('ArrowDown', 'ArrowDown', 40, ALT);
        await check(waitFor(`(window.T.state.currentSession || {}).name === ${JSON.stringify(second)}`, `Alt+Down from the empty message box opens ${second}`, 5000));
        await check(waitFor(`document.activeElement && document.activeElement.id === 'command-input'`, 'the second Alt+Down: the box still has the keyboard', 3000));
        await key('ArrowUp', 'ArrowUp', 38, ALT);
        await check(waitFor(`(window.T.state.currentSession || {}).name === ${JSON.stringify(before(second))}`, 'Alt+Up from the empty box comes back', 5000));
        console.log(`   on ${await current()}, focus ${await focused()}`);

        console.log('2. Jump to: an agent picked with Enter leaves the keyboard in its message box');
        await ev(`document.activeElement && document.activeElement.blur(); true`);
        await ev(`import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => { m.openJumpTo('jump'); return true; })`);
        await waitFor(`document.activeElement && document.activeElement.id === 'jump-input'`, 'the Jump to box', 4000);
        await Input.insertText({ text: 'ko-c' });
        await waitFor(`(() => { const li = [...document.querySelectorAll('#jump-list [role=option]')]; return li.length > 0 && li.every(x => x.textContent.includes('ko-c')); })()`, 'the matches narrowed to ko-c (the search waits for a pause in typing)', 4000);
        await key('Enter', 'Enter', 13);
        await check(waitFor(`(window.T.state.currentSession || {}).name === 'ko-c'`, 'Jump to opens ko-c', 5000));
        await check(waitFor(`document.activeElement && document.activeElement.id === 'command-input'`, 'Jump to: the message box has the keyboard', 3000));
        // the closed dialog's focus return runs a frame later: the box must still have the keyboard once the focus holds still
        assert.equal(await waitStable(ev, `(() => { const a = document.activeElement; return a ? (a.id || a.tagName) : ''; })()`, 'the focus after Jump to', 300), 'command-input', 'Jump to: still in the message box after the dialog closed');

        console.log('3. Letters typed with nothing focused go into the message box, the first one too; not from a focused control');
        await ev(`document.getElementById('command-input').value = ''; document.activeElement && document.activeElement.blur(); true`);
        await key('h', 'KeyH', 72, 0, 'h');
        await key('i', 'KeyI', 73, 0, 'i');
        await check(waitFor(`document.getElementById('command-input').value === 'hi'`, 'typed "hi" lands in the message box', 3000));
        assert.equal(await focused(), 'command-input', 'the box has the keyboard after typing');
        await ev(`document.getElementById('command-input').value = ''; const b = document.querySelector('.sidebar .session-group-item[data-session-id] [tabindex], .sidebar .session-group-item[data-session-id]'); b.tabIndex = b.tabIndex < 0 ? 0 : b.tabIndex; b.focus(); true`);
        const was = await focused();
        await key('x', 'KeyX', 88, 0, 'x');
        const onRow = await waitStable(ev, `(() => { const a = document.activeElement; return [document.getElementById('command-input').value, a ? (a.id || a.tagName) : '']; })()`, 'the box and the focus after x on a row', 300);
        assert.equal(onRow[0], '', 'a letter on a focused sidebar row is not typed into the box');
        assert.equal(onRow[1], was, 'the focused row keeps the keyboard');

        console.log('4. Mouse and link opens are unchanged');
        const btn = await ev(`(() => { const b = document.createElement('button'); b.id = 'ko-probe'; b.textContent = 'probe'; document.body.append(b); b.focus(); return document.activeElement.id; })()`);
        assert.equal(btn, 'ko-probe');
        await ev(`window.selectLiveSession('ko-b', 'claude', 'ko-b-id', 'local'); true`);
        await waitFor(`(window.T.state.currentSession || {}).name === 'ko-b'`, 'ko-b open by a link', 5000);
        assert.equal(await waitStable(ev, `(() => { const a = document.activeElement; return a ? (a.id || a.tagName) : ''; })()`, 'the focus after a link open', 300), 'ko-probe', 'an open from a link leaves the focus where it was');
        await ev(`document.getElementById('ko-probe').remove(); true`);
        const box = await ev(`(() => { const r = [...document.querySelectorAll('.sidebar .session-group-item[data-session-id]')].find(x => x.dataset.name === 'ko-a').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await Input.dispatchMouseEvent({ type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
        await Input.dispatchMouseEvent({ type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
        await check(waitFor(`(window.T.state.currentSession || {}).name === 'ko-a'`, 'a click opens ko-a', 5000));
        await check(waitFor(`document.activeElement && document.activeElement.id === 'command-input'`, 'a click puts the cursor in the box, as before', 3000));

        if (problems.length) throw new Error(problems.join('\n'));
        console.log('PASS agent_keyboard_open_browser');
    } catch (e) {
        console.error('FAIL', [e.message, ...problems].join('\n'));
        process.exitCode = 1;
    } finally {
        await client.close();
    }
})();
