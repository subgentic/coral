// cdp-timeout: 60
// #28073: keyboard_census_desktop failed 1 run in 10 with "board: a task opened: ... unreachable by Tab" for every control of the board's task list (a resize handle, a sort button and
// the three task rows). Cause: the list draws a new table when its signature changes, and the signature holds each row's "5 min ago" (task_list.js), so on a slow run the minute ticks
// during the Tab walk and the walk's identity-based seen list meets copies it never pressed into. The product keeps the focus across that redraw; the census must not call the copies
// unreachable. Here a list swaps in identical copies of its buttons while the walk runs: nothing is unreachable. A button no Tab reaches (tabindex -1) is still reported.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const kb = require('./helpers/keyboard_census');

const PAGE = `(() => {
    document.title = 'census swap'; document.body.replaceChildren();
    const list = document.createElement('div'); list.id = 'swap-list';
    const draw = () => { const keep = list.contains(document.activeElement) ? document.activeElement.textContent : null;
        list.replaceChildren(...['Open task: Tidy the changelog', 'Open task: Check the migration', 'Open task: Ship the release notes'].map(t => { const b = document.createElement('button'); b.textContent = t; return b; }));
        if (keep) [...list.children].find(b => b.textContent === keep)?.focus(); window.__swaps = (window.__swaps || 0) + 1; }; // as task_list.js: a new table, the focus kept
    draw(); window.__swapDraw = draw;
    const after = document.createElement('button'); after.textContent = 'After the list';
    const hidden = document.createElement('button'); hidden.textContent = 'Not in the tab order'; hidden.tabIndex = -1; hidden.id = 'swap-unreachable';
    document.body.append(list, after, hidden); return true; })()`;

(async () => {
    const { client, Page, ev } = await connect();
    try {
        await Page.enable(); await Page.navigate({ url: 'about:blank' }); await Page.loadEventFired();
        await ev(PAGE);
        // every Tab press redraws the list once, as a poll would: after the walk has passed it, its buttons are copies the walk never pressed into (keyup: the kept focus does not redraw again)
        await ev(`(() => { document.addEventListener('keyup', e => { if (e.key === 'Tab') setTimeout(() => window.__swapDraw(), 0); }); return true; })()`);
        const r = await kb.walk(ev, client.Input);
        const swaps = await ev(`window.__swaps`);
        assert.ok(swaps > 3, `the list was redrawn during the walk (${swaps} draws)`);
        assert.ok(r.stops.length >= 4, `the walk reached the list and the button after it: ${r.stops.map(s => s.d).join(' > ')}`);
        const problems = kb.problems('swap', r);
        assert.deepEqual(problems, ['swap: button#swap-unreachable "Not in the tab order" unreachable by Tab'], 'only the button with tabindex -1 is unreachable; the redrawn copies of reached buttons are not');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
