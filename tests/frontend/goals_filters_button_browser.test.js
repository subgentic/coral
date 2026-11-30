// Task #22888 (the Operator, 2026-11-30: "In the goals, we should use the filter button to show the filters. Clicking on the view is confusing to expand that"). The Goals toolbar has the shared list bar's
// Filters button, as Saved, Activity and Needs you do: it opens the panel (State, Team, Driver ...) and carries the count of filters on. View is only the view choice, its own menu (Nested or Flat tasks), and
// clicking it never opens the filters. The chip of a filter on (Team: ...) stays in the row, as Saved's does. A phone's row stays inside its 12 px gutter. 1280 and 390, dark and light;
// CORAL_SCREENSHOT_DIR saves each Goals toolbar beside Saved's (taken before the checks, so a run on the old build gives the "before" shots). Goals are stood in at GET /api/goals; the saved messages are real.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

const TEAM = 'gfb-' + Date.now().toString(36);
const GOALS = [
    { id: 104, board_id: TEAM, title: 'Checkout flow refresh for Q4 launch', outcome: 'Checkout is live', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-25T10:00:00Z', rollup: { done: 3, active: 1, blocked: 0, queued: 1 } },
    { id: 108, board_id: TEAM, title: 'Offline draft sync for mobile app', outcome: 'Offline edits merge', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-24T10:00:00Z', rollup: { done: 2, active: 1, blocked: 0, queued: 1 } },
    { id: 97, board_id: TEAM, title: 'Usage alerts and billing webhooks', outcome: 'Alerts are live', state: 'blocked', driver: 'Orchestrator', updated_at: '2026-10-23T10:00:00Z', rollup: { done: 2, active: 0, blocked: 1, queued: 0 } },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return;
        const r = await ev(`(() => { const t = document.querySelector('#group-table-view .inbox-folder-toolbar'); if (!t) return null; const b = t.getBoundingClientRect(); return { x: 0, y: Math.max(0, b.top - 12), width: innerWidth, height: Math.min(innerHeight, b.height + 24 + (document.querySelector('#group-table-view .list-bar-menu:not([hidden])')?.getBoundingClientRect().height || 0)) }; })()`);
        fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', ...(r ? { clip: { ...r, scale: 1 } } : {}) })).data, 'base64')); };
    const ROW = '#group-table-view .inbox-folder-toolbar .list-bar-search-row';
    let savedIds = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, theme] of [['1280-dark', 1280, 900, false, 'dark'], ['1280-light', 1280, 900, false, 'light'], ['390-dark', 390, 844, true, 'dark'], ['390-light', 390, 844, true, 'light']]) {
            const at = `${label}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            if (!savedIds.length) { // two saved board messages (invented words), for the Saved toolbar beside Goals
                for (const [n, from, words] of [[1, 'Orchestrator', 'Ship the checkout refresh behind the flag first.'], [2, 'QA Engineer', 'The offline sync passes on the slow network profile.']]) {
                    const m = await api('POST', `/api/board/${TEAM}/messages`, { subscriber_id: from, content: words }); assert.equal(m.status, 200, JSON.stringify(m));
                    const s = await api('POST', '/api/saved', { agent_type: 'claude', said_at: `2026-10-2${n}T08:00:00Z`, kind: 'board', ref: TEAM, key: String(m.body.id), title: TEAM, snippet: words, author: from }); assert.ok(s.status < 300, JSON.stringify(s));
                    savedIds.push(s.body?.id);
                }
            }
            await ev(`(() => { ['coral-inbox-goals-filters', 'coral-goals-flat', 'coral-inbox-saved-filters'].forEach(k => localStorage.removeItem(k));
                const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } })), goals = ${JSON.stringify(GOALS)};
                window.fetch = (url, opts = {}) => { const p = new URL(String(url), location.href);
                    if (/^\\/api\\/goals$/.test(p.pathname)) { const states = p.searchParams.get('state'); return json({ goals: goals.filter(g => states ? states.split(',').includes(g.state) : !['done', 'dropped'].includes(g.state)) }); }
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);

            // Saved, with a Type chip: the toolbar Goals is compared with
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('saved')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length >= 2`, `${at}the Saved list`, 15000);
            await ev(`import(${S} + 'saved.js').then(m => m.setSavedFilters({ ...m.savedFiltersNow(), kind: 'board' })).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-chip')`, `${at}Saved's chip`, 8000);
            const savedChipInRow = await ev(`[...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .list-bar-search-row .list-bar-chip-text')].some(c => c.getClientRects().length > 0)`);
            await shot(`saved-toolbar-${label}`);

            // Goals, with a Team filter on
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('goals')).then(() => true)`);
            await waitFor(`document.querySelectorAll('.goal-decision-title').length >= 2 && !!document.querySelector('#group-table-view .goals-view-switch') && !!document.getElementById('inbox-goals-toggle')`, `${at}the goals and their toolbar`, 15000);
            await ev(`(() => { const t = document.getElementById('inbox-goals-toggle'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); return true; })()`);
            await waitFor(`!!document.getElementById('inbox-goals-team') && document.getElementById('inbox-goals-team').getClientRects().length > 0`, `${at}the Team field`, 5000);
            await ev(`(() => { const s = document.getElementById('inbox-goals-team'); s.value = ${JSON.stringify(TEAM)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`[...document.querySelectorAll('#group-table-view .inbox-folder-toolbar .list-bar-chip-text')].some(c => /^Team:/.test(c.textContent))`, `${at}the Team chip`, 8000);
            await ev(`(() => { const t = document.getElementById('inbox-goals-toggle'); if (t.getAttribute('aria-expanded') === 'true') t.click(); return true; })()`);
            await waitFor(`document.getElementById('inbox-goals-toggle').getAttribute('aria-expanded') !== 'true'`, `${at}the panel shuts`, 5000);
            await shot(`goals-toolbar-${label}`);

            const bar = await ev(`(() => { const row = document.querySelector('${ROW}'), t = document.getElementById('inbox-goals-toggle'), v = document.querySelector('#group-table-view .goals-view-switch'), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                const badge = e => { const b = e && e.querySelector('.display-badge'); return vis(b) ? b.textContent.trim() : null; }, r = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right) }; };
                return { filters: vis(t) && row.contains(t), sameAsView: t === v, filtersWords: (t.innerText || '').replace(/\\s+/g, ' ').trim(), filtersName: t.getAttribute('aria-label') || '', filtersBadge: badge(t), viewBadge: badge(v), view: (v.innerText || '').replace(/\\s+/g, ' ').trim(),
                    chipInRow: [...row.querySelectorAll('.list-bar-chip-text')].some(c => vis(c) && /^Team:/.test(c.textContent)), out: [...row.querySelectorAll('input, button, select')].filter(vis).filter(c => { const b = r(c); return b.l < ${mobile ? 12 : 0} || b.r > innerWidth - ${mobile ? 12 : 0}; }).map(c => (c.getAttribute('aria-label') || c.textContent).trim().slice(0, 24) + ' ' + JSON.stringify(r(c))),
                    over: document.documentElement.scrollWidth - innerWidth }; })()`);
            assert.ok(bar.filters && !bar.sameAsView, `${at}Goals has the list bar's own Filters button in its row, not View: ${JSON.stringify(bar)}`);
            assert.ok(/Filters/.test(bar.filtersName) && (mobile || /Filters/.test(bar.filtersWords)), `${at}the Filters button says Filters (its word at a mouse, as Saved's; its name on a phone's icon): ${JSON.stringify(bar)}`);
            assert.equal(bar.filtersBadge, '1', `${at}the count of filters on is on Filters: ${JSON.stringify(bar)}`);
            assert.ok(bar.viewBadge === null && /^View: Nested/.test(bar.view), `${at}View names the view and carries no filter count: ${JSON.stringify(bar)}`);
            assert.equal(bar.chipInRow, savedChipInRow, `${at}the Team chip is where Saved shows its chip (${savedChipInRow ? 'in the row' : 'not in the row on a phone'}): ${JSON.stringify(bar)}`);
            if (!mobile) { const at3 = await ev(`(() => { const row = document.querySelector('${ROW}'), R = e => e.getBoundingClientRect(), t = R(document.getElementById('inbox-goals-toggle')), f = R(row.querySelector('.goals-fold-all')), n = R(row.querySelector('.team-tb-action')), v = R(document.querySelector('#group-table-view .goals-view-switch'));
                return { afterView: Math.round(t.left - v.right), fromNew: Math.round(t.left - n.right), foldBeforeNew: n.left > f.right, newEdge: Math.round(row.getBoundingClientRect().right - n.right) }; })()`);
                assert.ok(at3.fromNew < 0 && at3.foldBeforeNew && Math.abs(at3.newEdge) <= 1, `${at}Filters follows View, left-aligned after the search, as on every Inbox view; Collapse all and New goal keep the row's right edge (task #23103): ${JSON.stringify(at3)}`); }
            assert.deepEqual(bar.out, [], `${at}every control is inside the ${mobile ? '12 px gutter' : 'screen'}`);
            assert.ok(bar.over <= 0, `${at}no sideways scroll (${bar.over} px)`);

            // View: its own menu; the Filters panel stays shut
            await ev(`document.querySelector('#group-table-view .goals-view-switch').click(); true`);
            await waitFor(`!!document.getElementById('inbox-goals-view-menu') && !document.getElementById('inbox-goals-view-menu').hidden`, `${at}View opens its own menu`, 5000);
            const viewOpen = await ev(`({ panel: !document.getElementById('inbox-goals-menu').hidden, filtersExpanded: document.getElementById('inbox-goals-toggle').getAttribute('aria-expanded'), items: [...document.querySelectorAll('#inbox-goals-view-menu [role=menuitemcheckbox]')].map(b => b.textContent.trim() + (b.getAttribute('aria-checked') === 'true' ? ' *' : '')) })`);
            assert.deepEqual(viewOpen, { panel: false, filtersExpanded: 'false', items: ['Nested (Goal > Task > Items) *', 'Flat tasks'] }, `${at}clicking View shows the two views and never opens the filters`);
            await ev(`document.querySelectorAll('#inbox-goals-view-menu [role=menuitemcheckbox]')[1].click(); true`);
            await waitFor(`document.querySelector('#group-table-view .goals-view-switch').dataset.view === 'flat' && !!document.querySelector('.goal-decision-flat:not([hidden])')`, `${at}Flat tasks is listed`, 8000);
            const flatNow = await ev(`(() => { const R = e => e.getBoundingClientRect(), t = R(document.getElementById('inbox-goals-toggle')), n = R(document.querySelector('${ROW} .team-tb-action')), v = R(document.querySelector('#group-table-view .goals-view-switch'));
                return { panel: !document.getElementById('inbox-goals-menu').hidden, view: document.querySelector('#group-table-view .goals-view-switch').innerText.replace(/\\s+/g, ' ').trim(), afterView: Math.round(t.left - v.right), fromNew: Math.round(t.left - n.right) }; })()`);
            assert.ok(!flatNow.panel && /^View: Flat/.test(flatNow.view), `${at}View says Flat tasks; the filters stay shut: ${JSON.stringify(flatNow)}`);
            if (!mobile) assert.ok(flatNow.afterView > 40 && flatNow.fromNew <= 16, `${at}in Flat tasks (no Collapse all) Filters stays at the right, New goal just left of it: ${JSON.stringify(flatNow)}`);
            await ev(`document.querySelector('#group-table-view .goals-view-switch').click(); true`);
            await waitFor(`!document.getElementById('inbox-goals-view-menu').hidden`, `${at}View opens again`, 5000);
            await ev(`document.querySelectorAll('#inbox-goals-view-menu [role=menuitemcheckbox]')[0].click(); true`);
            await waitFor(`document.querySelector('#group-table-view .goals-view-switch').dataset.view === 'nested'`, `${at}back to Nested`, 8000);

            // Filters: opens the panel, State first, then the other filters; no View field in it
            await ev(`document.getElementById('inbox-goals-toggle').click(); true`);
            await waitFor(`document.getElementById('inbox-goals-toggle').getAttribute('aria-expanded') === 'true' && !document.getElementById('inbox-goals-menu').hidden`, `${at}Filters opens the panel`, 5000);
            const fields = await ev(`[...document.querySelectorAll('#inbox-goals-menu > .list-bar-field')].filter(f => f.getClientRects().length).map(f => f.querySelector('.list-bar-field-label')?.textContent.trim() || '')`);
            assert.deepEqual(fields.slice(0, 3), ['State', 'Team', 'Driver'], `${at}the panel holds State, Team, Driver ... and no View: ${JSON.stringify(fields)}`);
            await shot(`goals-panel-${label}`);
            await ev(`document.getElementById('inbox-goals-toggle').click(); true`);
        }
        console.log('PASS goals_filters_button: Filters opens the Goals filters and carries their count; View only picks Nested or Flat tasks; the chip stays in the row; a phone stays in its gutter');
    } finally {
        for (const id of savedIds) if (id) await api('DELETE', `/api/saved/${id}`).catch(() => {});
        await removeBoards(ev, [TEAM]).catch(() => {}); await client.close();
    }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
