// Task #28198 (Operator, 2026-12-19, "odd bug"): a file opened with no team in its view (a coral:// link) greyed out the review comment's Send with "This file has no team available to
// receive the review", though an agent of this Coral had uploaded it on a team. The comment must reach that agent: Send is offered, says nothing about no team, and the comment lands on the
// uploader's board. A real stand-in agent uploads the file on the isolated server; the viewer opens it with no board, at 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { guardSettings } = require('./helpers/settings_guard');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
const hexOf = data => String(data.digest || data.hex || data.id || '').replace(/^sha256:/, '');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const guard = await guardSettings();
    const B = 'noteamsend-' + Date.now().toString(36); let author;
    const httpJson = async (method, p, body, headers = {}) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    const upload = async (name, text) => { const r = await fetch(BASE + `/api/agent/artifacts?session_id=${author.sid}&tag=for+review&question=Approve+this%3F`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(text) }); const data = await r.json(); assert.equal(r.status, 201, JSON.stringify(data)); return hexOf(data); };
    // the viewer as a coral:// link opens it: no board
    const open = async (hex, name) => { await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(v=>v.openArtifactViewer('${hex}',{server:'local',filename:${JSON.stringify(name)},mediaType:'text/markdown'}))`); await waitFor(`!!document.querySelector('#artifact-viewer .artifact-viewer-markdown')`, 'the Markdown document', 10000); };
    try {
        assert.ok(process.env.CORAL_TEST_DATA_DIR, 'isolated runner only');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Writer', job_title: 'Writer' });
        author = await launchStandIn((method, p, body) => httpJson(method, p, p === '/api/sessions/launch' ? { ...body, board_id: B } : body), { displayName: 'Plan Writer' }); assert.ok(author.sid && author.token, 'real stand-in agent token');
        const liveReply = await (await fetch(BASE + '/api/sessions/live')).json(); const live = (Array.isArray(liveReply) ? liveReply : liveReply.sessions || []).find(s => s.session_id === author.sid); assert.ok(live);
        assert.ok((await httpJson('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Writer', job_title: 'Writer', session_name: `${live.agent_type}-${author.sid}` })).status < 300);
        const auth = { 'X-Coral-Session-Token': author.token };
        const viewer = '#artifact-viewer:not([hidden])', panel = `document.querySelector('${viewer} .ac-panel')`;
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            const name = 'test-plan-' + width + '.md', words = 'where is the live page ' + width;
            const hex = await upload(name, '# Test plan ' + B + ' ' + width + '\n\nOpen the connected computer\'s Live page.');
            await open(hex, name);
            // the window holds its layout until its readers answer: decide whether to open Comments only once it has settled
            await waitFor(`!!document.querySelector('${viewer}:not(.av-holding) .ac-toggle') && !!${panel}`, width + ' the comments entry', 10000);
            if (await ev(`${panel}.inert || !${panel}.offsetWidth`)) await ev(`document.querySelector('${viewer} .ac-toggle').click(); true`);
            await waitFor(`!!${panel}.querySelector('.ac-composer .ac-save-send')`, width + ' review composer with Save and Send', 10000);
            await waitFor(`!${panel}.inert && ${panel}.querySelector('.ac-input')?.getClientRects().length`, width + ' visible comment box');
            await ev(`(() => { const input = ${panel}.querySelector('.ac-input'); input.focus(); input.value = ${JSON.stringify(words)}; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            // Send is offered, and nothing says the file has no team (the bounded wait: the drafts list answers within it)
            const ready = await waitFor(`!!${panel}.querySelector('.ac-save-send:enabled') && !${panel}.querySelector('.ac-composer-send-reason:not([hidden])')`, width + ' Send offered', 8000).then(() => true, () => false);
            const why = await ev(`(${panel}.querySelector('.ac-composer-send-reason:not([hidden])') || {}).textContent || ''`);
            assert.ok(ready, `${width}: a comment on a file opened with no team can be sent to the agent that uploaded it; Send was off: "${why}"`);
            await ev(`document.querySelector('${viewer} .ac-save-send').click(); true`);
            // the comment reaches the uploader's board
            await waitFor(`fetch('/api/board/${B}/messages?subscriber_id=Plan%20Writer',{headers:${JSON.stringify(auth)}}).then(r=>r.json()).then(d=>(Array.isArray(d)?d:[]).some(m=>(m.content||'').includes(${JSON.stringify(words)})))`, width + ' the comment on the uploader\'s board', 15000);
            await ev(`document.querySelector('${viewer} .artifact-viewer-close')?.click(); true`);
            console.log('PASS a review of a file opened with no team reaches its uploader', width);
        }
    } finally { if (author) await author.stop().catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close(); }
})().catch(error => { console.error(error); process.exit(1); });
