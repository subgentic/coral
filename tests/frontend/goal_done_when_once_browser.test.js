// task #24613 (the Operator, 12-06): an open goal row says "Done when: ..." once, on its second line; the separate bottom row that repeated it is gone. Goals folder, 1280 and 390,
// Normal and Compact, light and dark. Real goals and tasks on a throwaway board.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const team = 'done-once-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    const post = (path, body) => ev(`fetch('/api/board/${team}${path}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(body)})}).then(async r=>({status:r.status,body:await r.json().catch(()=>({}))}))`);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        let seeded = false;
        for (const [w, h, mobile, size] of [[1280, 800, false, 'normal'], [1280, 800, false, 'compact'], [390, 844, true, 'normal']]) {
            const at = `${w} px ${size}: `;
            try {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await ev(size === 'compact' ? `localStorage.setItem('coral-row-size', 'compact'); true` : `localStorage.removeItem('coral-row-size'); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                if (!seeded) {
                    for (const who of ['Orchestrator', 'UI Dev']) assert.equal((await post('/subscribe', { subscriber_id: who, job_title: who })).status, 200, `${who} joins`);
                    for (const title of ['Every task is on main and in the v2.1.30 tag', 'Usage alerts and billing webhooks']) {
                        const r = await post('/goals', { subscriber_id: 'Operator', title, outcome: 'x', done_when: `${title}, and the checks are green`, driver: 'Orchestrator' });
                        assert.ok(r.body.id > 0, 'goal created ' + JSON.stringify(r));
                        assert.ok((await post('/tasks', { subscriber_id: 'Operator', title: 'a task of ' + title, goal_id: r.body.id, assigned_to: 'UI Dev', description: 'd' })).body.id > 0, 'task created');
                    }
                    seeded = true;
                }
                await ev(`(async () => { window.switchNavTab('hub-inbox'); const m = await import(${S} + 'inbox_tab.js'); await m.selectInboxTab('goals'); return true; })()`);
                await waitFor(`document.querySelectorAll('${T} .ir-goal').length >= 2`, at + 'two goal rows', 20000);
                await ev(`(() => { for (const b of document.querySelectorAll('${T} .ir-goal .ir-fold[aria-expanded=false]')) b.click(); return true; })()`);
                await ev(framesJs(3));
                for (const theme of ['dark', 'light']) {
                    await swapTheme(ev, theme); await ev(framesJs(3));
                    if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'), d = process.env.CORAL_SCREENSHOT_DIR; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/goals-${w}-${size}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                    const info = await ev(`({ strips: document.querySelectorAll('${T} .ir-brief').length, heads: [...document.querySelectorAll('${T} .ir-goal')].map(g => g.textContent.replace(/\\s+/g, ' ')), said: (document.querySelector('${T}').textContent.match(/Done when:/g) || []).length, goals: document.querySelectorAll('${T} .ir-goal').length })`);
                    const ctx = at + theme + ': ' + JSON.stringify(info);
                    assert.equal(info.strips, 0, 'no separate Done when row under a goal: ' + ctx);
                    assert.ok(info.said <= info.goals, 'Done when is said at most once a goal: ' + ctx);
                    if (size === 'normal' && !mobile) assert.equal(info.said, info.goals, 'Normal says it once on each goal row: ' + ctx);
                }
            } catch (e) { failures.push(`${at}${e.message.split('\n')[0]}`); }
        }
    } finally { try { await removeBoards(ev, [team]); } catch (e) {} await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('All goal Done-when-once checks passed');
})().catch(e => { console.error(e); process.exit(1); });
