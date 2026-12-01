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
                    {id:1,name:'API reminder',origin:'operator',state:'none',schedule_kind:'once',at:'2030-01-02T09:00'},
                    {id:2,name:'CLI reminder',origin:'agent',state:'open',delivery:'delivered',schedule_kind:'once',at:'2026-11-18T14:00'},
                    {id:3,name:'Held reminder',origin:'operator',state:'open',delivery:'held',schedule_kind:'once',at:'2026-11-18T14:00'},
                    {id:4,name:'Off reminder',origin:'operator',state:'none',paused:true,schedule_kind:'interval',every_minutes:15}
                ].map(r => ({...r,target_board:'rem-team',target_session:'rem-sid'}));
                window.__remRows.push({id:5,name:'Other agent',target_board:'rem-team',target_session:'other'});
                const prev = window.fetch;
                window.fetch = (u,o) => {
                    const p = new URL(String(u),location.origin).pathname;
                    if (p === '/api/reminders') return Promise.resolve(new Response(JSON.stringify({reminders:window.__remRows})));
                    if (p.endsWith('/info')) return Promise.resolve(new Response(JSON.stringify({agent_name:'Dev',agent_type:'claude'})));
                    return prev(u,o);
                };
                const agent = window.__m.add('Dev','D',2,{session_id:'rem-sid',board_project:'rem-team',board_subscriber_id:'Dev-seat'});
                window.__rs.liveSessions = [window.__m.entry(agent)];
                await window.selectLiveSession('Dev','claude','rem-sid','local');
                window.__rh.updateHeaderContext(window.__rs.currentSession);
            })()`);
            assert.equal(await ev(`!!document.getElementById('agent-reminders-open')`), true, 'agent header exposes Reminders');
            await waitFor(`document.getElementById('agent-reminders-count')?.textContent === '3'`, 'three reminders not off');
            assert.equal(await ev(`document.getElementById('agent-reminders-open').hidden`), false);
            const box = await ev(`(() => {const r=document.getElementById('agent-reminders-open').getBoundingClientRect();return {w:r.width,h:r.height,right:r.right}})()`);
            assert.ok(box.w > 0 && box.right <= width, JSON.stringify(box));
            if (width === 390) assert.ok(box.w >= 44 && box.h >= 44, 'phone shortcut is a visible 44px target');
            await ev(`document.getElementById('agent-reminders-open').click(); true`);
            await waitFor(`document.querySelectorAll('#info-reminders .chief-check-card').length === 4 && document.activeElement === document.querySelector('#info-reminders h3')`, 'shortcut opens shared reminders and focuses heading').catch(async e => { console.log('ENTRY DIAGNOSTIC',await ev(`JSON.stringify({active:document.activeElement?.tagName,cards:document.querySelectorAll('#info-reminders .chief-check-card').length,note:document.getElementById('info-tab-note')?.textContent,tab:document.getElementById('agentic-panel-info')?.className,html:document.getElementById('info-reminders')?.innerHTML})`));throw e; });
            assert.equal(await ev(`document.getElementById('info-reminders').compareDocumentPosition(document.getElementById('info-tab-grid')) & Node.DOCUMENT_POSITION_FOLLOWING`), 4);
            const words = await ev(`[...document.querySelectorAll('#info-reminders .agent-rem-status')].map(x=>x.textContent)`);
            assert.match(words[0], /Waiting.*scheduled/);
            assert.match(words[1], /Fired.*Waiting for Dev to mark it done/);
            assert.match(words[2], /Due.*Waiting to reach/);
            assert.match(words[3], /Off/);
            assert.equal(await ev(`[...document.querySelectorAll('.send-btn-menu')].some(m=>m.textContent.includes('Artifacts > Add files'))`), false, 'no stray file heading between Send actions');
            if (process.env.CORAL_SCREENSHOT_DIR) {
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR,{recursive:true});
                fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/reminders-${width}-${theme}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64'));
            }
            await ev(`(() => {const input=document.getElementById('command-input');input.value='/reminders';input.selectionStart=input.selectionEnd=input.value.length;input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
            await waitFor(`!![...document.querySelectorAll('.command-mention-item')].find(x=>x.textContent.includes('Reminders for this agent'))`, 'slash list offers Reminders');
            await ev(`[...document.querySelectorAll('.command-mention-item')].find(x=>x.textContent.includes('Reminders for this agent')).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true})); true`);
            await waitFor(`document.activeElement === document.querySelector('#info-reminders h3') && document.getElementById('command-input').value === ''`, 'slash action opens reminders rather than sending a command');
            await ev(`window.__rs.currentSession={...window.__rs.currentSession,board_project:null};window.__remRows=window.__remRows.map(r=>({...r,target_board:''}));window.__rh.updateHeaderContext(window.__rs.currentSession);document.getElementById('agent-reminders-open').click();true`);
            await waitFor(`document.querySelectorAll('#info-reminders .chief-check-card').length === 4 && document.activeElement === document.querySelector('#info-reminders h3')`, 'standalone agent uses the same shared list');
            await ev(`window.__rs.currentSession={...window.__rs.currentSession,server:'remote-1'}; window.__rh.updateHeaderContext(window.__rs.currentSession); true`);
            await waitFor(`document.getElementById('agent-reminders-open').hidden`, 'no local reminders shortcut for a remote agent');
            console.log(`PASS ${width} ${theme}: entry, count, shared list, origins, states and local-only scope`);
        }
        console.log('4/4 reminder entry cases passed');
    } finally { await client.close(); }
})().catch(e => {console.error(e);process.exit(1);});
