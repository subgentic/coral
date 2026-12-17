// Task #27155: the Board's Table (newest post first) keeps the ROW being read across a switch to Tasks and back, not the pixel. Posts that arrived while
// the Board was behind Tasks go in at the Table's top when it loads again; before the fix the box put back its old scrollTop, so what you were reading
// moved down by their height. And a board drawn into the hidden box (another team opened on its Tasks tab) opens at its own newest post, not at the place read on the last one.
// Real Chrome against the isolated server, real posts; 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const ID = Date.now().toString(36);
const boards = [];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const check = (ok, what) => { console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${what}`); if (!ok) problems.push(what); };
    const C = `document.getElementById('mb-messages')`;
    const post = (board, text) => `fetch('/api/board/${board}/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Boss',content:${JSON.stringify(text)}})})`;
    const seed = async (board, n) => {
        boards.push(board);
        await ev(`fetch('/api/board/${board}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Boss',job_title:'Orchestrator'})}).then(r => r.status)`);
        for (let i = 0; i < n; i++) await ev(`${post(board, `Reading row ${i} with enough words to wrap onto two lines in the Table of this board.`)}.then(r => r.status)`);
    };
    const tab = async (board, t) => { await ev(`window.openTeamPage('${board}',{tab:'${t}'}).then(() => true)`); await ev(framesJs(3)); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral.board.view','table');` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w}px`, A = `place-27155-${w}-a-${ID}`, B = `place-27155-${w}-b-${ID}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await seed(A, 35); await seed(B, 35);

            // 1. read a row in the middle of board A's Table
            await tab(A, 'messages');
            await waitFor(`${C}?.classList.contains('mb-table') && ${C}.querySelectorAll('.mb-message').length >= 30 && ${C}.clientHeight > 0`, `${tag}: board A's Table`);
            await ev(`${C}.style.overflowAnchor = 'none'; ${C}.scrollTop = 600; true`); await ev(framesJs(3));
            const read = await ev(`(() => { const c = ${C}, top = c.getBoundingClientRect().top; const r = [...c.querySelectorAll(':scope > .mb-message')].find(m => m.getBoundingClientRect().top >= top + 15);
                return { id: r.dataset.messageId, off: r.getBoundingClientRect().top - top, rows: c.querySelectorAll(':scope > .mb-message').length }; })()`);

            // 2. Tasks (the Board page is left: no poll, the box goes back to the Chat order); three posts arrive meanwhile
            await tab(A, 'tasks');
            await waitFor(`!${C}?.clientHeight`, `${tag}: Tasks hides the Board`);
            for (let i = 0; i < 3; i++) await ev(`${post(A, `New while on Tasks ${i}: ` + 'a longer post that takes several lines in the Table. '.repeat(3))}.then(r => r.status)`);

            // 3. back: the board loads again with the three new posts at the Table's top; the same row is at the same place
            // The board's page answered at once (a fast computer): the list is drawn before the box's first frame on screen, where the place is put back.
            await ev(`(async () => { const data = await (await fetch('/api/board/${A}/messages/all?limit=50&format=dashboard&offset=0')).json(); const real = window.fetch; window.__fastHits = 0;
                window.fetch = function (u) { const s = String(u?.url || u); if (s.includes('/api/board/${A}/messages/all?') && !/after_id|before_id/.test(s)) { window.__fastHits++; window.fetch = real; return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) }); } return real.apply(this, arguments); };
                return data.messages.length; })()`);
            await tab(A, 'messages');
            await waitFor(`${C}?.clientHeight > 0 && ${C}.classList.contains('mb-table') && ${C}.querySelectorAll(':scope > .mb-message').length >= ${read.rows + 3}`, `${tag}: the Board again, with the new posts`); await ev(framesJs(4));
            const back = await ev(`(() => { const c = ${C}, top = c.getBoundingClientRect().top, r = c.querySelector(':scope > .mb-message[data-message-id="${read.id}"]');
                return r ? { off: r.getBoundingClientRect().top - top, scrollTop: c.scrollTop } : null; })()`);
            check(await ev(`window.__fastHits`) === 1, `${tag}: the board's page was answered at once`);
            check(!!back && Math.abs(back.off - read.off) < 2, `${tag}: back from Tasks, the row read is where it was (${read.off.toFixed(1)} px below the top): ` + JSON.stringify(back));

            // 4. board B drawn into the hidden box from its Tasks tab opens at its newest post, not at A's place
            await ev(`${C}.scrollTop = 600; true`); await ev(framesJs(3));
            await tab(A, 'tasks');
            await waitFor(`!${C}?.clientHeight`, `${tag}: Tasks hides board A`);
            await tab(B, 'tasks');
            await tab(B, 'messages');
            await waitFor(`${C}?.clientHeight > 0 && [...${C}.querySelectorAll('.mb-message')].some(m => m.textContent.includes('Reading row 34'))`, `${tag}: board B's Table`); await ev(framesJs(4));
            const fresh = await ev(`(() => { const c = ${C}, top = c.getBoundingClientRect().top, first = c.querySelector(':scope > .mb-message'); return { scrollTop: c.scrollTop, newest: !!first && first.textContent.includes('Reading row 34') && first.getBoundingClientRect().bottom > top }; })()`);
            check(fresh.scrollTop < 50 && fresh.newest, `${tag}: board B opens at its newest post, not at board A's place: ` + JSON.stringify(fresh));
        }
        assert.equal(problems.length, 0, problems.join('\n'));
        console.log('PASS Board Table keeps the row read across Tasks and back; another board opens at its newest post');
    } finally {
        await removeBoards(ev, boards); await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
