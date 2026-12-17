// #27255: coral_mock.mjs starts its own isolated server with a mock agent, and what it pushes is what the chat shows: an assistant message, a person's turn, a tool call, a question (Needs you) and
// the Escape that ends it; down stops the server and removes the run folder.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
        run = await mock.up({ bin: path.dirname(process.env.CORAL_TEST_BIN) });
        const a = run.agents[0], id = JSON.stringify(a.session_id);
        const row = expression => `import((window.__coralStatic || '/static/') + 'state.js').then(m => { const r = (m.state.liveSessions || []).find(s => s.session_id === ${id}); return ${expression}; })`;
        await Page.enable(); await Runtime.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-live-view-mode', 'chat')` });
        await Page.navigate({ url: run.base_url + '/' }); await Page.loadEventFired(); await coralReady();
        await waitFor(row('!!r && !r.starting'), 'the mock agent is in the live list', { timeout: 40000 });
        await ev(`window.selectLiveSession(${JSON.stringify(a.session_name)}, 'claude', ${id}, 'local'); true`);
        const shows = (text, what) => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, what, { timeout: 20000 });

        const said = await mock.push(run.run, 'a1', { verb: 'say', text: 'control says **bold words** here' });
        assert.match(said.id, /^[0-9a-f-]{36}$/, 'say answers with the entry id');
        await shows('control says bold words here', 'the pushed assistant message, as markdown');
        await mock.push(run.run, 'a1', { verb: 'user', text: 'and a person says hello' });
        await shows('and a person says hello', 'the pushed turn of a person');
        const tool = await mock.push(run.run, 'a1', { verb: 'tool', command: 'echo from-control', output: 'tool-output-marker', delay_ms: 100 });
        await waitFor(`!!document.querySelector('[data-tool-use-id="${tool.id}"]')`, 'the tool call row with the returned id', { timeout: 20000 });

        await mock.push(run.run, 'a1', { verb: 'ask', kind: 'question' });
        await waitFor(row('!!r?.waiting_for_input'), 'the question makes the agent wait for the person', { timeout: 20000 });
        await mock.push(run.run, 'a1', { verb: 'idle' });
        await waitFor(row('!!r && !r.waiting_for_input'), 'idle dismisses the menu', { timeout: 20000 });

        await assert.rejects(mock.push(run.run, 'nobody', { verb: 'idle' }), /no agent nobody/);
        const folder = run.run;
        await Page.navigate({ url: 'about:blank' });
        const ended = await mock.down(folder);
        assert.deepEqual(ended, { stopped: true, real_cli_called: false });
        assert.equal(fs.existsSync(folder), false, 'down removes the run folder');
        await assert.rejects(fetch(run.base_url + '/api/health'), 'the server is stopped');
        await assert.rejects(mock.down(path.dirname(folder)), /not a coral_mock run folder/);
        run = null;
        console.log('PASS coral_mock drives a mock agent: say, user, tool, ask, idle, down');
    } finally {
        if (run) await mock.down(run.run).catch(e => console.error(e.message));
        await client.close();
    }
})().catch(e => { console.error(e.message || e); process.exit(1); });
