// Task #27054 (Beta Tester 2's phone walk, task #27015, MUST N2): the agent page's side panel Board, read in the middle, while the team posts. New posts arrive at the top (the
// Table, newest first) and the list is drawn again: the row the reader is on stays where it is on the screen, idle and with a finger held on the list. Before: 111 px and
// 235 px idle, 124 px with a finger held. A reply among the posts changes an older row too, as a busy board does. The row at the top of the panel is followed. 390 and 1280.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const S = "(window.__coralStatic || '/static/')";

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const B = 'readerplace-' + Date.now().toString(36), problems = [];
    const check = (ok, what, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ' ' + JSON.stringify(info)}`); if (!ok) problems.push(what); };
    const api = async (p, body) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); assert.ok(r.status < 300, `${p}: ${r.status}`); return r.json().catch(() => ({})); };
    let total = 0;
    const post = (reply_to) => { const i = total++; return api(`/api/board/${B}/messages`, { subscriber_id: i % 3 ? 'Writer' : 'Reviewer', content: `Post ${i}: ${'the next slice is ready for the gate. '.repeat(1 + (i % 4))}`, ...(reply_to ? { reply_to } : {}) }); };
    const MSGS = '#board-panel-msgs', ROWS = `document.querySelectorAll('${MSGS} > .mb-message[data-message-id]')`;
    /** The first row whose top is in the panel, and where it is from the panel's top. */
    const reading = () => ev(`(() => { const s = document.querySelector('${MSGS}'), top = s.getBoundingClientRect().top; const r = [...${ROWS}].find(x => x.getBoundingClientRect().top >= top); return r ? { id: r.dataset.messageId, y: Math.round(r.getBoundingClientRect().top - top), st: Math.round(s.scrollTop) } : null; })()`);
    const at = id => ev(`(() => { const s = document.querySelector('${MSGS}'), r = s.querySelector('.mb-message[data-message-id="${id}"]'); return r ? { y: Math.round(r.getBoundingClientRect().top - s.getBoundingClientRect().top), st: Math.round(s.scrollTop) } : null; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer' });
        await api(`/api/board/${B}/subscribe`, { subscriber_id: 'Reviewer', job_title: 'Reviewer' });
        const first = await post(); for (let i = 1; i < 40; i++) await post();
        for (const [w, h, mobile, dock] of [[390, 844, true, 390], [1280, 900, false, 420]]) for (const view of ['table', 'chat']) { // the Chat (oldest first) too: the browser's own anchoring is off in this list
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`(async () => { const view = document.getElementById('live-session-view'); if (view) view.style.display = ''; try { localStorage.setItem('coral.board.view', '${view}'); } catch {}
                let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; } document.body.append(p); p.classList.add('active'); p.hidden = false;
                p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dock}px;z-index:50;background:var(--bg-primary)';
                (await import(${S} + 'render.js')).showBoardChatTab('${B}'); return true; })()`);
            await waitFor(`${ROWS}.length >= 30`, `${w}: the panel's rows`, 20000);
            await waitFor(`(() => { const s = document.querySelector('${MSGS}'); if (s.scrollHeight !== window.__h) { window.__h = s.scrollHeight; window.__hAt = Date.now(); } return Date.now() - window.__hAt > 800; })()`, `${w}: the rows settle`, 15000);
            for (const held of [false, true]) {
                const what = `${w} ${view} ${held ? 'finger held' : 'idle'}`;
                await ev(`(() => { const s = document.querySelector('${MSGS}'); s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.5); return true; })()`); await ev(framesJs(3));
                const before = await reading();
                if (!before || before.st < 200) { problems.push(`${what}: the panel did not scroll ${JSON.stringify(before)}`); continue; }
                const box = await ev(`(r => ({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }))(document.querySelector('${MSGS}').getBoundingClientRect())`);
                if (held) await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] });
                const rows = await ev(`${ROWS}.length`);
                for (let i = 0; i < 3; i++) await post(i === 1 ? first.id : undefined); // a reply too: its post's row changes ("1 reply"), so the list is not only added to
                await waitFor(`${ROWS}.length >= ${rows + 3}`, `${what}: the 3 posts in the panel`, 15000);
                await ev(framesJs(20));
                const after = await at(before.id);
                if (held) await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
                console.log(`MEASURE ${what}: row ${before.id} at ${before.y} -> ${after?.y} px (scrollTop ${before.st} -> ${after?.st})`);
                check(after && Math.abs(after.y - before.y) <= 2, `${what}: the row the reader is on stays in place as posts arrive`, { before, after });
            }
        }
        assert.deepEqual(problems, [], 'the side panel Board holds the reader\'s place');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    console.log('PASS the side panel Board holds the reader\'s place while posts arrive above');
})().catch(e => { console.error(e); process.exit(1); });
