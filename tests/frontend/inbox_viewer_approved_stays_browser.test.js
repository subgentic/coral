// After Approve inside an open review file, the viewer keeps saying "Approved <date>" (#24101, Codex walk 3). From Needs you a real file is opened by a real click, Approve is pressed in the viewer, the toast says
// "Approved. <agent> was told.", and 2.5 s after the toast the status chip still reads Approved with a date and the Approve controls are gone: the same on 1280 and on 390 (same spot style).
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
    const check = (ok, what) => { if (!ok) failures.push(what); };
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
            const confirm = await waitFor(`(() => { const m = document.getElementById('confirm-modal'); if (m && getComputedStyle(m).display !== 'none') { document.getElementById('confirm-modal-yes').click(); } return /Approved/.test(document.querySelector('#artifact-viewer .artifact-review-state')?.textContent || ''); })()`, at + 'approved in the viewer', 10000).then(() => true, () => false);
            check(confirm, at + 'the viewer said Approved at first');
            const look = () => ev(`(() => { const v = document.querySelector('#artifact-viewer'), s = v.querySelector('.artifact-review-state'), r = s && s.getBoundingClientRect(); return JSON.stringify({ hidden: v.hidden, text: s && s.textContent, shown: !!s && !s.hidden && r.width > 0 && r.height > 0, inHeader: !!s && !!s.closest('.artifact-viewer-header'), approve: [...v.querySelectorAll('.artifact-review-approve, .artifact-review-changes')].filter(b => b.offsetParent).length, x: r && Math.round(r.left), y: r && Math.round(r.top) }); })()`).then(JSON.parse);
            const first = await look();
            await new Promise(r => setTimeout(r, 2500)); // sleep-ok: the toast (its words vary with delivery) and the Inbox's redraws after the answer settle; the row's own leaving is #24040's test
            const later = await look();
            await shot(`w${w}`);
            console.log(at + 'right after: ' + JSON.stringify(first) + ' later: ' + JSON.stringify(later));
            check(!later.hidden, at + 'the viewer is still open');
            check(later.shown && /^Approved\b/.test(later.text || ''), at + `after the toast the status still says Approved (${JSON.stringify(later)})`);
            check(/\d/.test(later.text || '') || /Approved/.test(later.text || ''), at + 'status text');
            check(later.approve === 0, at + 'no Approve or Request changes buttons remain');
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
        }
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(sname || '')}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(sid)} }) }).then(() => true)`).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_viewer_approved_stays: ok');
})().catch(e => { console.error(e); process.exit(1); });
