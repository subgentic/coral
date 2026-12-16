// #27050. Ten real posts in 20 seconds, including five questions. Count only reads after the first question has painted.
'use strict';
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Network } = client;
    const boards = [], results = [];
    let counts, board;
    Network.requestWillBeSent(({ request }) => {
        if (!counts || request.method !== 'GET') return;
        const path = new URL(request.url).pathname;
        if (path === '/api/waiting-on-agent') counts.waiting++;
        if (path === '/api/operator-asks') counts.asks++;
        if (path === '/api/board/' + board + '/glossary') counts.glossary++;
    });
    const post = async (route, fields) => {
        const body = JSON.stringify({ subscriber_id: 'Dev', ...fields });
        assert.equal(await ev(`fetch('/api/board/${board}/${route}', { method:'POST', headers:{'Content-Type':'application/json'}, body:${JSON.stringify(body)} }).then(r => r.status)`), 200);
    };
    try {
        await Network.enable(); await Page.enable();
        for (const width of [1280, 390]) {
            board = 'reads-' + Date.now().toString(36);
            boards.push(board);
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
            await post('subscribe', { job_title: 'Dev' });
            const ask = i => post('messages', { content: '@Operator ' + board + ' choice ' + i + '?', ask: true });
            await ask(0);
            await ev("window.switchNavTab('hub-inbox'); true");
            const questions = `[...document.querySelectorAll('#group-table-view .nl-question')].map(r => r.textContent).filter(t => t.includes('${board}'))`;
            await waitFor(questions + '.length === 1', 'initial question at ' + width, 15000);
            await ev(`import((window.__coralStatic || '/static/') + 'glossary_data.js').then(m => m.readGlossary('local', '${board}')).then(() => true)`);
            counts = { width, waiting: 0, asks: 0, glossary: 0 };
            const start = Date.now();
            const until = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, start + ms - Date.now()))); // sleep-ok: scripted post cadence and 20 s measurement window
            for (let i = 1; i <= 10; i++) {
                await until(i * 1400);
                if (i <= 5) await ask(i);
                else await post('messages', { content: 'Progress ' + i });
            }
            await until(20000);
            results.push(counts); counts = null;
            const rows = await ev(questions);
            console.log('MEASURE', JSON.stringify(results.at(-1)), 'questions', rows.length);
            assert.equal(rows.length, 6);
            for (let i = 0; i <= 5; i++) assert.equal(rows.filter(t => t.includes('choice ' + i + '?')).length, 1);
        }
        for (const r of results) {
            assert.ok(r.waiting <= 5 && r.asks > 0 && r.asks <= 3 && r.glossary === 0, JSON.stringify(r));
        }
    } finally {
        await removeBoards(ev, boards).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
