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
                const old = window.fetch;
                const calls = window.__calls = [];
                const fields = ${role==='older'?'{}':"{person_kind:'coral-hub',person_name:'Typed Name',person_n:2}"};
                const response = data => Promise.resolve(Response.json(data));
                window.fetch = (url, init = {}) => {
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
                    if (path === '/api/people') return ${owner} ? response({people:[
                        {key:'p1',kind:'coral-hub',name:sessionStorage.getItem('qa-name') || 'Directory',display_name:'Account Label',from:'pro'}
                    ]}) : Promise.resolve(Response.json({}, {status:403}));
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
                const Real = window.WebSocket;
                window.WebSocket = class extends EventTarget { constructor(){super();window.__ws=this;} close(){} send(){} };
                try { window.connectTerminalWs('test','claude','test-chat',server); } finally { window.WebSocket=Real; }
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
            if (role !== 'older') {
                await waitFor(`document.querySelectorAll('#inline-test .terminal-person-label .by').length === 2 && document.querySelectorAll('#inline-test .chat-person-label .by').length === 2`, role+' inline bylines',15000);
                const expected = owner ? (role==='reload'?'Normalized':'Directory') : 'Typed Name';
                for (const sel of ['.terminal-person-label','.chat-person-label']) {
                    const rows = await ev(`[...document.querySelectorAll('#inline-test ${sel} .by')].map(b=>[b.dataset.person,b.querySelector('b').textContent,b.querySelector('.via').textContent,b.textContent,b.parentElement.querySelector('.message-time,time')?.textContent]).sort()`);
                    assert.deepEqual(rows[0].slice(0,3),['p1',expected,owner?'pro':'Coral Hub']);
                    assert.match(rows[0][3],/Unverified name/);
                    if (owner) assert.match(rows[0][3],/Account Label/);
                    assert.equal(rows[1][2],'Coral Hub');
                    assert.equal(rows[1][1],sel.includes('terminal')?'Typed Name':'Operator 2');
                    assert.ok(rows.every(r=>r[4] && !r[3].includes('@') && !r[3].includes('<b>')));
                }
            } else assert.equal(await ev(`document.querySelector('#inline-test .role-label').textContent`),'You');
            assert.equal(await ev('!!document.getElementById("people-own-name")'),eligible);
            if (eligible) {
                await ev(`(() => { const box=document.getElementById('people-own-name'); box.value='Zoë'; box.dispatchEvent(new Event('change',{bubbles:true})); })();true`);
                await waitFor(`document.getElementById('people-own-name')?.value === 'Normalized' && window.__calls.includes('PUT')`, 'normalized name',10000);
                assert.deepEqual(await ev('window.__prepared.slice(1)'),['person-self-name','PUT','/api/people/me/name','{"name":"Zoë"}']);
                assert.deepEqual(await ev('window.__signature'),['PUT','test','{"name":"Zoë"}']);
                assert.deepEqual(await ev('window.__calls.slice(-2)'),['PUT','GET']);
                if (owner) await waitFor(`document.querySelector('#inline-test .chat-person-label b').textContent === 'Normalized'`, 'directory repaint',10000);
                assert.equal(await ev(`window.__select({id:'old',online:true,effective_mode:'view'}); !!document.getElementById('people-own-name')`),false);
            } else assert.deepEqual(await ev('window.__calls'),[]);
            console.log('PASS inline history, human_input and editor',role);
        }
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
