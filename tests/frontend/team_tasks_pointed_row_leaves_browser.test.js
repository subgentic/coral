// Task #27122: the row being read on a team's Tasks tab (under a resting mouse, or first on a phone's screen) is cancelled while tasks arrive above it, so there is no row left to hold. The next row that
// stays is held; when the one that left was the last, the row above it is, as far as the list's end allows.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, run = Date.now().toString(36);
    const post = (path, body) => ev(`fetch(${JSON.stringify(path)}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => { if (!r.ok) throw new Error(${JSON.stringify(path)} + ': ' + r.status + ' ' + await r.text()); return r.json(); })`);
    const ROWS = `[...document.querySelectorAll('#team-panel-tasks .ir-row[data-row-key]')].filter(r => r.getClientRects().length)`;
    const rowOf = title => ev(`(() => { const r = ${ROWS}.find(x => x.textContent.includes(${JSON.stringify(title)})); if (!r) return null; const b = r.getBoundingClientRect(); return { top: b.top, x: b.left + b.width / 3, y: b.top + b.height / 2 }; })()`);
    const name = i => `Task m${String(i).padStart(2, '0')}`;
    const problems = [], boards = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            for (const where of mobile ? ['middle'] : ['middle', 'end']) { // only a pointer can read the last row: a phone reads its top one
                const at = `${width} ${where}`, B = `leave-${run}-${width}-${where}`, ids = [];
                boards.push(B);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await post(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
                const add = title => post(`/api/board/${B}/tasks`, { title, body: 'x', created_by: 'Operator', priority: 'medium' });
                for (let i = 1; i <= 40; i++) ids[i] = (await add(name(i))).id;
                await ev(`window.openTeamPage('${B}', { tab: 'tasks' }); true`);
                await waitFor(`${ROWS}.length >= 30`, `${at}: the rows`, 10000);
                if (!mobile) { // by title, so the test says where a new task lands; a phone's list is newest first
                    await ev(`[...document.querySelectorAll('#team-panel-tasks .ir-head button')].find(b => b.textContent.trim().startsWith('Task')).click(); true`);
                    await waitFor(`${ROWS}[0].textContent.includes('${name(1)}')`, `${at}: sorted by title`, 5000);
                }
                await ev(framesJs(5));
                const order = await ev(`${ROWS}.map(r => r.textContent.match(/Task m\\d+/)[0])`);
                // the row read: on a mouse, pointed at below the middle (or the list's last row); on a phone, the first on the screen
                const aim = order[where === 'end' ? order.length - 1 : 19];
                await ev(`(() => { const r = ${ROWS}.find(x => x.textContent.includes('${aim}')); let s = r.parentElement; while (s && !(s.scrollHeight > s.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement; window.__box = s; s.scrollTop += r.getBoundingClientRect().top - (s.getBoundingClientRect().top + s.clientHeight * ${mobile ? 0.05 : 0.6}); return true; })()`);
                await ev(framesJs(5));
                const reading = mobile ? await ev(`${ROWS}.find(x => x.getBoundingClientRect().top >= window.__box.getBoundingClientRect().top - 0.5).textContent.match(/Task m\\d+/)[0]`) : aim;
                if (!mobile) { const p = await rowOf(reading); await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); }
                const held = order[order.indexOf(reading) + 1] || order[order.indexOf(reading) - 1]; // the next row, or the one above when the last left
                const before = (await rowOf(held)).top, n = await ev(`${ROWS}.length`);
                for (let i = 1; i <= 3; i++) await add(`${name(2)} new ${i}`);
                await post(`/api/board/${B}/tasks/${ids[Number(reading.slice(6))]}/cancel`, { subscriber_id: 'Operator', message: 'left' });
                await ev(`window.dispatchEvent(new Event('focus')); true`);
                await waitFor(`${ROWS}.some(r => r.textContent.includes('new 3')) && !${ROWS}.some(r => r.textContent.includes('${reading}'))`, `${at}: the redraw`, 10000);
                await ev(framesJs(6));
                const now = await rowOf(held);
                // when the last row left there is nothing to scroll further into: the row above goes as far back to its place as the list's end allows
                const end = where === 'end' && await ev(`window.__box.scrollHeight - window.__box.clientHeight - window.__box.scrollTop < 2`);
                if (!now || (!end && Math.abs(now.top - before) > 1)) problems.push(`${at}: ${held} moved ${now ? Math.round(now.top - before) + ' px' : 'away'} as ${reading} left`);
            }
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS the row beside a cancelled one stays where it was, at 1280 and 390');
    } finally { await removeBoards(ev, boards).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e.message || e); process.exit(1); });
