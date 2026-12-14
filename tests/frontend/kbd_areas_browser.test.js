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
    const shot = require('./helpers/scene_shots')(Page, 'kbd26359');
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
        await key('ArrowDown'); // each agent sits in its own folder: Down walks the folder row, then the agent (task #26588)
        await waitFor(`document.activeElement.matches('li.session-group-header') && /ko-b/.test(document.activeElement.textContent)`, 'Down moves the ring to the next folder');
        await key('ArrowDown');
        await waitWhere(/^side:ko-b/, 'Down moves the ring');
        check(await current() === 'ko-a', 'moving the ring opens nothing');
        check(await ev(`document.activeElement.hasAttribute('data-kbd-row') && getComputedStyle(document.activeElement).outlineStyle === 'solid'`), 'the focused row has the ring');
        await key('j'); await key('j');
        await waitFor(`document.activeElement.matches('.session-group-item') && document.activeElement.dataset.name === 'ko-c'`, 'J moves down (the folder, then the agent)');
        await key('k'); await key('k');
        await waitFor(`document.activeElement.matches('.session-group-item') && document.activeElement.dataset.name === 'ko-b'`, 'K moves up (the folder, then the agent)');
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

        await shot('agents-area');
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
        await ev(`for (const n of ['ko-a', 'ko-b', 'ko-c']) window.__m.add(n, n.slice(-1).toUpperCase(), 3, { sleeping: false }); window.T.render.renderLiveSessions(window.T.state.liveSessions); true`);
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
        await shot('inbox-list');
        const first = await where();
        await key('ArrowDown');
        check(await where() !== first, 'Down moves to the next row');
        await key('k');
        await waitWhere(new RegExp('^' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'K comes back');
        await key('.');await waitFor(`[...document.querySelectorAll('[role=menu]')].some(m=>m.getClientRects().length>0)`, 'actual task row actions');await key('Escape');
        await key('ArrowLeft');
        await waitWhere(/^side:/, 'Left goes back to the folders');

        console.log('7. G-jumps use the live top tabs; no page jump while typing or letters are off');
        for (const [letter, tab] of [['a','agents'],['u','automations'],['s','skills'],['q','queue'],['n','tokens'],['d','docs'],['i','hub-inbox']]) {
            await key('g'); await key(letter);
            await waitFor(`document.getElementById('nav-tab-${tab}').getAttribute('aria-current') === 'page'`, `G ${letter} opens ${tab}`);
        }
        await key('g'); await key('a');
        await waitFor(`document.getElementById('live-sessions-list')?.getClientRects().length > 0`, 'Agents sidebar is ready');
        await waitFor(`document.activeElement.matches('li.session-group-item[data-session-id], li.session-group-header')`, 'G A lands in the agent list');
        if(await ev(`document.activeElement.matches('li.session-group-header')`)) await key('ArrowDown');
        check(await ev(`document.getElementById('live-sessions-list').getAttribute('role')==='tree'`),'agent list has tree semantics');
        await key('z'); await waitFor(`document.getElementById('confirm-modal').getClientRects().length>0`, 'Sleep/Wake uses its existing confirmation'); await key('Escape');
        await key('Enter');await waitWhere(/^item:/, 'open the agent for right-panel search');
        await ev(`(() => { const panel=document.querySelector('#agentic-state .agentic-panel.active'); const box=document.createElement('input');box.type='search';box.id='kbd-panel-search-fixture';box.setAttribute('aria-label','Search this panel'); const button=document.createElement('button');button.textContent='Panel row action';button.id='kbd-panel-button-fixture';panel.prepend(button,box);button.focus();return true;})()`);
        await key('/');check(await ev(`document.activeElement.id==='kbd-panel-search-fixture'`),'slash searches the right panel rather than another area');
        await ev(`document.getElementById('kbd-panel-search-fixture').remove();document.getElementById('kbd-panel-button-fixture').remove();document.querySelector('li.session-group-item[data-session-id]').focus();true`);

        await key('g'); await key('i');
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('tasks')).then(()=>true)`);
        await waitFor(`document.querySelector('#group-table-view .dt-table')`, 'Tasks table returns');
        await ev(`import((window.__coralStatic||'/static/')+'kbd_areas.js').then(m=>{window.__kbdModule=m;return true;})`);
        console.log('8. Shared list row actions for Inbox, Tasks, Goals, Artifacts and Automations');
        // The actual shared renderer owns the callbacks, menu, selection and redraw. No backend mutation.
        await ev(`(async()=>{
            window.__IR = await import((window.__coralStatic||'/static/')+'inbox_row.js');
            window.__keyCalls=[];
            window.__mountKeys = kind => {
                const IR=window.__IR, root=document.getElementById('group-table-view');root.dataset.group=kind==='Inbox'?'hub-inbox:needs':'keys:'+kind;
                const list=IR.rowList({label:kind+' list',select:true,star:true});
                const models=[1,2,3].map(id=>({key:kind+'-'+id,kind:'task',title:kind+' row '+id,
                    open:{run:()=>window.__keyCalls.push('open:'+id)},
                    select:{checked:false,onChange:v=>window.__keyCalls.push('select:'+id+':'+v)},
                    star:{on:false,run:()=>window.__keyCalls.push('star:'+id)},
                    actions:[{label:'Approve',run:()=>window.__keyCalls.push('approve:'+id)},{label:'Request changes',run:()=>window.__keyCalls.push('changes:'+id)},{label:'Reply',run:()=>window.__keyCalls.push('reply:'+id)}],
                    more:[{label:'Dismiss',run:()=>{window.__keyCalls.push('dismiss:'+id);IR.swapRows(list,[...list.querySelectorAll('.ir-row')].filter(r=>r.dataset.rowKey!==kind+'-'+id));}}]
                }));
                list.append(...models.map(m=>IR.rowOf(m).row));root.replaceChildren(list);list.querySelector('.ir-row').focus();return true;
            };return true;
        })()`);
        for (const kind of ['Inbox','Tasks','Goals','Artifacts','Automations']) {
            await ev(`window.__mountKeys(${JSON.stringify(kind)});true`);
            await key('j');
            check(await ev(`document.activeElement.dataset.rowKey === ${JSON.stringify(kind+'-2')}`), kind+': J reaches next row');
            check(await ev(`document.activeElement.closest('.ir-list').getAttribute('role')==='grid' && document.activeElement.getAttribute('role')==='row'`),kind+': a named keyboard composite');
            await key('k'); await key('Enter');
            check(await ev(`window.__keyCalls.includes('open:1')`),kind+': Enter opens');
            await key('x');check(await ev(`document.querySelector('.ir-row input[type=checkbox]').checked`),kind+': X selects');
            await key('.');await waitFor(`!!document.querySelector('[role=menu]:not([hidden])')`,kind+': the row menu opens');await key('Escape');
            if(kind==='Inbox') {
                await ev(`document.querySelector('.ir-row').focus();true`);
                await key('a');check(await ev(`!window.__keyCalls.includes('approve:1') && !!document.querySelector('.kbd-row-confirm')`),'A only asks');await shot('shared-approval-confirm');
                await key('Escape');check(await ev(`!window.__keyCalls.includes('approve:1')`),'Esc cancels approval');
                await key('a');await key('Enter');check(await ev(`window.__keyCalls.includes('approve:1')`),'Enter confirms approval once');
                for(const [letter,result] of [['d','changes'],['r','reply'],['s','star']]) {await key(letter);check(await ev(`window.__keyCalls.includes('${result}:1')`),'Inbox '+letter+' invokes the same row callback');}
                await key('e');check(await ev(`window.__keyCalls.includes('dismiss:1') && document.activeElement.dataset.rowKey==='Inbox-2'`),'Dismiss moves focus to the next surviving row');
            }
            await ev(`window.__keyCalls=[];true`);
        }
        // #26395: action callbacks redraw the shared list; the removed final row must
        // go back one, and a middle row must go forward, including inline approval.
        for (const label of ['Done', 'Dismiss', 'Approve']) for (const at of [1, 2, 3]) {
            await ev(`(() => {
                const IR=window.__IR, root=document.getElementById('group-table-view');root.dataset.group='hub-inbox:needs';
                const list=IR.rowList({label:'Removal focus'});
                const models=[1,2,3].map(id=>({key:'remove-'+id,kind:'task',title:'Removal row '+id,
                    actions:[{label:${JSON.stringify(label)},run:()=>IR.swapRows(list,[...list.querySelectorAll('.ir-row')].filter(r=>r.dataset.rowKey!=='remove-'+id))}]}));
                list.append(...models.map(m=>IR.rowOf(m).row));root.replaceChildren(list);
                list.querySelector('[data-row-key="remove-${at}"]').focus();return true;
            })()`);
            await key(label==='Approve'?'a':'e'); if(label==='Approve') await key('Enter');
            check(await ev(`document.activeElement.dataset.rowKey==='remove-${at===3?2:at+1}'`),label+': removing row '+at+' focuses its next row, or the previous at the end');
            check(await ev(`document.activeElement!==document.body`),label+': focus never lands on body');
        }
        // #26410: question answers are owned DOM, as on the Needs you ledger,
        // rather than hover actions. Keys and the complete menu must click those controls.
        await ev(`(() => {
            const IR=window.__IR, root=document.getElementById('group-table-view');root.dataset.group='hub-inbox:needs';
            const choices=document.createElement('div');choices.className='inbox-yesno-actions';window.__answerCalls=[];
            for(const label of ['Approve','Deny','Write an answer']) {const b=document.createElement('button');b.textContent=label;b.setAttribute('aria-label',label+', reply to the question');b.onclick=()=>window.__answerCalls.push(label);choices.append(b);}
            const list=IR.rowList({label:'Questions'}), row=IR.rowOf({kind:'question',key:'question-owned',title:'Ship this?',choices,
                open:{run(){}},more:[{label:'Dismiss',run(){}}]}).row;
            list.append(row);root.replaceChildren(list);row.focus();return true;
        })()`);
        await key('a');check(await ev(`!!document.querySelector('.kbd-row-confirm')`),'owned question A asks for confirmation');
        await key('Escape');check(await ev(`window.__answerCalls.length===0`),'owned question approval cancel sends nothing');
        await key('a');await key('Enter');check(await ev(`window.__answerCalls.join()==='Approve'`),'owned question A confirms through existing button');
        await key('r');check(await ev(`window.__answerCalls.join()==='Approve,Write an answer'`),'owned question R clicks Write an answer');
        await key('.');await waitFor(`!!document.querySelector('[role=menu]:not([hidden])')`,'question actions menu');
        for(const label of ['Approve','Deny','Write an answer','Dismiss']) check(await ev(`[...document.querySelectorAll('[role=menu]:not([hidden]) [role=menuitem]')].some(b=>b.textContent.trim()===${JSON.stringify(label)})`),'question menu includes '+label);
        await key('Home');await key('ArrowDown');await key('ArrowDown');
        check(await ev(`document.activeElement.textContent.trim()==='Deny'`),'question menu navigation reaches Deny');
        await Input.dispatchKeyEvent({type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
        await Input.dispatchKeyEvent({type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
        await waitFor(`window.__answerCalls.includes('Deny')`,'existing Deny callback completes');
        check(await ev(`window.__answerCalls.join()==='Approve,Write an answer,Deny'`),'question menu Deny clicks the same answer control');
        await ev(`document.querySelector('.ir-row').focus();document.querySelector('.ir-choices button').disabled=true;true`);
        await key('a');check(await ev(`!document.querySelector('.kbd-row-confirm') && window.__answerCalls.length===3`),'disabled question approval does not run or ask');
        console.log('9. Letter switch, fields and the grouped help');
        await ev(`window.__mountKeys('Automations');true`);
        await ev(`window.__kbdModule.setLetters(false);true`);const offPage=await page();await key('g');await key('a');check(await page()===offPage,'G-jumps switch off with row letters');await key('j');check(await ev(`document.activeElement.dataset.rowKey==='Automations-1'`),'J is off');await key('ArrowDown');check(await ev(`document.activeElement.dataset.rowKey==='Automations-2'`),'arrows remain on');
        await ev(`window.__kbdModule.setLetters(true);true`);
        await key('?');await waitFor(`document.getElementById('shortcuts-modal').getClientRects().length>0`, 'help opens');
        await shot('help');
        const help=await ev(`document.getElementById('shortcuts-body').textContent`);
        if (process.env.CORAL_SCREENSHOT_DIR) {
            for (const [group, name] of [['Inbox rows','help-actions'], ['Terminal','help-terminal-review']]) {
                await ev(`[...document.querySelectorAll('#shortcuts-body h4')].find(h=>h.textContent===${JSON.stringify(group)}).scrollIntoView({block:'start'});true`);
                await shot(name);
            }
        }

        for(const words of ['G then','Inbox rows','Approve','Agents','Sleep','Terminal','Review','row’s menu']) check(help.includes(words),'help includes '+words);
        await key('Escape');
    } catch (e) { problems.push(e.message); console.log('focus diagnostics', await where(), await ev(`JSON.stringify({page:document.querySelector('[aria-current=page]')?.id,hint:!!document.getElementById('kbd-hint'),pending:!!document.querySelector('.kbd-row-confirm'),focus:document.activeElement?.outerHTML?.slice(0,600)})`)); }
    if (problems.length) { console.log('FAIL\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('PASS');
    process.exit(0);
})();
