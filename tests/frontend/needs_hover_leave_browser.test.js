// A Needs you row's hover controls stand apart (task #22342: 8 px then; the row library's hover bar, task #22474, sets 5 px as mock v4 does) and go the moment the pointer or the keyboard leaves the row (task #22336, the designer's side-by-side on 37521e3aa0: the row's time showed through Dismiss for
// ~0.15 s). The shared .btn eases `all` over 0.15 s, so its visibility stayed visible for the whole ease while the time under it was already back; the ledger's hover buttons ease only their
// colours. At 1280 px (the phone shows its controls at rest). Since task #22901 the controls sit on the row's third line, so the time stays shown on hover and focus. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { showTasksTab } = require('./helpers/tasks_tab.js');
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');

const iso = ms => new Date(Date.now() - ms).toISOString();
const AGENTS = [
    { name: 'ag-one', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent One', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(300000), board_project: 'team-a', sleeping: false },
    { name: 'ag-two', session_id: '00000002-0000-4000-8000-000000000002', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Agent Two', working_directory: '/repo/b', waiting_for_input: true, waiting_kind: 'permission', waiting_since: iso(120000), board_project: 'team-b', sleeping: false },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const T = '#group-table-view';
    try {
        await Page.enable(); await showTasksTab(Page); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        // the rows' local agents run in Auto, so the launch notice comes (once its module sees them) and moves every row 53 px down under the pointer: acknowledged first, as a person's Continue does (helpers/launch_notice.js)
        if (await quietLaunchNotice(Page, ev, BASE + '/')) { await install(); await coralReady(ev); }
        await ev(INBOX_WORLD);
        await ev(`(async () => { const { state } = await import((window.__coralStatic || '/static/') + 'state.js'); const m = await import((window.__coralStatic || '/static/') + 'inbox_tab.js'); state.liveSessions = ${JSON.stringify(AGENTS)}; m.updateInboxTab(); return true; })()`);
        await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`);
        await ev(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`document.querySelectorAll('${T} .nl-row').length === 2 && [...document.querySelectorAll('${T} .nl-row')].every(r => r.querySelector('.nl-when') && r.querySelector('.nl-hover-actions .btn'))`, 'the two Needs you rows with their hover controls', 10000);
        // Row modes keep More discoverable at rest; only the transient word actions hide.
        const read = `(() => { const r = document.querySelectorAll('${T} .nl-row')[0], v = e => getComputedStyle(e).visibility; return { btns: [...r.querySelectorAll('.nl-hover-actions .btn:not(.ir-more), .nl-hover-actions.btn:not(.ir-more)')].map(v), when: v(r.querySelector('.nl-when')) }; })()`;
        const box = await ev(`(() => { const b = document.querySelectorAll('${T} .nl-row')[0].getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);

        console.log('the pointer: on the row the controls show on their line, the time stays; off it, the next frame shows the time alone');
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y }); await ev(framesJs(12));
        let s = await ev(read);
        assert.ok(s.btns.length && s.btns.every(x => x === 'visible') && s.when === 'visible', 'hovered: the controls on their own line, and the time stays (task #22901) ' + JSON.stringify(s));
        // the controls stand apart (task #22342: Dismiss and Answered in chat touched, border on border)
        // The Operator on task #24184: desktop More is the last control on the action line under the title; the actions keep a 6px gap.
        const geometry = await ev(`(() => { const row = document.querySelectorAll('${T} .nl-row')[0], buttons = [...row.querySelectorAll('.nl-hover-actions .btn')], more = row.querySelector('.ir-more').getBoundingClientRect(), title = row.querySelector('.ir-title').getBoundingClientRect(), when = row.querySelector('.ir-time').getBoundingClientRect(), words = buttons.filter(b => !b.matches('.ir-more')).map(b => b.getBoundingClientRect()), overlaps = (a,b) => Math.min(a.right,b.right) > Math.max(a.left,b.left)+1 && Math.min(a.bottom,b.bottom) > Math.max(a.top,b.top)+1; return { words: words.length, gaps: words.slice(1).map((r,i) => Math.round(r.left-words[i].right)), moreLine: more.top >= title.bottom - 1 && words.every(r => Math.abs(r.top - more.top) <= 1), clear: words.every(r=>!overlaps(r,more)&&!overlaps(r,when))&&!overlaps(more,when), edge: words.length && Math.abs(words.at(-1).right + 6 - more.left)<=1, height: more.height }; })()`);
        assert.ok(geometry.words >= 1 && geometry.gaps.every(g => g === 6) && geometry.moreLine && geometry.clear && geometry.edge && geometry.height === 32, 'shared controls: 6px same-line gaps, More last on the action line and no overlap with time: ' + JSON.stringify(geometry));
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 818 }); await ev(framesJs(2));
        s = await ev(read);
        assert.deepEqual(s, { btns: s.btns.map(() => 'hidden'), when: 'visible' }, 'left: no control lingers over the time ' + JSON.stringify(s));

        console.log('the keyboard: focus on the row shows them; focus moved out, the next frame shows the time alone');
        await ev(`document.querySelectorAll('${T} .nl-row')[0].focus(); true`); await ev(framesJs(12));
        s = await ev(read);
        assert.ok(s.btns.every(x => x === 'visible') && s.when === 'visible', 'focused: the controls, and the time stays (task #22901) ' + JSON.stringify(s));
        await ev(`document.activeElement.blur(); true`); await ev(framesJs(2));
        s = await ev(read);
        assert.deepEqual(s, { btns: s.btns.map(() => 'hidden'), when: 'visible' }, 'blurred: no control lingers over the time ' + JSON.stringify(s));

        // every hover control in the ledger (rows and group heads) eases its colours, never its visibility
        const eased = await ev(`[...document.querySelectorAll('${T} .nl-hover-actions .btn, ${T} .nl-hover-actions.btn')].map(b => getComputedStyle(b).transitionProperty).filter(p => /\\b(all|visibility)\\b/.test(p))`);
        assert.deepEqual(eased, [], 'no hover control eases all or visibility');
        console.log('PASS a Needs you row\'s hover controls go at once when the pointer or the keyboard leaves it');
    } finally { await restoreLaunchNotice(ev); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
