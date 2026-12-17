// Task #27246: a Markdown table in a chat reply keeps its short columns whole and scrolls sideways inside its own box. A 3-column table with a short first column (Case, U1..U5)
// and a long last column was squeezed until "Case" wrapped one letter to a line and "U1" to U / 1 (word-break: break-word on the message text lets a cell shrink to a letter), and
// its right side was cut at the window's edge. No cell breaks inside a short word; a table wider than the chat scrolls inside itself; the chat itself does not scroll sideways.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');

const TABLE = '| Case | User | Expected |\n|---|---|---|\n' + [
    ['U1', 'BaseAI, selective enrichment off', 'BaseAI facets only, the retrievals switch stays off and no combined results are returned for the session'],
    ['U2', 'BaseAI, selective enrichment on', 'BaseAI facets plus selective retrievals, the retrievals switch on and combined results are returned'],
    ['U3', 'Premium, off', 'Premium facets, nothing else is touched by the override in any of the three environments'],
    ['U4', 'Teamless', 'Unchanged; DocSearch keeps working for the user and nothing is written to the audit trail'],
    ['U5', 'Gated user via a magic-flag override', 'Also gets the combined results, the flag is read once per session and then cached for a day'],
].map(r => '| ' + r.join(' | ') + ' |').join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [name, width, height, mobile] of [['1280', 1280, 800, false], ['390', 390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.__m.add('tbl', 'T', 4, { sleeping: false }); window.__m.agents['tbl-id'].msgs.push({ type: 'assistant', text: ${JSON.stringify('The cases:\n\n' + TABLE + '\n\nThat is all.')} }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => window.__m.entry(a))); localStorage.setItem('coral-live-view-mode', 'chat'); true`);
            await select('tbl');
            await waitFor(`!!document.querySelector('#live-history-messages .message-text table')`, `${name}: the table`, 15000);
            await ev(framesJs(3));
            const got = await ev(`(() => {
                const c = document.getElementById('live-history-messages'), t = c.querySelector('.message-text table'), bubble = t.closest('.chat-bubble');
                // a short word (up to 8 letters) that is on two lines at once is broken inside the word
                const broken = [];
                for (const cell of t.querySelectorAll('th, td')) {
                    const w = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
                    for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.nodeValue.matchAll(/[A-Za-z0-9]{2,8}/g)) {
                        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
                        const rows = new Set([...r.getClientRects()].map(x => Math.round(x.top))); if (rows.size > 1) broken.push(m[0]);
                    }
                }
                const box = t.scrollWidth > t.clientWidth ? t : t.parentElement, br = bubble.getBoundingClientRect(), vw = document.documentElement.clientWidth;
                const tr = t.getBoundingClientRect(); // the table's own box, or the box that scrolls it, stays inside the bubble
                const scroller = [t, t.parentElement].find(e => getComputedStyle(e).overflowX === 'auto' || getComputedStyle(e).overflowX === 'scroll');
                return { broken: [...new Set(broken)], chatSw: c.scrollWidth, chatCw: c.clientWidth, scrolls: !!scroller && scroller.scrollWidth > scroller.clientWidth, canScroll: !!scroller, reach: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
                    inside: Math.round(Math.min(...[t, scroller].filter(Boolean).map(e => br.right - e.getBoundingClientRect().right))), bubbleRight: Math.round(br.right), vw, tableW: Math.round(tr.width) };
            })()`);
            console.log(`${name}: ${JSON.stringify(got)}`);
            if (got.broken.length) problems.push(`${name}: words broken inside: ${got.broken.join(', ')}`);
            if (got.chatSw > got.chatCw) problems.push(`${name}: the chat scrolls sideways (${got.chatSw} over ${got.chatCw})`);
            if (got.inside < -1) problems.push(`${name}: the table reaches ${-got.inside} px past its bubble`);
            if (got.bubbleRight > got.vw) problems.push(`${name}: the bubble is cut at the window's edge`);
            if (got.reach > 0) { // wider than the chat: it scrolls to its end, which is reachable
                const end = await ev(`(() => { const t = document.querySelector('#live-history-messages .message-text table'), s = [t, t.parentElement].find(e => ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)); s.scrollLeft = s.scrollWidth; return { left: Math.round(s.scrollLeft), reach: s.scrollWidth - s.clientWidth, last: Math.round(t.querySelector('tr:last-child td:last-child').getBoundingClientRect().right), sr: Math.round(s.getBoundingClientRect().right) }; })()`);
                if (end.last > end.sr + 1) problems.push(`${name}: the last column's end is not reachable (${JSON.stringify(end)})`);
            }
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS a chat table keeps short words whole and scrolls inside itself, at 1280 and 390');
    } finally { try { await client.close(); } catch { /* closing */ } }
    process.exit(0);
})().catch(e => { console.error(e.message || e); process.exit(1); });
