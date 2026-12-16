// #22094 replaces inline file decision footers with one file opener and hover-only row highlight.
// Retain keyboard access, no layout movement, elapsed time, skip link, containment at 200%, and wrapping long answer controls (in the question the row opens: its choices are not on the row, task #27128). Review decisions are covered through the viewer by needs_actions_b.
// Needs you rows on a computer are cards (#15162, the Operator's approved bottom-row layout; it replaces #11669's hover-only actions): the item and its words on top, then ONE line along the bottom with how long it has
// waited at the left and the buttons at the right, always drawn (a pointer's hover changes nothing, a keyboard user finds them without hovering). Every row has the same shape whatever its kind: no column header that
// comes and goes. Review rows (one read) stubbed in the page. 1440, 1280 and 1024 with a mouse. Drives Chrome over CDP through agent_view_harness.js.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    const team = 'hover-' + Date.now().toString(36);
    const check = require('./helpers/browser_check')(failures);
    const T = '#group-table-view';
    const shot = require('./helpers/browser_shot')(Page);
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-needs-filters', JSON.stringify({ sort: 'oldest' }));` });
        for (const [w, h, mobile] of [[1440, 800, false], [1280, 800, false], [1024, 800, false], [800, 800, false]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`fetch('/api/board/${team}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Plan Writer', job_title: 'Writer' }) }).then(r => r.status)`);
            await ev(`(() => { const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0');
                const item = (i, tags) => ({ id: hex(i), name: 'plan-' + i + '.md', media_type: 'text/markdown', size: 30, created_at: new Date(Date.now() - (9 - i) * 60000).toISOString(), source: 'upload', available: true, tags, produced_by: 'Plan Writer', review_question: 'Ship plan ' + i + '?' });
                const items = [item(1, ['for review']), item(2, ['for review', 'read']), item(3, ['for review'])];
                window.fetch = (url, opts = {}) => { const reviewPageURL = new URL(String(url), location.href), reviewPage = reviewPageURL.pathname === '/api/team-artifacts' ? window.__reviewFixturePage(reviewPageURL, location.href, {'${team}': items}) : null; if (reviewPage) return json(reviewPage); const u = window.__reviewFixtureURL(String(url), location.origin);
                    if ((opts.method || 'GET') === 'GET' && u.pathname === '/api/board/${team}/artifacts') return json({ project: '${team}', artifacts: items.filter(a => !u.searchParams.has('tag') || a.tags.includes(u.searchParams.get('tag'))), has_more: false });
                    return original(url, opts); };
                return true; })()`);
            await ev(`(() => { const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify([{ board: '${team}', kind: 'ask', id: 71, asker: 'Lead', text: 'Which port should the test server use for the integration run, and should it be the same one the dashboard is on? Say which, and why.', buttons: ['Request changes here', 'Ask the author a question', 'Open the whole plan', 'Use the dashboard port'].map((label, i) => ({ id: i + 1, label, action: 'reply', state: 'pending' })), at: new Date(Date.now() - 300000).toISOString() }]), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-row').length >= 3 && !!document.querySelector('${T} .nl-row .inbox-answers, ${T} .nl-row [data-on-click*="ask"], ${T} .nl-row button')`, at + 'the review rows and the question', 15000);
            await ev(framesJs(4));
            await ev(`(() => { const st = document.createElement('style'); st.textContent = '*, *::before, *::after { transition: none !important; }'; document.head.append(st); return true; })()`);
            const card = n => ev(`(() => { const row = [...document.querySelectorAll('${T} .nl-file')].find(r => r.textContent.includes('plan-${n}.md')), r = row.getBoundingClientRect(), open = row.querySelector('.nl-file-open'), b = open.getBoundingClientRect(), when = row.querySelector('.nl-when'); return { shown: open.getClientRects().length > 0, inside: b.left >= r.left - 1 && b.right <= r.right + 1, waited: /ago$/.test(when.textContent), tab:open.tabIndex, top:Math.round(r.top),height:Math.round(r.height), inlineDecisions:!!row.querySelector('.inbox-review-actions') }; })()`);
            await client.Input.dispatchMouseEvent({type:'mouseMoved',x:5,y:5}); await ev(framesJs(3));
            const rows = [await card(1),await card(2),await card(3)];
            check(rows.every(r=>r.shown&&r.inside&&r.waited&&r.tab===0&&!r.inlineDecisions),at + 'each file has one keyboard-accessible opener and its time; decisions belong to the viewer: '+JSON.stringify(rows));
            const hover = await ev(`(() => { const r=document.querySelector('${T} .nl-file').getBoundingClientRect();return{x:r.left+40,y:r.top+10}; })()`);
            await client.Input.dispatchMouseEvent({type:'mouseMoved',...hover});await ev(framesJs(3));
            const over=[await card(1),await card(2),await card(3)];
            check(JSON.stringify(rows)===JSON.stringify(over),at + 'file hover changes no row geometry or action availability');
            check(await ev(`document.querySelectorAll('${T} thead').length===0`),at + 'no obsolete table headings');
            const skip = await ev(`(() => { const a = document.querySelector('#group-table-view .skip-link'); if (!a) return null; a.click(); const f = document.activeElement; return { text: a.textContent, inRow: !!f.closest('.nl-row'), tag: f.tagName }; })()`);
            check(skip && skip.inRow && /Skip to the list/.test(skip.text), at + 'a skip link before the filters puts the keyboard on the first row\'s buttons (walk 7 M3): ' + JSON.stringify(skip));
            // every kind of row keeps its buttons inside its card, at this width and at 200% text, and the page does not scroll sideways (the old column sweep, #15162)
            for (const big of [false, true]) {
                await ev(`document.documentElement.style.fontSize = '${big ? '200%' : ''}'; true`); await ev(framesJs(4));
                const fit = await ev(`(() => { const rows = [...document.querySelectorAll('${T} .nl-row')]; return { rows: rows.length, bad: rows.map(tr => { const r = tr.getBoundingClientRect(); return [...tr.querySelectorAll('button')].filter(b => b.getClientRects().length).filter(b => { const x = b.getBoundingClientRect(); return x.right > r.right + 1 || x.left < r.left - 1; }).length; }).reduce((a, b) => a + b, 0), over: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                check(fit.rows >= 3 && fit.bad === 0 && !fit.over, at + (big ? 'at 200% text ' : '') + 'every row\'s buttons are inside its card and nothing is wider than the screen: ' + JSON.stringify(fit));
            }
            await ev(`document.documentElement.style.fontSize = ''; true`); await ev(framesJs(4));
            // Four answer targets exceed the actual full-width choice line (#23568), so wrapping is exercised at every width; file decisions moved to the viewer. A question's choices are in the
            // question it opens, not on its row (task #27128): Answer opens it, and its four long choices wrap inside the dialog.
            const DLG = `document.querySelector('dialog.inbox-ask-dialog[open]')`;
            await ev(`document.querySelector('${T} button[aria-label="Answer the question of Lead"]').click(); true`);
            await waitFor(`!!${DLG}?.querySelector('.inbox-ask-offers-list button')`, at + 'Answer opens the question with its choices', 6000); await ev(framesJs(3));
            const many = await ev(`(() => { const d=${DLG},list=d.querySelector('.inbox-ask-offers-list'),buttons=[...list.querySelectorAll('button')].filter(b=>b.getClientRects().length);const minimum=Math.ceil(list.getBoundingClientRect().width/3);for(const b of buttons)b.style.minWidth=minimum+'px';const r=d.getBoundingClientRect();return{n:buttons.length,out:buttons.filter(b=>{const x=b.getBoundingClientRect();return x.right>r.right+1||x.left<r.left-1;}).length,over:document.documentElement.scrollWidth>innerWidth+1,rowsOfButtons:new Set(buttons.map(b=>Math.round(b.getBoundingClientRect().top))).size};})()`);
            await ev(`${DLG}?.close(); true`);
            check(many.n>=4&&many.out===0&&!many.over,at + 'long answer controls wrap inside the opened question: '+JSON.stringify(many));
            if(w===800)check(many.rowsOfButtons>=2,at + 'narrow desktop wraps long answers');
            await ev(`document.documentElement.style.fontSize = ''; true`);
            await shot(`needs-card-rows-${w}`);
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('needs_card_rows_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
