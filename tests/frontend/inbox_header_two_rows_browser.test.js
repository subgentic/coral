// Compact Goals (#23923): its search is on the one toolbar row (task #26570), not inside Filters. Other folders retain #23103.
// Task #23103 (the Operator: "the spacing is a bit off for all of these"): every Inbox view's header is two rows at a desktop width. Row 1 is the title (Needs you: its two tabs, on one line), row 2 is the search at the left with the view's filters right after it, left-aligned; nothing floats beside the title and the page never scrolls sideways. A view's own actions (New goal, Collapse all) keep the right edge. Same spots on every view. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const iso = ms => new Date(Date.now() - ms).toISOString();
const AGENTS = [
    { name: 'ag-one', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent One', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(300000), board_project: 'team-a', sleeping: false },
    { name: 'ag-two', session_id: '00000002-0000-4000-8000-000000000002', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Two', working_directory: '/repo/b', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(120000), board_project: 'team-b', sleeping: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const openMenu = async (clickJs, openCond, what) => { for (let n = 0; n < 4; n++) { await ev(clickJs + ';true'); try { await waitFor(openCond, what, 2500); return; } catch (e) { if (n === 3) throw e; } } }; // click until it is open: a redraw under CPU x4 can swallow the first click (#26238)
    const { Input } = client;
    const T = '#group-table-view';
    try {
        await Page.enable(); await showTasksTab(Page); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(INBOX_WORLD);
        await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = ${JSON.stringify(AGENTS)}; m.updateInboxTab(); return true; })()`);
        await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length === 2 && [...document.querySelectorAll('${T} .nl-row')].every(r => r.querySelector('.nl-when') && r.querySelector('.nl-hover-actions .btn'))`, 'the two Needs you rows with their hover controls', 10000);

        const failures = [];
        for (const w of [1280, 1440, 1760]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 820, deviceScaleFactor: 1, mobile: false });
            for (const key of ['needs', 'activity', 'saved', 'goals', 'artifacts', 'tasks']) {
                await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab(${JSON.stringify(key)})).then(() => true)`); await ev(framesJs(14));
                if (key === 'goals') { // #23923 G1 keeps one row; task #26570 put the search back on it, with Filters closed.
                    await waitFor(`!!document.querySelector('${T} .inbox-folder-toolbar .list-bar-search-row input[type=search]')`, `${w} goals: the search is on the row`, 10000);
                    const g = await ev(`(() => { const bar = document.querySelector('${T} .inbox-folder-toolbar'), row = bar.querySelector('.list-bar-search-row'), panel = bar.querySelector('.list-bar-menu'), q = row.querySelector('input[type=search]'), b = q.getBoundingClientRect(); return { title:bar.querySelector('h2')?.textContent, panelOpen:!panel.hidden, inPanel:!!panel.querySelector('input[type=search]'), search:{l:b.left,r:b.right,w:b.width,h:b.height}, rowH:row.getBoundingClientRect().height, over:document.documentElement.scrollWidth-innerWidth, iw:innerWidth }; })()`);
                    if (!(g.title === 'Goals' && !g.panelOpen && !g.inPanel && g.search.w >= 158 && g.search.h > 0 && g.search.l >= 0 && g.search.r <= g.iw && g.rowH <= 64 && g.over <= 0)) failures.push(`${w} goals: compact row with its search on it must fit ` + JSON.stringify(g));
                    continue;
                }
                await waitFor(`!!document.querySelector('${T} .inbox-folder-toolbar .list-bar-search-wrap')`, `${w} ${key}: the tab's toolbar is drawn (task #26247: 14 frames were not enough at CPU x4)`, 10000);
                const g = await ev(`(() => { const R = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; }; const bar = document.querySelector('${T} .inbox-folder-toolbar'); if (!bar) return null; const shown = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && R(e).r - R(e).l > 4;
                    const title = [...bar.querySelectorAll('.inbox-needs-tabs, .inbox-folder-head:not(.sr-only)')].find(shown), search = bar.querySelector('.list-bar-search-wrap'), tb = R(bar);
                    const ctl = [...bar.querySelectorAll('button, .goals-chip, input[type=checkbox], select')].filter(e => shown(e) && !e.closest('.list-bar-menu, .list-bar-search-wrap, .inbox-needs-tabs, .goals-new, .fold-all') && !e.matches('.goals-new, .fold-all, .inbox-needs-tab') && !e.parentElement.closest('button')).map(e => ({ ...R(e), n: String(e.className).slice(0, 24) })).sort((a, b) => a.l - b.l);
                    return { title: title && R(title), search: search && R(search), bar: tb, ctl, sw: document.documentElement.scrollWidth, iw: innerWidth }; })()`);
                const tag = `${w} ${key}`;
                if (!g || !g.title || !g.search) { failures.push(`${tag}: no title or search ` + JSON.stringify(g)); continue; }
                if (!(g.search.t >= g.title.b - 1)) failures.push(`${tag}: the search is not on a row under the title ` + JSON.stringify([g.title, g.search]));
                if (!(g.search.l <= g.bar.l + 1)) failures.push(`${tag}: the search is not at the left edge ` + JSON.stringify([g.search, g.bar]));
                if (g.ctl.some(c => Math.abs(c.t - g.search.t) > 12 || c.l < g.search.r - 1)) failures.push(`${tag}: a filter is not on the search's row to its right ` + JSON.stringify([g.search, g.ctl]));
                let prev = g.search.r; for (const c of g.ctl) { if (c.l - prev > 24) { failures.push(`${tag}: the filters are not left-aligned after the search (a ${c.l - prev} px gap) ` + JSON.stringify([g.search, g.ctl])); break; } prev = c.r; }
                if (g.sw > g.iw + 1) failures.push(`${tag}: the page scrolls sideways ` + JSON.stringify([g.sw, g.iw]));
            }
        }
        assert.equal(failures.length, 0, failures.join('\n'));
        console.log('PASS Inbox headers retain two rows; compact Goals keeps its bounded search on the row');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
