// Task #23413 (Operator, 390 dark, beta walk 6): with a Goal filter on and nothing waiting for that goal, Needs you shows the card "Nothing waiting on you matches Goal: …" and Show all, and nothing
// else: the filtered view lists only what matches, so Getting started's "Not tied to a goal · 2 other items" group belongs to the unfiltered view. The filter names the goal by its short title, cut once,
// never "…." (the goal's title is the team's whole first request). On a phone the card is compact. Nothing leaks down the page's left edge (a column of stray "2"s at x 0-30). 1280 and 390, dark.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const GOAL = 'We are starting a small open-source tool called Tidepool. It reads tide tables from a CSV file, draws the next week as a chart and warns when a low tide falls in daylight, so people can plan rock-pool walks.';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true], [390, 844, false]]) { // 390 as a phone and as a narrow desktop window
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            // a Goal filter kept in this browser from before (how the Operator came to it): the page reads it as it loads
            await ev(`(async () => { const NF = await import(${S} + 'needs_filters.js'); NF.saveFilters({ ...NF.EMPTY, goal: ${JSON.stringify(GOAL)} }); return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            // the welcome on (as on a new install), its saves of settings going nowhere (this page must not write the shared server's settings, #19980)
            await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => (/\\/api\\/settings(\\?|$)/.test(String(u && u.url || u)) && o && /^(PUT|PATCH|POST)$/i.test(o.method || '') ? Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) : f.call(window, u, o)); return true; })()`);
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.settings = { ...state.settings, inbox_welcome: 'on' }; return true; })()`);
            // two agents wait on the person, neither for that goal: the filter hides both (the Operator's header said 2)
            await ev(`(async () => { window.__m.agents = {}; window.__m.add('perm-bot', 'A', 1, { sleeping: false, board_project: 'tide-team' }); window.__m.add('ask-bot', 'B', 1, { sleeping: false, board_project: 'tide-team' }); const ws = await import(${S} + 'websocket.js'); const { state } = await import(${S} + 'state.js'); if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
                const sessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), waiting_for_input: true, waiting_kind: /perm/.test(a.name) ? 'permission' : 'question', waiting_summary: /perm/.test(a.name) ? 'Wants to use Bash' : 'Wants to know: Pick a color', waiting_since: new Date(Date.now() - 60000).toISOString() }));
                ws.handleCoralMessage({ type: 'coral_update', servers: [], sessions }); return true; })()`);
            // Needs you, opened
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .empty-state')`, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: the filtered result`, 10000);
            await settle(300);
            const r = await ev(`(() => { const v = document.getElementById('group-table-view'), e = v.querySelector('.empty-state'), line = e && e.querySelector('.empty-state-line'), cr = e && e.getBoundingClientRect();
                const listed = [...v.querySelectorAll('.nl-row, .nl-group-head, tr.inbox-card-tr')].filter(x => x.getClientRects().length).map(x => x.textContent.replace(/\\s+/g, ' ').trim().slice(0, 60));
                const chips = [...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip, .inbox-folder-toolbar [class*=chip]')].filter(x => x.getClientRects().length && /Goal/.test(x.textContent)).map(x => x.textContent.replace(/\\s+/g, ' ').trim());
                // text drawn, and on top, inside the page's left gutter, ending before x 14 where the content starts (the Operator saw a column of clipped '2's at x 0-12)
                const edge = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = walk.nextNode())) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n); for (const b of rg.getClientRects()) if (b.width > 0 && b.right > 0 && b.right <= 14 && b.bottom > 0 && b.top < innerHeight) { const p = n.parentElement, hit = document.elementFromPoint(Math.max(0, (b.left + b.right) / 2), (b.top + b.bottom) / 2); if (!hit || !(hit === p || p.contains(hit))) continue; /* drawn there and on top: not a clipped or covered label */ edge.push(n.textContent.trim().slice(0, 12) + ' @' + Math.round(b.left) + ',' + Math.round(b.top) + ' ' + p.tagName + '.' + [...p.classList].join('.') + '#' + p.id + ' < ' + (p.closest('[id]') || {}).id); break; } }
                const pc = [...v.querySelectorAll('.nl-filter-chip')].find(b => b.getClientRects().length); return { chipRows: [...document.querySelectorAll('.nl-filter-chips')].filter(x => x.getClientRects().length).length, cardTop: cr ? Math.round(cr.top) : null, phoneChip: pc ? pc.textContent.replace(/close$/, '') : null, line: line ? line.textContent : null, card: !!e, cardH: cr ? Math.round(cr.height) : 0, listed, chips, edge: [...new Set(edge)].slice(0, 12), edgeCount: edge.length }; })()`);
            console.log(`${w}${mobile ? "" : (w < 600 ? " window" : "")}: ` + JSON.stringify(r));
            check(r.card && r.listed.length === 0, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: with nothing matching the Goal filter, only the card shows, no 'other items' group or rows: ${JSON.stringify(r.listed)}`);
            check(r.line === 'Nothing waiting on you matches Goal: We are starting a small open-source tool called Tidepool.', `${w}${mobile ? "" : (w < 600 ? " window" : "")}: the card names the goal by its short title, cut once, one full stop: ${r.line}`);
            check(r.chips.every(c => !/\u2026\.|\.\.\.|It reads tide/.test(c)), `${w}${mobile ? "" : (w < 600 ? " window" : "")}: the Goal chip is the short title: ${JSON.stringify(r.chips)}`);
            if (w < 600) check(r.chipRows === 1 && r.cardTop !== null && r.cardTop < 600, `${w}: one chip row, the card right under it: ${r.chipRows} rows, card at ${r.cardTop}`);
            if (w < 600) check(r.phoneChip === 'Goal: We are starting a small open-source tool called Tidepool', `${w}: the filter is a chip that removes it, beside the card: ${JSON.stringify(r.phoneChip)}`);
            if (mobile) check(r.cardH > 0 && r.cardH <= 200, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: the card is compact on a phone (${r.cardH} px high)`);
            check(r.edgeCount === 0, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: no text leaks down the page's left edge: ${JSON.stringify(r.edge)}`);
            const d = process.env.CORAL_SCREENSHOT_DIR; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/needs-goal-filter-${w}${mobile ? "" : (w < 600 ? "-window" : "")}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            // Show all: the unfiltered view, where Getting started is listed again
            await ev(`[...document.querySelectorAll('#group-table-view .empty-state button')].find(x => /^Show all/.test(x.textContent.trim())).click(); true`);
            await waitFor(`!document.querySelector('#group-table-view .empty-state') && document.querySelectorAll('#group-table-view .nl-row').length > 0`, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: Show all lists Getting started again`, 10000);
            await ev(`(async () => { const NF = await import(${S} + 'needs_filters.js'); NF.saveFilters({ ...NF.EMPTY }); const { state } = await import(${S} + 'state.js'); state.settings = { ...state.settings, inbox_welcome: 'off' }; return true; })()`);
        }
        // Part 2 (beta walk 6, M1): a goal page's "Review them" turns the Goal filter on. It shows as a chip that removes it, a question asked on that goal's own task is listed under it,
        // and the header's new count is the badge's. The questions route is stubbed (as in ask_subject_links); the question text is invented.
        const ASK = 'What private contact should the code of conduct give for reporting incidents?';
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} Review them: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`(() => { window.__asks = [{ board: 'tide-team', board_label: 'tide-team', kind: 'ask', id: 51, asker: 'Orchestrator', goal_id: 1, goal_title: ${JSON.stringify(GOAL)}, task_id: 1, task_title: ${JSON.stringify(GOAL)}, text: ${JSON.stringify('@Operator ' + ASK)}, at: new Date(Date.now() - 60000).toISOString() }, { board: 'tide-team', board_label: 'tide-team', kind: 'ask', id: 52, asker: 'Dev', text: '@Operator may I delete the old table?', at: new Date(Date.now() - 120000).toISOString() }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 2 && document.getElementById('group-table-view').textContent.includes(${JSON.stringify(ASK)})`, at + 'both questions', 10000);
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => { m.showNeedsForGoal(${JSON.stringify(GOAL)}); return true; })`); // what the goal page's Review them does (goal_view.js showNeeds)
            await settle(400);
            const q = await ev(`(() => { const v = document.getElementById('group-table-view'), t = v.textContent;
                const chip = [...document.querySelectorAll('button')].find(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden' && /^Goal: /.test(b.textContent.trim()) && b.closest('.nl-phone-chips, .list-bar-chips'));
                const count = document.querySelector('#top-phone-bar .nl-phone-count'), badge = document.getElementById(${mobile ? "'phone-nav-inbox-badge'" : "'nav-tab-hub-inbox-badge'"});
                return { asked: t.includes(${JSON.stringify(ASK)}), other: t.includes('may I delete the old table'), card: !!v.querySelector('.empty-state'), chip: chip ? chip.textContent.replace(/\\s+/g, ' ').trim() : null, count: count && count.getClientRects().length ? count.textContent : null, badge: badge ? badge.textContent : null }; })()`);
            check(q.asked && !q.other && !q.card, `${at}the question on the goal's own task is listed under its Goal filter, the other one is not, and there is no empty card: ${JSON.stringify(q)}`);
            check(q.chip && q.chip.startsWith('Goal: We are starting a small open-source tool called Tidepool'), `${at}the Goal filter shows as a chip: ${JSON.stringify(q.chip)}`);
            if (mobile) { const m = /\u00b7 (\d+) unread/.exec(q.count || ''); check(m && m[1] === q.badge, `${at}the header's new count is the badge's: header ${JSON.stringify(q.count)}, badge ${JSON.stringify(q.badge)}`); }
            const d = process.env.CORAL_SCREENSHOT_DIR; if (d) fs.writeFileSync(`${d}/needs-review-them-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            if (q.chip) {
                await ev(`[...document.querySelectorAll('.nl-phone-chips button, .list-bar-chips button')].find(b => b.getClientRects().length && /^Goal: /.test(b.textContent.trim())).click(); true`);
                await waitFor(`document.getElementById('group-table-view').textContent.includes('may I delete the old table')`, at + 'the chip takes the filter off', 5000).catch(() => check(false, `${at}the chip takes the filter off`));
            }
        }
        assert.deepEqual(problems, [], 'Needs you with a Goal filter:\n  ' + problems.join('\n  '));
        console.log('PASS a Goal filter that matches nothing shows only the compact card, named by the short title, with no stray text at the left edge, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
