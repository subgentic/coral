// cdp-manual: the jump recorder misses its own 50px shove on the gate runners (red since it was added, #27257); fix in task #27708 (v2.1.52); run it by hand with --only coral_chat_jump
// #27257, goal #457: the chat jump hunt (tasks 27232 at 1280 and 27233 at 390), re-run with nothing but coral_mock.mjs: a mock agent is made to say bursts, code, wide code, tables, images, mermaid and
// long text, a person types in the composer meanwhile, board posts, tasks and queue reminders land, and jumpRecorder measures the pane, the composer and the read place every frame. Scrolled up, the row being read
// must not move; at the bottom the pane and the composer must not move. The jumps the hunt found that are not fixed yet (a sent bubble, a tool row opened at the end, rotate and back) are not asserted here.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const CDP = require('./helpers/cdp');
if (process.platform === 'win32') { console.log('SKIPPED: coral_mock starts POSIX process groups'); process.exit(0); }

(async () => {
    const mock = await import('./coral_mock.mjs');
    const client = await CDP({ port: Number(process.env.CDP_PORT) });
    const { Page, Runtime, Emulation, Input } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    let run;
    try {
        run = await mock.up({ bin: path.dirname(process.env.CORAL_TEST_BIN), board: 'jumpteam' });
        const R = run.run, a = run.agents[0], id = JSON.stringify(a.session_id);
        await Page.enable(); await Runtime.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-live-view-mode', 'chat')` });
        // History to scroll through: long text, then a mix, so the pane is several screens tall.
        const seedHistory = async () => { await mock.stream(R, 'a1', { sample: 'long', chunk: 1500, every: '20ms' }); await mock.say(R, 'a1', { sample: 'table' }); await mock.say(R, 'a1', { sample: 'code' }); await mock.burst(R, 'a1', { count: 10, over: '200ms' }); };
        await seedHistory();
        const pane = `document.getElementById('live-history-messages')`;
        const scrollUp = async () => { await ev(`(() => { const c = ${pane}; c.scrollTop = Math.round((c.scrollHeight - c.clientHeight) * 0.4); c.dispatchEvent(new Event('scroll')); return true; })()`); await ev(`new Promise(r => setTimeout(r, 100))`); }; // sleep-ok: the scroll handlers run
        const toBottom = () => ev(`(() => { const c = ${pane}; c.scrollTop = c.scrollHeight; c.dispatchEvent(new Event('scroll')); return true; })()`);
        const shows = text => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, `"${text}" is in the chat`, { timeout: 15000 });
        // "Did not move" means nothing unless the thing arrived: each step waits for its text, or for its new rows, before the recorder is stopped.
        const inChat = text => waitFor(`${pane}.textContent.includes(${JSON.stringify(text)})`, `"${text}" is in the chat pane`, { timeout: 15000 });
        const keys = () => ev(`[...${pane}.querySelectorAll('[data-msg-key]')].map(e => e.getAttribute('data-msg-key'))`);
        const rows = async (inject, what) => { const before = await keys(), sent = await inject(), n = Array.isArray(sent?.ids) ? sent.ids.length : sent;
            await waitFor(`[...${pane}.querySelectorAll('[data-msg-key]')].filter(e => !new Set(${JSON.stringify(before)}).has(e.getAttribute('data-msg-key'))).length >= ${n}`, `${what}: ${n} new rows are in the chat`, { timeout: 15000 }); };
        const record = async (follow, inject) => { const rec = mock.jumpRecorder(ev); await rec.start({ follow }); await inject(); await ev(`new Promise(r => setTimeout(r, 600))`); return rec.stop(); }; // sleep-ok: late layout (images, tables) settles after its text is in the page
        const calm = (r, what) => { assert.ok(r.frames >= 10, `${what}: the recorder sampled only ${r.frames} times`);
        assert.equal(r.anchorLost, false, `${what}: the row being read was removed`); assert.ok(r.maxShift <= 1, `${what}: moved ${r.maxShift}px ${JSON.stringify(r.worstFrame)}`); };

        for (const [width, height] of [[1280, 800], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width < 500 });
            await Emulation.setTouchEmulationEnabled(width < 500 ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: run.base_url + '/' }); await Page.loadEventFired(); await coralReady();
            await waitFor(`import((window.__coralStatic || '/static/') + 'state.js').then(m => (m.state.liveSessions || []).some(s => s.session_id === ${id} && !s.starting))`, `${width}: the mock agent is in the live list`, { timeout: 40000 });
            await ev(`window.selectLiveSession(${JSON.stringify(a.session_name)}, 'claude', ${id}, 'local'); true`);
            await waitFor(`${pane} && ${pane}.scrollHeight > ${pane}.clientHeight * 2`, `${width}: the chat is several screens tall`, { timeout: 15000 });
            const at = `${width}px`;

            // Scrolled up mid-history, reading: nothing that arrives moves the row being read.
            await scrollUp();
            // The recorder must see a jump: a 50 px block put above the row being read (the browser's own scroll anchoring off for the test) shoves it down by 50 (so a quiet result below means something).
            const shove = await record(false, () => ev(`(() => { const c = ${pane}, d = document.createElement('div'); d.style.height = '50px'; d.id = 'jump-control'; c.style.overflowAnchor = 'none'; c.insertBefore(d, c.querySelector('.chat-bubble[data-msg-key]')); return true; })()`));
            assert.ok(shove.maxShift >= 40, `${width}px: the recorder missed a 50px shove (${shove.maxShift})`);
            await ev(`document.getElementById('jump-control').remove(); ${pane}.style.overflowAnchor = ''; true`); await scrollUp();
            calm(await record(false, async () => { await mock.burst(R, 'a1', { count: 20, over: '2s', text: `${at} burst` }); await inChat(`${at} burst 20`); }), `${at} reading, a burst of 20 in 2 s`);
            calm(await record(false, () => rows(async () => { for (const sample of ['code', 'wide-code', 'table', 'mermaid', 'long']) await mock.say(R, 'a1', { sample }); return 5; }, `${at} the five samples`)), `${at} reading, code, wide code, a table, mermaid and long text`);
            calm(await record(false, async () => { await mock.say(R, 'a1', { sample: 'image' }); await waitFor(`[...document.querySelectorAll('img')].some(i => i.alt === 'a sample picture')`, `${at}: the picture is in the chat`, { timeout: 15000 }); }), `${at} reading, an image that loads late`);
            calm(await record(false, () => rows(() => mock.stream(R, 'a1', { sample: 'long', chunk: 1200, every: '100ms' }), `${at} the streamed reply`)), `${at} reading, a long reply streaming in`);
            calm(await record(false, async () => { await mock.push(R, 'a1', { verb: 'tool', command: `echo jump-${at}`, output: 'x\n'.repeat(60), delay_ms: 300 }); await inChat(`echo jump-${at}`); }), `${at} reading, a tool call and its result`);
            // Board items land in the Board panel, which reads new posts only while it is open.
            await ev(`document.getElementById('agentic-tab-board').click(); true`);
            const board = `(document.getElementById('board-panel-msgs')?.textContent || '')`, reminders = () => ev(`${board}.split('A task is waiting').length - 1`);
            await waitFor(`${board}.includes('online')`, `${at}: the board panel has loaded`, { timeout: 15000 });
            calm(await record(false, async () => {
                const text = `${at} a board post while reading`, title = `${at} a task`;
                const post = await mock.board(R, 'post', { text: `@a1 ${text}` }); // addressed: an agent's board panel shows only what that agent reads
                await waitFor(`${board}.includes(${JSON.stringify(text)})`, `${at}: the post is on the board panel`, { timeout: 15000 });
                const task = await mock.board(R, 'task', { title, assignee: 'a1' });
                await waitFor(`${board}.includes(${JSON.stringify(title)})`, `${at}: the task is on the board panel`, { timeout: 15000 });
                const had = await reminders();
                // The reminder is a row written straight into the board database, which tells no page; the delete after it makes the panel read the board again.
                await mock.board(R, 'reminder', { id: task.id, agent: 'a1' });
                await mock.board(R, 'delete', { id: post.id });
                await waitFor(`${board}.split('A task is waiting').length - 1 > ${had} && !${board}.includes(${JSON.stringify(text)})`, `${at}: the reminder is on the board panel and the deleted post is gone`, { timeout: 15000 });
            }), `${at} reading, a board post, a task, a reminder and a delete`);

            // At the bottom: the pane and the composer keep their places while a burst follows.
            await toBottom();
            const bottom = await record(true, async () => { await mock.burst(R, 'a1', { count: 20, over: '2s', text: `${at} bottom burst` }); await shows(`${at} bottom burst 20`); });
            assert.ok(bottom.maxShift <= 1, `${at} at the bottom: the pane or the composer moved ${bottom.maxShift}px ${JSON.stringify(bottom.worstFrame)}`);
            assert.ok(await ev(`${pane}.scrollHeight - ${pane}.scrollTop - ${pane}.clientHeight < 40`), `${at}: following the new messages keeps the view at the bottom`);

            // Typing in the composer while things arrive: focus and caret stay.
            await ev(`(() => { const t = document.getElementById('command-input'); t.focus(); t.value = 'half a sentence'; t.setSelectionRange(5, 5); return true; })()`);
            const focus = mock.focusCheck(ev); assert.equal((await focus.begin()).id, 'command-input', `${at}: the composer holds the focus before anything arrives`);
            await rows(() => mock.stream(R, 'a1', { sample: 'long', chunk: 1500, every: '60ms' }), `${at} typing, the streamed reply`); await rows(async () => { await mock.say(R, 'a1', { sample: 'table' }); return 1; }, `${at} typing, the table`);
            await ev(`new Promise(r => setTimeout(r, 400))`); // sleep-ok: layout after the last entry
            const f = await focus.check();
            assert.equal(f.changed, false, `${at}: focus or caret moved while typing: ${JSON.stringify(f)}`);
            await mock.shot(client, width, 'chat-jump');
        }

        await Page.navigate({ url: 'about:blank' });
        const ended = await mock.down(R); run = null;
        assert.deepEqual(ended, { stopped: true, real_cli_called: false });
        console.log('PASS chat jump hunt re-run with the mock API at 1280 and 390: reading, at the bottom and typing');
    } finally {
        if (run) await mock.down(run.run).catch(e => console.error(e.message));
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exit(1); });
