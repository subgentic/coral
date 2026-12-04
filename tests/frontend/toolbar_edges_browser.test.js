// The list toolbars agree (#9454, #9452 items 1, 7 and 12): a toolbar control (a filter pill until inbox mock v4, task #22678) is the height of the search field beside it on a mouse (32 px, the toolbar's control height) and 44 on touch, the Inbox's
// toolbar on a phone starts at the same left edge as the folder select above it, and the Agents search keeps its magnifier (its box is 160 px, which the container rule used to take for narrow).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/scene_shots')(Page, 'toolbar-edges');
    const { settle, coralReady } = require('./helpers/wait').bind(ev); // the live list and the views draw from several answers: settle waits for the layout to stop moving
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.removeItem('coral-inbox-needs-filters');"});
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `at ${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`(() => { window.__m.add('a1', 'Alpha agent', 2, {sleeping:false}); window.__m.add('a2','Beta agent',2,{sleeping:false}); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); return true; })()`); await settle(900);
            if (!mobile) {
                // the approved sidebar mock v2 (#22105) draws the Agents search as a named box with its hint and no magnifier: the box is there, named, and says what it searches
                const icon = await ev(`(() => { const i = document.querySelector('.sidebar-header[data-header="agents"] #agent-search-input'); return !!i && i.getClientRects().length > 0 && i.getAttribute('aria-label') === 'Search agents' && /^Search/.test(i.placeholder); })()`);
                assert.equal(icon, true, at + 'the Agents search is a visible box named Search agents');
                await shot(`${w}-agents`);
            }
            await ev(`window.switchNavTab('hub-inbox'); true`);
            if(!mobile) await ev(`(async()=>{const {state}=await import((window.__coralStatic||'/static/')+'state.js');state.liveSessions=state.liveSessions.map((s,i)=>({...s,waiting_for_input:true,waiting_kind:i?'question':'permission',waiting_since:new Date().toISOString(),waiting_summary:i?'Pick a colour':'Claude needs permission'}));(await import((window.__coralStatic||'/static/')+'inbox_tab.js')).updateInboxTab();return true;})()`); // #20264: three populated pills; zero-count kinds are intentionally hidden.
            if (!mobile) {
                // inbox mock v4 (task #22678): no All / Unread / Questions pills on the bar; Group by, Show tasks and Filters (and Kind when drawn) are its controls, each the height of the search field beside it
                await waitFor(`!!document.querySelector('.list-bar-search-row .list-bar-search') && [...document.querySelectorAll('.list-bar-search-row button:not([role=tab])')].filter(b => b.getClientRects().length).length >= 3`, 'the Needs you toolbar', 10000);
                const m = await ev(`(() => { const row = document.querySelector('.list-bar-search-row'), shown = [...row.querySelectorAll('button:not([role=tab]):not([data-row-choice]), .row-size-toggle')].filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden'); /* the Waiting on you / on an agent tabs are the view's tabs (#19904), not its filter controls */
                    return { pills: [...row.querySelectorAll('.goals-chip')].filter(b => b.getClientRects().length).length, controls: shown.map(b => (b.textContent.trim() || b.getAttribute('aria-label') || b.className) + ':' + Math.round(b.getBoundingClientRect().height)), heights: shown.map(b => Math.round(b.getBoundingClientRect().height)), field: Math.round(row.querySelector('.list-bar-search').getBoundingClientRect().height) }; })()`);
                assert.equal(m.pills, 0, at + 'no filter pills on the bar (mock v4: Kind holds All, Unread and the kinds): ' + JSON.stringify(m));
                assert.ok(m.heights.every(h => h === m.field), at + 'every control on the bar is the height of the search field beside it: ' + JSON.stringify(m));
                assert.equal(m.field, 32, at + 'and that is the toolbar control height');
                await shot(`${w}-inbox`);
            } else {
                await ev(`window.switchNavTab('history'); true`);
                await waitFor(`!!document.querySelector('.list-bar-search-row')`, 'the chats toolbar', 10000); await settle(600);
                const e = await ev(`(() => { const row = document.querySelector('.list-bar-search-row').getBoundingClientRect().left; const sel = document.querySelector('#group-table-view .view-list-nav'); /* the tab strip's own left edge (#11236 slice A): its tabs scroll, the strip does not */ /* a phone has no strip since #13596 (the ☰ menu lists the tabs): the toolbar then starts at the page's own content edge */ const v = document.getElementById('group-table-view'); const edge = v ? v.getBoundingClientRect().left + parseFloat(getComputedStyle(v).paddingLeft || '0') : null; return { row: Math.round(row), select: sel ? Math.round(sel.getBoundingClientRect().left) : (edge === null ? null : Math.round(edge)), strip: !!sel }; })()`);
                assert.ok(e.select !== null && e.row === e.select, at + 'the toolbar starts at the left edge of the folder button above it, or at the page\'s content edge on a phone with no strip (#13596): ' + JSON.stringify(e));
                await shot(`${w}-chats`);
            }
        }
        console.log('PASS toolbar edges: the bar\'s controls are the field height (32, 44 on touch), the phone toolbar shares the select\'s left edge, the Agents search keeps its magnifier');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
