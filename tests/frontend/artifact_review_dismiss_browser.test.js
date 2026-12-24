// Task #27991 (the Operator: "put a dismiss option here. I don't always want things to go to the agent"). The file viewer's ... menu of a file waiting for review has a Dismiss item:
// the file leaves Needs you and nothing goes to the agent (one 'ignore' write, no verdict, no comment, no message). It is not left beside a second silent item: Remove from review is for a file that is not waiting on you.
// 1280 and 390 px, a stubbed server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) for (const guide of [false, true]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(STUB);
            await ev(`(() => { const orig = window.fetch.bind(window); window.__writes = [];
                window.fetch = (u, o) => { const url = String(u), method = (o && o.method) || 'GET';
                    if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: '${guide ? 'getting-started.md' : 'release-plan.md'}', review_question: '${guide ? 'A 3-minute tour of Coral: your Inbox, giving me goals, and adding agents. Read it, then dismiss it.' : ''}', available: true, tags: ['for review'], team: 'team-a', board_id: 'team-a', produced_by: 'Writer A', version: 3, created_at: new Date().toISOString() }] })), { headers: { 'Content-Type': 'application/json' } }));
                    if (method !== 'GET' && !url.includes('/tags') && !url.includes('/review-drafts')) { window.__writes.push({ url, method, body: o && o.body ? String(o.body) : '' }); if (/\\/review$/.test(url)) return Promise.resolve(Response.json({ state: 'ignored', changed: true, tags: ['for review', 'ignored'], delivered: false })); }
                    return orig(u, o); }; return true; })()`);
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: '${guide ? 'getting-started.md' : 'release-plan.md'}', board: 'team-a', from: 'Writer A · team-a' })).then(() => true)`);
            if (guide) {
                await waitFor(`document.querySelector('#artifact-viewer .artifact-guide-dismiss')?.getClientRects().length > 0`, 'visible guide dismissal');
                assert.equal(await ev(`document.querySelectorAll('#artifact-viewer :is(.artifact-review-approve,.artifact-review-changes,.artifact-review-refuse,.artifact-review-note):not([hidden])').length`), 0);
                await ev(`document.querySelector('#artifact-viewer .artifact-guide-dismiss').click(); true`);
            } else {
                await waitFor(`!!document.querySelector('#artifact-viewer .artifact-review-approve:not([hidden])')`, `${w} px: the review is pending`);
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-more').click(); true`);
                const items = () => ev(`[...document.querySelectorAll('#artifact-viewer .artifact-viewer-menu [role=menuitem]:not([hidden])')].map(e => e.textContent.trim())`);
                const menu = await items();
                assert.ok(menu.includes('Dismiss'), `${w} px: the menu has Dismiss: ${JSON.stringify(menu)}`);
                assert.ok(menu.indexOf('Dismiss') <= 3, `${w} px: Dismiss is near the top: ${JSON.stringify(menu)}`);
                assert.ok(!menu.includes('Remove from review'), `${w} px: a file waiting on you has one silent item, not two: ${JSON.stringify(menu)}`);
                assert.match(await ev(`document.querySelector('#artifact-viewer .artifact-review-dismiss').title`), /Take this out of Needs you\. The agent is not told\./, `${w} px: its tooltip says nobody is told`);
                await ev(`document.querySelector('#artifact-viewer .artifact-review-dismiss').click(); true`);
            }
            await waitFor(`window.__writes.length >= 1`, `${w} px: Dismiss writes`);
            await waitFor(`document.getElementById('artifact-viewer').hidden`, `${w} px: the viewer closes`);
            const writes = (await ev('window.__writes')).filter(x => !/\/opened$/.test(x.url)); // opening the file marks it read: that is not a message
            assert.equal(writes.length, 1, `${w} px: exactly one write: ${JSON.stringify(writes)}`);
            assert.ok(/\/review$/.test(writes[0].url) && JSON.parse(writes[0].body).decision === 'ignore', `${w} px: it is the silent ignore, not a verdict: ${JSON.stringify(writes[0])}`);
            assert.ok(!/approve|changes|deny/.test(writes[0].body.replace('ignore', '')), `${w} px: no verdict in the body`);
        }
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
