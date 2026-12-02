// #23704: cached Needs you items on two offline computers stay separate from the empty state,
// collapsed into one summary, with readable last-known entries when expanded. Inbox and team page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTeam, seed } = require('./helpers/team_page');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], team = 'offline-summary-' + Date.now().toString(36);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setEmulatedMedia({ media: '', features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev);
            await seed(ev, team, { wide: false });
            await ev(`(async () => {
                const s = (await import((window.__coralStatic || '/static/') + 'state.js')).state;
                const ls = await import((window.__coralStatic || '/static/') + 'inbox_last_seen.js');
                const servers = [{ id: 'cached-a', label: 'Ai-workspace', status: 'online' }, { id: 'cached-b', label: 'coral 128GB', status: 'online' }];
                ls.remember(servers, Array.from({ length: 11 }, (_, i) => ({ server: i < 4 ? 'cached-a' : 'cached-b', review: {}, text: 'Review document ' + (i + 1) + '.md — Writer — cost-analysis' })), r => r.server, r => r.text);
                s.hub = true; s.servers = servers.map(x => ({ ...x, status: 'offline' })); s.liveSessions = [];
                await import((window.__coralStatic || '/static/') + 'inbox_sidebar.js');
                window.switchNavTab('hub-inbox');
            })()`);
            for (const view of ['inbox', 'team']) {
                if (view === 'team') {
                    await ev(`window.openTeamPage(${JSON.stringify(team)})`);
                    await waitFor(`!!document.querySelector('#team-tabs [role=tab]')`, 'team tabs', 8000);
                    await ev(`window.__tp.allTabs().find(t => window.__tp.tabLabel(t) === 'Needs you').click(); true`);
                }
                const host = view === 'team' ? '#team-panel-needs' : '#group-table-view';
                await waitFor(`!!document.querySelector('${host} .inbox-last-seen')`, 'offline list mounted', 10000);
                const inspect = () => ev(`(() => { const h = document.querySelector('${host}'), b = h.querySelector('.inbox-last-seen'), d = b.querySelector('details'), sum = d?.querySelector('summary'); return { summary: sum?.textContent, collapsed: !!d && !d.open, insideEmpty: !!b.closest('.empty-state'), caughtUp: /all caught up/i.test(h.textContent), overflow: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
                const before = await inspect();
                const shots = process.env.CORAL_SCREENSHOT_DIR;
                if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(`${shots}/offline-${view}-${width}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                try {
                    assert.equal(before.summary, '11 items on 2 offline computers');
                    assert.ok(before.collapsed); assert.ok(!before.insideEmpty); assert.ok(!before.caughtUp); assert.ok(!before.overflow);
                    await ev(`document.querySelector('${host} .inbox-last-seen summary').click(); true`);
                    const expanded = await ev(`(() => { const b = document.querySelector('${host} .inbox-last-seen'); return { rows: [...b.querySelectorAll('.inbox-last-seen-row')].map(r => ({ text: r.textContent, visible: !!r.getClientRects().length, display: getComputedStyle(r).display })), headings: [...b.querySelectorAll('.inbox-last-seen-head')].map(r => r.textContent), actions: b.querySelectorAll('button,a,input').length }; })()`);
                    if (shots) fs.writeFileSync(`${shots}/offline-${view}-${width}-${theme}-expanded.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
                    assert.equal(expanded.rows.length, 11); assert.ok(expanded.rows.every(r => r.visible && r.display === 'list-item')); assert.equal(expanded.headings.length, 2); assert.equal(expanded.actions, 0);
                } catch (e) { failures.push(`${view} ${width} ${theme}: ${e.message}; ${JSON.stringify(before)}`); }
            }
        }
        assert.deepEqual(failures, []);
    } finally { await removeBoards(ev, [team]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
