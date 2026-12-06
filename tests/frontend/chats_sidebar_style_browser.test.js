// task #24606 (the Operator, 12-05): the sidebar chat list (history_list.js rows) follows the All chats row style: the title on the first line, the agent at the top right in Normal,
// a chat that opened with only a picture reads "Image", Compact is one line. 1280 and 390, Compact and Normal, light and dark.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { swapTheme } = require('./helpers/theme');
const RAW = 'coral://artifacts/a5a022404732921e6f21e129fd42c63d216dbc79cd2700f6b215c2709f81732a (To read the image(s) above, run first: coral-agent artifact download <uri> for each coral://artifacts link)';
const RAW_WORDS = 'coral://artifacts/b6b022404732921e6f21e129fd42c63d216dbc79cd2700f6b215c2709f81732b (To read the image(s) above, run first: coral-agent artifact download <uri> for each coral://artifacts link) Why is the Inbox slow to open?';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const failures = [];
    try {
        await Page.enable();
        for (const [w, h, mobile, size] of [[1280, 800, false, 'compact'], [1280, 800, false, 'normal'], [390, 844, true, 'normal']]) {
            const at = `${w} px ${size}: `;
            try {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
                const pre = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await ev(size === 'compact' ? `localStorage.setItem('coral-row-size', 'compact'); true` : `localStorage.removeItem('coral-row-size'); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`window.switchNavTab('history'); Promise.all([import(${S} + 'sidebar.js'), import(${S} + 'view_switch.js')]).then(([sb, vs]) => { sb.showSidebarPane('history'); vs.showView('chats-empty-view'); document.body.setAttribute('data-nav-tab', 'history'); return true; })`);
                await ev(`(async () => { const m = await import(${S} + 'history_list.js'); const now = Date.now();
                    const row = (id, title, i, x = {}) => ({ session_id: id, type: 'agent', title, summary: 'm', agent_name: 'Orchestrator', display_name: 'Orchestrator', board_name: 'coral-hub', last_timestamp: new Date(now - i * 3600000).toISOString(), duration_sec: 600, source_type: 'claude', ...x });
                    const rows = [row('c-img', ${JSON.stringify(RAW)}, 0), row('c-words', ${JSON.stringify(RAW_WORDS)}, 1), row('c-plain', 'Fix the flaky test in the board', 2), row('c-solo', 'Plan the release', 26, { agent_name: 'Backend Dev', display_name: 'Backend Dev' })];
                    m.renderHistorySessions(rows, 4, 1, 50); return true; })()`);
                await waitFor(`document.querySelectorAll('#history-sessions-list li[data-session-id]').length === 4`, at + 'the four chats', 15000);
                await ev(framesJs(3));
                for (const theme of ['dark', 'light']) {
                    await swapTheme(ev, theme); await ev(framesJs(3));
                    if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'), d = process.env.CORAL_SCREENSHOT_DIR; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/sidebar-${w}-${size}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                    const info = await ev(`[...document.querySelectorAll('#history-sessions-list li[data-session-id]')].map(li => { const r = e => e && e.getBoundingClientRect(); const lab = li.querySelector('.session-label'), ag = li.querySelector('.sidebar-agent-name'), tm = li.querySelector('.session-time'), L = r(li);
                        return { title: lab ? lab.textContent.trim() : '', h: Math.round(L.height), agentTopRight: !!ag && r(ag).left > r(lab).left + 20 && Math.abs(r(ag).top - r(lab).top) < 14 && L.right - r(ag).right < 120, timeRight: !!tm && L.right - r(tm).right < 24, text: li.textContent.replace(/\\s+/g, ' ').trim() }; })`);
                    const ctx = at + theme + ': ' + JSON.stringify(info);
                    assert.equal(info.length, 4, ctx);
                    assert.ok(info.every(r => !/coral:/.test(r.text)), 'no raw attachment link in a row: ' + ctx);
                    assert.equal(info[0].title, 'Image', 'a chat that opened with a picture only reads Image: ' + ctx);
                    assert.equal(info[1].title, 'Why is the Inbox slow to open?', 'the person\'s own words after the attachment are the title: ' + ctx);
                    if (!mobile) {
                        if (size === 'compact') assert.ok(info.every(r => r.h <= 40 && r.timeRight), 'Compact: one line, the when at the right: ' + ctx);
                        else assert.ok(info.every(r => r.agentTopRight && r.timeRight), 'Normal: the agent and the time are at the top right of the row, on the title line: ' + ctx);
                    }
                }
                await Page.removeScriptToEvaluateOnNewDocument({ identifier: pre.identifier });
            } catch (e) { failures.push(`${at}${e.message.split('\n')[0]}`); }
        }
    } finally { await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('All sidebar chat list checks passed');
})().catch(e => { console.error(e); process.exit(1); });
