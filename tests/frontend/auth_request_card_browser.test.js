const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, decision, status, code] of [
            ...[320, 390, 1280].flatMap(width => [[width, 'approve', 200], [width, 'deny', 200]]),
            [1280, 'approve', 409, 'scope_changed'],
            [390, 'deny', 409, 'already_decided'], [320, 'approve', 409, 'expired'], [390, 'deny', 403],
        ]) {
            await Emulation.setDeviceMetricsOverride({ width, height: width === 320 ? 640 : 844, deviceScaleFactor: 1, mobile: width < 500 });
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
            await coralReady(ev);
            await ev(`(async () => {
                const path = window.__coralStatic || '/static/';
                const original = window.fetch, req = {board:'qa30230', message_id:51, id:7, worker:'Builder', action:'upload',
                    destination:'https://xn--bcher-kva.example:8090/path', scope_digest:'a'.repeat(64), state:'pending',
                    expires_at:new Date(Date.now()+600000).toISOString(), pending_ttl_s:600, valid_ttl_s:120,
                    non_default_ttl:true, summary:'<img src=x>', items:[{name:'x'.repeat(150),size:42,sha256:'b'.repeat(64)}]};
                window.sent = [];
                window.remoteReads = [];
                window.req = req;
                window.fetch = (url, opts = {}) => {
                    const u = new URL(String(url),location.href);
                    if (u.pathname.startsWith('/api/remote/') && u.pathname.endsWith('/auth-requests')) {
                        remoteReads.push(u.pathname.split('/')[3]);
                        return Response.json({requests:[req]});
                    }
                    if (u.pathname === '/api/operator-asks') return Response.json(window.resolved ? [] : [{board:req.board,id:51,
                        asker:'Builder',kind:'ask',text:"Authorization request 7 from Builder is waiting for the Operator's decision on its card. This text is not the decision.",at:new Date().toISOString()}]);
                    if (u.pathname === '/api/board/qa30230/auth-requests') return window.viewer ? (window.refused=true, Response.json({}, {status:403})) : Response.json({requests:[req]});
                    if (u.pathname === '/api/board/qa30230/auth-requests/7/decide' && opts.method==='POST') {
                        if (${status}===403) window.viewer=true;
                        window.resolved = ${status}===200;
                        sent.push(JSON.parse(opts.body));
                        return Response.json(${status}===200 ? {...req,state:'${decision === 'approve' ? 'approved' : 'denied'}'} : {code:'${code}'},{status:${status}});
                    }
                    return original(url,opts);
                };
                window.switchNavTab('hub-inbox');
                await (await import(path+'inbox_tab.js')).selectInboxTab('needs');
                const {state} = await import(path+'state.js'), {syncStatusBar} = await import(path+'chat_status_bar.js');
                const fixture = document.createElement('div'), history = document.createElement('div');
                fixture.className='capture-wrapper chat-mode';
                history.className='chat-messages live-history-panel';
                fixture.style.cssText='position:fixed;top:0;left:0;width:min(100%,325px);height:65vh;z-index:10000';
                fixture.append(history); document.body.append(fixture);
                window.testState = state;
                window.chat = (name) => {
                    state.currentSession = {name,session_id:name,board_project:req.board,board_subscriber_id:name,board_is_orchestrator:name==='Lead'};
                    syncStatusBar(history,state.currentSession);
                };
                chat('Lead');
                return true;
            })()`);
            const cards = 'document.querySelectorAll(".auth-card")';
            await waitFor(`document.querySelector('.auth-chat .auth-card')`, 'chat card', 12000);
            await waitFor('document.querySelector("#group-table-view .auth-card, .nl-row[data-inbox-ask]")', 'Needs You');
            assert(!await ev('!!document.querySelector("#group-table-view .auth-card")'), 'no inline authorization card');
            const row = 'document.querySelector(".nl-row[data-inbox-ask]")';
            const fit = await ev(`(() => {
                const r = ${row}, box = r.getBoundingClientRect();
                return [box.width, box.height, box.left, box.right, r.scrollWidth-r.clientWidth,
                    r.querySelector('.ir-name').textContent, !!r.querySelector('input[type=checkbox]'),
                    /xn--bcher|Approve|Deny|This text is not/.test(r.textContent)];
            })()`);
            assert(fit[0]>0 && fit[1]>0 && fit[1]<120 && fit[2]>=0 && fit[3]<=width+1 && fit[4]<=1 &&
                fit[5]==='Authorization request #7' && fit[6] && !fit[7], JSON.stringify(fit));
            await ev(`${row}.querySelector('.ir-name').click(); true`);
            await waitFor('document.querySelector("dialog .auth-card")', 'row opens dialog');
            await ev('document.querySelector("dialog.inbox-ask-dialog .inbox-ask-foot button").click(); true');
            await waitFor(`${row} && !document.querySelector("dialog.inbox-ask-dialog") && !sent.length`, 'Close keeps pending row');
            const checkDock = async role => {
                const dir = process.env.CORAL_SCREENSHOT_DIR;
                if (dir) {
                    const fs = require('node:fs');
                    fs.mkdirSync(dir, { recursive: true });
                    fs.writeFileSync(dir + '/approval-' + role + '-' + width + '.png', (await Page.captureScreenshot()).data, 'base64');
                }
                const result = await ev(`(() => {
                    const dock=document.querySelector('.auth-chat'), edge=dock.getBoundingClientRect();
                    const details=dock.querySelector('details'), body=dock.querySelector('.auth-scope');
                    const checks=[];
                    for (const open of [false,true]) {
                        details.open=open;
                        for (const end of [false,true]) {
                            if (body) body.scrollTop=end ? body.scrollHeight : 0;
                            for (const button of dock.querySelectorAll('button')) {
                                const r=button.getBoundingClientRect();
                                const clear=[r.top+3,r.bottom-3].every(y=>button.contains(document.elementFromPoint(r.left+r.width/2,y)));
                                checks.push(clear && r.height>=44 && r.top>=edge.top && r.bottom<=edge.bottom &&
                                    (!body || body.getBoundingClientRect().bottom<=r.top));
                            }
                        }
                    }
                    details.open=false;
                    if (body) body.scrollTop=0;
                    return {checks,height:edge.height,limit:innerHeight*.34,divider:getComputedStyle(dock).borderBottomWidth};
                })()`);
                assert(result.checks.length===8 && result.checks.every(Boolean) && result.height<=result.limit && parseFloat(result.divider)>0,
                    width+' '+role+' '+JSON.stringify(result));
            };
            await checkDock('Orchestrator');
            await ev('chat("Other"); true');
            await waitFor('!document.querySelector(".auth-chat .auth-card")', 'unrelated worker hidden');
            await ev('document.querySelectorAll(".nl-group-toggle[aria-expanded=false]").forEach(b=>b.click());chat("Builder"); true');
            await waitFor('document.querySelector(".auth-chat .auth-card")', 'worker card');
            await checkDock('worker');
            if (width === 1280 && code === 'scope_changed') {
                await ev(`(async () => {
                    const {openAskDialog}=await import((window.__coralStatic || '/static/')+'operator_ask_dialog.js');
                    await openAskDialog({board:req.board,id:51,kind:'ask',asker:req.worker,text:"Authorization request 7 from Builder is waiting for the Operator's decision on its card. This text is not the decision.",at:new Date().toISOString()});
                    return true;
                })()`);
                await waitFor('document.querySelector("dialog .auth-card")', 'deep-linked request');
                assert(!await ev('!!document.querySelector("dialog.inbox-ask-dialog textarea")'));
                await ev('document.querySelector("dialog.inbox-ask-dialog .inbox-ask-foot button").click(); true');
                await waitFor('!document.querySelector("dialog.inbox-ask-dialog")', 'close deep link');
            }
            await ev(`[...${row}.querySelectorAll('button')].find(b=>b.textContent.trim()==='Review').click(); true`);
            await waitFor('document.querySelector("dialog .auth-card")', 'Review opens dialog');
            assert(!await ev('!!document.querySelector("dialog.inbox-ask-dialog textarea")'));
            assert(await ev('document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth+1'));
            const layout = await ev(`[...${cards}].map(c=>{
                c.querySelector('details').open=true;
                return [c.clientWidth,c.scrollWidth,c.parentElement.className,c.closest("[hidden]")?.className,c.innerText.slice(0,100), !c.querySelector('img') &&
                    ['Builder','upload','xn--bcher-kva.example:8090','b'.repeat(64),'600','120','<img src=x>'].every(s=>c.textContent.includes(s))];
            })`);
            assert(layout.every(([w, sw,,,, ok]) => w && sw<=w+1 && ok), JSON.stringify(layout));
            const parent = status === 409 && decision === 'approve' ? '.auth-chat' : 'dialog';
            if (parent === '.auth-chat') {
                await ev('document.querySelector("dialog .inbox-ask-foot button").click(); chat("Lead"); true');
            } else {
                assert(await ev(`(() => {
                    const b = [...document.querySelectorAll('dialog .auth-card button')].find(b=>b.textContent.toLowerCase()==='${decision}');
                    b.scrollIntoView({block:'center'});
                    const r = b.getBoundingClientRect();
                    return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                })()`), 'decision reachable after expanding details at '+width);
            }
            await waitFor(`document.querySelector('${parent} .auth-card button')`, 'decision ready');
            await ev(`[...document.querySelectorAll('${parent} .auth-card button')].find(b=>b.textContent.toLowerCase()==='${decision}').click(); true`);
            await waitFor('sent.length && !document.querySelector(".auth-card button")', 'both copies retired');
            assert.deepEqual(await ev('sent'), [{decision, scope_digest:'a'.repeat(64)}]);
            if (status === 200) await waitFor(`!${row}`, 'decided row removed');
            if (status === 200) assert.match(await ev('document.querySelector(".auth-chat").textContent'), decision === 'approve' ? /Approved/ : /Denied/);
            if (code) assert.match(await ev('document.querySelector(".auth-chat").textContent'), new RegExp(code.split('_').pop(),'i'));
            if (status === 403) {
                await ev('chat("Other"); chat("Lead"); true');
                await waitFor('window.refused && !document.querySelector(".auth-card")', 'viewer hidden');
                assert(!await ev('document.body.textContent.includes("xn--bcher")'));
            }
        }
        // A capability alone must not reveal the scope. Also revoke access on a live inventory change.
        await ev(`(async () => {
            const {mountAsk} = await import((window.__coralStatic || '/static/')+'auth_request_card.js');
            testState.servers = [{id:'owner',owner:true},{id:'admin',shared:true,effective_mode:'launch'},
                {id:'viewer',shared:true,effective_mode:'view'},{id:'added'},{id:'guest',shared:true,effective_mode:'interact'}]
                .map(row=>({...row,capabilities:['operator_auth_request/1']}));
            const copied = document.createElement('div');
            copied.id='copied-notice';
            document.body.append(copied);
            mountAsk(copied,{board:req.board,id:52,server:'owner',kind:'ask',text:"Authorization request 7 from Builder is waiting for the Operator's decision on its card. This text is not the decision."});
            for(const {id} of testState.servers){
                const node = document.createElement('div');
                node.id='remote-'+id;
                document.body.append(node);
                mountAsk(node,{board:req.board,id:51,server:id,kind:'ask',text:"Authorization request 7 from Builder is waiting for the Operator's decision on its card. This text is not the decision."});
            }
            return true;
        })()`);
        await waitFor('document.querySelector("#remote-owner button") && document.querySelector("#remote-admin button")','authorized remotes');
        assert.equal(await ev('document.getElementById("copied-notice").childElementCount'), 0, 'copied notice with a different message ID has no scope or controls');
        assert.deepEqual(await ev('remoteReads.sort()'), ['admin','owner']);
        await ev('testState.servers=[]; document.dispatchEvent(new Event("coral:servers-updated")); true');
        assert(!await ev('document.querySelector(".auth-card") || document.body.textContent.includes("xn--bcher")'));
        console.log('PASS scoped authorization cards across chat and Needs You');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
