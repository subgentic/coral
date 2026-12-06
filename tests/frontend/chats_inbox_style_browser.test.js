// task #24534 (the Operator, 12-05): All chats rows look like Needs you rows. Compact: one line (title, team, agent, status, time in columns, actions on hover); Normal: the Inbox's
// title line with the muted agent/team line under it, no visible "Agent:" / "Team:" labels and no grey cell fills on a desktop; a chat whose first message is only an attached
// picture's instructions reads "Image" (or the user's own words), never the raw attachment text. 1280 Compact and Normal, and the phone (390, Normal), light and dark.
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
    const stub = () => ev(`(async () => { const R = window.fetch; const now = Date.now();
        const row = (id, title, i, x = {}) => ({ session_id: id, type: 'agent', title, summary: 'm', agent_name: 'Orchestrator', display_name: 'Orchestrator', board_name: 'coral-hub', last_timestamp: new Date(now - i * 3600000).toISOString(), duration_sec: 600, source_type: 'claude', ...x });
        const sessions = [row('c-img', ${JSON.stringify(RAW)}, 0, { active: true }), row('c-words', ${JSON.stringify(RAW_WORDS)}, 1), row('c-plain', 'Fix the flaky test in the board', 2, { starred: true, current_task: { id: 24621, title: 'All chats Normal: current task line', status: 'in_progress', goal_id: 377, goal_title: 'Rows that read the same everywhere' } }), row('c-solo', 'Plan the release', 26, { board_name: '', agent_name: 'Backend Dev', display_name: 'Backend Dev', current_task: { id: 9, title: 'Write the release notes', status: 'pending' } })];
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
            if (url.pathname === '/api/sessions/history/counts') return json({ all: 4, group: 0, notes: 0, active: 1, starred: 1, archived: 0, by_agent_type: { claude: 4 }, tags: [] });
            if (url.pathname === '/api/sessions/history') return json({ sessions, total: 4, page: 1, page_size: 50 });
            return R(u, o); }; return true; })()`);
    const failures = [];
    try {
        await Page.enable();
        for (const [w, h, mobile, size] of [[1280, 800, false, 'compact'], [1280, 800, false, 'normal'], [390, 844, true, 'compact']]) {
            const at = `${w} px ${size}: `;
            try {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
                const pre = await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await ev(size === 'compact' ? `localStorage.setItem('coral-row-size', 'compact'); true` : `localStorage.removeItem('coral-row-size'); true`);
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
                await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub();
                await ev(`window.switchNavTab('hub-inbox'); true`);
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats')).then(() => true)`);
                await waitFor(`document.querySelectorAll('#group-table-view .dt-table tbody tr:not(.dt-group)').length === 4`, at + 'the four chats', 15000);
                await ev(framesJs(3));
                for (const theme of ['dark', 'light']) {
                    await swapTheme(ev, theme); await ev(framesJs(3));
                    if (process.env.CORAL_SCREENSHOT_DIR) { const fs = require('node:fs'), d = process.env.CORAL_SCREENSHOT_DIR; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/chats-${w}-${size}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                    const info = await ev(`[...document.querySelectorAll('#group-table-view .dt-table tbody tr:not(.dt-group)')].map(r => { const q = s => [...r.querySelectorAll(s)], vis = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
                        const labels = q('.dt-td').map(td => getComputedStyle(td, '::before').content).filter(c => !/^(none|normal)$/.test(c));
                        const fills = q('.dt-td').filter(td => vis(td) && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(getComputedStyle(td).backgroundColor)).map(td => td.dataset.key + ':' + getComputedStyle(td).backgroundColor);
                        const b = r.querySelector('button.dt-primary'); const mt = r.querySelector('.ir-native-meta'), tt = r.querySelector('.ir-native-title'), metaTopRight = !!mt && !!tt && Math.abs(mt.getBoundingClientRect().top - tt.getBoundingClientRect().top) < 14 && mt.getBoundingClientRect().left > tt.getBoundingClientRect().left + 200 && r.getBoundingClientRect().right - mt.getBoundingClientRect().right < 400 && (() => { const tm = r.querySelector('.ir-native-time'), fl = r.querySelector('.dt-chat-flags .dt-flag'); return !!tm && !!fl && r.getBoundingClientRect().right - tm.getBoundingClientRect().right < 24 && fl.getBoundingClientRect().right <= tm.getBoundingClientRect().left && Math.abs((fl.getBoundingClientRect().top + fl.getBoundingClientRect().height / 2) - (tm.getBoundingClientRect().top + tm.getBoundingClientRect().height / 2)) < 10; })() && tt.getBoundingClientRect().top - r.getBoundingClientRect().top < 20; const ac = r.querySelector('.dt-chat-flags'), star = r.querySelector('.dt-flag-on'); return { metaTopRight, title: b ? b.textContent.trim().replace(/^Unread/, '').trim() : '', actions: !ac ? 'none' : (star ? getComputedStyle(star).opacity : getComputedStyle(ac.querySelector('.dt-flag')).opacity) === '0' ? 'hidden' : 'shown', h: Math.round(r.getBoundingClientRect().height), labels, fills, text: r.textContent.replace(/\\s+/g, ' ').trim() }; })`);
                    const ctx = at + theme + ': ' + JSON.stringify(info);
                    assert.equal(info.length, 4, ctx);
                    // task #24621: Normal says the task (and goal) the agent is on under the title, muted, on one line; a chat with no task has no line; Compact stays one line
                    const lines = await ev(`[...document.querySelectorAll('#group-table-view .dt-table tbody tr:not(.dt-group)')].map(r => { const e = r.querySelector('.dt-title-task'); return e && e.getClientRects().length ? { text: e.textContent, oneLine: e.getBoundingClientRect().height < 24, belowTitle: e.getBoundingClientRect().top >= r.querySelector('button.dt-primary').getBoundingClientRect().bottom - 2 } : null; })`);
                    if (size === 'compact') assert.ok(lines.every(l => !l), 'Compact: no task line: ' + ctx);
                    else {
                        assert.deepEqual(lines.map(l => l && l.text), [null, null, '#24621 All chats Normal: current task line \u00b7 Rows that read the same everywhere', '#9 Write the release notes'], 'Normal: the task and goal under the title, none for a chat on no task: ' + JSON.stringify(lines));
                        assert.ok(lines.filter(Boolean).every(l => l.oneLine && l.belowTitle), 'the task line is one line under the title: ' + JSON.stringify(lines));
                    }
                    assert.ok(info.every(r => !/coral:/.test(r.text)), 'no raw attachment link in a row: ' + ctx);
                    assert.equal(info[0].title, mobile ? info[0].title : 'Image', 'a chat that opened with a picture only reads Image: ' + ctx);
                    if (!mobile) assert.equal(info[1].title, 'Why is the Inbox slow to open?', 'the person\'s own words after the attachment are the title: ' + ctx);
                    if (!mobile) {
                        assert.ok(info.every(r => r.labels.length === 0), 'no visible field label (Agent:, Team:, Star, archive...): ' + ctx);
                        assert.ok(info.every(r => r.fills.length === 0), 'no grey fill on a cell: ' + ctx);
                        if (size === 'compact') assert.ok(info.every(r => r.h <= 40), 'Compact: one line: ' + ctx);
                        else assert.ok(info.every(r => r.h <= 80 && r.metaTopRight), 'Normal: the agent and team are at the top right of the row, on the title line: ' + ctx);
                        assert.deepEqual(info.map(r => r.actions), size === 'compact' ? ['hidden', 'hidden', 'shown', 'hidden'] : ['hidden', 'hidden', 'shown', 'hidden'], 'the row actions wait for the hover, a starred chat keeps its star: ' + ctx);
                    }
                }
                await Page.removeScriptToEvaluateOnNewDocument({ identifier: pre.identifier });
            } catch (e) { failures.push(e.message); console.error(e.stack); }
        }
        assert.deepEqual(failures, []);
        console.log('\nAll chat row style checks passed');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
