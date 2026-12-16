// Task #27098: on a team's Tasks and Goals tabs, scrolled mid-list with the pointer resting on a row, a task arriving between the top row and that one pushed every row below it down a row (72 px) with the
// scroll unchanged, so a click opened the neighbour. The row under the pointer stays within 1 px; on a phone, where nothing rests, the row being read stays when tasks arrive above it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, B = 'rest-' + Date.now().toString(36);
    const post = async (path, body) => { const r = await ev(`fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`); assert.ok(r < 300, `${path}: ${r}`); };
    const TABS = {
        tasks: { word: 'Task', again: `window.dispatchEvent(new Event('focus'))`, add: title => post(`/api/board/${B}/tasks`, { title, body: 'x', created_by: 'Operator', priority: 'medium' }) },
        goals: { word: 'Goal', again: `document.dispatchEvent(new Event('coral:goals-changed'))`, add: title => post(`/api/board/${B}/goals`, { subscriber_id: 'Operator', title, outcome: 'o', done_when: 'd' }) },
    };
    const topOf = (ROWS, key) => ev(`(() => { const r = ${ROWS}.find(x => x.dataset.rowKey === ${JSON.stringify(key)}); return r ? r.getBoundingClientRect().top : null; })()`);
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            for (const [tab, { word, again, add }] of Object.entries(TABS)) {
                const at = `${width} ${tab}`, ROWS = `[...document.querySelectorAll('#team-panel-${tab} .ir-row[data-row-key]')].filter(r => r.getClientRects().length)`;
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                if (!mobile) { if (tab === 'tasks') await post(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' }); for (let i = 1; i <= 40; i++) await add(`${word} m${String(i).padStart(2, '0')}`); }
                await ev(`window.openTeamPage('${B}', { tab: '${tab}' }); true`);
                await waitFor(`${ROWS}.length >= 30`, `${at}: the rows`, 10000);
                // by title, so the test says where a new task lands
                if (!mobile) { await ev(`[...document.querySelectorAll('#team-panel-${tab} .ir-head button')].find(b => b.textContent.trim().startsWith('${word}')).click(); true`); await waitFor(`${ROWS}[0].textContent.includes('${word} m01')`, `${at}: sorted by title`, 5000); }
                await ev(framesJs(5));
                await ev(`(() => { const r = ${ROWS}[18]; let s = r.parentElement; while (s && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; const box = s.getBoundingClientRect(); s.scrollTop += r.getBoundingClientRect().top - (box.top + box.height / 2); window.__box = s; return true; })()`);
                await ev(framesJs(5));
                // the pointed row on a mouse (below the middle, rows above it in view); on a phone the top row of the screen
                const read = await ev(`(() => { const box = window.__box.getBoundingClientRect(), y = box.top + box.height * ${mobile ? 0.05 : 0.6}; const r = ${ROWS}.find(x => { const b = x.getBoundingClientRect(); return ${mobile ? 'b.top >= y' : 'b.top <= y && b.bottom > y'}; }); const b = r.getBoundingClientRect(); return { key: r.dataset.rowKey, title: r.textContent.match(/${word} m(\\d+)/)[1], x: b.left + b.width / 3, y: b.top + b.height / 2, top: b.top }; })()`);
                if (!mobile) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: read.x, y: read.y });
                // on a mouse three land just above the pointed row, under rows that are on screen; on a phone three land above the screen
                for (let i = 1; i <= 3; i++) {
                    const before = await topOf(ROWS, read.key), n = await ev(`${ROWS}.length`);
                    await add(mobile ? `${word} a${i}` : `${word} m${String(Number(read.title) - 1).padStart(2, '0')} new ${i}`);
                    await ev(`${again}; true`); // the tab reads again at once, as it does when the window comes back or a goal changes; no 15 or 30 s wait
                    await waitFor(`${ROWS}.length > ${n}`, `${at}: new row ${i}`, 10000);
                    await ev(framesJs(6));
                    const now = await topOf(ROWS, read.key);
                    if (now == null || Math.abs(now - before) > 1) problems.push(`${at}: new row ${i} moved the row being read ${now == null ? 'away' : Math.round(now - before) + ' px'}`);
                }
            }
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS the row under a resting pointer stays as tasks and goals arrive, at 1280 and 390');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e.message || e); process.exit(1); });
