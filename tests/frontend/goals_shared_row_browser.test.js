// The Goals folder on the shared Inbox row (goal #347, task #22407, the approved mock v4 "Unified Row Grammar"): a goal row carries "N/M tasks done" left of its team, a "Done when" strip
// opens under it, its tasks sit one level in and their files and questions two (30 px a level at a mouse), the team is the goal's alone, a collapsed goal draws only its row. Flat tasks lists
// every task at depth 0 with its team on each row and its goal in the context line. At 1280 the columns line up and a hover swaps Status and Time only; at 390 the strip carries Prog.
// Real goals and tasks on a throwaway board, files and questions stubbed on top. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { assertContextNumbers } = require('./helpers/context_numbers');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const M = require('./helpers/inbox_row_measure');
const team = 'grow-' + Date.now().toString(36);
// Measure glyph ranges, not transparent link padding extending beyond the wrapper.
const TEXT_BOUNDS = `(scope => [...document.querySelectorAll(scope + ' .ir-row .ir-title, ' + scope + ' .ir-row .ir-context')].flatMap(n => {
    const box = n.getBoundingClientRect(), walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), bad = []; let text;
    while ((text = walker.nextNode())) { if (!text.textContent.trim()) continue; const range = document.createRange(); range.selectNodeContents(text);
        for (const r of range.getClientRects()) if (r.width && r.height && (r.top < box.top - 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.right > box.right + 1)) bad.push({ cls: n.className, text: text.textContent, box: [box.left, box.top, box.right, box.bottom], glyph: [r.left, r.top, r.right, r.bottom] });
    } return bad;
}))`;


(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const { Input } = client;
    const shot = require('./helpers/scene_shots')(Page);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const post = (path, body, method = 'POST') => ev(`fetch('/api/board/${team}${path}',{method:'${method}',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.removeItem('coral-goals-flat'); } catch (e) {}` });
        let G = null;
        for (const [w, h, mobile] of [[1280, 1300, false], [390, 2400, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!G) {
                for (const who of ['Orchestrator', 'Release Pilot', 'UI Dev', 'API Builder', 'Designer']) assert.equal((await post('/subscribe', { subscriber_id: who, job_title: who })).status, 200, `${who} joins`);
                G = {};
                for (const [k, title, driver] of [['a', 'Checkout flow refresh for Q4 launch', 'Orchestrator'], ['b', 'Usage alerts and billing webhooks', 'Release Pilot']]) {
                    const r = await post('/goals', { subscriber_id: 'Operator', title, outcome: 'x', done_when: `${title} is live and the checks are green`, driver });
                    assert.ok(r.body.id > 0, `goal ${k} created ` + JSON.stringify(r)); G[k] = r.body.id;
                }
                for (const [goal, title, who] of [['a', 'real one', 'UI Dev'], ['a', 'real two', 'API Builder'], ['a', 'real three', 'Designer'], ['b', 'real four', 'Release Pilot']]) assert.ok((await post('/tasks', { subscriber_id: 'Operator', title, goal_id: G[goal], assigned_to: who, description: 'x' })).status < 300, 'task created'); // the rollup counts real tasks; the rows below are stubbed
                G.t = { review: 412, active: 415, done: 418, blocked: 389 };
            }
            await ev(`(() => { const hex = n => n.toString(16).padStart(64, '0'), ago = m => new Date(Date.now() - m * 60000).toISOString();
                const file = (n, name, m, goal, task, who, q) => ({ id: hex(n), name, media_type: /html$/.test(name) ? 'text/html' : 'text/markdown', size: 30, created_at: ago(m), task_id: task, source: 'upload', available: true, produced_by: who, tags: ['for review'], review_question: q, uri: 'coral://artifacts/' + hex(n), goal_id: goal, version: n === 1 ? 3 : 1 });
                const items = [file(1, 'checkout-mock-v3.html', 22, ${G.a}, ${G.t.review}, 'UI Dev', 'Updated cart totals bar at 390px. OK to ship?'), file(2, 'empty-cart-copy.md', 60, ${G.a}, ${G.t.done}, 'Designer', 'Do you approve the three short empty-state variants?')];
                const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => { const u = new URL(String(url), location.href);
                    if (u.pathname === '/api/board/${team}/tasks' && u.searchParams.get('goal')) { const mk = (id, title, status, who, minutes) => ({ id, title, status, assigned_to: who, updated_at: ago(minutes), created_at: ago(minutes + 60) });
                        return json({ tasks: u.searchParams.get('goal') === '${G.a}' ? [mk(${G.t.review}, 'Cart summary responsive layout', 'review_pending', 'UI Dev', 14), mk(${G.t.active}, 'Promo code validation error states', 'in_progress', 'API Builder', 31), mk(${G.t.done}, 'Copy pass for empty cart screen', 'completed', 'Designer', 70)] : [mk(${G.t.blocked}, 'Rotate webhook signing key schedule', 'blocked', 'Release Pilot', 48)], next_cursor: '' }); }
                    if (u.pathname === '/api/operator-asks') return json(u.searchParams.get('state') === 'answered' ? { asks: [], next_cursor: '' } : [{ board: '${team}', kind: 'ask', id: 41, asker: 'Orchestrator', text: '@Operator Keep guest checkout enabled on the new mobile drawer?', at: ago(14), goal_id: ${G.a}, task_id: ${G.t.review} }]);
                    if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items.filter(a => String(a.goal_id) === u.searchParams.get('goal')), has_more: false, next_cursor: '' });
                    return R(url, opts); }; return true; })()`);
            await ev(`(async () => { window.switchNavTab('hub-inbox'); const m = await import(${S} + 'inbox_tab.js'); await m.selectInboxTab('goals'); return true; })()`);
            await waitFor(`document.querySelectorAll('${T} .ir-goal').length >= 2`, `${at}two goal rows`, 20000);
            await waitFor(`document.querySelectorAll('${T} .ir-task').length >= 4`, `${at}the tasks of the open goals`, 20000);
            await ev(framesJs(6));
            const rest = await ev(M.readRowsJs(T)), goals = rest.filter(r => /ir-goal/.test(r.cls)), tasks = rest.filter(r => /ir-task/.test(r.cls)), subs = rest.filter(r => /gl-subject/.test(r.cls));
            assert.ok(goals.length >= 2 && tasks.length >= 4 && subs.length >= 3, `${at}goals, tasks and their files and questions are rows ` + JSON.stringify(rest.map(r => [r.cls.split(' ')[1], r.title])));
            const A = String(G.a);
            // Prog on the goal row, left of its team; none on a task or a file
            assert.ok(await ev(`/^\\d+\\/\\d+ tasks done$/.test(document.querySelector('${T} .ir-goal .ir-prog')?.textContent || '')`), `${at}a goal with tasks says N/M tasks done`);
            assert.equal(await ev(`document.querySelectorAll('${T} .ir-row:not(.ir-goal) .ir-prog').length`), 0, `${at}no progress on a task or a file`);
            if (!mobile) assert.ok(await ev(`(() => { const g = document.querySelector('${T} .ir-goal'), p = g.querySelector('.ir-prog').getBoundingClientRect(), t = g.querySelector('.ir-team').getBoundingClientRect(); return p.right <= t.left + 1; })()`), `${at}Prog sits left of Team`);
            // the Done when strip under an open goal; a collapsed goal draws only its row
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-group:not([hidden]) > .ir-brief')].every(b => /^Done when: /.test(b.textContent)) && document.querySelectorAll('${T} .ir-group:not([hidden]) > .ir-brief').length >= 1`), `${at}the Done when strip opens each goal`);
            // team: the goal row only; the rows under it inherit it
            assert.ok(goals.every(g => g.team != null || mobile), `${at}each goal row shows its team`);
            assert.equal(await ev(`document.querySelectorAll('${T} .ir-group .ir-team').length`), 0, `${at}the rows under a goal have no team of their own`);
            assert.ok(tasks.every(t => t.depth === 1) && subs.every(s => s.depth === 2 || s.depth === 1), `${at}tasks one level in, files and questions two (or one under the goal) ` + JSON.stringify(rest.map(r => [r.title, r.depth])));
            if (!mobile) {
                M.assertLinedUp(rest, at); M.assertBodyCap(rest, at); M.assertRowNames(rest, at);
                M.assertSameHeight(rest, at); // task #22901: the third line is always there
                for (const sel of ['.ir-goal', '.ir-task', '.gl-subject.ir-question', '.gl-subject.ir-item']) await M.assertHover({ ev, Input, framesJs, scope: T, sel, rest, at });
                await M.assertFocusSwap({ ev, Input, framesJs, scope: T, sel: '.ir-task', rest, at });
            } else { M.assertPhoneStrip(rest, at); assert.ok(await ev(`(() => { const ms = document.getElementById('main-stage'); return ms.scrollWidth <= ms.clientWidth; })()`), `${at}no sideways scroll`); }
            // the mock's own look (task #22472, Gemini's MUSTs): done-when strip, progress, the card's lines and corners, titles at rest, hover buttons, the toolbar's controls
            assert.ok(await ev(`(() => { const bs = [...document.querySelectorAll('${T} .ir-group:not([hidden]) > .ir-brief')]; return bs.length > 0 && bs.every(b => { const s = b.querySelector('strong'); return s?.textContent === 'Done when:' && getComputedStyle(s).fontWeight >= 600 && parseFloat(getComputedStyle(b).borderTopWidth) === 1 && parseFloat(getComputedStyle(b).paddingTop) >= 6; }); })()`), `${at}the Done when strip has a line over it and a bold label`);
            assert.ok(await ev(`(() => { const g = document.querySelector('${T} .ir-goal'), p = g.querySelector('.ir-prog'), bar = getComputedStyle(p, '::before'), b = p.querySelector('b'); return getComputedStyle(b).fontWeight >= 600 && parseFloat(bar.height) === 5 && /ir-prog-(blue|amber|green)/.test(p.className) && getComputedStyle(p).getPropertyValue('--ir-bar').trim() !== ''; })()`), `${at}progress: N/M bold, a 5 px bar in the goal's tone`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-item .ir-title')].every(t => t.querySelector('[data-ir-ctl=open]')) && [...document.querySelectorAll('${T} .ir-item .ir-ver')].some(v => /^version 1$/.test(v.textContent.trim()))`), `${at}a file's title stays clickable (no coral:// href) and a first version says 'version 1'`);
            assert.ok(await ev(`(() => { const p = document.querySelector('${T} .ir-goal .ir-prog'), b = p.querySelector('b'), r = document.createRange(); r.setStartAfter(b); r.setEndAfter(p.lastChild); return r.getBoundingClientRect().left - b.getBoundingClientRect().right < 6; })()`), `${at}'tasks done' sits one space from N/M, not a 6 px gap`);
            if (mobile) assert.ok(await ev(`(() => { const bar = document.querySelector('.goals-view-switch').closest('.list-bar-search-row, .list-bar') || document.body; return [...bar.querySelectorAll('.goals-view-switch, .goals-fold-all, .team-tb-action')].every(n => n.getBoundingClientRect().left >= 0 && n.getBoundingClientRect().right <= innerWidth) && document.querySelector('${T}').getBoundingClientRect().left <= 14; })()`), `${at}the phone toolbar is inside the viewport and the list has the 12 px edge`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-team .team-label-link')].every(l => getComputedStyle(l).textOverflow === 'ellipsis' && getComputedStyle(l).overflow === 'hidden')`), `${at}a team name ends in an ellipsis at every width`);
            assert.ok(await ev(`(() => { const h = n => Math.round(document.querySelector(n).getBoundingClientRect().height); return h('.goals-view-switch') === h('.goals-fold-all'); })()`), `${at}View and Collapse all are one height`);
            if (mobile) assert.ok(await ev(`(() => { const g = document.querySelector('${T} .ir-goal'), p = g.querySelector('.ir-prog'), t = g.querySelector('.ir-team'), r = document.createRange(); r.selectNodeContents(p); return r.getBoundingClientRect().right <= p.getBoundingClientRect().right + 0.5 && t.getBoundingClientRect().left - p.getBoundingClientRect().right >= 4; })()`), `${at}on a phone 'tasks done' ends inside its box, with a gap before the team link`);
            if (mobile) assert.ok(await ev(`(() => { const w = parseFloat(getComputedStyle(document.querySelector('${T} .ir-goal .ir-prog'), '::before').width); return w <= 18 && w >= 6; })()`), `${at}the phone's bar is compact`);
            assert.equal(await ev(`(() => { const f = document.querySelector('${T} .ir-list > :first-child > .ir-row:first-child, ${T} .ir-list > .ir-row:first-child'); return getComputedStyle(f).borderTopWidth; })()`), '0px', `${at}the card's first row draws no second top line`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .gl-task, ${T} .gl-subject')].every(r => getComputedStyle(r).borderTopLeftRadius === '0px' && getComputedStyle(r).borderBottomRightRadius === '0px')`), `${at}middle rows are square`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-task .ir-name')].every(n => getComputedStyle(n).textDecorationLine === 'none')`), `${at}a title is not underlined at rest`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-goal .ir-team .team-label-link')].every(n => getComputedStyle(n).textDecorationLine === 'underline')`), `${at}a goal's team link is underlined: one rule for links`);
            if (mobile) {
                await shot('goals-phone-text-bounds');
                assert.deepEqual(await ev(`${TEXT_BOUNDS}('${T}')`), [], `${at}title and context text ranges fit inside their wrappers`);
                const mutant = await ev(`(() => { const n = document.querySelector('${T} .ir-goal .ir-title'), style = n.getAttribute('style'); try { n.style.maxHeight = '1px'; n.style.overflow = 'hidden'; return ${TEXT_BOUNDS}('${T}'); } finally { if (style === null) n.removeAttribute('style'); else n.setAttribute('style', style); } })()`);
                assert.ok(mutant.length > 0, `${at}a real max-height clip must fail the text-range guard`);
                console.log('MUTANT expected FAIL: phone title max-height:1px clips text: ' + JSON.stringify(mutant));
            }
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-task a.ir-name, ${T} .ir-task button.ir-name')].every(n => n.getBoundingClientRect().height >= 44)`), `${at}a title is a 44 px tap target on a phone`);
            if (!mobile) assert.ok(await ev(`(() => { const a = document.querySelector('${T} .ir-task .ir-actions .btn') || document.querySelector('${T} .ir-actions .btn'); const cs = getComputedStyle(a.parentElement); return !a || (cs.overflowX === 'visible' && parseFloat(getComputedStyle(a).height) === 28 && parseFloat(getComputedStyle(a).borderTopWidth) === 1); })()`), `${at}hover buttons are whole 28 px bordered buttons, not clipped`);
            assert.ok(await ev(`(() => { const b = document.querySelector('${T} .ir-goal .ir-fold'); b.setAttribute('aria-expanded', 'false'); const ok = getComputedStyle(b).transform === 'none' && getComputedStyle(b.querySelector('svg')).transform !== 'none'; b.setAttribute('aria-expanded', 'true'); return ok; })()`), `${at}a folded goal turns its arrow, not its button`);
            assert.ok(!(await ev(`[...document.querySelectorAll('${T} .ir-question .ir-name')].some(n => /@Operator/.test(n.textContent))`)) && await ev(`[...document.querySelectorAll('${T} .ir-question .ir-name')].some(n => /Keep guest checkout/.test(n.textContent))`), `${at}a question's title leaves out '@Operator '`);
            assert.ok(await ev(`(() => { const v = document.querySelector('.goals-view-switch'), f = document.querySelector('.goals-fold-all'); return parseFloat(getComputedStyle(v).borderTopWidth) >= 1 && !f.hidden && /^(Collapse|Expand) all$/.test(f.querySelector('.fold-all-label')?.textContent || ''); })()`), `${at}View is a bordered control and Collapse all / Expand all is worded`);
            if (mobile) assert.ok(await ev(`(() => { const g = document.querySelector('${T} .ir-goal'), m = g.querySelector('.ir-more').getBoundingClientRect(), f = g.querySelector('.ir-fold').getBoundingClientRect(), side = g.querySelector('.ir-side'); return Math.round(m.top) === Math.round(f.top) && m.right <= f.left + 0.5 && side.scrollWidth <= side.clientWidth + 1; })()`), `${at}on a phone the goal's ⋯ and ▾ sit on one line side by side and the strip does not overflow`);
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('${T} .ir-more')].every(b => getComputedStyle(b).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(b).borderTopColor === 'rgba(0, 0, 0, 0)')`), `${at}a phone's ⋯ is a bare 44 px target, no fill or ring`);
            // collapse the first goal: its group is hidden, its row stays; the fold button says what it does
            await ev(`document.querySelector('${T} .ir-goal .ir-context').click(); true`);
            assert.ok(await ev(`document.querySelector('${T} .ir-goal .ir-fold').getAttribute('aria-expanded') === 'false'`), `${at}a click on the goal's context line folds it`);
            await ev(`document.querySelector('${T} .ir-goal .ir-context').click(); true`);
            assert.ok(await ev(`document.querySelector('${T} .ir-goal .ir-fold').getAttribute('aria-expanded') === 'true'`), `${at}a second click on the context line unfolds it`);
            await ev(`document.querySelector('${T} .ir-goal .ir-fold').click(); true`);
            assert.ok(await ev(`(() => { const g = document.querySelector('${T} .ir-goal'), b = g.querySelector('.ir-fold'), grp = document.getElementById(b.getAttribute('aria-controls')); return b.getAttribute('aria-expanded') === 'false' && !!grp && grp.hidden && /^Expand/.test(b.getAttribute('aria-label')); })()`), `${at}a collapsed goal draws only its row`);
            await ev(`document.querySelector('${T} .ir-goal .ir-fold').click(); true`);
            for (const theme of ['dark', 'light']) { await swapTheme(ev, theme); await waitFor(`document.getAnimations().every(a => a.playState !== 'running')`, 'drawn', 5000); await shot(`goals-shared-row-${w}-${theme}`); } await swapTheme(ev, 'light');
            // Flat tasks: every task at depth 0, its team on each row and its goal in the context line
            await ev(`(() => { const s = document.getElementById('inbox-goals-view'); s.value = 'flat'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); // View's panel picks the view (task #22678; was: View toggled it)
            await waitFor(`document.querySelectorAll('${T} .goal-decision-flat .ir-task').length >= 4`, `${at}Flat tasks lists every task`, 15000); await ev(framesJs(4));
            const flat = await ev(M.readRowsJs(`${T} .goal-decision-flat`));
            assert.ok(flat.every(r => r.depth === 0 && /ir-task/.test(r.cls)), `${at}every flat row is a task at depth 0`);
            if (!mobile) assert.ok(flat.every(r => r.team != null), `${at}every flat row names its team`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-task')].every(r => /#\\d+/.test(r.querySelector('.ir-refs')?.textContent || ''))`), `${at}each flat task links its goal in the context line`);
            if (!mobile) M.assertLinedUp(flat, `${at}flat: `); else M.assertPhoneStrip(flat, `${at}flat: `);
            if (mobile) assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-refs .ir-link')].every(n => n.getBoundingClientRect().height >= 44)`), `${at}a goal link in a context line is a 44 px tap target on a phone`);
            assert.ok(await ev(`document.querySelector('.goals-fold-all').hidden`), `${at}nothing folds in Flat tasks, so Collapse all is hidden`);
            assert.ok(await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-link .ir-flag')].every(f => { const p = document.createElement('i'); p.style.color = 'var(--text-muted)'; document.body.append(p); const want = getComputedStyle(p).color; p.remove(); return getComputedStyle(f).color === want; })`) && await ev(`[...document.querySelectorAll('${T} .goal-decision-flat .ir-task')].some(r => r.querySelector('.ir-flag'))`), `${at}each flat task's goal flag shares the muted reference colour`);
            await assertContextNumbers(ev, `goals flat ${w}`, { need: 1 });
            await shot(`goals-flat-tasks-${w}-light`);
            await ev(`(() => { const s = document.getElementById('inbox-goals-view'); s.value = 'nested'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelectorAll('${T} .ir-goal').length >= 2 && !document.querySelector('${T} .goal-decision-flat:not([hidden])')`, `${at}back to Nested`, 8000);
            console.log(`ok ${w}`);
        }
        console.log('PASS Goals on the shared row: Prog left of Team, the Done when strip, three levels lined up, the team on the goal only, a collapsed goal, Flat tasks, a phone strip');
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
