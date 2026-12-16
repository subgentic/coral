// #27060: questions arrive first. Hold the first review page so no machine timing determines the intermediate count.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width:1280, height:800, deviceScaleFactor:1, mobile:false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => {
            const orig = window.fetch, hold = new Promise(resolve => { window.__releaseReviews = resolve; });
            const questions = Array.from({ length: 200 }, (_, i) => ({ board:'loading', kind:'ask', id:i+1, asker:'Dev', text:'Choice ' + i + '?', at:new Date().toISOString() }));
            const files = Array.from({ length: 55 }, (_, i) => ({id:String(i+1).padStart(64,'0'), uri:'coral://artifacts/' + String(i+1).padStart(64,'0'), name:'Review ' + i + '.md', produced_by:'Writer ' + i%6, session_id:'writer-' + i%6, source:'upload', tags:['for review'], created_at:new Date().toISOString(), available:true, media_type:'text/plain', size:10 }));
            window.fetch = async (u,o) => {
                const url = new URL(String(u), location.href);
                if (url.pathname === '/api/operator-asks') return Response.json(questions);
                const page = window.__reviewFixturePage(url, location.href, {loading:files});
                if (page) { if (url.searchParams.get('tag') === 'for review' && url.searchParams.get('limit') !== '1') { window.__held = true; await hold; } return Response.json(page); }
                return orig(u,o);
            };
            window.__qaState.settings.inbox_welcome = 'off';
            window.switchNavTab('hub-inbox'); return true;
        })()`);
        const counts = `['[data-needs-tab="you"] .inbox-needs-tab-count', '#group-table-view .nl-summary strong', '.nl-phone-count'].map(s => document.querySelector(s)?.textContent)`;
        await waitFor(`window.__held && document.querySelectorAll('#group-table-view .nl-question').length === 200`, 'questions before reviews', 20000);
        const badges = `(() => {
            const folder = document.querySelector('.view-list-item[data-key="needs"]');
            const visible = e => e && !e.hidden ? e.textContent.trim() : '';
            return { folder: folder?.textContent.trim(), label: folder?.getAttribute('aria-label'), title: folder?.title,
                count: visible(folder?.querySelector('.view-list-count')), badge: visible(document.getElementById('nav-tab-hub-inbox-badge')) };
        })()`;
        const pending = await ev(badges);
        const before = await ev(counts);
        console.log('BEFORE',before);
        await ev('window.__releaseReviews(); true');
        await waitFor(`document.querySelector('#group-table-view .nl-summary strong')?.textContent.includes('250+')`, 'questions plus the first review page', 20000, counts);
        const after = await ev(counts);
        const ready = await ev(badges);
        console.log('MEASURE', JSON.stringify({pending,ready}));
        assert.ok(pending.folder?.includes('Needs you') && !/200/.test(JSON.stringify(pending)) && !pending.badge, 'no provisional folder count or badge: ' + JSON.stringify(pending));
        assert.ok(/^\d/.test(ready.count) && ready.badge === '99+', 'the real counts return: ' + JSON.stringify(ready));
        assert.ok(before.every(s => /loading/i.test(s)), 'unfinished counts are neutral: ' + JSON.stringify(before));
        assert.ok(after.every(s => s.includes('250+')), JSON.stringify(after));
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
