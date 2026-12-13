// A phone's Goals list on the team page (#12230, the operator): rows go edge to edge like the chat (no bordered card around the table), the toolbar is one line (the search, the filter folded into one icon, a compact "New goal"
// button), there is no Select button and no row checkbox, and a long press selects a row, as in Needs you. A desktop keeps its table, its Select button and its "New goal" text button. Real goals on the isolated server,
// 390 and 430 px as touch, 1280 as a mouse. Drives Chrome over CDP through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async n => { const d=process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d,{recursive:true}); require('node:fs').writeFileSync(`${d}/${n}.png`,Buffer.from((await Page.captureScreenshot({format:'png'})).data,'base64')); };
    const B = 'goalsphone-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (m, path, body) => ev(`fetch('/api/board/${B}' + ${JSON.stringify(path)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
    const P = '#team-panel-goals', SEED = B + '-earlier';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        // Another suite may already have created (and removed) goals on this shared shard.
        // Reserve one on a separate board so this suite cannot accidentally depend on global id 1.
        await ev(`fetch('/api/board/${SEED}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Boss', job_title: 'Orchestrator' }) }).then(() => true)`);
        await ev(`fetch('/api/board/${SEED}/goals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Operator', title: 'Earlier suite goal', outcome: 'Reserve an earlier goal identity', done_when: 'Created' }) }).then(r => { if (r.status !== 201) throw new Error('could not reserve earlier goal'); return true; })`);
        await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-' + B });
        let firstGoalId;
        for (const t of ['Ship the pilot with a clear phone goal list and room for a two-line title', 'Fix the phone Goals list', 'Write the docs']) {
            const created = await api('POST', '/goals', { subscriber_id: 'Operator', title: t, outcome: 'The outcome of ' + t + ' in one line, which is long enough to be cut on a phone.', done_when: 'it is done' });
            check(created.status === 201, 'made goal ' + t);
            if (firstGoalId === undefined) firstGoalId = created.json.id || created.json.goal?.id;
        }
        if (!Number.isSafeInteger(firstGoalId)) throw new Error('Goal creation did not return its identity');
        check((await api('POST', '/tasks', { created_by: 'Boss', title: 'Prepare pilot', goal_id: firstGoalId })).status === 201, 'made task progress for the long-title goal');
        const setReq = await api('PUT', '/settings', { subscriber_id: 'Operator', require_goal: true }); check(setReq.status < 300, 'the board requires a goal: ' + setReq.status);
        // #15833: the same quiet goal card in Team and Inbox, narrow phones and large text.
        for (const place of ['team', 'inbox']) for (const w of [320, 390]) for (const theme of ['light', 'dark']) for (const zoom of [100, 200]) {
            const at = `${place} ${w}px ${theme} ${zoom}%`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: true });
            await Page.navigate({ url: BASE + '/team/' + B + '/goals' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (place === 'inbox') {
                await ev(`window.switchNavTab('hub-inbox');true`);
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('goals')).then(()=>true)`);
            }
            const scope = place === 'team' ? P : '#group-table-view';
            { // Team and Inbox both use the approved shared ledger.
                await waitFor(`document.querySelectorAll('${scope} .goal-decision-card').length>=3`,at+' decision cards');
                await ev(`document.documentElement.dataset.theme='${theme}';document.documentElement.style.fontSize='${zoom}%';true`);await ev(framesJs(6));
                const q=await ev(`(()=>{const c=document.querySelector('${scope} .goal-decision-card:has([data-goal-id="${firstGoalId}"])'),t=c.querySelector('.goal-decision-title'),r=t.getBoundingClientRect(),b=c.getBoundingClientRect();return {title:t.textContent,number:c.querySelector('.goal-decision-id')?.innerText||'',label:c.querySelector('.goal-decision-toggle').getAttribute('aria-label'),state:c.querySelector('.goal-decision-state').getAttribute('aria-label'),done:c.querySelector('.goal-decision-done')?.textContent,left:r.left,right:r.right,cardLeft:b.left,cardRight:b.right,over:document.documentElement.scrollWidth>innerWidth+1,expand:c.querySelector('.goal-decision-toggle').getAttribute('aria-expanded')};})()`);
                check(q.number===''&&q.label.toLowerCase().includes('goal '+firstGoalId)&&/* no number drawn, as a Needs you goal head; the toggle's name keeps it (task #24522) */q.state==='Active'&&q.title.includes('Ship the pilot'),at+' identity, state and full title: '+JSON.stringify(q));
                check(q.left>=q.cardLeft&&q.right<=q.cardRight+1&&!q.over,at+' wrapping ledger title fits its card: '+JSON.stringify(q));
                if (place === 'team') {
                    const geo = await ev(`(() => { const r=document.querySelector('${scope} [data-goal-id="${firstGoalId}"]'), n=r.querySelector('.ir-name'), title=r.querySelector('.ir-title').getBoundingClientRect(), side=r.querySelector('.ir-side').getBoundingClientRect(), state=r.querySelector('.ir-status').getBoundingClientRect(), progress=r.querySelector('.ir-prog').getBoundingClientRect(), style=getComputedStyle(n), card=r.getBoundingClientRect(); return {titleLeft:title.left,sideLeft:side.left,titleBottom:title.bottom,sideTop:side.top,clamp:style.webkitLineClamp,align:style.textAlign,nameH:n.getBoundingClientRect().height-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom),tapH:n.getBoundingClientRect().height,lineH:parseFloat(style.lineHeight),stateLeft:state.left,stateTop:state.top,stateBottom:state.bottom,progressTop:progress.top,progressBottom:progress.bottom,progressLeft:progress.left,progressRight:progress.right,cardRight:card.right,count:r.querySelector('.ir-prog').textContent}; })()`);
                    check(['left', 'start'].includes(geo.align) && Math.abs(geo.titleLeft-geo.sideLeft)<=2, at+' title and metadata align left: '+JSON.stringify(geo));
                    check(geo.clamp === '2' && geo.nameH <= 2*geo.lineH+2 && geo.tapH >= 44, at+' title is clamped to two lines, in a 44 px tap target: '+JSON.stringify(geo));
                    check(geo.sideTop >= geo.titleBottom-2 && geo.progressTop >= geo.titleBottom-1 && geo.stateTop >= geo.progressBottom-1 && geo.progressRight <= geo.cardRight+1 && /0\/1.*tasks/.test(geo.count), at+' approved Normal progress and status fit below title: '+JSON.stringify(geo));
                    await shot('team-'+w+'-'+theme+'-'+zoom);
                }

                await ev(`document.querySelector('${scope} [data-goal-id="${firstGoalId}"] .goal-decision-toggle').click();true`);
                check(await ev(`document.querySelector('${scope} [data-goal-id="${firstGoalId}"]').getAttribute('aria-expanded')`)!==q.expand,at+' heading tap toggles the set');
                await ev(`document.querySelector('${scope} [data-goal-id="${firstGoalId}"] .goal-decision-toggle').click();true`);
                continue;
            }
        }
        for (const [w, mobile] of [[320, true], [390, true], [430, true], [1280, false]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/team/' + B + '/goals' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await waitFor(`document.querySelectorAll('${P} .goal-decision-head').length >= 3`, at + 'the goal rows', 15000);
            await ev(framesJs(6));
            const m = await ev(`(() => { const t = document.querySelector('${P}'), box = t.querySelector('.goal-decision-list-rows'), r = e => e.getBoundingClientRect(), vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                const bar = t.querySelector('.team-toolbar-row'), search = bar.querySelector('.list-bar-search-wrap'), select = bar.querySelector('.team-tb-filter') /* the one State menu (task #24554) */, add = bar.querySelector('.goals-new');
                return { boxLeft: Math.round(r(box).left), boxW: Math.round(r(box).width), vw: innerWidth, radius: getComputedStyle(box).borderTopLeftRadius, sideBorder: getComputedStyle(box).borderLeftWidth,
                    checks: [...t.querySelectorAll('input[type=checkbox]')].filter(vis).length, selectBtn: [...t.querySelectorAll('button')].filter(b => vis(b) && /^Select$/.test(b.textContent.trim())).length,
                    tops: [search, select, add].filter(vis).map(e => Math.round(r(e).top + r(e).height / 2)), addW: Math.round(r(add).width), addLabel: add.getAttribute('aria-label'), addText: add.textContent.trim(), selectVisible: vis(select), pillsVisible: !![...bar.querySelectorAll('.team-tb-pills, .team-tb-select')].some(vis), rows: t.querySelectorAll('.goal-decision-head').length }; })()`);
            if (mobile) {
                check(m.boxLeft >= 0 && m.boxW <= m.vw && m.boxW >= m.vw - 40, at + 'the shared rows fit the phone content width: ' + JSON.stringify(m));
                check(m.rows === 3, at + 'exactly three shared goal heads: ' + m.rows);
                check(m.checks === 0 && m.selectBtn === 0, at + 'no row checkboxes and no Select button: ' + JSON.stringify([m.checks, m.selectBtn]));
                check(new Set(m.tops).size === 1, at + 'the search, the filter and New goal are one line: ' + JSON.stringify(m.tops));
                check(m.addW <= 48 && m.addLabel === 'New goal' && m.addText !== 'New goal', at + 'New goal is a compact icon button with its name: ' + JSON.stringify([m.addW, m.addLabel, m.addText]));
                const two = await ev(`(() => { const r = document.querySelector('${P} .goal-decision-head'); const ask = r.querySelector('.ir-body'), title = r.querySelector('.ir-title'), meta = r.querySelector('.ir-mode-phone-meta'); return { ask: ask ? ask.textContent : null, title: title.textContent, meta: meta ? meta.textContent : '', stacked: !!ask && ask.getBoundingClientRect().top >= title.getBoundingClientRect().bottom - 2 }; })()`);
                check(!two.ask, at + 'the row omits the outcome preview: ' + JSON.stringify(two));
                check(/^Active/.test(two.meta), at + 'and the state leads the line under its progress, as on a Needs you goal head (task #24522): ' + JSON.stringify(two.meta));
                const note = await ev(`(() => { const n = document.querySelector('${P} .goals-require'); return n ? { text: n.textContent.trim(), title: n.title, h: Math.round(n.getBoundingClientRect().height) } : null; })()`);
                check(!!note && /^info\s*Goal required here$/.test(note.text) && /refused on this board/.test(note.title) && note.h <= 24, at + 'the notice is one quiet line, the sentence on its tooltip: ' + JSON.stringify(note));
                check(m.selectVisible && !m.pillsVisible, at + 'the filter is folded into one control: ' + JSON.stringify([m.selectVisible, m.pillsVisible]));
                // a tap opens the goal (the same open as before the redesign: a programmatic click on the row's button too)
                const tapAt = await ev(`(() => { const r = document.querySelector('${P} .goal-decision-head .ir-name').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
                for (const type of ['touchStart', 'touchEnd']) { await client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: tapAt.x, y: tapAt.y, id: 1 }] }); await new Promise(r => setTimeout(r, 60)); } // sleep-ok: a tap is a short touch
                const tapped = await waitFor(`!!document.querySelector('.goals-page .goals-back, #team-panel-item .goals-back, .goal-page .goals-back')`, at + 'a tap opens the goal', 5000).then(() => true, () => false);
                check(tapped, at + 'a tap on a goal opens its page');
                await ev(`document.querySelector('.goals-back')?.click(); true`); await new Promise(r => setTimeout(r, 300)); // sleep-ok: the list draws again
                await waitFor(`document.querySelectorAll('${P} .goal-decision-head').length >= 3`, at + 'back on the list', 8000);
                const clicked = await ev(`(() => { document.querySelector('${P} .goal-decision-head .ir-name').click(); return true; })()`);
                const viaClick = await waitFor(`!!document.querySelector('.goals-page .goals-back, #team-panel-item .goals-back, .goal-page .goals-back')`, at + 'a click opens the goal', 5000).then(() => true, () => false);
                check(viaClick, at + 'a click on the row\'s button opens the goal too (what the way-back suites do)');
                await Page.navigate({ url: BASE + '/team/' + B + '/goals' }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await waitFor(`document.querySelectorAll('${P} .goal-decision-head').length >= 3`, at + 'the goal rows again', 15000);
                // a long press selects a row; its bar says so
                const at1 = await ev(`(() => { const r = document.querySelector('${P} .goal-decision-head .ir-name').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`); // on the goal's own title: the button that opens the row
                const t = type => client.Input.dispatchTouchEvent({ type, touchPoints: type === 'touchEnd' ? [] : [{ x: at1.x, y: at1.y, id: 1 }] });
                await t('touchStart'); await new Promise(r => setTimeout(r, 700)); await t('touchEnd'); // sleep-ok: a long press is a held finger
                await waitFor(`/1 selected/.test(document.querySelector('${P} .dt-bar')?.textContent || '')`, at + 'a long press selects the row', 5000).catch(() => check(false, at + 'a long press selects the row (no "1 selected" bar)'));
            } else {
                check(m.checks >= 3, at + 'a desktop keeps its row checkboxes: ' + m.checks);
                check(m.addText === 'New goal', at + 'and its "New goal" button: ' + m.addText);
                check(m.boxLeft > 0, at + 'and its table box inside the page: ' + m.boxLeft);
            }
        }
        // the Inbox's Goals folder on a phone (#12230): the same two-line rows, and a long press selects (a bar with Close goals), as in Needs you
        for (const [w] of [[390], [430]]) {
            const at = `Inbox ${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('goals')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .goal-decision-card').length>=3`,at+' decision sets',15000);
            const before=await ev(`document.querySelector('#group-table-view .goal-decision-head').getAttribute('aria-expanded')`);
            await ev(`document.querySelector('#group-table-view .goal-decision-head').click();true`);
            check(await ev(`document.querySelector('#group-table-view .goal-decision-head').getAttribute('aria-expanded')`)!==before,at+' set heading collapses instead of selecting an obsolete mail row');
            check((await ev(`location.pathname`))==='/inbox/goals',at+' collapse keeps the list route');
            await ev(`document.querySelector('#group-table-view .gl-goal-name').click();true`);
            await waitFor(`!!document.querySelector('#inbox-page #goals-detail-title')`,at+' explicit open reaches the shared goal');
        }
    } finally { await removeBoards(ev, [B, SEED]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('goals_phone_list_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
