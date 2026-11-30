// Task #22677 (Operator report): a review task ("Review #N: <title>") is drawn once, as the task it reviews: "Reviewing task #N · <title>". No view shows the text "Review #" or both
// task numbers. Seeds a task in review and the review task an agent is working on; 1280 and 390 px, the team page's Tasks and Agents tabs.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'rvonce-' + Date.now().toString(36), failures = [];
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['qa', 'QA Reviewer']]) await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: sid, job_title: jt });
        const a = await api('POST', `/api/board/${B}/tasks`, { title: 'Artifacts size column', body: 'x', assigned_to: 'orch', created_by: 'orch', priority: 'medium' });
        const A = a.body.id || a.body.task?.id;
        const r = await api('POST', `/api/board/${B}/tasks`, { title: `Review #${A}: Artifacts size column`, body: 'x', assigned_to: 'qa', created_by: 'orch', priority: 'medium' });
        const R = r.body.id || r.body.task?.id;
        await api('POST', `/api/board/${B}/tasks/claim`, { subscriber_id: 'qa', task_id: R });
        if (!A || !R) throw new Error('seed failed: ' + JSON.stringify([a, r]));
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            for (const tab of ['tasks', 'agents']) {
                await ev(`window.openTeamPage(${JSON.stringify(B)}, { tab: ${JSON.stringify(tab)} }); true`);
                await waitFor(`document.querySelector('#team-panel-${tab}:not([hidden])')?.innerText.includes('Reviewing task')`, `${w} ${tab}: the review task reads "Reviewing task #${A}"`, 8000).catch(e => failures.push(String(e.message)));
                const text = await ev(`(document.querySelector('#team-panel-${tab}:not([hidden])') || document.body).innerText`);
                if (process.env.CORAL_SCREENSHOT_DIR) { require('node:fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('node:fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/${process.env.SHOT_TAG || 'after'}_${tab}_${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                if (/Review #/.test(text)) failures.push(`${w} ${tab}: shows "Review #": ${JSON.stringify(text.slice(0, 300))}`);
                if (text.includes(`#${R}`)) failures.push(`${w} ${tab}: shows the review task's own number #${R}: ${JSON.stringify(text.slice(0, 300))}`);
                if (!text.includes(`Reviewing task #${A}`)) failures.push(`${w} ${tab}: no "Reviewing task #${A}": ${JSON.stringify(text.slice(0, 300))}`);
            }
        }
    } finally { try { await removeBoards(ev, [B]); } catch {} await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS');
})().catch(e => { console.error(e); process.exit(1); });
