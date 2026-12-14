// Task #26358 (the keyboard map of task #26355, part 1): the five areas by keys only (Input.dispatchKeyEvent), at 1280. (1) The Agents walk: F6 starts on the top tabs, Right moves along them without
// opening a page (manual activation), Down goes into the agent list on the open agent, Down / J move the ring and open nothing, Enter opens and the message box takes the keyboard, F6 goes to the right
// sidebar's tabs, Down into its page, Shift+F6 back, Esc in the empty box goes back to the agent's row, Left goes back up to the tabs. (2) The Mac-friendly pair Ctrl+. and Ctrl+Shift+. walk the same areas.
// (3) The Inbox walk: folders, then the list, Down / K between rows, Left back. (4) Typing in a box and in a terminal never fires a key; the first-use hint shows once and Esc closes it without going back.
// (5) The letters can be turned off. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const { coralReady } = require('./helpers/wait');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const problems = [];
    const check = (ok, msg) => { if (!ok) problems.push(msg); };
    const VK = { Tab: 9, Shift: 16, Control: 17, F6: 117, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Home: 36, End: 35, '.': 190, ',': 188, j: 74, k: 75 };
    const key = async (k, modifiers = 0) => {
        const text = k.length === 1 && !(modifiers & 2) ? k : undefined;
        await Input.dispatchKeyEvent({ type: text ? 'keyDown' : 'rawKeyDown', key: k, code: k.length === 1 ? (k === '.' ? 'Period' : k === ',' ? 'Comma' : 'Key' + k.toUpperCase()) : k, windowsVirtualKeyCode: VK[k], modifiers, ...(text ? { text, unmodifiedText: text } : {}) });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: VK[k], modifiers });
    };
    const SHIFT = 8, CTRL = 2;
    const where = () => ev(`(() => { const a = document.activeElement; if (!a) return ''; const n = a.dataset.name || (a.textContent || '').trim().slice(0, 24) || a.id || a.tagName; return (a.closest('.top-nav-tabs') ? 'top:' : a.closest('#agentic-state') ? 'right:' : a.closest('aside.sidebar') ? 'side:' : a.closest('#group-table-view') ? 'list:' : a.id === 'command-input' ? 'item:' : 'other:') + n; })()`);
    const waitWhere = (re, why) => waitFor(`(() => { const a = document.activeElement; if (!a) return false; const n = a.dataset.name || (a.textContent || '').trim().slice(0, 24) || a.id || a.tagName; const w = (a.closest('.top-nav-tabs') ? 'top:' : a.closest('#agentic-state') ? 'right:' : a.closest('aside.sidebar') ? 'side:' : a.closest('#group-table-view') ? 'list:' : a.id === 'command-input' ? 'item:' : 'other:') + n; return ${re}.test(w); })()`, why, 5000);
    const markName = () => ev(`(() => { const m = document.getElementById('kbd-area-mark'); return m && !m.hidden ? m.textContent : ''; })()`);
    const current = () => ev(`(window.T.state.currentSession || {}).name || ''`);
    const page = () => ev(`document.querySelector('.top-nav-tabs .top-nav-tab[aria-current="page"]')?.id || ''`);
    try {
        await Page.enable(); await showTasksTab(Page);
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); localStorage.removeItem('coral-kbd-hint'); localStorage.removeItem('coral-letter-keys');
            for (const n of ['ko-a', 'ko-b', 'ko-c']) window.__m.add(n, n.slice(-1).toUpperCase(), 3, { sleeping: false });
            window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
        await waitFor(`document.querySelectorAll('.sidebar .session-group-item[data-name]').length >= 3`, 'the three agents', 8000);
        await ev(`window.selectLiveSession('ko-a', 'claude', 'ko-a-id', 'local'); true`);
        await waitFor(`(window.T.state.currentSession || {}).name === 'ko-a' && !!document.getElementById('command-input') && !document.getElementById('command-input').disabled`, 'ko-a open', 8000);
        await ev(`document.activeElement && document.activeElement.blur(); true`);

        console.log('1. The Agents walk');
        // First presses (task #26371): Shift, Control and Tab do not load the module; the first F6 is taken before the module arrives
        const loaded = () => ev(`performance.getEntriesByType('resource').some(r => /kbd_areas\\.js/.test(r.name))`);
        check(!(await loaded()), 'before any key, kbd_areas.js is not loaded');
        await key('Tab'); await key('Shift'); await key('Control');
        check(!(await loaded()), 'Tab, Shift and Control do not load kbd_areas.js');
        await ev(`document.activeElement && document.activeElement.blur(); window.__f6 = []; window.addEventListener('keydown', e => { if (e.key === 'F6') window.__f6.push(e.defaultPrevented); }); true`);
        await key('F6');
        check(JSON.stringify(await ev(`window.__f6`)) === '[true]', 'the first F6 is already prevented when the page sees it (the browser default never runs)');
        await waitWhere(/^top:Agents/, 'F6 starts on the top tabs, on the open page (Agents)');
        check(await markName() === 'Top tabs', `the area line names the top tabs: ${await markName()}`);
        check(await ev(`!!document.getElementById('kbd-hint')`), 'the first use shows the hint');
        await key('ArrowRight');
        await waitWhere(/^top:Automations/, 'Right moves along the tabs');
        check(await page() === 'nav-tab-agents', `the page did not change on Right (manual activation): ${await page()}`);
        await key('ArrowLeft');
        await waitWhere(/^top:Agents/, 'Left comes back');
        await key('ArrowDown');
        await waitWhere(/^side:ko-a/, 'Down goes into the agent list, on the open agent');
        check(await markName() === 'Agent list', `the area name follows: ${await markName()}`);
        await key('ArrowDown');
        await waitWhere(/^side:ko-b/, 'Down moves the ring');
        check(await current() === 'ko-a', 'moving the ring opens nothing');
        check(await ev(`document.activeElement.hasAttribute('data-kbd-row') && getComputedStyle(document.activeElement).outlineStyle === 'solid'`), 'the focused row has the ring');
        await key('j');
        await waitWhere(/^side:ko-c/, 'J moves down');
        await key('k');
        await waitWhere(/^side:ko-b/, 'K moves up');
        await key('Home');
        await waitWhere(/^side:/, 'Home');
        await key('End');
        await waitWhere(/^side:ko-c/, 'End goes to the last agent');
        await key('Enter');
        await waitFor(`(window.T.state.currentSession || {}).name !== 'ko-a'`, 'Enter opens the agent', 5000);
        await waitWhere(/^item:/, 'the message box takes the keyboard');
        await key('F6');
        await waitWhere(/^right:/, 'F6 goes to the right sidebar tabs');
        check(await ev(`document.activeElement.classList.contains('active')`), `it lands on the open tab: ${await ev('document.activeElement.id')}`);
        await key('ArrowRight');
        await waitWhere(/^right:/, 'Right moves along its tabs');
        check(await markName() === 'Right sidebar', `the area name: ${await markName()}`);
        await key('F6', SHIFT);
        await waitWhere(/^item:/, 'Shift+F6 goes back one area');
        await key('Escape'); // the first-use hint is still up: this Esc closes it and does nothing else
        await waitFor(`!document.getElementById('kbd-hint')`, 'Esc closes the hint', 3000);
        await waitWhere(/^item:/, 'and the keyboard stays in the message box');
        await key('Escape');
        await waitWhere(/^side:/, 'Esc in the empty message box goes back to the agent list');
        await key('ArrowLeft');
        await waitWhere(/^(top|side):/, 'Left goes back');

        console.log('2. Ctrl+. and Ctrl+Shift+. walk the same areas, and work from a text box');
        await ev(`document.getElementById('command-input').focus(); true`);
        await key('.', CTRL);
        await waitWhere(/^right:/, 'Ctrl+. goes to the next area from the message box');
        await key('.', CTRL | SHIFT);
        await waitWhere(/^item:/, 'Ctrl+Shift+. goes back');

        console.log('3. Typing never fires a key');
        await ev(`document.getElementById('command-input').focus(); true`);
        await client.Input.insertText({ text: 'jk' });
        check(await ev(`document.getElementById('command-input').value`) === 'jk', 'j and k are typed into the message box');
        await key('ArrowLeft'); await key('Home');
        await waitWhere(/^item:/, 'arrows in the message box stay in it');
        await ev(`document.getElementById('command-input').value = ''; const s = document.getElementById('agent-search-input'); s.focus(); true`);
        await client.Input.insertText({ text: 'k' });
        await key('ArrowDown');
        check(await ev(`document.activeElement.id`) === 'agent-search-input', 'a search box keeps its keys');
        await ev(`document.getElementById('agent-search-input').value = ''; document.getElementById('agent-search-input').dispatchEvent(new Event('input', { bubbles: true })); document.body.insertAdjacentHTML('beforeend', '<div class="xterm" id="fake-term"><textarea id="fake-term-in"></textarea></div>'); document.getElementById('fake-term-in').focus(); true`);
        for (const k of ['F6', 'j', 'ArrowDown', 'Escape']) await key(k);
        check(await ev(`document.activeElement.id`) === 'fake-term-in', 'a terminal keeps every key (F6, J, Down, Esc)');
        await key('.', CTRL);
        check(await ev(`document.activeElement.id`) === 'fake-term-in', 'a terminal keeps Ctrl+. too');
        await ev(`document.getElementById('fake-term').remove(); true`);
        // Ctrl+] hands the terminal back: the frame has the focus and the ring, and the area keys work from it
        await ev(`(() => { const f = document.createElement('div'); f.id = 'fake-frame'; f.innerHTML = '<div class="xterm"><textarea id="fake-frame-in"></textarea></div>'; document.body.append(f); const ta = document.getElementById('fake-frame-in'); ta.addEventListener('keydown', e => { if (e.ctrlKey && e.code === 'BracketRight') ta.blur(); }); ta.focus(); return true; })()`);
        await Input.dispatchKeyEvent({ type: 'rawKeyDown', key: ']', code: 'BracketRight', windowsVirtualKeyCode: 221, modifiers: CTRL });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: ']', code: 'BracketRight', windowsVirtualKeyCode: 221, modifiers: CTRL });
        await waitFor(`document.getElementById('fake-frame').hasAttribute('data-kbd-row')`, 'Ctrl+] rings the frame', 5000);
        check(await ev(`getComputedStyle(document.getElementById('fake-frame')).outlineStyle`) === 'solid', 'Ctrl+] gives the terminal frame a visible ring');
        await key('F6');
        await waitFor(`!document.getElementById('fake-frame').hasAttribute('data-kbd-row') && !!document.activeElement && document.activeElement.id !== 'fake-frame-in'`, 'F6 works after Ctrl+] and the ring goes', 4000);
        await ev(`document.getElementById('fake-frame').remove(); true`);

        console.log('4. The hint closes with Esc and does not also go back; it shows once');
        await ev(`localStorage.removeItem('coral-kbd-hint'); document.getElementById('kbd-hint')?.remove(); true`);
        await ev(`document.querySelector('.sidebar .session-group-item[data-name]').focus(); true`);
        await key('ArrowDown');
        await waitFor(`!!document.getElementById('kbd-hint')`, 'the hint shows', 3000).catch(() => check(false, 'the hint shows on an arrow'));
        const before = await where();
        await key('Escape');
        check(!(await ev(`!!document.getElementById('kbd-hint')`)), 'Esc closes the hint');
        check(await where() === before, `and does not also go back: ${before} -> ${await where()}`);
        await key('ArrowDown'); await key('ArrowUp');
        check(!(await ev(`!!document.getElementById('kbd-hint')`)), 'the hint does not come back');

        console.log('5. The letters can be turned off; arrows still work');
        await ev(`import((window.__coralStatic || '/static/') + 'kbd_areas.js').then(m => { m.setLetters(false); return true; })`);
        const row = await where();
        await key('j');
        check(await where() === row, 'J does nothing with the letters off');
        await key('ArrowDown');
        check(await where() !== row, 'Down still moves');
        await ev(`localStorage.removeItem('coral-letter-keys'); true`);

        console.log('6. The Inbox walk: folders, then the list');
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(INBOX_WORLD);
        await ev(`localStorage.setItem('coral-kbd-hint', 'done'); localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('tasks')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view .dt-table tbody tr[data-key]').length === 3`, 'the three tasks', 10000);
        await ev(`document.activeElement && document.activeElement.blur(); true`);
        await key('F6'); await key('F6');
        await waitWhere(/^side:/, 'F6 twice: the folders');
        check(await markName() === 'Folders', `the name: ${await markName()}`);
        await key('ArrowRight');
        await waitWhere(/^list:/, 'Right on a folder opens it and goes into the list');
        check(/List/.test(await markName()), `the list is named: ${await markName()}`);
        const first = await where();
        await key('ArrowDown');
        check(await where() !== first, 'Down moves to the next row');
        await key('k');
        await waitWhere(new RegExp('^' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'K comes back');
        await key('ArrowLeft');
        await waitWhere(/^side:/, 'Left goes back to the folders');
    } catch (e) { problems.push(e.message.slice(0, 300)); }
    if (problems.length) { console.log('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('PASS');
    process.exit(0);
})();
