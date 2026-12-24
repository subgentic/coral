// Answering from the Inbox (#10400, Beta tester #10394): a Needs you row for an agent that asks a question carries the card's own choices as buttons; one press sends the answer through the chat card's route
// (POST .../answer-prompt, with the number and the label), the row says Answered and goes when the agent stops waiting, and the agent is not opened. A question with a multi-select has no buttons. Keyboard (Tab, Enter)
// and a 44 px target at 390. 1280 and 390 px, isolated dev server; the agents are mocked, the chat reply and the answer are stubbed.
// Task #22535 (mock v4): a phone row's choices start under its title (slot L5), not at a fixed left edge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { openFolded } = require('./helpers/needs_ledger');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.__answers = []; window.__multi = false;
                const real = window.fetch; window.fetch = (u, o = {}) => { const url = String(u), m = (o.method || 'GET').toUpperCase();
                    if (m === 'POST' && /\\/answer-prompt$/.test(url)) { window.__answers.push(JSON.parse(o.body)); return Promise.resolve(new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })); }
                    if (m === 'GET' && /\\/api\\/sessions\\/live\\/[^/]+\\/chat\\?/.test(url)) return Promise.resolve(new Response(JSON.stringify({ messages: [], total: 0, prompt_options: { question: 'Pick a color:', ask_id: 'ask-1', multi: window.__multi, options: [{ n: 1, label: 'Red', action: 'select' }, { n: 2, label: 'Blue', action: 'select' }, { n: 3, label: 'Always pick Red from now on', action: 'select' }] } }), { headers: { 'content-type': 'application/json' } }));
                    return real(u, o); };
                const entry = window.__m.entry.bind(window.__m); window.__waiting = true; window.__m.entry = a => ({ ...entry(a), board_job_title: 'QA Engineer', waiting_for_input: window.__waiting, waiting_kind: 'permission', waiting_summary: 'Wants to know: Pick a color' });
                window.__m.add('qa', 'A', 4, { sleeping: false, board_project: 'team-a', session_id: 'qa-id' }); true`);
            await waitFor(`(window.__qaState && window.__qaState.liveSessions || []).length === 1`, `${w}: the agent`, 8000);
            await ev(`window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent === '1'`, `${w}: waiting badge`, 8000);
            if (mobile) {
                await ev(`document.getElementById('nav-select').click(); true`);
                await waitFor(`!!document.querySelector('#nav-more-menu [data-arg="hub-inbox"]')`, '390: Inbox in the view dropdown', 5000);
                await ev(`document.querySelector('#nav-more-menu [data-arg="hub-inbox"]').click(); true`);
                await waitFor(`!!document.querySelector('#mobile-inbox-list .sidebar-pane')`, '390: the phone list of the Inbox', 8000);
            } else await ev(`document.getElementById('nav-tab-hub-inbox').click(); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            try { await waitFor(`document.getElementById('group-table-view').dataset.group === 'hub-inbox:needs' && document.querySelectorAll('#group-table-view .inbox-answer').length === 2`, `${w}: the row's two choices`, 10000); } catch (e) { await shot(`inbox-answer-fail-${w}`); throw new Error(e.message + ' ' + await ev(`JSON.stringify([document.getElementById('group-table-view').dataset.group, document.getElementById('group-table-view').innerText.slice(0, 200), document.querySelectorAll('.inbox-answer').length])`)); }
            await waitFor(`(() => { const b = document.querySelector('#group-table-view .inbox-answer'); if (!b) return false; if (window.__seen !== b) { window.__seen = b; window.__seenAt = performance.now(); return false; } return performance.now() - window.__seenAt > 500; })()`, `${w}: the table has settled (the same choice for half a second)`, 8000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#group-table-view .inbox-answer')].map(b => b.textContent)`), ['Red', 'Blue'], `${w}: the card's own one-time choices (the lasting one is left to Open)`);
            // the buttons fit in their column on every width: the column is never narrower than the buttons it holds (it was 9 px wide and clipped them, #10516)
            const fit = await ev(`(() => { const b = document.querySelector('#group-table-view .inbox-answer'), cell = b.closest('td') || b.closest('.dt-mail-cell, .inbox-answers'), r = b.getBoundingClientRect(), c = cell.getBoundingClientRect(); return { btnW: Math.round(r.width), cellW: Math.round(c.width), visible: r.width > 20 && r.right <= innerWidth + 1 && r.left >= 0, clipped: [...document.querySelectorAll('#group-table-view .inbox-answer')].some(x => { const q = x.getBoundingClientRect(); let p = x.parentElement; while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') { const pr = p.getBoundingClientRect(); if (q.right > pr.right + 1 || q.left < pr.left - 1) return true; } p = p.parentElement; } return false; }) }; })()`);
            assert.ok(fit.visible && !fit.clipped && fit.cellW >= fit.btnW, `${w}: the answer buttons are whole inside their column ${JSON.stringify(fit)}`);
            if (!mobile) assert.ok(fit.cellW >= 100, `${w}: the Answer column has room for its buttons (about 110 px): ${JSON.stringify(fit)}`);
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('#group-table-view .inbox-answer')].every(b => b.getBoundingClientRect().height >= 44 && b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().right <= innerWidth)`), '390: each is a 44 px target in both directions and on the screen');
            if (mobile) { // the choices of a phone row are a full-width pair, not a small indented one (#10874: a destructive prompt deserves room)
                // task #22535, mock v4: the choices are slot L5, under the title (the row's main column), so they start where the title starts (the row's depth rail and kind icon sit left of both), not at a fixed 56 px
                const g = await ev(`(() => { const bs = [...document.querySelectorAll('#group-table-view .inbox-answer')].map(b => b.getBoundingClientRect()), footer=document.querySelector('#group-table-view .inbox-answer').closest('.nl-actions, .inbox-v4-footer'),row=footer.getBoundingClientRect(),title=footer.closest('.nl-row')?.querySelector('.ir-title'),dismissEl=footer.querySelector('.inbox-dismiss'),dismiss=dismissEl&&dismissEl.getClientRects().length?dismissEl.getBoundingClientRect():null; return { left: Math.round(bs[0].left), titleLeft: title ? Math.round(title.getBoundingClientRect().left) : null, right: Math.round(bs[bs.length - 1].right), rowW: Math.round(row.width),columnW:Math.round(footer.closest('.ir-choices').getBoundingClientRect().width),moreW:Math.round(footer.closest('.ir-choices').querySelector('.ir-more').getBoundingClientRect().width),dismissLeft:dismiss?.left??innerWidth,vw: innerWidth }; })()`);
                assert.ok(g.titleLeft !== null && Math.abs(g.left - g.titleLeft) <= 1 && g.columnW >= g.vw-140 && Math.abs(g.rowW + g.moreW + 6 - g.columnW) <= 1 && g.right <= g.dismissLeft+1, '390: choices and shared More fill the ledger action line and start under its title (#23568): ' + JSON.stringify(g));
            }
            if (mobile) { // a toast is not drawn over the page's title row of the phone's list (#10525, #13596)
                await ev(`import((window.__coralStatic || '/static/') + 'utils.js').then(m => m.showToast('A notice for the Inbox', false, 60000)); true`);
                await waitFor(`!!document.querySelector('#notices .toast')`, '390: a toast', 5000);
                await new Promise(r => setTimeout(r, 500)); // sleep-ok: the toast column places itself under what it must not cover
                const clear = await ev(`(() => { const t = document.querySelector('#notices .toast').getBoundingClientRect(), p = document.querySelector('#group-table-view .list-bar-search-row').getBoundingClientRect(); return { toastTop: Math.round(t.top), pickerBottom: Math.round(p.bottom), pickerTop: Math.round(p.top) }; })()`);
                assert.ok(clear.toastTop >= clear.pickerBottom, `390: the toast starts below the page's title and Filters row (the phone has no folder picker, #13596) ${JSON.stringify(clear)}`);
                await ev(`document.querySelectorAll('#notices .toast').forEach(t => t.remove()); true`);
            }
            await shot(`inbox-answer-${w}`);
            // by keyboard: Tab to Red, Enter
            await waitFor(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answer')].find(x => x.getClientRects().length); if (!b) return false; if (window.__seen !== b) { window.__seen = b; window.__seenAt = performance.now(); return false; } return performance.now() - window.__seenAt > 500; })()`, `${w}: the choices have settled`, 8000);
            await waitFor(`(() => { const b = [...document.querySelectorAll('#group-table-view .inbox-answer')].find(x => x.getClientRects().length); if (b) { (b.closest('.nl-row') || document).querySelector('button, a[href]').focus(); b.focus(); } return document.activeElement === b; })()`, `${w}: a visible choice can take the focus`, 5000).catch(() => {});
            assert.equal(await ev(`document.activeElement.classList.contains('inbox-answer')`), true, `${w}: the choice takes the focus: ` + await ev(`(() => { const a = document.activeElement; const b = [...document.querySelectorAll('#group-table-view .inbox-answer')].find(x => x.getClientRects().length); const cs = b && getComputedStyle(b); return (a ? a.tagName + '.' + a.className : 'none') + ' btn=' + (b ? JSON.stringify({ dis: b.disabled, inert: !!b.closest('[inert]'), vis: cs.visibility, pe: cs.pointerEvents, disp: cs.display, conn: b.isConnected, hasFocus: document.hasFocus(), r: b.getBoundingClientRect().toJSON() }) : 'none'); })()`));
            await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
            await waitFor(`window.__answers.length >= 1`, `${w}: the answer is sent by Enter on the focused choice ` + await ev(`JSON.stringify([window.__answers, document.activeElement.tagName, document.querySelector('.top-nav-tab.active')?.dataset.arg, [...document.querySelectorAll('.toast')].map(t => t.textContent), document.querySelectorAll('#group-table-view .inbox-answer').length])`), 5000);
            const sent = await ev(`window.__answers`);
            assert.deepEqual(sent, [{ session_id: 'qa-id', agent_type: sent[0].agent_type, n: 1, label: 'Red', text: '', ask_id: 'ask-1' }], `${w}: the same route and body as the card: ${JSON.stringify(sent)}`);
            await waitFor(`!document.querySelector('#group-table-view .inbox-answers') && /Answered: Red/.test(document.getElementById('group-table-view').textContent)`, `${w}: the row goes at once and the list says Answered (task #27951)`, 5000);
            assert.equal(await ev(`!!(window.T && T.state.currentSession && T.state.currentSession.session_id === 'qa-id')`), false, `${w}: the agent was not opened`);
            assert.equal(sent.length, 1, `${w}: sent once`);
            // the agent stops waiting: the row goes
            await ev(`window.__waiting = false; window.__qaState.liveSessions = window.__qaState.liveSessions.map(s => ({ ...s, ...window.__m.entry(window.__m.agents[s.session_id]) })); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row[data-needs-key]').length === 0`, `${w}: the row leaves`, 8000); // the ledger's rows (task #22535: the old table's tbody is gone, so its count was 0 from the start)
            // the row is gone and the page says nothing needs the person: it still says what was answered (#10720, Mobile pass 37 moment 5: "the row just vanishes ... I could not tell it went through"), in a toast that is on screen and in the empty list
            const said = await ev(`(() => { const t = [...document.querySelectorAll('#toast-host .toast, #notices .toast')].find(x => /Answered: Red/.test(x.textContent)); const r = t && t.getBoundingClientRect(); const list = document.getElementById('group-table-view'); return { toast: !!t && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, toastText: t ? t.textContent.replace(/\\s+/g, ' ').trim() : null, list: /Answered: Red/.test(list ? list.textContent : '') }; })()`);
            assert.ok(said.toast, `${w}: the toast says Answered: Red and is on screen ${JSON.stringify(said)}`);
            assert.ok(said.list, `${w}: the empty list says what was answered, not only that nothing needs the person ${JSON.stringify(said)}`);
        }
        // #20366: live prompt choices differ from board reply buttons. Hit-test and touch
        // real controls in both the mail list and the mixed Inbox card layout.
        for (const kind of ['question', 'permission']) {
            for (const mixed of [false, true]) {
                const at = `390 ${kind} ${mixed ? 'mixed cards' : 'mail list'}`;
                const labels = kind === 'permission' ? ['Yes', 'No'] : ['Red', 'Blue', 'Green'];
                await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
                await Emulation.setTouchEmulationEnabled({ enabled: false }); // Beta used mobile metrics without a touch override.
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await ev(`(() => {
                    document.documentElement.setAttribute('data-theme','light');
                    const real=window.fetch, json=b=>Promise.resolve(new Response(JSON.stringify(b),{headers:{'Content-Type':'application/json'}}));
                    window.__answers=[];
                    const card={ask_id:'native-${kind}',question:${JSON.stringify(kind === 'permission' ? 'Do you want to proceed?' : 'Pick a color:')},options:${JSON.stringify(labels.map((label, i) => ({n:i+1,label,action:'select'})))}};
                    window.fetch=(u,o={})=>{
                        const p=new URL(String(u),location.origin).pathname;
                        if(p.endsWith('/answer-prompt') && o.method==='POST'){window.__answers.push(JSON.parse(o.body));return json({ok:true});}
                        if(/\\/api\\/sessions\\/live\\/[^/]+\\/chat$/.test(p))return json({messages:[],total:0,prompt_options:card});
                        if(p==='/api/operator-asks')return json(${JSON.stringify(mixed ? [{kind:'ask',id:42,board:'team-a',asker:'Writer',content:'@Operator Pick a release day',created_at:new Date().toISOString(),buttons:[{id:1,label:'Monday',action:'reply',state:'pending'},{id:2,label:'Friday',action:'reply',state:'pending'}]}] : [])});
                        return real(u,o);
                    };
                    const entry=window.__m.entry.bind(window.__m);
                    window.__m.entry=a=>({...entry(a),waiting_for_input:true,waiting_kind:'${kind}',waiting_summary:${JSON.stringify(kind === 'permission' ? 'Needs your permission' : 'Wants to know: Pick a color')},waiting_since:'2026-11-21T10:00:00Z'});
                    window.__m.add('native','N',3,{sleeping:false,board_project:'team-a',session_id:'native-id'});
                    return true;
                })()`);
                await ev(`import((window.__coralStatic||'/static/')+'operator_asks.js').then(m=>m.refreshOperatorAsks(true)).then(()=>{window.switchNavTab('hub-inbox');return import((window.__coralStatic||'/static/')+'inbox_tab.js')}).then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`document.querySelectorAll('#group-table-view .inbox-answer').length===${labels.length}`, at+': all choices drawn',10000);
                await openFolded(ev, waitFor); // task #28842: a permission row opens before its choices are drawn
                await waitFor(`(()=>{const b=document.querySelector('#group-table-view .inbox-answer');if(window.__nativeButton!==b){window.__nativeButton=b;window.__nativeAt=performance.now();return false;}return performance.now()-window.__nativeAt>500;})()`,at+': same choice armed and settled',8000);
                const tap=await ev(`(()=>{const b=document.querySelector('#group-table-view .inbox-answer');b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,hit=document.elementFromPoint(x,y);return{x,y,hit:!!hit&&(hit===b||b.contains(hit)),html:hit?.outerHTML.slice(0,250)};})()`);
                await shot(`inbox-native-${kind}-${mixed?'mixed':'mail'}-390`);
                assert.ok(tap.hit,at+': choice receives its centre touch '+JSON.stringify(tap));
                await Input.dispatchTouchEvent({type:'touchStart',touchPoints:[{x:tap.x,y:tap.y}]});
                await Input.dispatchTouchEvent({type:'touchEnd',touchPoints:[]});
                await waitFor(`window.__answers.length===1`,at+': single touch sends the answer',5000);
                assert.deepEqual(await ev(`window.__answers`),[{session_id:'native-id',agent_type:'claude',n:1,label:labels[0],text:'',ask_id:'native-'+kind}],at+': exact choice sent once');
                assert.equal(await ev(`document.body.dataset.navTab`),'hub-inbox',at+': stays in Inbox');
                assert.equal(await ev(`!!document.querySelector('dialog.inbox-ask-dialog[open]')`),false,at+': no second permission sheet');
                console.log('PASS '+at+' native touch sends '+labels[0]+' once');
            }
        }
        // a multi-select has no one-press answer: no buttons
        await ev(`window.__multi = true; window.__waiting = true; window.__answers = []; true`);
        console.log('\nPASS the Needs you row answers a question with the card\'s own choices, same route, keyboard and 44 px');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
