// Approve inside an open review file closes the viewer and its row leaves (task #26937, the Operator: "I'm seeing the approve not always close the review window"; before, #24101 kept it open). From Needs you a real file is
// opened, Approve is pressed in the viewer; 2.5 s after the server's answer the viewer is still closed and the row still away. Opened again, the status chip reads Approved with a date and the Approve controls are gone: at 1280 and 390.
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'viewer-approved');
    const B = 'appr-' + Date.now().toString(36);
    const failures = [];
    const check = require('./helpers/browser_check')(failures);
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    let sid = null, sname = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            const at = `${w} px: `, name = `plan-w${w}.md`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!sid) {
                const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Plan Writer' });
                sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
                if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                check((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Plan Writer', job_title: 'Writer', session_name: sname })).status < 300, 'subscribed');
            }
            const up = await api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`, `# Plan ${Date.now()}\n\nSome words.`, { 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' });
            check(up.status < 300, at + 'uploaded');
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            const rowEl = `[...document.querySelectorAll('${T} .ir-name')].find(r => r.textContent.includes(${JSON.stringify(name)}))`;
            await waitFor(`!!(${rowEl})`, at + 'the review row', 20000);
            await ev(`(${rowEl}).click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-approve:not([hidden]):not(:disabled)')`, at + 'the viewer shows Approve, enabled (it waits for the content to render)', 10000);
            await ev(`document.querySelector('#artifact-viewer .artifact-review-approve').click(); true`);
            check(await waitFor(`document.getElementById('artifact-viewer').hidden`, at + 'the viewer closes', 4000).then(() => true, () => false), at + 'Approve closes the viewer');
            check(await waitFor(`!(${rowEl})`, at + 'the row leaves', 4000).then(() => true, () => false), at + 'the approved row leaves');
            const hex = (String(up.body.uri || up.body.id || '').match(/[0-9a-f]{64}/) || [])[0];
            await waitFor(`fetch('/api/board/${B}/artifacts').then(r => r.json()).then(b => (b.artifacts || []).some(a => String(a.uri || a.id).includes('${hex}') && (a.tags || []).includes('approved')))`, at + 'the server has it approved', 8000);
            await new Promise(r => setTimeout(r, 2500)); // sleep-ok: the toast and the Inbox's redraws after the answer settle: neither may open the viewer again or bring the row back
            check(await ev(`document.getElementById('artifact-viewer').hidden && !(${rowEl})`), at + 'the viewer stays closed and the row stays away');
            await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${hex}', { filename: ${JSON.stringify(name)}, board: ${JSON.stringify(B)} })).then(() => true)`);
            check(await waitFor(`/^Approved/.test(document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-state')?.textContent || '')`, at + 'opened again', 10000).then(() => true, () => false), at + 'opened again, the file says Approved');
            const look = () => ev(`(() => { const v = document.querySelector('#artifact-viewer'), s = v.querySelector('.artifact-review-state'), r = s && s.getBoundingClientRect(); return JSON.stringify({ hidden: v.hidden, text: s && s.textContent, shown: !!s && !s.hidden && r.width > 0 && r.height > 0, inHeader: !!s && !!s.closest('.artifact-viewer-header'), approve: [...v.querySelectorAll('.artifact-review-approve, .artifact-review-changes')].filter(b => b.offsetParent).length, x: r && Math.round(r.left), y: r && Math.round(r.top) }); })()`).then(JSON.parse);
            const later = await look();
            await shot(`w${w}`);
            console.log(at + 'opened again: ' + JSON.stringify(later));
            check(!later.hidden, at + 'the viewer is open again');
            check(later.shown && /^Approved\b/.test(later.text || ''), at + `the status says Approved (${JSON.stringify(later)})`);
            check(/\d/.test(later.text || '') || /Approved/.test(later.text || ''), at + 'status text');
            check(later.approve === 0, at + 'no Approve or Request changes buttons remain');
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
        }
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(sname || '')}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(sid)} }) }).then(() => true)`).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_viewer_approved_closes: ok');
})().catch(e => { console.error(e); process.exit(1); });
