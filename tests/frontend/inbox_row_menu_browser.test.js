// #22946: Dismiss lives in More at every width; desktop refresh guards remain.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { axName } = require('./helpers/ax_tree');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const iso = ms => new Date(Date.now() - ms).toISOString();
const AGENTS = [
    { name: 'ag-one', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent One', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_summary: 'Wants to run: go test ./pkg/...', waiting_since: iso(300000), board_project: 'team-a', sleeping: false },
    { name: 'ag-two', session_id: '00000002-0000-4000-8000-000000000002', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Two', working_directory: '/repo/b', waiting_for_input: true, waiting_kind: 'question', waiting_since: iso(120000), board_project: 'team-b', sleeping: false },
    { name: 'ag-three', session_id: '00000003-0000-4000-8000-000000000003', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Three', working_directory: '/repo/c', waiting_for_input: true, waiting_kind: 'login', waiting_since: iso(60000), board_project: 'team-c', sleeping: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const failures = [];
    const check = (name, ok, detail) => { if (ok) console.log('PASS ' + name); else { failures.push(name); console.log('FAIL ' + name + (detail ? ' - ' + detail : '')); } };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 300)); /* sleep-ok: a screenshot waits out transitions */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const key = async (k, code, vk) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    const T = '#group-table-view';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-group-mode','none');` }); // the Inbox's list is read before a test can set its order: oldest first, set before the page loads (newest first is the default, #11552)
        for (const [w, h, mobile] of [[390, 844, true], [360, 780, true], [1280, 820, false]]) for (const theme of ['dark', 'light']) {
            const at = `${w}px ${theme}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await setTheme(ev, theme);
            await ev(INBOX_WORLD);
            await ev(`(() => { window.__dismissed = []; window.__liveFixture = ${JSON.stringify(AGENTS)}; const real = window.fetch; window.fetch = (u, o = {}) => { const p = String(u); if (new URL(p,location.href).pathname === '/api/sessions/live') return Promise.resolve(Response.json(window.__liveFixture)); if (/\\/dismiss-wait$/.test(p)) { window.__dismissed.push({ url: p, body: JSON.parse(o.body || '{}') }); return Promise.resolve(new Response(JSON.stringify({ dismissed: true }), { status: 200, headers: { 'content-type': 'application/json' } })); } return real(u, o); }; return true; })()`);
            await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = window.__liveFixture; window.__inboxTab = m; window.__state = state; m.updateInboxTab(); return true; })()`);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length === 3 && document.querySelector('${T}').getClientRects().length > 0`, at + 'the three waiting agents', 10000);
            // The list redraws four times in the first ~25 ms after its rows appear (late data), and a tap in that burst lands on a row that is then replaced (#14630): wait until it has been still for 300 ms.
            await ev(`window.__rowChange = performance.now(); new MutationObserver(() => { window.__rowChange = performance.now(); }).observe(document.querySelector('${T}'), { childList: true, subtree: true }); true`);
            await waitFor(`performance.now() - window.__rowChange >= 300`, at + 'the list is still', 6000);
            if (!mobile) {
                await waitFor(`document.querySelectorAll('${T} .nl-more-toggle').length === 3`,at+'desktop More actions');
                check(at+'desktop Dismiss is absent from the hover bar',await ev(`[...document.querySelectorAll('${T} .nl-hover-actions button')].every(b=>b.textContent!=='Dismiss')`));
                for (let i=0;i<3;i++) {
                    await ev(`document.querySelectorAll('${T} .nl-more-toggle')[${i}].click();true`);
                    await waitFor(`document.querySelectorAll('${T} .nl-row')[${i}].querySelector('.ir-actions [role=menu]')?.hidden === false`,at+'desktop More opens');
                    const labels=await ev(`[...document.querySelectorAll('${T} .nl-row')[${i}].querySelectorAll('.ir-actions [role=menu] button')].map(b=>b.textContent.trim())`);
                    check(at+'desktop More holds one Dismiss after Open',labels.filter(x=>x==='Dismiss').length===1&&/^Open\b/.test(labels[0])&&labels[1]==='Dismiss',JSON.stringify(labels));
                    await key('Escape','Escape',27);
                }
                await ev(`(async()=>{const S=window.__coralStatic||'/static/',DT=await import(S+'data_table.js'),G=await import(S+'sidebar_groups.js'),M=await import(S+'menu_button.js');window.__refreshRows=[{id:'same-row',waiting_since:'old'}];window.__chosen=[];const node=()=>DT.dataTable({label:'Refresh menu',rows:window.__refreshRows,rowKey:r=>r.id,columns:[{key:'name',label:'Agent',primary:true,cell:r=>r.id},{key:'action',label:'Actions',cell:r=>{const wrap=document.createElement('span'),t=document.createElement('button'),m=document.createElement('div');t.textContent='More';t.className='refresh-test-toggle';t.setAttribute('aria-haspopup','menu');t.setAttribute('aria-expanded','false');t.setAttribute('aria-controls','refresh-test-menu');m.id='refresh-test-menu';m.className='menu';m.hidden=true;for(const label of (r.actions||['First','Second'])){const b=document.createElement('button');b.textContent=label;b.setAttribute('role','menuitem');b.addEventListener('click',()=>window.__chosen.push(r.waiting_since+label));m.append(b)}t.addEventListener('click',()=>M.toggleMenu(t));wrap.append(t,m);return wrap}}],state:DT.tableState()}).el;G.registerGroupSource('refresh-menu-test',{keys:()=>['needs','other'],table:()=>({title:'Needs you refresh fixture',rows:window.__refreshRows,node,signature:JSON.stringify(window.__refreshRows)})});G.openGroupTable('refresh-menu-test','needs');window.__redrawMenu=()=>G.refreshGroupTable('refresh-menu-test');window.__renderMenuNode=node;document.querySelector('.refresh-test-toggle').click();return true})()`);
                await waitFor(`document.querySelector('.refresh-test-toggle')?.getAttribute('aria-expanded')==='true'`,at+'desktop table menu open');
                await ev(`document.querySelectorAll('#refresh-test-menu [role=menuitem]')[1].focus();window.__oldDesktopToggle=document.querySelector('.refresh-test-toggle');window.__refreshRows=[{id:'same-row',waiting_since:'new'}];window.__redrawMenu();true`);
                await waitFor(`!window.__oldDesktopToggle.isConnected&&document.querySelector('.refresh-test-toggle')?.getAttribute('aria-expanded')==='true'`,at+'desktop refresh restores same-row menu');
                assert.equal(await ev(`document.activeElement?.textContent`),'Second',at+'same action keeps keyboard focus');
                await key('Enter','Enter',13);
                assert.deepEqual(await ev('window.__chosen'),['newSecond'],at+'the refreshed action uses the new row data');
                await ev(`document.querySelector('.refresh-test-toggle').click();document.querySelectorAll('#refresh-test-menu [role=menuitem]')[1].focus();window.__oldDesktopToggle=document.querySelector('.refresh-test-toggle');window.__refreshRows=[{id:'same-row',waiting_since:'removed-action',actions:['First']}];window.__redrawMenu();true`);
                await waitFor(`!window.__oldDesktopToggle.isConnected&&document.querySelector('.refresh-test-toggle')?.getAttribute('aria-expanded')==='true'`,at+'refresh removes the focused action');
                assert.equal(await ev(`document.activeElement===document.querySelector('.refresh-test-toggle')`),true,at+'removed focused action returns focus to toggle, never another action');
                await key('Enter','Enter',13);
                assert.deepEqual(await ev('window.__chosen'),['newSecond'],at+'Enter on fallback toggle does not execute a different action');
                await ev(`document.querySelector('.refresh-test-toggle').click();window.__oldFolderMenu=document.getElementById('refresh-test-menu');window.__folderScope=document.getElementById('group-table-view');window.__folderScope.dataset.group='refresh-menu-test:other';window.__folderScope.replaceChildren(window.__renderMenuNode());true`);
                await waitFor(`document.querySelector('#group-table-view').dataset.group==='refresh-menu-test:other'&&document.querySelector('.refresh-test-toggle')?.getAttribute('aria-expanded')==='false'`,at+'folder change closes rather than restoring same-key row menu');
                assert.equal(await ev(`document.getElementById('refresh-test-menu').hidden&&document.getElementById('group-table-view')===window.__folderScope&&document.querySelector('#group-table-view tr[data-key]').dataset.key==='same-row'`),true,at+'same scope and row key in new folder have no open menu');
                await ev(`document.querySelector('.refresh-test-toggle').click();window.__refreshRows=[];window.__redrawMenu();true`);
                await waitFor(`!document.getElementById('refresh-test-menu')||document.getElementById('refresh-test-menu').hidden`,at+'removed row does not leave an orphan menu');
                continue;
            }
            const rows = await ev(`[...document.querySelectorAll('${T} .nl-row')].map(r => { const b=r.querySelector('.nl-more-toggle'),box=b.getBoundingClientRect();return {title:r.querySelector('.nl-title').textContent,w:box.width,h:box.height,name:b.getAttribute('aria-label'),inside:r.contains(b),answers:r.querySelectorAll('.inbox-answer').length};})`);
            check(at+'each waiting row has a named 44px More target',rows.length===3&&rows.every(r=>r.w>=44&&r.h>=44&&r.inside&&/^More actions[: ]/.test(r.name||'')),JSON.stringify(rows));
            check(at+'sign-in has no answer control',rows.find(r=>r.title==='Agent Three')?.answers===0);
            check(at+'no sideways scroll',await ev(`document.documentElement.scrollWidth<=document.documentElement.clientWidth`));
            const first = `document.querySelector('${T} .nl-permission')`;
            const url0=await ev('location.href');
            const ax=await axName(client,`${T} .nl-permission .nl-more-toggle`);
            check(at+'More is named in the accessibility tree',!!ax);
            await ev(`(${first}).querySelector('.nl-more-toggle').focus();(${first}).querySelector('.nl-more-toggle').click();true`);
            await waitFor(`(${first}).querySelector('.ir-actions [role=menu]')?.hidden === false`,at+'tap opens row menu');
            await key('Escape','Escape',27);
            await waitFor(`(${first}).querySelector('.nl-more-toggle').getAttribute('aria-expanded')!=='true'`,at+'Escape closes row menu');
            check(at+'Escape closes menu and returns focus',await ev(`(${first}).querySelector('.nl-more-toggle').getAttribute('aria-expanded')!=='true'&&document.activeElement===(${first}).querySelector('.nl-more-toggle')`));
            await key('Enter','Enter',13);
            await waitFor(`(${first}).querySelector('.ir-actions [role=menu]')?.hidden === false`,at+'keyboard opens row menu');
            // The menu action executes once despite an immediate row redraw.
            await ev(`(()=>{const b=[...(${first}).querySelectorAll('.ir-actions [role=menu] button')].find(b=>b.textContent==='Dismiss');b.click();window.__state.liveSessions=window.__state.liveSessions.map(a=>({...a,waiting_since:new Date(Date.parse(a.waiting_since)-1000).toISOString()}));window.__inboxTab.updateInboxTab();return true;})()`);
            await waitFor('window.__dismissed.length===1',at+'one Dismiss request despite redraw',6000);
            const sent=await ev('window.__dismissed[0]');
            check(at+'Dismiss targets only Agent One',/\/api\/sessions\/live\/ag-one\/dismiss-wait$/.test(sent.url)&&sent.body.session_id===AGENTS[0].session_id,JSON.stringify(sent));
            check(at+'Dismiss never opens the agent',await ev('location.href')===url0);
            await waitFor(`performance.now() - window.__rowChange >= 300`,at+'dismiss refresh has settled',6000);
            await ev(`window.__liveFixture=${JSON.stringify([AGENTS[1]])};window.__state.liveSessions=window.__liveFixture;window.__inboxTab.updateInboxTab();true`);
            await waitFor(`document.querySelector('${T} .nl-question .nl-more-toggle')`,at+'second agent menu');
            await ev(`document.querySelector('${T} .nl-question .nl-more-toggle').focus();document.querySelector('${T} .nl-question .nl-more-toggle').click();true`);
            await waitFor(`document.querySelector('${T} .nl-question .ir-actions [role=menu]')?.hidden === false`,at+'second agent menu visible');
            await ev(`[...document.querySelectorAll('${T} .nl-question .ir-actions [role=menu] button')].find(b=>b.textContent==='Dismiss').focus();true`);
            await key('Enter','Enter',13);await waitFor('window.__dismissed.length===2',at+'keyboard Dismiss request',6000);
            check(at+'keyboard Dismiss targets Agent Two once',await ev(`window.__dismissed[1].body.session_id===${JSON.stringify(AGENTS[1].session_id)}`));
            await shot(`inbox-row-dismiss-${w}-${theme}`);

        }
    } catch (e) { console.log('ERROR ' + (e.stack || e)); failures.push('error'); }
    await client.close();
    if (failures.length) { console.log('FAILED: ' + failures.join('; ')); process.exit(1); }
    console.log('inbox_row_menu_browser: all ok');
})();
