// Activity's top line per inbox mock v4 (task #22621, UI/UX MUST 5): at 1280 it is the search, "Group by: Day", ONE Important toggle, and the shared Filters icon at the right end (the one intended
// difference from the mock, the Orchestrator's ruling: the kinds, team, agent, goal and date filters live in its panel). No Important | Everything switch, no Kind button. At 390 the bar is "Group: Day"
// and the Filters icon, each a 44 px target. The toggle is there with the first rows (task #22576: no late draw). Dark and light. The record is stubbed in the page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const open = async (w, theme) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile: w < 500 }); await Emulation.setTouchEmulationEnabled({ enabled: w < 500 });
        // Teams loads Inbox state at startup; a fresh browser's default must be seeded before app modules (#27886).
        const init = await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-activity-filters');` });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        if (init) await Page.removeScriptToEvaluateOnNewDocument({ identifier: init.identifier });
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(`(async () => {
            const prefix = window.__coralStatic || '/static/', ago = m => new Date(Date.now() - m * 60000).toISOString(), json = b => Promise.resolve(new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } }));
            const row = (id, action, item_kind, item_id, title, note) => ({ id, at: ago(id), team: 'tm', action, item_kind, item_id: String(item_id), title, note, source: 'dashboard' });
            const rows = [row(4, 'answer', 'question', 4, 'Ship it?', 'yes'), row(3, 'prompt_allow', 'agent', 'claude-ada', 'claude-ada', 'Yes, once'), row(2, 'approve', 'file', 'a'.repeat(64), 'plan.md', ''), row(1, 'changes', 'file', 'b'.repeat(64), 'notes.md', 'tighten it')];
            const original = window.fetch;
            window.fetch = (url, opts = {}) => new URL(String(url), location.origin).pathname === '/api/activity' ? json({ actions: rows, check: { intact: true, rows: rows.length } }) : original(url, opts);
            const m = await import(prefix + 'settings_core.js'); m.applyTheme('${theme}');
            window.switchNavTab('hub-inbox');
            await (await import(prefix + 'inbox_sidebar.js')).openInboxGroup('activity');
        })()`);
        await waitFor(`document.querySelectorAll('#group-table-view .al-row').length > 0`, 'the record is drawn');
    };
    // the visible controls of the top row, left to right, by what they are
    const bar = () => ev(`(() => { const row = document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row'), rr = row.getBoundingClientRect();
        const what = e => e.matches('.list-bar-search-wrap') ? 'search' : e.matches('.al-visible-group') ? 'group' : e.matches('.al-important') ? 'important' : e.matches('.list-bar-toggle') ? 'filters' : e.matches('.list-bar-calendar') ? 'calendar' : e.matches('.inbox-folder-head') ? 'title' : e.className;
        const kids = [...row.children].filter(e => e.getClientRects().length && e.getBoundingClientRect().width > 1 && getComputedStyle(e).visibility !== 'hidden' && !e.matches('.list-bar-count'));
        return { rowRight: Math.round(rr.right), items: kids.map(e => { const r = e.getBoundingClientRect(); return { what: what(e), text: (e.matches('.al-visible-group') ? e.querySelector(':scope > button') : e).innerText.replace(/\\s+/g, ' ').trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height) }; }) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['dark', 'light']) {
            const at = `1280 ${theme}: `;
            await open(1280, theme);
            assert.equal(await ev(`!!document.querySelector('.al-bar .al-important')`), true, at + 'the Important toggle is there with the first rows (no late draw, task #22576)');
            const b = await bar(), order = b.items.map(i => i.what).filter(w => w !== 'title');
            assert.deepEqual(order, ['search', 'group', 'important', 'filters', 'calendar'], at + 'search, Group by, Important, then the Filters icon (mock v4) and the Calendar right after it (calendar mock v2, task #25813): ' + JSON.stringify(b.items.map(i => [i.what, i.text])));
            assert.equal(await ev(`!!document.querySelector('.al-switch, .al-kind-menu, #inbox-activity-kind')`), false, at + 'no Important | Everything switch and no Kind button');
            const by = Object.fromEntries(b.items.map(i => [i.what, i]));
            assert.equal(by.group.text.replace(/expand_more/, '').trim(), 'Group by: Day', at + "the Group by button says 'Group by: Day'");
            assert.equal(by.important.text, 'Important', at + "the toggle says 'Important'");
            assert.equal(await ev(`document.querySelector('.al-bar .al-important').getAttribute('aria-pressed')`), 'true', at + 'Important is on in a browser that kept nothing (#19149)');
            const mid = i => (i.top + i.bottom) / 2;
            assert.ok(b.items.filter(i => i.what !== 'title').every(i => Math.abs(mid(i) - mid(by.search)) <= 4), at + 'one row under the title: every control is centred on the search line: ' + JSON.stringify(b.items));
            assert.ok(by.filters.left >= by.search.right - 1 && by.filters.right <= b.rowRight + 2, at + `the Filters icon follows the search on its row (${by.filters.right} of ${b.rowRight}; task #23103)`);
            assert.ok(by.important.left - by.group.right >= 0 && by.important.left - by.group.right <= 24, at + 'Important follows Group by, left-aligned with the other filters (task #23103)');
            assert.ok(by.filters.left - by.important.right <= 16, at + 'the Filters icon right after Important, at the end');
            assert.ok(by.search.right - by.search.left <= 200 && by.search.right - by.search.left >= 158, at + `the search is the mock's size, about 190 px (${by.search.right - by.search.left})`);
            const hs = await ev(`(()=>{const h=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:Math.round(r.top),bottom:Math.round(r.bottom),h:Math.round(r.height)};};return {group:h('.al-bar .al-visible-group > button'),search:h('.al-bar .list-bar-search-wrap input'),important:h('.al-bar .al-important')};})()`);
            assert.ok([hs.group, hs.search, hs.important].every(x => x.h === 32) && hs.group.top === hs.important.top && hs.group.bottom === hs.important.bottom, at + "Group by, the search and Important are the mock's 32 px and share one top and bottom (Designer MUST on task #22621: Group by was 38 px): " + JSON.stringify(hs));
            await shot(`activity-toolbar-1280-${theme}`);
            await ev(`document.querySelector('.al-bar .al-important').click(); true`); await ev(framesJs(4));
            assert.equal(await ev(`document.querySelector('.al-bar .al-important').getAttribute('aria-pressed')`), 'false', at + 'a press turns Important off (everything shows)');
            assert.equal(await ev(`JSON.parse(localStorage.getItem('coral-inbox-activity-filters') || '{}').important`), false, at + 'and the choice is kept');
        }
        for (const theme of ['dark', 'light']) {
            const at = `390 ${theme}: `;
            await open(390, theme);
            await ev(`document.querySelectorAll('.list-bar-search-wrap.phone-searched').forEach(w => w.classList.remove('phone-searched')); true`); // the race UI/UX hit: the bar drawn after the top bar's pill last painted (task #22621); the bar alone must hide its search
            const b = await bar(), order = b.items.map(i => i.what).filter(w => w !== 'title');
            assert.deepEqual(order, ['group', 'filters', 'calendar'], at + "the mock's 390: Group and the Filters icon, then the Calendar icon (calendar mock v2, task #25813): " + JSON.stringify(b.items.map(i => [i.what, i.text])));
            const by = Object.fromEntries(b.items.map(i => [i.what, i]));
            assert.equal(by.group.text.replace(/expand_more/, '').trim(), 'Group: Day', at + "the phone's words are 'Group: Day' (mock v4)");
            assert.ok(by.group.h >= 44 && by.filters.h >= 44 && by.calendar.h >= 44, at + `44 px targets: Group ${by.group.h}, Filters ${by.filters.h}, Calendar ${by.calendar.h}`);
            await shot(`activity-toolbar-390-${theme}`);
        }
        console.log('PASS Activity top line per mock v4: search, Group by, one Important toggle, the Filters icon at the end; Group and Filters at 390');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
