// #29617: real chat, terminal socket handler and Settings. Hub responses and device signer are fixtures.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    try {
        await setupHubWorld({client, Page, Emulation, width:1280, height:900, mobile:false, inbox:'native', needs:true, hubFeed:true,
            bootExtra:'"sharedComputers":true,"people_self_name":true'});
        for (const role of ['owner','reload','collaborator','view','older']) {
            if (role === 'owner') await Page.navigate({url:BASE+'/'});
            else await Page.reload({ignoreCache:true});
            await Page.loadEventFired();
            await coralReady(ev,'startup','liveList');
            const owner = role === 'owner' || role === 'reload';
            const eligible = owner || role === 'collaborator';
            await ev(`(async () => {
                const root = window.__coralStatic || '/static/';
                const { state } = await import(root+'state.js');
                const server = 'cccccccc-1111-4111-8111-111111111111';
                const srv = {id:server, label:'pro', online:true, owner:${owner}, shared:${!owner},
                    effective_mode:'${role==='view'?'view':owner?'launch':'interact'}', ${role==='older'?'':'people_self_name_hub:true,'} };
                window.__select = row => {
                    state.currentBoardServer = row.id;
                    state.currentSession = {session_id:'test-chat',server:row.id};
                    state.servers = [row];
                    document.dispatchEvent(new Event('coral:servers-updated'));
                };
                window.__select(srv);
                const prefix = '/api/remote/'+server;
                const people = await import(root+'people.js');
                window.__directoryReads = [];
                window.__seed = id => people.people(id).byKey.set('p1', {
                    key:'p1', server:id, name:'Stale Override', initials:'SO', via:'private', color:4
                });
                window.__seed(server);
                const old = window.fetch;
                const calls = window.__calls = [];
                const fields = ${role==='older'?'{}':"{person_kind:'coral-hub',person_name:'Typed Name',person_n:2}"};
                const response = data => Promise.resolve(Response.json(data));
                window.fetch = (url, init = {}) => {
                    if (new URL(url,location.href).pathname.endsWith('/api/people')) {
                        window.__directoryReads.push(String(url));
                        return Promise.resolve(Response.json({}, {status:403}));
                    }
                    if (!String(url).startsWith(prefix)) return old(url,init);
                    const path = String(url).slice(prefix.length).split('?')[0];
                    if (path === '/api/people/me') {
                        calls.push('GET');
                        return response({kind:'coral-hub',name:sessionStorage.getItem('qa-name') || 'Original'});
                    }
                    if (path === '/api/people/me/name') {
                        calls.push('PUT');
                        window.__signature = [init.method,init.headers['Coral-Device-Sig'],new TextDecoder().decode(init.body)];
                        sessionStorage.setItem('qa-name','Normalized');
                        return response({});
                    }
                    if (path === '/api/record-actors') return response({people:[]});
                    if (path.endsWith('/chat')) return response({messages:[{type:'user',person:'p1',content:'hello',timestamp:'2026-12-26T20:05:00Z',
                        ...fields,person_from:'alice@example.com'}, {type:'user',person:'p2',content:'again',timestamp:'2026-12-26T20:06:00Z',
                        ...fields,person_from:'Operator',person_name:${role==='older'?'undefined':"'<b>unsafe</b>'"}}]});
                    return response({});
                };
                window.HubDeviceSign = {prepare:async (id,label,action,method,path,body) => {
                    window.__prepared = [id,action,method,path,new TextDecoder().decode(body)];
                    return {mode:'signed',headers:{'Coral-Device-Key':'k','Coral-Device-Sig':'test','Coral-Device-Ts':'t','Coral-Device-Nonce':'n'}};
                }};
                const host = document.createElement('section');
                host.id = 'inline-test';
                host.style.cssText='position:fixed;inset:0;z-index:50;background:var(--bg-primary)';
                document.body.append(host);
                const chat = document.createElement('div'), term = document.createElement('div');
                chat.className = 'chat-content chat-messages chat-prose';
                term.style.cssText = 'width:900px;height:320px';
                host.append(chat,term);
                const { renderTranscript } = await import(root+'chat_messages.js');
                const page = await (await fetch(prefix+'/api/sessions/live/test-chat/chat?offset=30')).json();
                renderTranscript(page.messages,chat);
                await (await import(root+'vendor_loader.js')).loadXterm();
                const x = await import(root+'xterm_renderer.js');
                x.createTerminal(term);
                window.WebSocket = class extends EventTarget { constructor(){super();window.__ws=this;} close(){} send(){} };
                window.connectTerminalWs('test','claude','test-chat',server);
                for (const [id,from] of [['1','Operator'],['2','alice@example.com']]) {
                    await new Promise(resolve=>x.getTerminal().write('\\r\\n',resolve));
                    window.__ws.onmessage({data:JSON.stringify({type:'human_input',kind:'typed',id,person:'p'+id,at:'2026-12-26T20:05:00Z',...fields,person_from:from})});
                }
                const pane = document.getElementById('settings-pane-general') || document.createElement('div');
                pane.id='settings-pane-general';
                host.append(pane);
                const ui = await import(root+'people_settings.js');
                await ui.drawPeopleSettings();
                return true;
            })()`);
            {
                await waitFor(`document.querySelectorAll('#inline-test .terminal-person-label .by').length === 2 && document.querySelectorAll('#inline-test .chat-person-label .by').length === 2`, role+' inline bylines',15000);
                assert.deepEqual(await ev('window.__directoryReads'), [], role+' directory requests');
                const older = role === 'older';
                const expected = older ? 'Operator' : 'Typed Name';
                for (const sel of ['.terminal-person-label','.chat-person-label']) {
                    const rows = await ev(`[...document.querySelectorAll('#inline-test ${sel} .by')].map(b=>[b.dataset.person,b.querySelector('b').textContent,b.querySelector('.via')?.textContent || '',b.textContent,b.parentElement.querySelector('.message-time,time')?.textContent]).sort()`);
                    assert.deepEqual(rows[0].slice(0,3),['p1',expected,older?'':'Coral Hub']);
                    if (!older) assert.match(rows[0][3],/Unverified name/);
                    assert.doesNotMatch(rows[0][3], /Stale Override/);
                    assert.equal(rows[1][2],older?'':'Coral Hub');
                    assert.equal(rows[1][1],older?'Operator':sel.includes('terminal')?'Typed Name':'Operator 2');
                    assert.ok(rows.every(r=>r[4] && !r[3].includes('@') && !r[3].includes('<b>')));
                }
            }
            assert.equal(await ev('!!document.getElementById("people-own-name")'),eligible);
            if (eligible) {
                await ev(`(() => { const box=document.getElementById('people-own-name'); box.value='Zoë'; box.dispatchEvent(new Event('change',{bubbles:true})); })();true`);
                await waitFor(`document.getElementById('people-own-name')?.value === 'Normalized' && window.__calls.includes('PUT')`, 'normalized name',10000);
                assert.deepEqual(await ev('window.__prepared.slice(1)'),['person-self-name','PUT','/api/people/me/name','{"name":"Zoë"}']);
                assert.deepEqual(await ev('window.__signature'),['PUT','test','{"name":"Zoë"}']);
                assert.deepEqual(await ev('window.__calls.slice(-2)'),['PUT','GET']);
                assert.equal(await ev(`document.querySelector('#inline-test .chat-person-label b').textContent`),'Typed Name');
                assert.equal(await ev(`window.__select({id:'old',online:true,effective_mode:'view'}); !!document.getElementById('people-own-name')`),false);
            } else assert.deepEqual(await ev('window.__calls'),[]);
            // Change active computers without reloading. Repainting old frames and rendering
            // another page for the same opaque key must never consult a directory.
            await ev(`(async () => {
                const root = window.__coralStatic || '/static/';
                const { renderTranscript } = await import(root+'chat_messages.js');
                const x = await import(root+'xterm_renderer.js');
                const chat = document.querySelector('#inline-test .chat-content');
                for (const [i,mode] of ['launch','interact','view','legacy'].entries()) {
                    const id = 'dddddddd-1111-4111-8111-11111111111'+i;
                    window.__select({id,online:true,effective_mode:mode,owner:i===0,shared:i!==0});
                    window.__seed(id);
                    const row = {person:'p1', ...(i===3?{}:{person_name:'Switched',person_kind:'self-hosted'})};
                    renderTranscript([{...row,type:'user',content:'page'}],chat);
                    window.connectTerminalWs('next','claude','session-'+i,id);
                    await new Promise(resolve=>x.getTerminal().write('\\r\\n',resolve));
                    window.__ws.onmessage({data:JSON.stringify({...row,type:'human_input',kind:'typed',id:'switch-'+i})});
                    await new Promise(resolve=>x.getTerminal().write('',resolve));
                    document.dispatchEvent(new CustomEvent('coral:people'));
                }
                return true;
            })()`);
            await waitFor(`document.querySelectorAll('#inline-test .chat-person-label b').length === 6 && document.querySelector('#inline-test .terminal-person-label b')?.textContent === 'Operator'`, 'switched chat and terminal',10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#inline-test .chat-person-label b')].slice(2).map(b=>b.textContent)`), ['Switched','Switched','Switched','Operator']);
            assert.deepEqual(await ev('window.__directoryReads'), [], role+' across switches');
            console.log('PASS inline history, human_input and editor',role);
        }
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
