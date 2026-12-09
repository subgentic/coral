'use strict';
const assert = require('node:assert/strict');
const { framesJs } = require('./wait');
const { sqliteExec } = require('./sqlite');

// Real dashboard modules, real xterm, and the isolated server's actor read. The
// host is a component fixture; full agent-view shots are separate evidence.
module.exports = async ({ ev, waitFor, boardFile, mayaKey, mayaLink, mayaUser }) => {
    const session = 'agent-people-25365';
    const q = s => String(s).replace(/'/g, "''");
    const add = (local, link, user) => sqliteExec(boardFile, `INSERT INTO record_actors(board_id,kind,ref,detail,at,via_link,via_hub_user,local) VALUES ('','terminal_input','${session}','','2026-12-09T07:00:00Z','${q(link)}','${q(user)}',${local});`);
    try {
        add(1, '', '');
        await ev(`(async () => {
            const root = window.__coralStatic || '/static/';
            const { state } = await import(root + 'state.js');
            window.__peopleOldSession = state.currentSession;
            state.currentSession = { session_id: '${session}', server: 'local' };
            const host = document.createElement('section'); host.id = 'agent-people-fixture'; document.body.append(host);
            host.innerHTML = '<div class="chat-content"></div><div class="test-composer"><span class="agent-send-as" hidden></span></div><div class="test-terminal"></div>';
            const { renderMessage } = await import(root + 'chat_messages.js');
            renderMessage({type:'user',content:'Same words',timestamp:'2026-12-09T07:00:00Z',person:'local'},host.firstElementChild);
            renderMessage({type:'user',content:'Same words',timestamp:'2026-12-09T07:00:01Z',person:${JSON.stringify(mayaKey)}},host.firstElementChild);
            const ui = await import(root + 'chat_people.js');
            await ui.paintComposer(host.querySelector('.test-composer'),'local','${session}');
            const Terminal = await (await import(root + 'vendor_loader.js')).loadXterm();
            const term = new Terminal({cols:60,rows:8,allowProposedApi:true,scrollback:20});
            term.open(host.querySelector('.test-terminal')); window.__peopleTerm = term;
            await new Promise(resolve => term.write('agent output\\r\\n',resolve));
            window.__peopleHooks = {render:0,scroll:0,resize:0};
            for (const [method,key] of [['onRender','render'],['onScroll','scroll'],['onResize','resize']]) {
                const subscribe = term[method];
                Object.defineProperty(term,method,{configurable:true,value:callback=>{
                    window.__peopleHooks[key]++;
                    if(key==='render')window.__peopleRender=callback;
                    const subscription=subscribe(callback);
                    return {dispose(){window.__peopleHooks[key]--;subscription.dispose();}};
                }});
            }
            const marker = term.registerMarker(0); window.__peopleMarker = marker;
            await (await import(root + 'terminal_people.js')).decorateInput(term,marker,{id:1,person:'local',kind:'typed',at:'2026-12-09T07:00:00Z'},'local','${session}');
            return true;
        })()`);
        await waitFor(`document.querySelectorAll('#agent-people-fixture .role-label').length === 2`, 'two chat turns');
        assert.equal(await ev(`document.querySelectorAll('#agent-people-fixture .chat-person-label').length`), 0, 'one writer keeps existing chat');
        assert.equal(await ev(`document.querySelector('#agent-people-fixture .agent-send-as').hidden`), true, 'one writer has no composer attribution');
        await waitFor(`!!document.querySelector('#agent-people-fixture .xterm-decoration[hidden]')`, 'one writer keeps its terminal decoration hidden');
        add(0, mayaLink, mayaUser);
        await ev(`import((window.__coralStatic || '/static/')+'agent_writers.js').then(m=>m.loadWriters('${session}','local',true))`);
        await waitFor(`document.querySelectorAll('#agent-people-fixture .chat-person-label .by').length === 2`, 'both writers receive bylines');
        // This fixture's composer is not the production toolbar selector: repaint explicitly.
        await ev(`import((window.__coralStatic || '/static/')+'chat_people.js').then(m=>m.paintComposer(document.querySelector('#agent-people-fixture .test-composer'),'local','${session}'))`);
        assert.equal(await ev(`document.querySelector('#agent-people-fixture .agent-send-as').hidden`), false);
        assert.deepEqual(await ev(`[...document.querySelectorAll('#agent-people-fixture .role-label b')].map(e=>e.textContent)`), ['Alex Kim', 'Maya Chen']);
        await waitFor(`!!document.querySelector('#agent-people-fixture .terminal-person-rule:not([hidden])')`, 'terminal mark appears for multiple writers');
        assert.equal(await ev(`window.__peopleTerm.buffer.active.getLine(0).translateToString(true)`), 'agent output', 'names never enter terminal bytes');
        await ev(`(async()=>{const term=window.__peopleTerm;await new Promise(resolve=>term.write('X'.repeat(60),resolve));await ${framesJs(2)};})()`);
        assert.equal(await ev(`document.querySelector('#agent-people-fixture .terminal-person-label').hidden`), true, 'a full input row never receives an overlapping label');
        await ev(`(async()=>{const term=window.__peopleTerm;await new Promise(resolve=>term.write('\\r\\x1b[2Kshort',resolve));await ${framesJs(2)};})()`);
        assert.equal(await ev(`document.querySelector('#agent-people-fixture .terminal-person-label').hidden`), false, 'the label returns when the row has free space');
        await ev(`(async()=>{
            const term=window.__peopleTerm, root=window.__coralStatic||'/static/';
            const {decorateInput}=await import(root+'terminal_people.js');
            const extra=Array.from({length:30},()=>term.registerMarker(0));
            await Promise.all(extra.map((m,i)=>decorateInput(term,m,{id:100+i,person:'local',kind:'typed',at:'2026-12-09T07:00:00Z'},'local','${session}')));
            await ${framesJs(2)};
            window.__peopleExtra=extra;
        })()`);
        assert.deepEqual(await ev(`window.__peopleHooks`), {render:1,scroll:1,resize:1}, '31 markers share one terminal subscription per event');
        assert.equal(await ev(`(async()=>{
            const element=document.querySelector('#agent-people-fixture .terminal-person-rule'), parent=element.parentElement;
            let detachedReads=0;
            for(const node of [element,element.firstElementChild]) {
                const bounds=node.getBoundingClientRect.bind(node);
                node.getBoundingClientRect=()=>{if(!node.isConnected)detachedReads++;return bounds();};
            }
            element.remove();window.__peopleRender();await ${framesJs(2)};
            parent.append(element);document.dispatchEvent(new Event('coral:people'));await ${framesJs(2)};
            return detachedReads;
        })()`), 0, 'detached decorations are not measured and can rejoin');
        await ev(`window.__peopleExtra.forEach(m=>m.dispose());delete window.__peopleExtra;window.__peopleMarker.dispose(); true`);
        assert.deepEqual(await ev(`window.__peopleHooks`), {render:0,scroll:0,resize:0}, 'last marker disposes the shared hooks');

        await waitFor(`!document.querySelector('#agent-people-fixture .terminal-person-rule')`, 'disposed marker removes its label');
    } finally {
        sqliteExec(boardFile, `DELETE FROM record_actors WHERE kind='terminal_input' AND ref='${session}';`);
        await ev(`(async()=>{window.__peopleTerm?.dispose(); document.getElementById('agent-people-fixture')?.remove(); const {state}=await import((window.__coralStatic||'/static/')+'state.js'); if ('__peopleOldSession' in window) state.currentSession=window.__peopleOldSession; delete window.__peopleOldSession; delete window.__peopleTerm; delete window.__peopleMarker;delete window.__peopleHooks;delete window.__peopleRender;delete window.__peopleExtra;})()`);
    }
};
