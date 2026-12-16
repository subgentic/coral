// #27096: a failed conditional read must not strip glossary markup on a redraw.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, ev, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({source:PRELOAD});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install(); await coralReady(ev);
        const result = await ev(`(async () => {
            const { decorateGlossary } = await import((window.__coralStatic || '/static/') + 'glossary.js');
            const original = window.fetch, clock = Date.now, headers = [], seen = [];
            const root = document.createElement('div'); document.body.append(root);
            root.textContent = 'A slice of work';
            let now = clock();
            try {
                Date.now = () => now;
                window.fetch = (u, o) => {
                    if (!String(u).endsWith('/api/board/harbor/glossary')) return original(u,o);
                    headers.push(o.headers['If-None-Match'] || '');
                    if (headers.length === 1) return Promise.resolve(Response.json({ words:[{id:1,term:'slice',meaning:'One part',scope:'team'}] }, {headers:{ETag:'v1'}}));
                    return Promise.resolve(new Response(null,{status:headers.length === 2 ? 503 : 304}));
                };
                for (const ms of [0,300000,29999,1,1]) {
                    now += ms;
                    // Revalidate the existing markup. A separate row mounted during
                    // backoff uses the same cached words without another request.
                    await decorateGlossary(root, {server:'local',board:'harbor'});
                    seen.push(!!root.querySelector('.glossary-word'));
                    if (ms === 29999) {
                        const row = document.createElement('div');
                        row.textContent = 'A new slice'; document.body.append(row);
                        await decorateGlossary(row, {server:'local',board:'harbor'});
                        seen.push(!!row.querySelector('.glossary-word'));
                        row.remove();
                    }
                }
                return {seen,headers};
            } finally { window.fetch = original; Date.now = clock; root.remove(); }
        })()`);
        assert.deepEqual(result.seen, [true,true,true,true,true,true], JSON.stringify(result));
        assert.deepEqual(result.headers, ['', 'v1', 'v1'], 'retry keeps the validator and a 304 restores freshness');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
