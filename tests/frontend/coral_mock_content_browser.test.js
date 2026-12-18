// #27256: coral_mock.mjs content and board verbs. The samples (code, wide code, table, image, mermaid, long) draw in the chat, stream and burst make one entry per piece, artifact draws a card,
// and the board verbs (post, task, reminder, delete) change the run's own board only. Also records whether successive assistant blocks grow one bubble (they do not: each entry is its own row).
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const CDP = require('./helpers/cdp');
if (process.platform === 'win32') { console.log('SKIPPED: coral_mock starts POSIX process groups'); process.exit(0); }

(async () => {
    const mock = await import('./coral_mock.mjs');
    const client = await CDP({ port: Number(process.env.CDP_PORT) });
    const { Page, Runtime } = client;
    const ev = async expression => { const r = await Runtime.evaluate({ expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    let run;
    try {
        run = await mock.up({ bin: path.dirname(process.env.CORAL_TEST_BIN), board: 'mockteam' });
        const a = run.agents[0], id = JSON.stringify(a.session_id), R = run.run;
        await Page.enable(); await Runtime.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-live-view-mode', 'chat')` });
        await Page.navigate({ url: run.base_url + '/' }); await Page.loadEventFired(); await coralReady();
        await waitFor(`import((window.__coralStatic || '/static/') + 'state.js').then(m => (m.state.liveSessions || []).some(s => s.session_id === ${id} && !s.starting))`, 'the mock agent is in the live list');
        await ev(`window.selectLiveSession(${JSON.stringify(a.session_name)}, 'claude', ${id}, 'local'); true`);
        const rows = () => ev(`document.querySelectorAll('[data-msg-key]').length`);
        const dump = () => ev(`[...document.querySelectorAll('[data-msg-key]')].map(e => e.innerText.slice(0, 60))`);

        await mock.say(R, 'a1', { sample: 'code' });
        await waitFor(`!!document.querySelector('pre code, pre') && document.body.innerText.includes('function step29')`, 'the code sample is a code block');
        await mock.say(R, 'a1', { sample: 'wide-code' });
        await waitFor(`document.body.innerText.includes('wide_code_line_wide_code_line')`, 'the wide code line');
        await mock.say(R, 'a1', { sample: 'table' });
        await waitFor(`!!document.querySelector('table') && document.querySelectorAll('table tr').length >= 9`, 'the table has its header and eight rows');
        await mock.say(R, 'a1', { sample: 'mermaid' });
        await waitFor(`document.body.innerText.includes('graph TD')`, 'mermaid shows as a code block');
        const image = await mock.say(R, 'a1', { sample: 'image' });
        assert.match(image.uri, /^coral:\/\/artifacts\//, 'the image sample returns its uri');
        await waitFor(`[...document.querySelectorAll('img')].some(i => i.alt === 'a sample picture' && i.complete && i.naturalWidth === 640)`, 'the sample picture loaded at its size');

        // One entry per piece: stream and burst.
        const before = await rows();
        const streamed = await mock.stream(R, 'a1', { sample: 'long', chunk: 3000, every: '50ms' });
        assert.ok(streamed.ids.length >= 3 && streamed.ids.every(x => /^[0-9a-f-]{36}$/.test(x)), 'stream returns one id per piece: ' + streamed.ids.length);
        const burst = await mock.burst(R, 'a1', { count: 5, over: '200ms' });
        assert.equal(burst.ids.length, 5);
        await waitFor(`document.body.innerText.includes('Burst message 5 of 5.')`, 'the last burst message');
        const grown = (await rows()) - before;
        console.log(`successive blocks: ${streamed.ids.length} stream pieces and 5 burst messages made ${grown} new rows`);
        assert.equal(grown, streamed.ids.length + 5, 'each assistant entry is its own row; blocks do not grow one bubble');

        const png = path.join(R, 'work', 'card.png'); fs.writeFileSync(png, mock.samplePng(40, 20));
        const card = await mock.artifact(R, 'a1', png);
        assert.match(card.uri, /^coral:\/\/artifacts\//);
        await waitFor(`document.body.innerText.includes('card.png')`, 'the artifact line names the file');

        // Board verbs: through the real API, into this run's board only.
        const B = run.base_url + '/api/board/mockteam';
        const post = await mock.board(R, 'post', { text: 'a board post from the mock api' });
        assert.ok(Number.isInteger(post.id), 'post returns the message id');
        const task = await mock.board(R, 'task', { title: 'a task from the mock api', assignee: 'a1' });
        assert.ok(Number.isInteger(task.id), 'task returns the task id');
        const reminder = await mock.board(R, 'reminder', { id: task.id, agent: 'a1' });
        assert.ok(reminder.id > post.id, 'the reminder row is newer');
        const list = async () => (await (await fetch(B + '/messages/all')).json());
        const msgs = await list(), arr = Array.isArray(msgs) ? msgs : msgs.messages;
        assert.ok(arr.some(m => m.id === post.id && m.content === 'a board post from the mock api'), 'the post is on the board');
        const row = arr.find(m => m.id === reminder.id);
        assert.ok(row && row.subscriber_id === 'Coral Task Queue' && row.content.includes(`[Task #${task.id}`), 'the queue reminder row is on the board: ' + JSON.stringify(row || arr.slice(-3)).slice(0, 600));
        await mock.board(R, 'delete', { id: post.id });
        const after = await list();
        assert.ok(!(Array.isArray(after) ? after : after.messages).some(m => m.id === post.id), 'delete removed the post');
        await assert.rejects(mock.board(R, 'bogus', {}), /unknown board verb/);
        await assert.rejects(mock.board(os.tmpdir(), 'post', { text: 'x' }), /not a coral_mock run folder/, 'the board verbs refuse a folder that is not a run');

        await Page.navigate({ url: 'about:blank' });
        const ended = await mock.down(R); run = null;
        assert.deepEqual(ended, { stopped: true, real_cli_called: false });
        console.log('PASS coral_mock content and board verbs: samples, image, stream, burst, artifact, post, task, reminder, delete');
    } finally {
        if (run) await mock.down(run.run).catch(e => console.error(e.message));
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exit(1); });
