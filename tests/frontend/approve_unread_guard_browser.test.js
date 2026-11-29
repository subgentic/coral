// #22192 / #11999: team-scoped Needs bulk Approve guards unopened files before any decision write.
// Keep cancels; global file entry opens the viewer; one already-read file approves without the unopened guard. 1440 and 390.
const { expandGoals } = require('./helpers/needs_ledger');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'guard-' + Date.now().toString(36);
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const T = '#group-table-view';
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, h, mobile, hover] of [[1440, 800, false, 'hover'], [390, 800, true, 'none']]) {
            const at = `${w} px, ${hover === 'hover' ? 'a mouse' : 'touch'}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, tags) => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags, produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?' });
                const items = [item(1, ['for review']), item(2, ['for review', 'read']), item(3, ['for review'])]; window.__guardDecisions=[];
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.origin);
                    if(u.pathname.endsWith('/review-drafts')) return json({drafts_supported:false,drafts:[],count:0,revision:0,can_write:false,can_send:false});
                    if(u.pathname.startsWith('/api/artifacts/')) return Promise.resolve(new Response('Plan contents', {headers:{'Content-Type':'text/plain'}}));
                    if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/review')&&opts.method==='POST'){window.__guardDecisions.push(JSON.parse(opts.body));return json({state:'approved',changed:true,tags:['approved'],delivered:true,to:'Plan Writer'});}
                    if(u.pathname.startsWith('/api/board/${team}/artifacts/')&&u.pathname.endsWith('/tags')&&opts.method==='PUT'){const a=items.find(a=>a.id===u.pathname.split('/').at(-2));a.tags=JSON.parse(opts.body).tags;return json({tags:a.tags});}
                    const page = window.__reviewFixturePage(url, location.origin, { '${team}': items }); if (page) return json(page);
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await expandGoals(ev, waitFor);
            await waitFor(`document.querySelectorAll('${T} .nl-file').length===3`, at+'three global review files');
            const openTeam = async()=>{await ev(`window.openTeamPage('${team}',{tab:'needs'});true`);await waitFor(`document.querySelectorAll('#team-panel-needs tbody tr.inbox-kind-row').length===3`,at+'team-scoped Needs files');};
            const press = async n=>{
                await ev(`(()=>{const r=[...document.querySelectorAll('#team-panel-needs tbody tr.inbox-kind-row')].find(r=>r.textContent.includes('plan-${n}.md'));r.querySelector('input[type=checkbox]').click();return true})()`);
                await waitFor(`!!document.querySelector('#team-panel-needs .dt-bar-action')`,at+'the selection bar (its code loads on the first selection)');
                await ev(`(()=>{const b=[...document.querySelectorAll('#team-panel-needs .dt-bar-action')].find(b=>(b.getAttribute('aria-label')||b.textContent)==='Approve');b.click();return true})()`);
            };
            await openTeam(); await press(1);
            await waitFor(`!!document.querySelector('#team-panel-needs .dt-bar-confirm')`,at+'unopened-file guard');
            check(await ev(`document.querySelector('#team-panel-needs .dt-bar-confirm').textContent`)==='Approve this file? It is not opened yet.',at+'bulk Approve warns before approving an unopened file');
            check(await ev(`window.__guardDecisions.length`)===0,at+'the guard sends no decision');
            check(await ev(`document.activeElement===document.querySelector('#team-panel-needs .dt-bar-keep')`),at+'the safe Keep action has focus');
            await shot('approve-unread-asks-'+w);
            await ev(`document.querySelector('#team-panel-needs .dt-bar-keep').click();true`);
            check(await ev(`!document.querySelector('#team-panel-needs .dt-bar-confirm')&&window.__guardDecisions.length===0`),at+'Keep cancels without approving');
            await ev(`window.switchNavTab('hub-inbox');import(${S}+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
            await expandGoals(ev,waitFor);
            await ev(`[...document.querySelectorAll('${T} .nl-file')].find(r=>r.textContent.includes('plan-1.md')).querySelector('.nl-file-open').click();true`);
            await waitFor(`/plan-1\\.md/.test(document.getElementById('artifact-viewer-title')?.textContent||'')&&document.getElementById('artifact-viewer-title').getClientRects().length>0`,at+'the global file entry opens the viewer');
            check(await ev(`window.__guardDecisions.length`)===0,at+'opening the file sends no approval');
            await ev(`history.back();true`); await ev(framesJs(4));
            await openTeam(); await press(2); await ev(framesJs(3));
            check(await ev(`!document.querySelector('#team-panel-needs .dt-bar-confirm')`),at+'one already-read file approves without the unopened guard');
            await waitFor(`window.__guardDecisions.length===1`,at+'read file sends exactly one approval');
            check(await ev(`window.__guardDecisions[0].decision`)==='approve',at+'the decision payload approves');
            if (!mobile) {
                const panel = await ev(`import(${S} + 'operator_asks.js').then(async m => { await m.openAskDialog({ asker: 'Orchestrator', board: 'x', board_label: 'sprout', kind: 'wait', text: 'Do you accept it so I can close goal #1? I recommend yes.' }); const d = document.querySelector('dialog.inbox-ask-dialog'), r = d.getBoundingClientRect(), pre = d.querySelector('.inbox-ask-text:not([hidden])') || d.querySelector('#inbox-ask-title'); /* a short question is the dialog's title and has no body (#12143): the words are whichever of the two holds them */ const out = { left: Math.round(r.left), right: Math.round(innerWidth - r.right), top: Math.round(r.top), bottom: Math.round(innerHeight - r.bottom), mono: /mono|courier/i.test(getComputedStyle(pre).fontFamily), font: getComputedStyle(pre).fontFamily }; d.close(); d.remove(); return out; })`);
                check(Math.abs(panel.left - panel.right) <= 2 && Math.abs(panel.top - panel.bottom) <= 2 && panel.left > 20, at + 'the question panel is centred: ' + JSON.stringify(panel));
                check(!panel.mono, at + 'the question text is in the page font, not monospace: ' + panel.font);
            }
            await removeBoards(ev, [team]).catch(() => {});
        }
    } finally { await ev(`localStorage.removeItem('coral-inbox-needs-filters'); true`).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('approve_unread_guard_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
