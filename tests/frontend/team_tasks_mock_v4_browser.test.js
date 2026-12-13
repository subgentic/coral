// The Tasks tab against team mock v4 (task #22591, UI/UX's 8 MUSTs on task #22534), at 1280 and 390: the Files column between Goal and Agent, 7 px between the avatar and the name, no Filters icon and a magnifier in the
// search box, Updated the active sort (down arrow) by default; a phone's toolbar is one row (state select, Sort, + Task: no search, no Group by), a row is three lines (title clamped to two; goal and files on one line;
// status, agent and time), and its "..." is a plain 44 px button.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const board = 'task-mock-' + Date.now().toString(36);
const T = [[412, 'Promo code validation and empty-cart states, with a title long enough to need a second and a third line on a phone', 'review_pending', 'UI Designer', 2, 104, 'Checkout flow refresh, a goal title long enough that it must stay on one line'], [415, 'Cart summary sticky footer', 'in_progress', 'API Builder', 1, 104, 'Checkout flow refresh'], [423, 'Surrogate-Key purge retry', 'pending', 'API Builder', 0, 118, 'Edge cache invalidation']]
    .map(([id, title, status, who, n, g, gt], i) => ({ id, title, status, assigned_to: who, artifact_count: n, goal_id: g, goal_title: gt, created_at: new Date(Date.now() - i * 3600e3).toISOString(), updated_at: new Date(Date.now() - i * 3600e3).toISOString() }));
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const api = (p, body) => ev(`fetch(${JSON.stringify(p)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
        assert.equal(await api(`/api/board/${board}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator' }), 200);
        for (const width of [1280, 390]) {
            try {
                await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
                await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
                await Page.navigate({ url: `${BASE}/team/${board}/tasks` }); await Page.loadEventFired(); await install(); await coralReady(ev);
                await ev(`(() => { const real = window.fetch; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href); if (/\\/api\\/board\\/[^/]+\\/tasks$/.test(p.pathname) && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify({ tasks: ${JSON.stringify(T)}, next_cursor: '' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); return real(u, o); }; window.openTeamPage(${JSON.stringify(board)}, { tab: 'tasks' }); return true; })()`);
                await waitFor(`document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]').length === 3 && (innerWidth < 600 || document.querySelector('#team-panel-tasks .ir-files'))`, 'the three tasks', 15000);
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: the rows settle after the first draw
                if (process.env.CORAL_SCREENSHOT_DIR) for (const th of ['dark', 'light']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}')`); await new Promise(r => setTimeout(r, 200)); // sleep-ok: the theme repaints
                    require('fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/tasks-${width}-${th}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                const m = await ev(`(() => { const P = document.querySelector('#team-panel-tasks'), row = P.querySelector('.list-bar-search-row'), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none', rect = e => e.getBoundingClientRect();
                    const kids = [...row.children].filter(vis).map(e => e.tagName + '.' + (e.className.split(' ').find(c => /team-tb-select|team-tb-filter|tasks-sort-select|team-tb-action|team-tb-group|list-bar-search-wrap|list-bar-toggle|team-tb-pills/.test(c)) || e.className));
                    const first = P.querySelector('.ir-row[data-task-id]'), head = [...P.querySelectorAll('.ir-head [data-col]')].map(h => h.dataset.col), ag = first.querySelector('.ir-agent'), dot = ag && ag.querySelector('.ir-agent-dot'), nm = ag && ag.querySelector('.ir-agent-name');
                    const wrap = getComputedStyle(row.querySelector('.list-bar-search-wrap'), '::before'), upd = P.querySelector('.ir-head [data-col=updated]');
                    const ctx = first.querySelector('.ir-context'), link = first.querySelector('.ir-refs .ir-link, [data-col=goal] .ir-link'), title = first.querySelector('.ir-name'), more = first.querySelector('.ir-more');
                    return { kids, head, files: [...P.querySelectorAll('.ir-row[data-task-id] [data-col=files]')].map(c => c.textContent.trim()), gap: dot && nm ? Math.round(rect(nm).left - rect(dot).right) : null, magnifier: wrap.content !== 'none' && wrap.content !== 'normal' && parseFloat(wrap.width) > 0,
                        updated: upd && (upd.getAttribute('aria-sort') || (/, (ascending|descending)$/.exec(upd.querySelector('.ir-sort')?.getAttribute('aria-label') || '') || [])[1] || null), updatedColor: upd && getComputedStyle(upd.querySelector('.ir-sort-arrow')).color, accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
                        clamp: title && getComputedStyle(title).webkitLineClamp, gapBelow: title && link ? Math.round((() => { const r = document.createRange(); r.selectNodeContents(link); return r.getBoundingClientRect().top; })() - rect(title).bottom) : null, titleH: title && Math.round(rect(title).height - parseFloat(getComputedStyle(title).paddingTop) - parseFloat(getComputedStyle(title).paddingBottom)), line: title && parseFloat(getComputedStyle(title).lineHeight), linkNowrap: link && getComputedStyle(link).whiteSpace, ctxH: ctx ? Math.round(rect(ctx).height) : 0, ctxText: ctx ? ctx.textContent : '',
                        more: more && { w: Math.round(rect(more).width), h: Math.round(rect(more).height), border: getComputedStyle(more).borderTopWidth, bg: getComputedStyle(more).backgroundColor },
                        side: [...first.querySelectorAll('.ir-side > *')].filter(vis).map(e => e.className.split(' ')[0]), sideTop: [...first.querySelectorAll('.ir-side .ir-status .chip, .ir-side .ir-agent-dot, .ir-side .ir-time')].map(e => Math.round(rect(e).top + rect(e).height / 2)), agentName: !!nm && vis(nm), scroll: document.documentElement.scrollWidth - innerWidth }; })()`);
                const refs = await ev(`Array.from(document.querySelectorAll('#team-panel-tasks .ir-row[data-task-id]')).map(r=>{const a=r.querySelector('[data-col=goal] .ir-link, .ir-refs .ir-link');return {text:a?.textContent.trim(),title:a?.title,name:a?.getAttribute('aria-label'),flag:!!a?.querySelector('.ir-flag')};})`);
                assert.deepEqual(refs.map(r=>r.text), ['#104','#104','#118'], `${width}: goal references show only the number: `+JSON.stringify(refs));
                assert.ok(refs.every((r,i)=>r.flag&&r.title===r.name&&r.title===r.text+' '+T[i].goal_title),`${width}: full goal title remains in tooltip and accessible name: `+JSON.stringify(refs));
                if (width === 1280) {
                    const d = await ev(`(() => { const P = document.querySelector('#team-panel-tasks'), c = P.querySelector('.ir-row[data-task-id] [data-col=goal] [data-goal-link]'), f = c && c.querySelector('svg.ir-flag'), b = P.querySelector('.team-tb-action'); return { flag: !!f && getComputedStyle(f).color !== getComputedStyle(c).color || !!f, flagFirst: !!c && c.firstElementChild === f, text: b.textContent.trim(), name: b.getAttribute('aria-label'), plusHidden: !!b.querySelector('[aria-hidden=true]') }; })()`);
                    assert.ok(d.flag && d.flagFirst, 'the Goal cell has the goal flag before the link text: ' + JSON.stringify(d));
                    assert.deepEqual([d.text, d.name, d.plusHidden], ['+ Task', 'New task', true], 'the primary button reads + Task, named New task, the plus aria-hidden: ' + JSON.stringify(d));
                    assert.deepEqual(m.head.filter(c => ['goal', 'files', 'agent'].includes(c)), ['goal', 'files', 'agent'], 'the Files column is between Goal and Agent: ' + JSON.stringify(m.head));
                    assert.deepEqual(m.files, ['2', '1', '—'], 'every row has a Files cell: the paperclip and the count, or a dash: ' + JSON.stringify(m.files));
                    assert.ok(m.gap >= 6 && m.gap <= 8, 'the avatar and the name are 7 px apart: ' + m.gap);
                    assert.ok(!m.kids.some(k => /list-bar-toggle/.test(k)), 'no Filters icon on the toolbar: ' + JSON.stringify(m.kids));
                    assert.ok(m.kids.some(k => /list-bar-search-wrap/.test(k)), 'the search box is still there: ' + JSON.stringify(m));
                    assert.equal(m.updated, 'descending', 'Updated is the active sort, newest first'); assert.notEqual(m.updatedColor, 'rgb(0, 0, 0)');
                } else {
                    assert.deepEqual(m.kids.map(k => k.split('.')[1]), ['team-tb-filter', 'tasks-sort-select', 'team-tb-action'], 'the phone toolbar is the State menu, the Sort menu and + Task (both menus the one outline filter control, task #24554): ' + JSON.stringify(m.kids));
                    const bar = await ev(`(() => { const r = document.querySelector('#team-panel-tasks .list-bar-search-row'); const tops = [...r.children].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)); return { tops, sort: r.querySelector('.tasks-sort-select .filter-menu-btn').textContent.replace('expand_more', '').trim(), action: r.querySelector('.team-tb-action').textContent }; })()`);
                    assert.equal(new Set(bar.tops).size, 1, 'one row: ' + JSON.stringify(bar)); assert.equal(bar.sort, 'Sort: Updated ↓'); assert.equal(bar.action, '+ Task');
                    assert.equal(m.clamp, '1', 'the title yields to inline references on one line: ' + JSON.stringify(m)); assert.ok(m.titleH <= m.line + 4, 'the title is one line: ' + m.titleH); assert.ok(m.gapBelow <= 0, 'the goal reference is on the title line: ' + JSON.stringify(m));
                    assert.equal(m.linkNowrap, 'nowrap', 'the goal link stays on one line'); assert.ok(m.ctxH <= 60 && /files?/.test(m.ctxText), 'the goal and the files share one line: ' + JSON.stringify([m.ctxH, m.ctxText]));
                    assert.ok(m.agentName, 'the agent shows its name'); assert.ok(Math.abs(m.sideTop[0] - m.sideTop[1]) <= 4 && m.sideTop[2] < m.sideTop[1], 'the status and agent share the third line, the time is pinned top right (Rows 4): ' + JSON.stringify(m.sideTop));
                    assert.ok(m.more.w >= 44 && m.more.h >= 44 && m.more.border === '0px' && m.more.bg === 'rgba(0, 0, 0, 0)', 'the dots are a plain 44 px button: ' + JSON.stringify(m.more));
                    assert.ok(m.scroll <= 1, 'no sideways scroll');
                }
                console.log(`PASS ${width}: the Tasks tab matches mock v4`);
            } catch (e) { failures.push(width + ': ' + e.message); console.error(failures.at(-1)); }
        }
        assert.deepEqual(failures, []);
    } finally { await removeBoards(ev, [board]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
