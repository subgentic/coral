// Task #27340 (Mobile Beta Tester, the v2.1.50 phone walk, after task #27246): at 390 a left swipe that starts on a chat table opened the next agent instead of scrolling the table sideways, and a
// long link in a cell was cut into pieces mid-word while dates split at their hyphens ("2026-" / "01"). A horizontal swipe that starts inside something that can still scroll that way scrolls it and
// does not change agent, at the table's ends too (task #27443); off the table the swipe still changes agent. Dates stay whole at every width, in header cells too (task #27417), links at 390: the column widens and the table scrolls. At 1280 a long
// link still wraps at / and ? and the table does not scroll sideways. Real touch events.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');

const URL = 'https://example.com/reports/2026/01/quarterly-summary/details?region=emea&segment=enterprise&utm_source=newsletter&utm_campaign=winter';
const TABLE = '| Date | 2026-03-31 | Link |\n|---|---|---|\n' + [
    ['2026-01-05', 'Dana', URL], ['2026-01-12', 'Lee', URL + '&v=2'], ['2026-02-01', 'Sam', URL + '&v=3'],
].map(r => '| ' + r.join(' | ') + ' |').join('\n');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const { Input } = client, problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [name, width, height, mobile] of [['390', 390, 844, true], ['1280', 1280, 800, false]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.__m.add('tbl', 'T', 4, { sleeping: false }); window.__m.add('tbl2', 'T2', 4, { sleeping: false }); window.__m.agents['tbl-id'].msgs.push({ type: 'assistant', text: ${JSON.stringify('The dates:\n\n' + TABLE + '\n\nThat is all.')} }); window._coralSetLiveSessions(Object.values(window.__m.agents).map(a => a.row || a)); true`).catch(() => {});
            await select('tbl');
            await waitFor(`!!document.querySelector('#live-history-messages .message-text table')`, `${name}: the table`, 15000);
            await ev(framesJs(3));
            const whole = await ev(`(() => { const t = document.querySelector('#live-history-messages .message-text table'), broken = [];
                for (const cell of t.querySelectorAll('td, th')) { const w = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
                    for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.nodeValue.matchAll(${mobile} ? /\\d{4}-\\d{2}-\\d{2}|https?:\\/\\/\\S+/g : /\\d{4}-\\d{2}-\\d{2}/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
                        if (new Set([...r.getClientRects()].map(x => Math.round(x.top))).size > 1) broken.push(m[0].slice(0, 24)); } }
                return [...new Set(broken)]; })()`);
            if (whole.length) problems.push(`${name}: a link or a date is cut across lines: ${whole.join(', ')}`);
            if (!mobile) {
                const over = await ev(`(() => { const t = document.querySelector('#live-history-messages .message-text table'); return Math.max(...[t, t.parentElement].map(e => e.scrollWidth - e.clientWidth)); })()`);
                if (over > 1) problems.push(`${name}: the table scrolls sideways by ${over}px`);
                continue;
            }
            const geo = await ev(`(() => { const t = document.querySelector('#live-history-messages .message-text table'), s = [t, t.parentElement].find(e => ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)); s.scrollLeft = 0; const r = s.getBoundingClientRect();
                return { x: r.left + r.width * 0.8, y: r.top + Math.min(r.height / 2, 40), reach: s.scrollWidth - s.clientWidth }; })()`);
            if (!(geo.reach > 20)) { problems.push(`${name}: the table does not scroll sideways (reach ${geo.reach})`); continue; }
            const swipe = async (x, y, dx) => { await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x, y }] });
                for (let i = 1; i <= 8; i++) await Input.dispatchTouchEvent({ type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y }] });
                await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); await ev(framesJs(3)); };
            const now = () => ev(`(async () => { const s = (await import((window.__coralStatic || '/static/') + 'state.js')).state; const t = document.querySelector('#live-history-messages .message-text table'), c = [t, t.parentElement].find(e => ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)); return { id: s.currentSession && s.currentSession.session_id, left: Math.round(c.scrollLeft) }; })()`);
            const before = await now();
            await swipe(geo.x, geo.y, -80);
            const a = await now();
            if (a.id !== before.id) problems.push(`${name}: a left swipe on the table changed the agent (${before.id} to ${a.id})`);
            if (!(a.left > before.left)) problems.push(`${name}: a left swipe on the table did not scroll it (${before.left} to ${a.left})`);
            // at either end of the table one more swipe over it is still the table's, never an agent change (task #27443)
            const edge = to => ev(`(() => { const t = document.querySelector('#live-history-messages .message-text table'), c = [t, t.parentElement].find(e => ['auto', 'scroll'].includes(getComputedStyle(e).overflowX)); c.scrollLeft = ${to === 'end' ? 'c.scrollWidth' : '0'}; return true; })()`);
            await edge('end');
            await swipe(geo.x, geo.y, -80);
            const b = await now().catch(() => ({ id: 'another agent' }));
            if (b.id !== before.id) problems.push(`${name}: at the table's right end a left swipe over it changed the agent (${before.id} to ${b.id})`);
            const back = async () => { if ((await now().catch(() => ({}))).id === before.id) return; await select('tbl'); await waitFor(`!!document.querySelector('#live-history-messages .message-text table')`, `${name}: the table again`, 15000); await ev(framesJs(3)); }; // a wrong switch is said once; the next check starts on the table's agent
            await back();
            await edge('start');
            await swipe(geo.x - 120, geo.y, 80);
            const c = await now().catch(() => ({ id: 'another agent' }));
            if (c.id !== before.id) problems.push(`${name}: at the table's left end a right swipe over it changed the agent (${before.id} to ${c.id})`);
            await back();
            // off the table the swipe is the agent swipe
            const off = await ev(`(() => { const p = [...document.querySelectorAll('#live-history-messages .message-text p')].find(e => /That is all/.test(e.textContent)); if (!p) return null; p.scrollIntoView({ block: 'center' }); const r = p.getBoundingClientRect(); return { x: Math.min(r.left + 300, innerWidth - 20), y: r.top + r.height / 2 }; })()`);
            if (!off) { problems.push(`${name}: no text below the table to swipe on`); continue; }
            await swipe(off.x, off.y, -80);
            const d = await now().catch(() => ({ id: null }));
            if (d.id === before.id) problems.push(`${name}: a left swipe off the table did not change the agent`);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS a swipe on a chat table scrolls it and keeps the agent; links and dates stay whole');
    } finally { try { await client.close(); } catch { /* closing */ } }
    process.exit(0);
})().catch(e => { console.error(e.message || e); process.exit(1); });
