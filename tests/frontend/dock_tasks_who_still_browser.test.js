// Task #22676 (the Operator, 01:12Z: "Sometimes these icons shift rapidly back and forth"): an agent's Tasks tab (the dock's table: state, task, Who)
// holds still. The Who avatars are sampled every frame across several polls and an auto "Load more"; a row that stays on screen may not move its avatar by more than 0.5 px.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { openBoardTasksTab } = require('./helpers/board_tasks_tab');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const board = 'who-still-' + Date.now().toString(36);
const WORDS = ['Alerts offer must not', 'Stage2 reds: hold the', 'Team pages part E: Goals', 'Activity toolbar per mock', 'Artifacts: Size + Team columns', 'Stage2 reds: Documents', 'Open relayed link requests and keys'];
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.setItem('coral-hide-completed', 'false');" }); // done tasks shown: the list has its footer (the Operator's shot)
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(async () => { const api = (p, body) => fetch('/api/board/${board}' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { if (!r.ok) throw new Error('fixture: ' + p + ' ' + r.status); return r.json().catch(() => ({})); });
            await api('/subscribe', { subscriber_id: 'Steward', job_title: 'Orchestrator' });
            const words = ${JSON.stringify(WORDS)};
            for (let i = 1; i <= 100; i++) { const t = await api('/tasks', { subscriber_id: 'Steward', title: '#' + (22600 + i) + ': ' + words[i % words.length] + ' ' + 'x'.repeat(i % 9), body: 'b', assigned_to: 'Steward' }); const id = t.id || (t.task && t.task.id); if (i <= 30) await api('/tasks/' + id + '/complete', { subscriber_id: 'Steward', message: 'done', outcome: 'success' }); } // 30 done, 70 open (the Operator's board has more open tasks than a page): each read draws the footer again
        })()`);
        for (const [label, width, height] of [['1280', 1280, 800], ['390', 390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await openBoardTasksTab({ ev, waitFor }, board);
            await waitFor(`document.querySelectorAll('#board-task-list tbody tr').length >= 50`, 'the first page of tasks');
            // sample every frame: each poll draws the list again (its rows read afresh), then the list is scrolled to its end so the footer pages in the rest
            const r = await ev(`(async () => {
                const TL = await import((window.__coralStatic || '/static/') + 'task_list.js');
                const who = () => { const out = {}; for (const tr of document.querySelectorAll('#board-task-list tbody tr[data-key]')) { const c = tr.querySelector('td[data-key="who"] .ir-agent-dot, td[data-key="who"] .dt-avatar, td[data-key="who"] span, td[data-key="who"]'); if (c && c.getClientRects().length) out[tr.dataset.key] = c.getBoundingClientRect().left; } return out; };
                const seen = {}, frame = () => new Promise(res => { requestAnimationFrame(() => res()); setTimeout(res, 100); }); // raf-ok: the Who x is sampled once per painted frame (a one-frame jump is the bug); bounded by 100 ms on a hidden page
                const trace = []; const take = () => { const w = who(); for (const [k, x] of Object.entries(w)) (seen[k] ||= []).push(x); const ft = document.querySelector('#board-task-list .dt-foot'), tb = document.querySelector('#board-task-list table'); const sec = document.getElementById('board-tasks-section'); trace.push([Math.round((w['board:1'] || 0) * 10) / 10, ft ? ft.textContent.slice(0, 30) : '-', document.querySelectorAll('#board-task-list tbody tr').length, tb ? Math.round(tb.getBoundingClientRect().width) : 0, sec.clientWidth, sec.offsetWidth - sec.clientWidth]); };
                const sampleWhile = async (work, min = 20) => { let done = false; const w = Promise.resolve().then(work).finally(() => { done = true; }); for (let f = 0; f < min || (!done && f < 600); f++) { await frame(); take(); } await w; };
                const board = ${JSON.stringify(board)}, poll = () => TL.loadBoardTasks(board); // what a poll tick does for the board's list
                for (let p = 0; p < 4; p++) { TL._boardTaskPollTick(true); for (let f = 0; f < 20; f++) { await frame(); take(); } } // a forced tick (a new selection starts the poll so) runs beside the one in flight: two reads redraw the list in turn
                for (let p = 0; p < 3; p++) await sampleWhile(poll);
                const list = document.getElementById('board-task-list'); let s = list; while (s && s.scrollHeight <= s.clientHeight + 1) s = s.parentElement;
                await sampleWhile(async () => { if (s) s.scrollTop = s.scrollHeight; for (let f = 0; f < 120 && !document.querySelector('#board-task-list .dt-more[aria-busy]'); f++) await frame(); for (let f = 0; f < 300 && document.querySelector('#board-task-list .dt-more[aria-busy]'); f++) await frame(); }, 30); // the footer's own load-more: Loading…, then the page
                for (let p = 0; p < 2; p++) await sampleWhile(poll);
                const moves = Object.entries(seen).map(([k, xs]) => [k, Math.max(...xs) - Math.min(...xs), xs.length]).sort((a, b) => b[1] - a[1]);
                const ft=document.querySelector('#board-task-list .dt-foot, #board-task-list tfoot, #board-task-list .dt-more'); const tr2 = trace.filter((t, i) => i === 0 || JSON.stringify(t) !== JSON.stringify(trace[i - 1])); return { trace: tr2.slice(0, 12), foot: ft ? ft.outerHTML.slice(0,300) : null, scroller: s ? (s.id||s.className)+' '+s.scrollHeight+'/'+s.clientHeight : null, rows: document.querySelectorAll('#board-task-list tbody tr').length, worst: moves.slice(0, 3), sampled: moves.length };
            })()`);
            await shot('dock-tasks-who-' + label);
            assert.ok(r.sampled >= 40, label + ': the Who avatars were sampled: ' + JSON.stringify(r));
            
            assert.ok(r.worst[0][1] <= 0.5, label + ': a Who avatar moved ' + r.worst[0][1].toFixed(2) + ' px across polls and a load-more (worst rows ' + JSON.stringify(r.worst) + ')');
        }
        console.log('PASS dock tasks Who column holds still across polls and a load-more at 1280 and 390');
    } finally { await removeBoards(ev, [board]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
