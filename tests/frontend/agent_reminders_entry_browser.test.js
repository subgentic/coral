// #23335: discover reminders from the actual agent header, including API/CLI origins;
// the shared section is first in Info and distinguishes scheduled, delivered and held reminders.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await setTheme(ev, theme);
            await ev(`(async () => {
                const root = window.__coralStatic || '/static/';
                window.__rs = (await import(root + 'state.js')).state;
                window.__ri = await import(root + 'info_tab.js');
                window.__rh = await import(root + 'header_context.js');
                window.__remRows = [
                    {id:1,name:'API reminder',origin:'operator',state:'none',schedule_kind:'once',at:'2030-01-02T09:00',next_at:'2030-01-02T09:00:00Z'},
                    {id:2,name:'CLI reminder',origin:'agent',state:'open',delivery:'delivered',schedule_kind:'once',at:'2026-11-18T14:00'},
                    {id:3,name:'Held reminder',origin:'operator',state:'open',delivery:'held',schedule_kind:'once',at:'2026-11-18T14:00'},
                    {id:4,name:'Off reminder',origin:'operator',state:'none',paused:true,schedule_kind:'interval',every_minutes:15,next_at:null},
                    {id:8,name:'Repeating reminder',origin:'agent',state:'none',schedule_kind:'interval',every_minutes:30,next_at:'2031-03-04T12:15:00Z'}
                ].map(r => ({...r,target_board:'rem-team',target_session:'rem-sid'}));
                window.__remRows.push({id:5,name:'Other agent',target_board:'rem-team',target_session:'other'});
                window.__remRows.push({id:6,name:'Other team',target_board:'other-team',target_session:'rem-sid'});
                const prev = window.fetch;
                window.fetch = (u,o) => {
                    const p = new URL(String(u),location.origin).pathname;
                    if (p === '/api/reminders') {
                        if (o?.method === 'POST') {
                            window.__remPost=JSON.parse(o.body);
                            window.__remRows.push({id:7,name:window.__remPost.text,schedule_kind:'once',at:window.__remPost.at,target_board:window.__remPost.board,target_session:'rem-sid',state:'none'});
                            return Promise.resolve(new Response('{}',{status:201}));
                        }
                        return Promise.resolve(new Response(JSON.stringify({reminders:window.__remRows})));
                    }
                    if (p.endsWith('/info')) return Promise.resolve(new Response(JSON.stringify({agent_name:'Dev',agent_type:'claude'})));
                    return prev(u,o);
                };
                const agent = window.__m.add('Dev','D',2,{session_id:'rem-sid',board_project:'rem-team',board_subscriber_id:'Dev-seat'});
                window.__rs.liveSessions = [window.__m.entry(agent)];
                await window.selectLiveSession('Dev','claude','rem-sid','local');
                window.toggleAgenticPanel(false);
                window.__rh.updateHeaderContext(window.__rs.currentSession);
            })()`);
            assert.equal(await ev(`!!document.getElementById('agent-reminders-open')`), true, 'agent header exposes Reminders');
            await waitFor(`document.getElementById('agent-reminders-count')?.textContent === '4'`, 'four reminders not off');
            assert.equal(await ev(`document.getElementById('agent-reminders-open').hidden`), false);
            assert.deepEqual(await ev(`(() => {const b=document.getElementById('agent-reminders-open');return [b.getAttribute('aria-label'),b.title]})()`), ['Reminders for Dev, 4 set','Reminders for Dev, 4 set'], 'agent name and count match in accessible name and tooltip');
            await ev(`window.__rh.updateHeaderContext({...window.__rs.currentSession,name:'De\\u202Ev\\u200B'});true`);
            await waitFor(`document.getElementById('agent-reminders-open').getAttribute('aria-label')==='Reminders for De<U+202E>v<U+200B>, 4 set'`,'hidden characters written out in entry name');
            assert.equal(await ev(`document.getElementById('agent-reminders-open').title`),'Reminders for De<U+202E>v<U+200B>, 4 set');
            await ev(`window.__rh.updateHeaderContext(window.__rs.currentSession);true`);
            if (width >= 640) {
            assert.equal(await ev(`document.querySelector('#agent-reminders-open svg')?.getBoundingClientRect().width > 0`), true, 'clock icon renders without a font glyph');
            const box = await ev(`(() => {const r=document.getElementById('agent-reminders-open').getBoundingClientRect();return {w:r.width,h:r.height,right:r.right,topmost:!!document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('#agent-reminders-open')}})()`);
            assert.ok(box.w > 0 && box.right <= width, JSON.stringify(box));
            assert.ok(box.topmost, 'header shortcut is reachable without opening More');
            assert.equal(await ev(`(() => {const n=document.getElementById('agent-reminders-count');const bg=getComputedStyle(n).backgroundColor;return bg !== 'rgba(0, 0, 0, 0)' && bg !== getComputedStyle(n.closest('.terminal-header')).backgroundColor;})()`), true, 'count is a visible filled pill against the header');
            if (width === 390) assert.ok(box.w >= 44 && box.h >= 44, 'phone shortcut is a visible 44px target');
            // the clock alone, like the header's other icons (the Operator, task #24357): no word at any width, its name in the tooltip; on a desktop the height of the header's other icons
            const only = await ev(`(() => {const b=document.getElementById('agent-reminders-open'), c=document.getElementById('agent-reminders-count'), side=[...document.querySelectorAll('.terminal-header-actions > .btn-icon.btn-xs')].find(e => e !== b && e.getClientRects().length);const words=[...b.childNodes].filter(n => n !== c && n.nodeName !== 'svg' && (n.nodeType === 3 || n.getClientRects().length)).map(n => n.textContent.trim()).filter(Boolean);return {words,icon:Math.round(b.querySelector('svg').getBoundingClientRect().width),sideIcon:side && side.querySelector('svg, .material-icons') ? Math.round(side.querySelector('svg, .material-icons').getBoundingClientRect().width) : null,h:Math.round(b.getBoundingClientRect().height),sideH:side ? Math.round(side.getBoundingClientRect().height) : null,side:side && side.id}})()`);
            assert.deepEqual(only.words, [], `${width}: the shortcut shows the clock only, no word`);
            if (width === 1280) assert.equal(only.icon, only.sideIcon, `1280: the clock is the size of the header's other icons, beside its count: ${JSON.stringify(only)}`);
            if (width === 1280) assert.equal(only.h, only.sideH, `1280: the shortcut is the height of the header's other icons: ${JSON.stringify(only)}`);
            const spacing = await ev(`(() => {const b=document.getElementById('agent-reminders-open'), icon=b.querySelector('svg'), count=document.getElementById('agent-reminders-count');const gap=getComputedStyle(b).columnGap; const before=b.getBoundingClientRect().width;b.style.gap='4px';const restored=b.getBoundingClientRect().width;b.style.removeProperty('gap');return {gap,before,restored,iconRight:icon.getBoundingClientRect().right,countLeft:count.getBoundingClientRect().left}})()`);
            assert.equal(spacing.gap, '4px', 'shared header rule preserves the previous Reminders gap');
            assert.equal(spacing.before, spacing.restored, 'restoring the removed 4px declaration changes no button width');
            if (width === 390) assert.equal(spacing.countLeft-spacing.iconRight,4,'phone clock and count retain a 4px gap');
            console.log('REMINDERS SPACING',width,theme,JSON.stringify(spacing));
            } else {
                await require('./helpers/agent_phone_menu')(ev, waitFor).open();
                const target = await ev(`(()=>{const b=document.querySelector('[data-agent-action="agent-reminders-open"]'),r=b.getBoundingClientRect();return {w:r.width,h:r.height,text:b.textContent}})()`);
                assert.ok(target.w>=44 && target.h>=44 && target.text.includes('4'), 'Reminders and its current count are reachable in More: '+JSON.stringify(target));
            }
            if (process.env.CORAL_SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});
                fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/reminders-header-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
            }
            await ev(`(() => {const customize=document.getElementById('agentic-tab-customize');customize.click();const files=document.querySelector('#tab-customize .tc-check[data-tab="files"]');if(files.checked) files.click();const info=document.querySelector('#tab-customize .tc-check[data-tab="info"]');if(info.checked) info.click();customize.click();})()`);
            assert.equal(await ev(`document.getElementById('agentic-tab-info').classList.contains('tab-hidden')`), true, 'precondition: Info hidden by a customized preference');
            if (width < 640) await require('./helpers/agent_phone_menu')(ev, waitFor).action('agent-reminders-open'); else await ev(`document.getElementById('agent-reminders-open').click(); true`);
            await waitFor(`document.querySelectorAll('#info-reminders .chief-check-card').length === 5 && document.activeElement === document.querySelector('#info-sec-reminders-toggle')`, 'shortcut opens shared reminders and focuses heading').catch(async e => { console.log('ENTRY DIAGNOSTIC',await ev(`JSON.stringify({active:document.activeElement?.tagName,cards:document.querySelectorAll('#info-reminders .chief-check-card').length,note:document.getElementById('info-tab-note')?.textContent,tab:document.getElementById('agentic-panel-info')?.className,html:document.getElementById('info-reminders')?.innerHTML})`));throw e; });
            assert.equal(await ev(`document.querySelector('.info-sum').compareDocumentPosition(document.getElementById('info-reminders')) & Node.DOCUMENT_POSITION_FOLLOWING`), 4);
            const words = await ev(`[...document.querySelectorAll('#info-reminders .agent-rem-status')].map(x=>x.textContent)`);
            assert.match(words[0], /Waiting.*Next:.*2030/,'scheduled reminder says its next fire time');
            assert.match(words[4], /Waiting.*Next:.*2031/,'repeating reminder uses its own next_at');
            assert.notEqual(words[0],words[4],'each reminder has its own next time');
            assert.match(words[1], /Fired.*Waiting for Dev to mark it done/);
            assert.match(words[2], /Due.*Waiting to reach/);
            assert.match(words[3], /Off/);
            assert.ok(words.slice(1,4).every(w=>!w.includes('Next:')),'fired, due and off states do not claim another scheduled fire');
            assert.equal(await ev(`[...document.querySelectorAll('.send-btn-menu')].some(m=>m.textContent.includes('Artifacts > Add files'))`), false, 'no stray file heading between Send actions');
            if (process.env.CORAL_SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});
                fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/reminders-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
            }
            await ev(`document.querySelector('#info-sec-reminders-toggle').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));true`);
            await waitFor(`document.activeElement === document.getElementById(innerWidth < 640 ? 'phone-agent-more-btn' : 'agent-reminders-open') && document.body.dataset.dockOpen === '0'`, 'Escape closes and returns focus to the shortcut');
            await ev(`(() => {const input=document.getElementById('command-input');input.value='/reminders';input.selectionStart=input.selectionEnd=input.value.length;input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await waitFor(`!![...document.querySelectorAll('.command-mention-item')].find(x=>x.textContent.includes('Reminders for this agent'))`, 'slash list offers Reminders');
            await ev(`[...document.querySelectorAll('.command-mention-item')].find(x=>x.textContent.includes('Reminders for this agent')).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true})); true`);
            await waitFor(`document.activeElement === document.querySelector('#info-sec-reminders-toggle') && document.getElementById('command-input').value === ''`, 'slash action opens reminders rather than sending a command');
            await ev(`(() => {document.querySelector('#info-reminders-action .agent-rem-new').click();const f=document.querySelector('dialog.chief-check-editor form');f.querySelector('textarea').value='Created from agent';f.querySelector('input').value='2030-01-02T09:30';f.querySelector('button[type=submit]').click();})()`);
            await waitFor(`!document.querySelector('dialog.chief-check-editor') && document.querySelectorAll('#info-reminders .chief-check-card').length === 6 && document.getElementById('agent-reminders-count').textContent === '5'`, 'new reminder appears and updates header count');
            assert.deepEqual(await ev(`({board:window.__remPost.board,to:window.__remPost.to})`), {board:'rem-team',to:'Dev-seat'}, 'creation uses the board subscriber identity');
            await ev(`window.__rs.currentSession={...window.__rs.currentSession,board_project:null};window.__remRows=window.__remRows.filter(r=>r.target_board==='rem-team').map(r=>({...r,target_board:''}));window.__rh.updateHeaderContext(window.__rs.currentSession);document.getElementById('agent-reminders-open').click();true`);
            await waitFor(`document.querySelectorAll('#info-reminders .chief-check-card').length === 6 && document.activeElement === document.querySelector('#info-sec-reminders-toggle')`, 'standalone agent uses the same shared list');
            await ev(`window.__remRows=[];window.__ri.showInfoTab();true`);
            await waitFor(`document.querySelector('#info-reminders .agent-rem-list')?.textContent.includes('None. A reminder') && document.getElementById('agent-reminders-count').hidden && document.getElementById('agent-reminders-count').getClientRects().length === 0`, 'empty shared list and no zero badge');
            await ev(`window.__rs.currentSession={...window.__rs.currentSession,server:'remote-1'}; window.__rh.updateHeaderContext(window.__rs.currentSession); true`);
            await waitFor(`document.getElementById('agent-reminders-open').hidden`, 'no local reminders shortcut for a remote agent');
            console.log(`PASS ${width} ${theme}: entry, count, shared list, origins, states and local-only scope`);
        }
        console.log('4/4 reminder entry cases passed');
    } finally { await client.close(); }
})().catch(e => {console.error(e);process.exit(1);});
