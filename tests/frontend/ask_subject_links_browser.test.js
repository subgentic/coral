// A question shows the goal and task it was asked about (#12194, the operator's comment on #12143; the board carries them since #12164): the dialog has a "Goal #7: Ship the beta · Task #12: Fix login" line under who asked, each a
// link that opens that goal or task in the Inbox in place, preserving its question/draft until Back. In Needs you (the shared row library, task #22474) the goal is the head of the question's group
// ("#7 Ship the beta"); with Show tasks Off the row's context line names the asker and then "task #12 Fix the login page" as a link, and with Show tasks On (the default) the question sits under
// task #12's row instead; a question about neither shows no task. A question from another computer shows the words without a link. 1280 and 390 px; the question route is stubbed (as in operator_asks_browser).
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const HOSTILE = '@Operator look at this: <img src=x onerror="window.__pwned=1"> and <script>window.__pwned=2</script>\n\nA second paragraph, with <b onmouseover="window.__pwned=3">bold</b> html.';
const OPERATOR_TEXT = '@Operator TEST ITEM, safe to answer any way: this is a test request so you can reproduce the disappearing-inbox issue.\n\nAnswering or approving it **changes nothing** on the team. Please note what else, if anything, disappears from your Inbox when you answer it:\n\n- the row in Needs you\n- the badge\n\nDetails: [the board](https://example.com/board).';
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, what] of [[1280, 800, false, 'task'], [1280, 800, false, 'goal'], [1280, 800, false, 'none'], [390, 844, true, 'task'], [390, 844, true, 'goal'], [390, 844, true, 'none']]) { // one scenario a fresh page: an in-place route leaves the page
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); const tasksOn = what === 'none'; await ev(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('coral-inbox-needs-show-tasks', '${tasksOn ? 'on' : 'off'}'); true`); // each scenario starts clean: the last one's in-place route is remembered; Show tasks On for the question about neither, Off for the others
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev);
            const at = `${w}: `;
            // the server's list, and the posts the page makes
            await ev(`(() => { window.__asks = [{ board: 'coral-hub', board_label: 'coral-hub', kind: 'ask', id: 41, asker: 'Orchestrator', goal_id: 7, goal_title: 'Ship the beta', task_id: 12, task_title: 'Fix the login page', text: ${JSON.stringify(OPERATOR_TEXT)}, at: new Date(Date.now() - 7 * 60000).toISOString() }, { board: 'team', board_label: 'Sprout', kind: 'ask', id: 42, asker: 'Dev', text: '@Operator may I delete the old table?', at: new Date(Date.now() - 3600000).toISOString() }, { board: 'team', board_label: 'Sprout', kind: 'ask', id: 43, asker: 'QA', text: ${JSON.stringify(HOSTILE)}, at: new Date(Date.now() - 7200000).toISOString() }];
                window.__posts = []; window.__failPost = false; const orig = window.fetch.bind(window);
                window.fetch = (u, o) => { const url = String(u); const json = (b, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } }));
                    if (url === '/api/operator-asks') return json(window.__asks);
                    if (/^\\/api\\/board\\/[^/]+\\/messages$/.test(url) && o && o.method === 'POST') { const body = JSON.parse(o.body); window.__posts.push({ url, body }); if (window.__failPost) return json({ error: 'too many messages; retry in 20s' }, 429);
                        window.__asks = window.__asks.filter(a => !(body.content.startsWith('@' + a.asker + ' ') && (a.kind === 'wait' || body.reply_to === a.id))); return json({ id: 99 }); }
                    return orig(u, o); }; return true; })()`);
            if (what !== 'none') await ev(`window.__asks[0].may_no_longer_apply=${JSON.stringify(what === 'task' ? 'task_completed' : 'task_reassigned')};true`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length === 3`, at + 'three rows of Needs you (' + what + ')', 10000).catch(async e => { console.error('STATE', await ev('location.pathname + " rows=" + document.querySelectorAll("#group-table-view .nl-row").length + " tab=" + (localStorage.getItem("coral.inbox.tab") || "")')); throw e; });
            // the goal is the group's heading ("#7 Ship the beta"); Show tasks Off: the asker stays on its line and task #12 sits beside the title (full name in hover text and accessible name); On: the row sits under task #12's row
            const rows = await ev(`[...document.querySelectorAll('#group-table-view .nl-row')].map(r => ({ who: (r.querySelector('.nl-meta')?.textContent || '').split(' \u00b7 ')[0].trim(), named: r.querySelector('.ir-title-meta .ir-numbered[data-kind="task"]')?.getAttribute('aria-label') || '', mark: r.querySelector('.ir-title-meta .ir-numbered[data-kind="task"]')?.textContent.trim() || '', depth: r.dataset.depth, under: ([...document.querySelectorAll('#group-table-view .nl-task')].filter(t => t.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING && t.parentElement === r.parentElement).at(-1)?.querySelector('.nl-title')?.textContent || '') }))`);
            const orch = rows.find(r => r.who === 'Orchestrator'), dev = rows.find(r => r.who === 'Dev');
            if (tasksOn) assert.ok(orch && orch.depth === '2' && /^(#12\s*Fix the login page|Fix the login page task #12)/.test(orch.under) && orch.mark === '', at + 'Show tasks On: the row sits under the row of the task it was asked about: ' + JSON.stringify(orch));
            else assert.ok(orch && orch.mark === 'task #12' && orch.named === 'task #12 Fix the login page', at + 'the row names the task it was asked about, as a link: ' + JSON.stringify(orch));
            assert.ok(await ev(`[...document.querySelectorAll('#group-table-view .nl-group-head.nl-goal')].some(h => /Ship the beta/.test(h.textContent))`), at + 'the goal is the heading of its group: #7 Ship the beta');
            assert.ok(dev && dev.mark === '', at + 'a question about neither shows no task on its row: ' + JSON.stringify(dev));
            if (what !== 'none') assert.ok(await ev(`document.querySelector('#group-table-view').textContent.includes('May no longer apply.')`), at+'the task caution appears on its Needs you row');
            // the dialog: a line of links
            if (what !== 'none') { // the question about a goal and a task: its dialog and a link
                await ev(`document.querySelector('button[aria-label="Answer the question of Orchestrator"]').click(); true`);
                await waitFor(`document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'the dialog opens', 4000);
                assert.ok(await ev(`document.querySelector('dialog.inbox-ask-dialog').textContent.includes('May no longer apply.') && document.querySelector('dialog.inbox-ask-dialog').textContent.includes('The asker can close this question.')`),at+'the detail explains the caution without posting a reply');
                assert.equal(await ev('window.__posts.length'),0,at+'a context change never sends an answer automatically');
                const d = await ev(`(() => { const d = document.querySelector('dialog.inbox-ask-dialog'), p = d.querySelector('.inbox-ask-subjects'), sub = d.querySelector('.inbox-ask-sub'); return { shown: !!p && !p.hidden, buttons: p ? [...p.querySelectorAll('button')].map(b => [b.dataset.kind, b.textContent]) : [], text: p ? p.textContent : '', below: !!p && !!sub && p.getBoundingClientRect().top >= sub.getBoundingClientRect().bottom - 1 }; })()`);
                assert.ok(d.shown && d.below && JSON.stringify(d.buttons) === JSON.stringify([['goal', 'Goal #7'], ['task', 'Task #12']]), at + 'the dialog has the goal and the task as links under who asked: ' + JSON.stringify(d));
                assert.ok(/^About Goal #7 \u00b7 Task #12$/.test(d.text), at + 'the line says the asker named them: ' + d.text);
                    if (what === 'task' && process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/ask-subjects-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            await ev(`window.__subjectDialog=document.querySelector('dialog.inbox-ask-dialog');window.__subjectDialog.querySelector('textarea').value='Keep my subject draft';window.__subjectDialog.querySelector('.inbox-ask-subject[data-kind="${what}"]').click();true`);
                await waitFor(`window.__subjectDialog.hidden&&!window.__subjectDialog.open`, at + 'opening it suspends the question', 4000);
                assert.ok(await ev(`window.__subjectDialog===document.querySelector('dialog.inbox-ask-dialog')&&window.__subjectDialog.querySelector('textarea').value==='Keep my subject draft'`), at + 'the same question DOM and draft are retained');
                await waitFor(`/\\/${what}s/.test(location.pathname)`, at + `the ${what} opens in the Inbox in place (` + await ev('location.pathname') + ')', 6000);
                assert.ok(await ev(`location.pathname.includes(${what === 'task' ? "'12'" : "'7'"}) || location.search.includes(${what === 'task' ? "'12'" : "'7'"}) || location.hash.includes(${what === 'task' ? "'12'" : "'7'"})`), at + `it is the ${what} the question named: ` + await ev('location.pathname + location.search + location.hash'));
                const history=await Page.getNavigationHistory();
                await Page.navigateToHistoryEntry({entryId:history.entries[history.currentIndex-1].id});
                await waitFor(`window.__subjectDialog.open&&!window.__subjectDialog.hidden`,at+'Back restores the question',6000);
                assert.ok(await ev(`window.__subjectDialog.querySelector('textarea').value==='Keep my subject draft'&&window.__subjectDialog.contains(document.activeElement)`),at+'Back keeps the draft and restores focus');
                await ev(`window.__subjectDialog.querySelector('.inbox-ask-buttons .btn').click();true`);
                continue;
            }
            if (what !== 'none') continue;
            // a question about neither has no line
            await ev(`document.querySelector('button[aria-label="Answer the question of Dev"]').click(); true`);
            await waitFor(`document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'the second question opens', 4000);
            assert.ok(await ev(`(() => { const p = document.querySelector('dialog.inbox-ask-dialog .inbox-ask-subjects'); return !p || p.hidden || !document.querySelector('dialog.inbox-ask-dialog').contains(p); })()`), at + 'a question about neither shows no line');
            await ev(`document.querySelector('dialog.inbox-ask-dialog .inbox-ask-buttons .btn:not(.btn-primary)').click(); true`);
            await ev(`(async()=>{ const DT=await import(${S}+'data_table.js');const host=document.createElement('div');host.id='context-tables';host.style.cssText='position:fixed;inset:50px auto auto 10px;width:250px;z-index:9999;background:var(--bg-primary)';document.body.append(host);
                for(let i=0;i<2;i++){const t=DT.dataTable({label:'Context list '+i,rows:[{id:1,name:'A task',goal:'A long acceptance criterion for this task',age:'This has waited for a long time'}],rowKey:r=>r.id,state:DT.tableState(),fold:'none',columns:[{key:'name',label:'Item',primary:true,width:'grow',cell:r=>r.name},{key:'goal',label:'Goal',drop:1,cell:r=>r.goal},{key:'age',label:'Age',drop:2,cell:r=>r.age}]});host.append(t.el);} return true;})()`);
            await waitFor(`(()=>{const buttons=[...document.querySelectorAll('#context-tables .cols-hidden-btn')];return buttons.length===2&&buttons.every(b=>b.getClientRects().length>0&&b.closest('.dt-box').querySelector('.cols-hidden-menu .menu-item'));})()`,at+'two independent hidden-column menus');
            await ev(`document.querySelectorAll('#context-tables .cols-hidden-btn')[1].click();true`);
            await waitFor(`document.querySelectorAll('#context-tables .cols-hidden-btn')[1].getAttribute('aria-expanded')==='true'`,at+'second list menu opens');
            const menuState=await ev(`(()=>{const b=document.querySelectorAll('#context-tables .cols-hidden-btn')[1], own=b.closest('.dt-box').querySelector('.cols-hidden-menu'), found=document.getElementById(b.getAttribute('aria-controls'));return{id:b.getAttribute('aria-controls'),matches:document.querySelectorAll('[id="'+b.getAttribute('aria-controls')+'"]').length,own:own===found,items:found?.innerHTML,ownItems:own?.innerHTML};})()`);
            assert.ok(menuState.own,at+'the visible control owns the resolved menu: '+JSON.stringify(menuState));
            assert.ok(menuState.items.includes('menu-item'),at+'the opened menu has a Show action: '+JSON.stringify(menuState));
            await ev(`(()=>{const b=document.querySelectorAll('#context-tables .cols-hidden-btn')[1];document.getElementById(b.getAttribute('aria-controls')).querySelector('.menu-item').click();return true;})()`);
            await waitFor(`!document.querySelectorAll('#context-tables .dt-box')[1].querySelector('td[data-key="goal"]').classList.contains('dt-col-tight')`,at+'Show restores a column of the second list');
            assert.ok(await ev(`document.querySelectorAll('#context-tables .dt-box')[0].querySelector('td[data-key="goal"]').classList.contains('dt-col-tight')`),at+'the first list stays unchanged');
            await ev(`document.getElementById('context-tables').remove();true`);
            assert.equal(await ev(`(async()=>{const G=await import(${S}+'goal_done.js');return G.doneGoals([{id:9,state:'active',rollup:{done:2},moved_open:1,looks_done_at:'2000-01-01T00:00:00Z'}],()=> 'team',{goal_done_quiet_minutes:'0'}).length;})()`),0,at+'moved unfinished work suppresses an old completion hint');

        }
    } finally { await client.close(); }
    console.log('ask_subject_links_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
