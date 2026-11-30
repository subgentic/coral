// Task #22446 (team pages part D, team mock v4 "Via Inbox → Teams" and "Via Agents tab", frame 0b "Archived team opened in Inbox"): a team of the Inbox's Teams folder opens its team page INSIDE the Inbox,
// /inbox/teams/<team>, with Inbox lit, the Inbox's folders at the side and "← Teams /" before the name; "← Teams" (a phone: the bar's arrow) goes back to the folder. An archived team opens the same way WITHOUT
// restoring it, and a show of the Inbox that finishes after it opened does not draw the folder over it: an Archived chip on its name line, no Add agent, the notice with Restore team (under the name on a computer, under the tabs on a phone, in fewer words), and no archive call. A team opened from the
// Agents list is /team/<team> with Agents lit and no crumb. At 1280 and 390. The history list and the projects list are stubbed in the page; the archive calls are recorded.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'team-inbox-entry');
    const S = `(window.__coralStatic || '/static/')`;
    const stub = () => ev(`(() => { const R = window.fetch; const now = Date.now(); window.__archiveCalls = [];
        const row = (id, label, i) => ({ session_id: 'board:' + id, type: 'group', title: id, board_label: label, source_type: 'board', message_count: 4, subscriber_count: 2, updated_at: new Date(now - i * 3600000).toISOString(), last_timestamp: new Date(now - i * 3600000).toISOString() });
        const sessions = [row('docs-site', 'Docs Site', 0), row('billing-revamp', 'Billing Revamp', 1)];
        const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin), m = String((o && o.method) || 'GET').toUpperCase();
            if (url.pathname === '/api/sessions/history/counts') return json({ all: 0, group: 2, notes: 0, active: 0, starred: 0, archived: 0, by_agent_type: {}, tags: [] });
            if (url.pathname === '/api/sessions/history') return json({ sessions: url.searchParams.get('type') === 'group' ? sessions : [], total: url.searchParams.get('type') === 'group' ? 2 : 0, page: 1, page_size: 50 });
            if (url.pathname === '/api/board/projects') return json(['docs-site', 'billing-revamp'].map(p => ({ project: p, board_id: p, board_label: sessions.find(s => s.title === p).board_label, subscriber_count: 2, message_count: 4, goals_brief: { open: 1, seq: 1 }, archived: p === 'docs-site', archived_at: p === 'docs-site' ? '2026-11-20T10:00:00Z' : '', goals_kept: p === 'docs-site' ? 3 : 0 })));
            if (/^\\/api\\/board\\/(docs-site|billing-revamp)\\/artifacts$/.test(url.pathname)) return json({ artifacts: [], has_more: false }); // the two teams are there (the page's "No team named" check reads this)
            const a = url.pathname.match(/^\\/api\\/board\\/([^/]+)\\/archive$/);
            if (a) { window.__archiveCalls.push(m + ' ' + a[1]); return json({ ok: true, archived: m === 'POST' }); }
            return R(u, o); }; return true; })()`);
    const teamsFolder = async at => {
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('chats-group')).then(() => true)`);
        await waitFor(`document.querySelectorAll('#group-table-view .ir-row').length >= 1`, `${at}the Teams folder`, 15000); // the Teams folder's rows (task #22530: the shared rows)
    };
    const rowOf = name => `[...document.querySelectorAll('#group-table-view .ir-row')].find(r => r.querySelector('.ir-name')?.textContent === ${JSON.stringify(name)})`;
    const lit = () => ev(`[...document.querySelectorAll('.top-nav-tab.active')].map(b => b.id + (b.getAttribute('aria-current') === 'page' ? ':page' : ''))`);
    const shown = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); await stub();
            await teamsFolder(at);
            await waitFor(`!!(${rowOf('Docs Site')})`, `${at}the archived team listed`, 8000); // its own list under "Archived teams", open on a phone too (task #22530)

            // A live team from the Teams folder: its team page inside the Inbox.
            await ev(`(${rowOf('Billing Revamp')}).querySelector('.ir-name').click(); true`);
            await waitFor(`location.pathname === '/inbox/teams/billing-revamp' && document.getElementById('team-page-view').style.display !== 'none' && /Billing Revamp/.test(document.getElementById('team-page-title').textContent)`, `${at}the team page at /inbox/teams/billing-revamp`, 10000);
            if (!mobile) {
                assert.deepEqual(await lit(), ['nav-tab-hub-inbox:page'], `${at}Inbox is the lit tab, and only it`);
                assert.equal(await ev(`document.querySelector('.sidebar-pane[data-pane="hub-inbox"]')?.hidden === false && document.querySelector('.sidebar-pane[data-pane="agents"]')?.hidden === true`), true, `${at}the Inbox's folders are at the side, not the agent list`);
                assert.deepEqual(await ev(`[...(document.getElementById('team-page-crumb')?.children || [])].map(x => x.textContent.trim())`), ['← Teams', '/'], `${at}"← Teams /" before the name`);
                assert.ok(await ev(`(() => { const c = document.getElementById('team-page-crumb').getBoundingClientRect(), t = document.getElementById('team-page-title').getBoundingClientRect(); return c.right <= t.left + 1 && Math.abs((c.top + c.bottom) / 2 - (t.top + t.bottom) / 2) < 12; })()`), `${at}the crumb is on the name's line, before it`);
            } else assert.equal(await ev(`document.getElementById('team-page-bar-back').getAttribute('aria-label')`), 'Back to Teams', `${at}the bar's arrow goes back to Teams`);
            assert.ok(await shown('#team-page-add-agent') || mobile, `${at}a live team has Add agent`);
            assert.equal(await ev(`!!document.getElementById('team-page-archived') || /Archived/.test(document.getElementById('team-page-title').textContent)`), false, `${at}a live team has no archived notice or chip`);
            await shot('live-' + w);
            // Back to the folder: "← Teams" on a computer, the bar's arrow on a phone.
            await ev(`document.getElementById(${JSON.stringify(mobile ? 'team-page-bar-back' : 'team-page-crumb')})${mobile ? '' : ".querySelector('a')"}.click(); true`);
            await waitFor(`location.pathname === '/inbox/boards' && !!(${rowOf('Billing Revamp')})`, `${at}back in the Teams folder`, 10000);

            // An archived team opens the same way, without restoring it.
            await waitFor(`!!(${rowOf('Docs Site')})`, `${at}the archived team listed`, 8000);
            await ev(`(${rowOf('Docs Site')}).querySelector('.ir-name').click(); true`);
            await waitFor(`location.pathname === '/inbox/teams/docs-site' && !!document.querySelector('#team-page-archived button')`, `${at}the archived team's page with its notice`, 10000);
            const arch = await ev(`({ chip: document.querySelector('#team-page-title .team-page-archived-chip')?.textContent, add: (e => !!e && e.getClientRects().length > 0)(document.getElementById('team-page-add-agent')), notice: document.getElementById('team-page-archived').textContent.replace(/Restore team$/, '').trim(), underTabs: (document.getElementById('team-tabs-row') || document.getElementById('team-tabs')).nextElementSibling?.id === 'team-page-archived' && document.getElementById('team-page-archived').getBoundingClientRect().top >= document.getElementById('team-tabs').getBoundingClientRect().bottom - 1 && document.getElementById('team-page-archived').getBoundingClientRect().height < 160, inHead: document.getElementById('team-page-archived').parentElement.id === 'team-page-head', calls: window.__archiveCalls.slice() })`);
            assert.equal(arch.chip, 'Archived', `${at}an Archived chip on the name's line: ${JSON.stringify(arch)}`);
            assert.equal(arch.add, false, `${at}no Add agent on an archived team: ${JSON.stringify(arch)}`);
            assert.deepEqual(arch.calls, [], `${at}opening it does not restore it: no archive call`);
            // Codex Designer's MUSTs (team mock v4): the notice is as compact as the mock's (52 px on a computer, about 70 on a phone) with a 44 px hit area round its button, and a read-only team's Goals tab has no New goal
            await waitFor(`!!document.getElementById('goals-search')`, `${at}the archived team's Goals toolbar`, 8000);
            const fit = await ev(`(() => { const n = document.getElementById('team-page-archived'), b = n.querySelector('button'), r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, on = yy => { const e = document.elementFromPoint(x, yy); return !!e && (e === b || b.contains(e)); };
                return { h: Math.round(n.getBoundingClientRect().height), btn: Math.round(r.height), hit: on(y - 21) && on(y + 21), newGoal: [...document.querySelectorAll('#team-page-view .goals-new')].filter(e => e.getClientRects().length).length }; })()`);
            assert.ok(fit.h <= (mobile ? 72 : 54) && fit.btn === (mobile ? 28 : 32), `${at}the notice is the mock's height (52 px on a computer, about 70 on a phone) and its button the mock's (32 px on a computer, 28 on a phone): ${JSON.stringify(fit)}`);
            assert.ok(fit.hit, `${at}Restore team keeps a 44 px hit area: ${JSON.stringify(fit)}`);
            assert.equal(fit.newGoal, 0, `${at}an archived team's Goals tab has no New goal (read-only, the mock): ${JSON.stringify(fit)}`);
            if (mobile) assert.ok(arch.underTabs && arch.notice === 'Archived — board, goals and tasks are kept.', `${at}a phone's notice is under the tabs, in the mock's words: ${JSON.stringify(arch)}`);
            else {
                assert.ok(arch.inHead && arch.notice === 'Docs Site is archived. Its board, goals and tasks are kept.', `${at}a computer's notice is under the name: ${JSON.stringify(arch)}`);
                assert.deepEqual(await lit(), ['nav-tab-hub-inbox:page'], `${at}Inbox stays lit`);
            }
            await shot('archived-' + w);
            // Back to Teams, then a team at once: the folder's route, still waiting while the team page was left, is not drawn over the team that opened (it hid the page and pushed /inbox/boards, task #22446).
            await new Promise(r => setTimeout(r, 300)); // sleep-ok: the late route this guards against draws nothing to wait for; 300 ms is past it (it bounced within ~100 ms)
            assert.ok(await ev(`location.pathname === '/inbox/teams/docs-site' && document.getElementById('team-page-view').getClientRects().length > 0`), `${at}the archived team's page is still on screen, at its address, after Back then a team`);

            // A team from the Agents list: /team/<team>, Agents lit, no crumb.
            await ev(`window.switchNavTab('agents'); window.openTeamPage('billing-revamp').then(() => true)`);
            await waitFor(`['/team/billing-revamp', '/team/billing-revamp/goals'].includes(location.pathname) &&document.getElementById('team-page-view').style.display !== 'none'`, `${at}the team page at /team/billing-revamp`, 10000);
            assert.equal(await ev(`!!document.getElementById('team-page-crumb')`), false, `${at}no "← Teams" when it was opened from the Agents list`);
            if (!mobile) assert.deepEqual(await lit(), ['nav-tab-agents:page'], `${at}Agents is the lit tab (team mock v4, "Via Agents tab")`);
            else assert.equal(await ev(`document.getElementById('team-page-bar-back').getAttribute('aria-label')`), 'Back to Agents', `${at}the bar's arrow goes back to Agents`);
            await shot('agents-' + w);
        }
    } finally { await client.close(); }
    console.log('PASS team page from the Inbox\'s Teams (inside the Inbox, Inbox lit, "← Teams /"), an archived team opened without restoring (chip, no Add agent, notice), and from the Agents list (Agents lit, no crumb), at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
