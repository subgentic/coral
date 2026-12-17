// #27485. The team confirms a pending review before its version list answers.
// Show the status now, but never let someone approve an unchecked version.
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
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(STUB);
        await ev(`(() => { const orig = window.fetch.bind(window); const versions = new Promise(resolve => { window.releaseVersions = resolve; }); window.fetch = (u, o) => { const url = String(u);
            if (/\\/api\\/team-artifacts/.test(url)) return Promise.resolve(new Response(JSON.stringify(window.__reviewFixturePage(u, location.origin, { 'team-a': [{ id: '${H3}', name: 'release-plan.md', available: true, tags: window.markedRead ? ['for review', 'read'] : ['for review'], produced_by: 'Writer A', media_type: 'text/markdown', size: 12000, created_at: new Date().toISOString() }] })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            if (url.includes('/${H3}/versions')) return versions.then(() => orig(u, o));
            if (url.includes('/${H3}/tags') && o?.method === 'PUT') {
                window.markedRead = true;
                return Promise.resolve(Response.json({ tags: ['for review', 'read'] }));
            }
            return orig(u, o); }; return true; })()`);
        const open = () => ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${H3}', { filename: 'release-plan.md', board: 'team-a', from: 'Writer A · team-a' })).then(() => true)`);
        await open();
        const chip = "document.querySelector('#artifact-viewer .artifact-review-state:not([hidden])')?.textContent";
        const approve = "!!document.querySelector('#artifact-viewer .artifact-review-approve:not([hidden])')";
        await waitFor(`${chip} === 'Waiting for your review'`, 'pending review while versions are held');
        assert.equal(await ev(approve), false, 'decision waits for the version check');
        await waitFor('!!window.markedRead', 'the read write before versions answer');
        await ev('releaseVersions(); true');
        await waitFor(approve, 'the current version can be approved');
        assert.equal(await ev(chip), 'Waiting for your review', 'the first open keeps its wording after the read write');
        await ev("document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true");
        await waitFor("document.getElementById('artifact-viewer').hidden", 'viewer closed');
        await open();
        await waitFor(approve, 'the reopened version can be approved');
        assert.equal(await ev(chip), 'Read, waiting for your decision', 'the next open sees the read marker');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
