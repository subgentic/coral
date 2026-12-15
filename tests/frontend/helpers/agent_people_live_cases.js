'use strict';
const assert = require('node:assert/strict');
const { framesJs } = require('./wait');
const { sqliteExec } = require('./sqlite');
const { readyMock } = require('./ready_mock_agent');

// Production agent view with a real isolated ready-mock/socket; only its chat
// transcript is a deterministic fixture. Actor reads and people reads are real.
module.exports = async ({ ev, waitFor, api, boardFile, mayaKey, mayaLink, mayaUser, Emulation, Input, shot, theme }) => {
    const fixture = await readyMock(async (m, p, b) => { const r = await api(m, p, b); return { status: r.status, data: r.body }; });
    const launched = await fixture.launch('Lead Developer');
    const agent = { sid: launched.session_id, name: launched.session_name };
    const q = s => String(s).replace(/'/g, "''");
    const add = (local, link, user) => sqliteExec(boardFile, `INSERT INTO record_actors(board_id,kind,ref,detail,at,via_link,via_hub_user,local) VALUES ('','terminal_input','${q(agent.sid)}','','2026-12-09T08:00:00Z','${q(link)}','${q(user)}',${local});`);
    try {
        assert.ok(agent.sid);
        await waitFor(`fetch('/api/sessions/live').then(r=>r.json()).then(rows=>(rows.sessions||rows).some(a=>a.session_id===${JSON.stringify(agent.sid)} && a.starting!==true))`, 'mock agent has started', { timeout: 15000 });
        add(1, '', '');
        await ev(`(() => {
            window.__agentPeopleFetch = window.fetch;
            window.__agentPeopleWS = window.WebSocket;
            const OriginalWS = window.WebSocket;
            function CapturedWS(url, protocols) {
                const socket = protocols === undefined ? new OriginalWS(url) : new OriginalWS(url, protocols);
                if (String(url).includes('/ws/terminal/')) {
                    window.__agentPeopleSocket = socket;
                    function onHello(event) {
                        if (typeof event.data !== 'string' || JSON.parse(event.data).type !== 'terminal_hello') return;
                        socket.__receivedHello = true;
                        socket.removeEventListener('message', onHello);
                    }
                    socket.addEventListener('message', onHello);
                }
                return socket;
            }
            CapturedWS.prototype = OriginalWS.prototype;
            for (const key of ['CONNECTING','OPEN','CLOSING','CLOSED']) CapturedWS[key] = OriginalWS[key];
            window.WebSocket = CapturedWS;
            const real = window.fetch;
            const messages = [
                {type:'user',content:'The export fails with 800 lines. Can you check the retry?',timestamp:'2026-12-09T08:00:00Z',person:'local'},
                {type:'assistant',text:'Yes. The retry drops the cursor after the first page. I am checking the export path.',timestamp:'2026-12-09T08:00:01Z'},
                {type:'user',content:'Please also keep the CSV column order unchanged.',timestamp:'2026-12-09T08:00:02Z',person:${JSON.stringify(mayaKey)}}
            ];
            window.fetch = function(input, init) {
                const url = new URL(typeof input==='string'?input:input.url,location.href);
                if (url.pathname.startsWith('/api/sessions/live/') && url.pathname.endsWith('/chat') && [${JSON.stringify(agent.name)}, ${JSON.stringify(agent.sid)}].some(n => url.pathname === '/api/sessions/live/' + encodeURIComponent(n) + '/chat' || url.searchParams.get('session_id') === n)) { // this agent's chat under any name it is listed by, or its session id: on a slow machine a reload got the real, empty transcript
                    const after = Number(url.searchParams.get('after')) || 0;
                    return Promise.resolve(new Response(JSON.stringify({messages:after?[]:messages,total:messages.length,start:0,has_more:false}),{headers:{'Content-Type':'application/json'}}));
                }
                return real.call(this,input,init);
            };
            window.selectLiveSession(${JSON.stringify(agent.name)},'claude',${JSON.stringify(agent.sid)},''); return true;
        })()`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble.human').length === 2`, 'production agent chat fixture');
        const root = `(window.__coralStatic || '/static/')`;
        assert.equal(await ev(`document.querySelectorAll('#live-history-messages .chat-person-label').length`), 0);
        for (const [width, mobile, color] of [[1280,false,'dark'],[1280,false,'light'],[390,true,'dark'],[390,true,'light']]) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile}); await theme(color);
            await shot(`agent-one-writer-${width}-${color}`);
        }
        add(0, mayaLink, mayaUser);
        await ev(`import(${root}+'agent_writers.js').then(m=>m.loadWriters(${JSON.stringify(agent.sid)},'local',true))`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-person-label .by').length === 2`, 'production agent view shows both writers');
        for (const [width, mobile, color] of [[1280,false,'dark'],[1280,false,'light'],[390,true,'dark'],[390,true,'light']]) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile}); await theme(color);
            // the chat paints again after a size or theme change: read it once both bylines are back (a slow machine was read mid-paint)
            await waitFor(`(()=>{const l=document.querySelector('#live-history-messages .chat-person-label');return !!l && document.querySelectorAll('#live-history-messages .chat-person-label .by').length === 2;})()`, `${width} ${color}: both bylines painted`).catch(async e=>{throw new Error(e.message+' '+JSON.stringify(await ev(`(()=>{const m=document.getElementById('live-history-messages');return {msgs:m?m.children.length:-1,labels:document.querySelectorAll('#live-history-messages .chat-person-label').length,bys:document.querySelectorAll('#live-history-messages .chat-person-label .by').length,html:m?m.innerHTML.slice(0,600):''};})()`)));});
            // Task #26821 (the Operator: "Remove this from the chat bar"): the chat bar names no one, on a phone too; the bylines stay on the bubbles.
            const bar = await ev(`(()=>{const p=document.getElementById('command-pane');const me=[...document.querySelectorAll('#live-history-messages .chat-person-label .by')].find(b=>b.querySelector('i'))?.querySelector('b')?.textContent||'';return {label:document.querySelectorAll('.agent-send-as, .agent-send-as-mobile').length,me,named:!!me && !!p && p.innerText.includes(me)};})()`);
            assert.ok(bar.label === 0 && !bar.named, `${width} ${color}: the chat bar shows no 'as <person>' label: ${JSON.stringify(bar)}`);
            assert.equal(await ev(`getComputedStyle(document.querySelector('#live-history-messages .chat-person-label')).display !== 'none'`), true, 'chat attribution is visible');
            // Task #26738 (the Operator: "We don't need to show this when its just me typing"): the message typed at this computer says "(you)" and no "this computer"; the one through the Hub still says where it came from.
            const bylines = await ev(`[...document.querySelectorAll('#live-history-messages .chat-person-label .by')].map(b=>({name:b.querySelector('b')?.textContent,you:!!b.querySelector('i'),via:b.querySelector('.via')?.textContent||'',text:b.textContent,label:b.getAttribute('aria-label')||''}))`);
            const mine = bylines.find(b => b.you), theirs = bylines.find(b => !b.you);
            assert.ok(mine && theirs, `${width}: both bylines: ${JSON.stringify(bylines)}`);
            assert.ok(!/this computer/i.test(mine.text + mine.label) && mine.via === '', `${width}: the person's own message typed here names no computer: ${JSON.stringify(mine)}`);
            assert.ok(theirs.via !== '' && theirs.via !== 'this computer', `${width}: a message through the Hub still says where it came from: ${JSON.stringify(theirs)}`);
            assert.equal(await ev(`(()=>{const v=[...document.querySelectorAll('#live-history-messages .chat-person-label .by')].find(b=>!b.querySelector('i'))?.querySelector('.via');const r=v?.getBoundingClientRect();return !!r && r.width>0 && getComputedStyle(v).display!=='none';})()`), true, `${width}: and it is visible`);
            await shot(`agent-two-writers-${width}-${color}`);
        }
        await ev(`import(${root}+'live_chat.js').then(m=>{m.setLiveViewMode('terminal');return true;})`); // window.setLiveViewMode went with the header switch (01f3cfb89d, #26753)
        await waitFor(`document.querySelector('#xterm-container .xterm-screen')?.clientHeight > 0`, 'production terminal view');
        // The screen can paint before this socket is subscribed to input.
        // The server sends terminal_hello after registering the view and replaying output.
        await waitFor(`window.__agentPeopleSocket?.__receivedHello && window.__agentPeopleSocket.readyState === WebSocket.OPEN`, 'terminal subscribed to input');
        const sent = await api('POST', `/api/sessions/live/${encodeURIComponent(agent.name)}/send`, { command: 'Check the export retry', agent_type: 'claude', session_id: agent.sid });
        assert.equal(sent.status, 200, JSON.stringify(sent.body));
        await waitFor(`!!document.querySelector('#xterm-container .terminal-person-rule:not([hidden])')`, 'real HTTP send broadcasts a terminal mark');
        await waitFor(`(()=>{const el=document.querySelector('#xterm-container .terminal-person-label');if(!el)return false;if(el.hidden)return true;return [el,...(el.classList.contains('terminal-person-initials')?[]:[el.querySelector('time')])].every(e=>{const r=e.getBoundingClientRect();return r.width>0 && r.left>=0 && r.right<=innerWidth-2;});})()`, 'terminal label is actually inside the phone viewport').catch(async e=>{throw new Error(e.message+' '+JSON.stringify(await ev(`(()=>{const label=document.querySelector('#xterm-container .terminal-person-label');const rule=label?.parentElement;const rect=el=>el?({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,width:el.clientWidth,maxWidth:el.style.maxWidth}):null;return {label:rect(label),rule:rect(rule),container:rect(document.getElementById('xterm-container'))};})()`)));});
        const assertNoOverlap = async () => {
            assert.equal(await ev(`(async()=>{
                await ${framesJs(2)};
                const {getTerminal}=await import(${root}+'xterm_renderer.js');const term=getTerminal();
                const screen=term.element.querySelector('.xterm-screen');const cell=screen.clientWidth/term.cols;
                return [...document.querySelectorAll('.terminal-person-rule:not([hidden])')].every(rule=>{
                    const label=rule.firstElementChild;if(label.hidden)return true;
                    const bounds=label.getBoundingClientRect(), grid=screen.getBoundingClientRect(), height=screen.clientHeight/term.rows;
                    let end=0;
                    for(let y=Math.max(0,Math.floor((bounds.top-grid.top)/height));y<=Math.min(term.rows-1,Math.ceil((bounds.bottom-grid.top)/height)-1);y++) {
                        const line=term.buffer.active.getLine(term.buffer.active.viewportY+y);
                        for(let c=0;line&&c<term.cols;c++){const v=line.getCell(c);if(v?.getChars().trim())end=Math.max(end,c+Math.max(1,v.getWidth()));}
                    }
                    return label.getBoundingClientRect().left>=screen.getBoundingClientRect().left+end*cell;
                });
            })()`), true, 'terminal attribution never overlaps occupied cells');
        };
        await assertNoOverlap();
        assert.deepEqual(await ev(`[...document.querySelectorAll('#xterm-container .terminal-person-label')].map(l=>l.textContent+' '+(l.querySelector('.by')?.getAttribute('aria-label')||'')).filter(t=>/this computer/i.test(t))`), [], 'what the person typed at this computer names no computer in the terminal either (task #26738)');
        await shot('agent-terminal-two-writers-390-light');
        await ev(`(async()=>{const x=await import(${root}+'xterm_renderer.js');const term=x.getTerminal();const count=term.markers.length;const socket=window.__agentPeopleSocket;socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'human_input',id:'qa-void',person:'local',kind:'typed',at:new Date().toISOString()})}));socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'human_input_void',id:'qa-void'})}));await new Promise(resolve=>term.write('',resolve));if(term.markers.length!==count)throw new Error('voided input created a pending marker');})()`);
        await Emulation.setDeviceMetricsOverride({width:1280,height:844,deviceScaleFactor:1,mobile:false}); await theme('dark');
        await assertNoOverlap();
        await shot('agent-terminal-two-writers-1280-dark');
        const hit = await ev(`(async()=>{
            const {getTerminal}=await import(${root}+'xterm_renderer.js');const term=getTerminal();term.clearSelection();
            const rule=document.querySelector('#xterm-container .terminal-person-rule:not([hidden])');
            const screen=term.element.querySelector('.xterm-screen'), box=rule.getBoundingClientRect();
            const cell=screen.clientWidth/term.cols, row=screen.clientHeight/term.rows;
            window.__terminalClick=0;term.element.addEventListener('mousedown',()=>window.__terminalClick++,{once:true});
            return {x:screen.getBoundingClientRect().left+cell/2,y:box.top+row/2,end:screen.getBoundingClientRect().left+cell*18};
        })()`);
        assert.equal(await ev(`!document.elementFromPoint(${hit.x},${hit.y})?.closest('.terminal-person-rule')`), true, 'the attribution rule is absent from the character-area pointer hit');
        await Input.dispatchMouseEvent({type:'mouseMoved',x:hit.x,y:hit.y});
        await Input.dispatchMouseEvent({type:'mousePressed',x:hit.x,y:hit.y,button:'left',clickCount:1});
        await Input.dispatchMouseEvent({type:'mouseMoved',x:hit.end,y:hit.y,button:'left',buttons:1});
        await Input.dispatchMouseEvent({type:'mouseReleased',x:hit.end,y:hit.y,button:'left',clickCount:1});
        assert.equal(await ev(`window.__terminalClick`), 1, 'a marked-row click reaches the terminal');
        assert.ok(await ev(`import(${root}+'xterm_renderer.js').then(m=>m.getTerminal().getSelection().length>0)`), 'dragging across a marked row selects terminal text');
        await ev(`import(${root}+'xterm_renderer.js').then(m=>m.getTerminal().clearSelection());delete window.__terminalClick;true`);

        for (const [width,mobile,color] of [[1280,false,'light'],[390,true,'dark']]) {
            await Emulation.setDeviceMetricsOverride({width,height:844,deviceScaleFactor:1,mobile}); await theme(color);
            await shot(`agent-terminal-two-writers-${width}-${color}`);
        }
        await ev(`(async()=>{const x=await import(${root}+'xterm_renderer.js'); const term=x.getTerminal(); let text='';for(let i=0;i<term.buffer.active.length;i++)text+=term.buffer.active.getLine(i)?.translateToString(true)||''; return text;})()`).then(text => {
            assert.ok(!text.includes('Maya Chen') && !text.includes('Alex Kim'), 'names remain outside the real terminal text');
        });
    } finally {
        await ev(`if(window.__agentPeopleWS){window.WebSocket=window.__agentPeopleWS;delete window.__agentPeopleWS;delete window.__agentPeopleSocket;} if(window.__agentPeopleFetch){window.fetch=window.__agentPeopleFetch;delete window.__agentPeopleFetch;} true`);
        sqliteExec(boardFile, `DELETE FROM record_actors WHERE kind='terminal_input' AND ref='${q(agent.sid)}';`);
        await fixture.stop();
    }
};
