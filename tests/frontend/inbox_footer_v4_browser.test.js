// #20203: v4 message boxes and one footer per kind, both tabs, 1280/390 and both themes; on the Needs you ledger (v19) since task #22245: the same kinds and placement rules, as the v19 rows draw them.
// Also covers an agent-only phone list, which uses the shared mail renderer.
// Task #27128 (the Operator, 2026-12-16): a question to the Operator is one row like a file's; its choices, its reply box and its whole words are in the question its Answer opens.
// Task #22535 (mock v4): the metadata is the shared row's context line (.ir-context, alias .nl-meta); at 390 its box holds 14 px of tap padding, so 'above the message box' reads its text lines (padding off), not the tap box.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { openFolded } = require('./helpers/needs_ledger');
const { removeBoards } = require('./helpers/board_cleanup');
const { TOUCH_AREA } = require('./helpers/touch_area');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'hover-' + Date.now().toString(36);
    const check = require('./helpers/browser_check')(failures);
    const T = '#group-table-view';
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    const checkFooterOrder = async label => {
        const rows = await ev(`(() => [...document.querySelectorAll('${T} .inbox-v4-footer')].map(f=>{const bs=[...f.querySelectorAll('button')].filter(b=>b.getClientRects().length&&getComputedStyle(b).visibility!=='hidden'),more=bs.find(b=>b.matches('.inbox-row-more-toggle'));return {types:bs.map(b=>b.matches('.inbox-bookmark')?'Save':b.matches('.inbox-review-star')?'Star':b.matches('.inbox-row-more-toggle')?'More':b.textContent.trim()),rightmost:!more||bs.every(b=>b===more||b.getBoundingClientRect().right<=more.getBoundingClientRect().left+1),hasMore:!!more};}))()`);
        for(const r of rows.filter(r=>r.hasMore)){check(r.rightmost&&r.types.at(-1)==='More',label+' More is rightmost in geometry and keyboard order: '+JSON.stringify(r));const common=r.types.filter(t=>['Save','Star','More'].includes(t));check(common.join(',')===(common.includes('Save')?'Save,':'')+(common.includes('Star')?'Star,':'')+'More',label+' common controls follow Save, Star, More: '+JSON.stringify(r));}
    };

    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, h, mobile] of [[1280, 1000, false], [390, 1100, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, tags) => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags, produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?', waits_on_this: i===1 ? {count:0,closes_goal:'Footer goal'} : null });
                const items = [item(1, ['for review']), item(2, ['for review', 'read']), item(3, ['for review']), {...item(4, ['for review', 'changes requested']), name:'report.md',produced_by:'Writer',session_id:'writer-asleep',review_question:'',goal_id:987,goal_title:'Footer goal',task_id:17,task_title:'Add breakdown'}];
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                    if ((opts.method || 'GET') === 'GET' && u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    if (u.pathname === '/api/goals') return json({goals: [{id:987, board_id:'${team}', title:'Footer goal', state:'active', updated_at:new Date(Date.now()-3600000).toISOString(), rollup:{done:1,active:0,blocked:0,queued:0}}]});
                    if (u.pathname === '/api/sessions/live/be/chat') return json({messages:[],total:0,prompt_options:{question:'Do you want to proceed?',ask_id:'footer-permission',target:'git status --short',options:[{n:1,label:'Yes',action:'select'},{n:2,label:'No',action:'select'}]}});
                    if (u.pathname === '/api/sessions/live/qa/chat') return json({messages:[],total:0,prompt_options:{question:'Pick a color',ask_id:'footer-live-question',options:[{n:1,label:'Red',action:'select'},{n:2,label:'Blue',action:'select'}]}});
                    if (u.pathname.startsWith('/api/artifacts/') && u.pathname.endsWith('/comments')) return json({comments:[{id:7,parent_id:null,anchor:{whole:true},body:'Changes requested: Can we add the 390 px breakdown and group totals by team?',mine:true,author:{kind:'owner',name:'You'},created_at:new Date().toISOString()}],you:{kind:'owner',can_comment:true,can_lock:true},locked:false});
                    return original(url, opts); };
                return true; })()`);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify([{ board: '${team}', kind: 'ask', id: 71, asker: 'Lead', text: 'Which release day?\\n1. Monday is possible.\\n2. Friday has a wider testing window.\\n3. Confirm the release owner.\\n4. Check the backup plan.\\n5. LAST-LINE: keep the complete numbered question available.', buttons: [{id:1,label:'Monday',action:'reply',state:'pending'},{id:2,label:'Friday',action:'reply',state:'pending'}], at: new Date(Date.now() - 300000).toISOString() }]), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`import(${S}+'state.js').then(({state})=>{state.liveSessions=[{name:'Writer',session_id:'writer-asleep',display_name:'Writer',agent_type:'claude',server:'local',status:'idle',board_project:'${team}',sleeping:true,last_timestamp:new Date(Date.now()-7200000).toISOString()}, {name:'be',session_id:'footer-permission-agent',display_name:'Backend Dev',agent_type:'claude',server:'local',status:'idle',board_project:'${team}',waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Claude needs your permission',working_directory:'/work/dir',waiting_since:new Date(Date.now()-240000).toISOString()}, {name:'qa',session_id:'footer-live-question-agent',display_name:'Question Agent',agent_type:'claude',server:'local',status:'idle',board_project:'${team}',waiting_for_input:true,waiting_kind:'question',waiting_summary:'Wants to know: Pick a color',working_directory:'/work/dir',waiting_since:new Date(Date.now()-180000).toISOString()}];return true;})`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            // The Needs you ledger (v19, #22094) replaced the v4 boxes and footers: one row per item at every width, its decisions under its words, the row's own Dismiss/Open in its hover actions and ⋯ menu, a file decided in its viewer (rulings #287650/#287672 on task #22192). What #20203 held is kept where v19 has it: every kind is drawn, decisions sit under the text and inside the row, phone targets are 44 px, a long numbered question is readable whole, the command has its own block.
            const ROW = `${T} .nl-row`;
            await waitFor(`document.querySelectorAll('${ROW}').length >= 7 && !!document.querySelector('${T} .inbox-answer') && [...document.querySelectorAll('${ROW}')].some(r=>r.textContent.includes('Footer goal'))`, at + 'the review rows, the questions, the permission and the goal row', 15000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); // a group with no question starts folded (v19): opened, as the person would
            await openFolded(ev, waitFor); // a closed permission row is one compact line (task #28842): its command and Yes/No show once it is opened
            await ev(framesJs(4));
            await ev(`(() => { const st = document.createElement('style'); st.textContent = '*, *::before, *::after { transition: none !important; }'; document.head.append(st); return true; })()`);
            for (const theme of ['dark', 'light']) {
                await ev(`document.documentElement.setAttribute('data-theme','${theme}');true`); await ev(framesJs(3));
                const info = await ev(`(() => { const vis = n => n.getClientRects().length && (getComputedStyle(n).visibility !== 'hidden' || !!n.closest('.nl-question .nl-actions')), box = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height, text: n.textContent.trim() }; };
                    return [...document.querySelectorAll('${ROW}')].map(r => { const kind = r.matches('.nl-file') ? 'review' : r.matches('.nl-permission') ? 'permission' : r.textContent.includes('Which release day') ? 'ask' : r.matches('.nl-question') ? 'question' : r.querySelector('.inbox-goaldone-dismiss, .inbox-approve-action') ? 'goal_done' : 'other';
                        const decisions = [...r.querySelectorAll('button.btn')].filter(b => vis(b) && !b.closest('.nl-hover-actions, .nl-more, .menu, .nl-side') && !b.matches('.nl-save-later, .nl-review-inline')).map(b => ({ ...box(b), touch: (${TOUCH_AREA})(b) })); /* a phone file row's Review pill opens the viewer, it decides nothing (task #26221); a 28 px pill's target is its 44 px ::after */
                        return { kind, label: r.getAttribute('aria-label'), row: box(r), title: box(r.querySelector('.nl-title')), meta: [...r.querySelectorAll('.nl-body > .nl-meta')].filter(vis).map(n => { const b = box(n), c = getComputedStyle(n); return { ...b, y: b.y + parseFloat(c.paddingTop), bottom: b.bottom - parseFloat(c.paddingBottom) }; }) /* the context line's own lines: on a phone its box carries 14 px of tap padding (margin taken back) around its links (task #22535) */, command: r.querySelector('.nl-command') ? box(r.querySelector('.nl-command')) : null, qbox: r.querySelector('.nl-question-box') ? { ...box(r.querySelector('.nl-question-box')), full: r.querySelector('.nl-question-box').textContent } : null, decisions, open: !!r.querySelector('.nl-file-open'), inlineApprove: [...r.querySelectorAll('button')].some(b => vis(b) && /^Approve$/.test(b.textContent.trim())), save: [...r.querySelectorAll('button')].some(b => b.matches('.nl-save-later') || /Save for later/.test(b.textContent)), dismiss: [...r.querySelectorAll('button')].some(b => b.textContent.trim() === 'Dismiss') };
                    }); })()`);
                for (const r of info) if (r.kind === 'ask' && !r.dismiss) { // a question row keeps its Dismiss in its ⋯ menu when its hover has no room beside Answer, and always on a phone (task #27128)
                    const row = `[...document.querySelectorAll('${ROW}')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(r.label)})`;
                    await ev(`${row}.querySelector('.ir-more').click(); true`);
                    r.dismiss = await ev(`[...${row}.querySelectorAll('[role=menuitem]')].some(b => b.textContent.trim() === 'Dismiss')`);
                    await ev(`${row}.querySelector('.ir-more').click(); true`);
                }
                if (mobile) for (const r of info) if (r.kind === 'review' && !r.save) { // a phone has no hover bar: the shared row keeps Save for later in its ⋯ menu
                    const row = `[...document.querySelectorAll('${ROW}')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(r.label)})`;
                    await ev(`${row}.querySelector('.ir-more').click(); true`);
                    r.save = await ev(`[...${row}.querySelectorAll('[role=menuitem]')].some(b => /Save for later/.test(b.textContent))`);
                    await ev(`${row}.querySelector('.ir-more').click(); true`);
                }
                check(['review','ask','permission','question','goal_done'].every(k=>info.some(r=>r.kind===k)), at+theme+' all row kinds are covered: '+JSON.stringify(info.map(r=>r.kind)));
                for (const r of info) {
                    const label = at + theme + ' ' + r.kind + ' (' + r.label + ')';
                    check(r.decisions.every(b => b.x >= r.row.x && b.right <= r.row.right + 1), label + ' controls fit inside the row: ' + JSON.stringify(r.decisions));
                    check(r.decisions.every(b => b.y >= r.title.bottom - 1), label + ' decisions sit under the text: ' + JSON.stringify(r));
                    if (mobile) check(r.decisions.every(b => b.touch.w >= 43.5 && b.touch.h >= 43.5), label + ' every decision has a 44 px target: ' + JSON.stringify(r.decisions));
                    if (r.qbox) check(r.meta.every(m => m.bottom <= r.qbox.y + 1), label + ' metadata stays above the message box: ' + JSON.stringify(r));
                    if (r.kind === 'review') check(r.open && !r.inlineApprove && r.decisions.length === 0 && r.save, label + ' a file opens from its name and is decided in its viewer (no Approve on the row), with Save for later: ' + JSON.stringify(r));
                    else if (r.kind === 'ask') check(r.decisions.every(b => b.text === 'Answer') && !r.qbox && r.dismiss, label + ' a question to the Operator is one row like a file\'s: no choices or question box on it (at most its Answer pill), and a Dismiss (task #27128): ' + JSON.stringify(r));
                    else check(r.decisions.length > 0 && r.dismiss, label + ' has its decisions and a Dismiss: ' + JSON.stringify(r));
                    if (r.kind === 'permission') check(!!r.command && ['Yes', 'No'].every(t => r.decisions.some(b => b.text === t)) && !r.save && r.decisions.every(b => b.y >= r.command.y - 1), label + ' the command has its own block, Yes and No under it, no Save for later: ' + JSON.stringify(r));
                    if (r.kind === 'question') check(['Red', 'Blue'].every(t => r.decisions.some(b => b.text === t)), label + ' live prompt choices: ' + JSON.stringify(r.decisions.map(b => b.text)));
                    if (r.kind === 'goal_done') check(['Close goal', 'Not yet'].every(t => r.decisions.some(b => b.text === t)), label + ' Close goal and Not yet: ' + JSON.stringify(r.decisions.map(b => b.text)));
                }
                // the question to the Operator opens from its row's Answer: its choices, a box to write an answer, and the long numbered question whole, its last line too (task #27128)
                const D = `document.querySelector('dialog.inbox-ask-dialog[open]')`;
                await ev(`[...document.querySelectorAll('${ROW}')].find(r => r.textContent.includes('Which release day')).querySelector('button[aria-label^="Answer the question of"]').click(); true`);
                await waitFor(`!!${D} && !!${D}.querySelector('.inbox-ask-offers-list button')`, at + theme + ' the question opens from its row', 8000).catch(() => {});
                const opened = await ev(`(() => { const d = ${D}; return d ? { offers: [...d.querySelectorAll('.inbox-ask-offers-list button')].map(b => b.textContent.trim()), box: !!d.querySelector('.inbox-ask-box'), last: /LAST-LINE/.test(d.textContent) } : null; })()`);
                check(!!opened && ['Monday', 'Friday'].every(t => opened.offers.includes(t)) && opened.box && opened.last, at + theme + ' the opened question has its choices, a box to write an answer, and its last line: ' + JSON.stringify(opened));
                await ev(`${D}?.dispatchEvent(new Event('cancel', { cancelable: true })); true`); await waitFor(`!${D}`, at + theme + ' the question closes', 4000).catch(() => {});
                // a live prompt's answers are in its layout from the start (the row does not grow) and show on hover or focus on a desktop, always on touch (v19)
                check(await ev(`(() => { const r = [...document.querySelectorAll('${T} .nl-question')].find(x => !x.textContent.includes('Which release day')), a = r?.querySelector('.nl-actions'); if (!a) return false; r.focus(); const shown = getComputedStyle(a).visibility === 'visible'; r.blur(); return shown; })()`), at + theme + ' a question\'s answers show when its row has the keyboard');
                check(await ev(`!document.querySelector('${T} .nl-row button button')`), at + theme + ' no button inside a button');
                check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), at + theme + ' no sideways scroll');
                await shot(`footer-v4-${w}-${theme}`);
                await ev(`document.querySelector('${T} .nl-permission')?.scrollIntoView({block:'center'});true`); await ev(framesJs(2)); await shot(`footer-v4-lower-${w}-${theme}`);
                await ev(`document.querySelector('${T} .nl-row')?.scrollIntoView({block:'start'});true`);
                // Waiting on an agent is the shared ledger too (mock v3, task #23162): a sent-back file is a waiting row; what you asked is its full-width body line, the agent's state is on its context line, and its steps come after the quote: Wake on a phone's row under it, the hover line (⋯ last) at a mouse
                await ev(`document.querySelector('[data-needs-tab="agent"]').click();true`);
                const sentRow = `[...document.querySelectorAll('${T} .nl-waiting-agent')].find(r=>r.textContent.includes('report.md'))`;
                await ev(framesJs(3)); await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); await ev(framesJs(3)); // its goal group may start folded
                await waitFor(`!!${sentRow}`, 'sent-back footer', 10000);
                await waitFor(`!!${sentRow}.querySelector('.inbox-sent-back-ask:not([hidden])') && !!${sentRow}.querySelector('.nl-wait-line .inbox-wait-state')`, 'sent-back quote and asleep notice', 10000);
                const sent = await ev(`(() => { const r=${sentRow}, quote=r.querySelector('.inbox-sent-back-ask'), q=quote.getBoundingClientRect(), rr=r.getBoundingClientRect(), choices=r.querySelector('.ir-choices'), hover=r.querySelector('.ir-hover'), bs=hover?[...hover.querySelectorAll('button')]:[];
                    return {fullWidth:q.width>rr.width*.7, phoneWake:!!choices && /^Wake(?![a-z])/.test(choices.textContent.trim()) && choices.getBoundingClientRect().top>=q.bottom-1, hoverMoreLast:!!bs.length && bs.at(-1).matches('.ir-more') && /^Wake(?![a-z])/.test((bs[0].getAttribute('aria-label')||bs[0].textContent).trim())}; })()`);
                check(sent.fullWidth && (w <= 760 ? sent.phoneWake : sent.hoverMoreLast), at+theme+' sent-back: the quote is full width and the steps follow it (a phone: Wake under it; a mouse: Wake first, ⋯ last): '+JSON.stringify(sent));
                await shot(`footer-v4-agent-${w}-${theme}`);
                await ev(`document.querySelector('[data-needs-tab="you"]').click();true`);
                await waitFor(`[...document.querySelectorAll('${ROW}')].some(r=>r.textContent.includes('plan-1.md'))`, 'return to Waiting on you', 10000);
                await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`); await ev(framesJs(3));
            }
        }
        // With no files or board asks, phones use the shared mail renderer. It keeps the same footer.
        await Emulation.setDeviceMetricsOverride({width:390,height:1000,deviceScaleFactor:1,mobile:true});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const real=window.fetch; window.fetch=(u,o)=>new URL(String(u),location.origin).pathname==='/api/sessions/live/be/chat' ? Promise.resolve(new Response(JSON.stringify({messages:[],total:0,prompt_options:{question:'Proceed?',ask_id:'mail-footer',target:'git status --short',options:[{n:1,label:'Yes',action:'select'},{n:2,label:'No',action:'select'}]}}),{headers:{'Content-Type':'application/json'}})) : new URL(String(u),location.origin).pathname==='/api/sessions/live/qa/chat' ? Promise.resolve(new Response(JSON.stringify({messages:[],total:0,prompt_options:{question:'Pick a color',ask_id:'mail-question',options:[{n:1,label:'Red',action:'select'},{n:2,label:'Blue',action:'select'}]}}),{headers:{'Content-Type':'application/json'}})) : real(u,o);return true;})()`);
        await ev(`(async()=>{const {state}=await import(${S}+'state.js');state.liveSessions=[{name:'be',session_id:'footer-only-agent',display_name:'Backend Dev',agent_type:'claude',server:'local',status:'idle',board_project:'${team}',waiting_for_input:true,waiting_kind:'permission',waiting_summary:'Claude needs your permission',waiting_since:new Date(Date.now()-240000).toISOString()},{name:'qa',session_id:'footer-question-agent',display_name:'Question Agent',agent_type:'claude',server:'local',status:'idle',board_project:'${team}',waiting_for_input:true,waiting_kind:'question',waiting_summary:'Pick a color. '+ 'Consider the contrast against every background and state before choosing. '.repeat(6)+'MAIL-LAST: Keep all these details available.',waiting_since:new Date(Date.now()-180000).toISOString()}];const m=await import(${S}+'inbox_tab.js');m.updateInboxTab();window.switchNavTab('hub-inbox');await m.selectInboxTab('needs');return true;})()`);
        await waitFor(`!!document.querySelector('${T} .nl-row .inbox-answer')`, 'agent-only choices', 10000);
        await openFolded(ev, waitFor); await ev(framesJs(3)); // the phone's permission row is one compact line until opened (task #28842)
        await ev(framesJs(4));
        // v19: the phone draws the same ledger rows as the desktop (no separate mail renderer): the choices are 44 px targets inside the row, its Dismiss is on the row, and a long question does not scroll the page sideways
        const solo=await ev(`(() => { const rows=[...document.querySelectorAll('${T} .nl-row')], vis=n=>n.getClientRects().length&&getComputedStyle(n).visibility!=='hidden'; return rows.map(r=>{ const rr=r.getBoundingClientRect(), answers=[...r.querySelectorAll('.inbox-answer')].filter(vis).map(b=>b.getBoundingClientRect()); return { label:r.getAttribute('aria-label'), answers:answers.length, big:answers.every(b=>b.width>=43.5&&b.height>=43.5), inside:answers.every(b=>b.left>=rr.left&&b.right<=rr.right+1), dismiss:[...r.querySelectorAll('button')].some(b=>b.textContent.trim()==='Dismiss'), nested:!!r.querySelector('button button') }; }); })()`);
        check(solo.length >= 2 && solo.every(r => r.answers > 0 && r.big && r.inside && r.dismiss && !r.nested), 'agent-only phone rows have their choices (44 px, inside the row) and a Dismiss: ' + JSON.stringify(solo));
        check(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), 'agent-only phone: a long question does not scroll the page sideways');
        await shot('footer-v4-agent-only-phone');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS Needs you rows (v19, was the v4 footer): every kind drawn, decisions under the text and inside the row, choice questions at both widths/themes');
})().catch(e => { console.error(e); process.exit(1); });
