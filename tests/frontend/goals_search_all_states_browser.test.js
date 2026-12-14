// Task #26570 (walk #26565 MUSTs 1 and 2; the Operator: "search is not always there in Goals"): the Goals page shows its search at the top, not behind Filters, and a search that the
// default State (Active) hides matches of says so, with one click to show them; never a bare "No goal matches the search and filters".
// Every place a goal list is drawn: the Inbox Goals folder at 1280 (its box in the toolbar row) and on a 390 phone (the top bar's magnifier, as Artifacts and every Inbox page), and the team page's
// Goals tab at 1280 and 390. The Inbox goals are stood in at GET /api/goals, the team page's through helpers/goals_stub.js. Drives Chrome over CDP against the isolated dev server;
// CORAL_SCREENSHOT_DIR keeps a shot of each search.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { GOALS_STUB } = require('./helpers/goals_stub');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const TEAM = `qa-goal-search-${Date.now() % 100000}`, TASKS_TEAM = `qa-goal-tasks-${Date.now() % 100000}`;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

const g = (id, title, outcome, state, at) => ({ id, board_id: 'team-a', title, outcome, state, driver: 'Orchestrator', updated_at: `2026-11-${at}T10:00:00Z`, rollup: { done: 0, active: state === 'active' ? 1 : 0, blocked: 0, queued: 1 } });
// 'webhook' is in a done and a dropped goal only; 'tamarind' is in an active goal and a done one.
const INBOX_GOALS = [g(1, 'Ship the installer', 'one step, tamarind', 'active', 20), g(2, 'Fix the flaky suites', 'no retries', 'active', 19), g(4, 'Webhook retries', 'tamarind sorted', 'done', 10), g(5, 'Webhook v1 idea', 'never mind', 'dropped', 9)];
const TOTALS = { proposed: 0, active: 2, blocked: 0, done: 1, dropped: 1 };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const found = [];
    let checks = 0;
    const check = (label, ok, detail) => { checks++; if (!ok) found.push(`${label}${detail === undefined ? '' : ' - ' + detail}`); };
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const vis = `e => !!e && !!e.getClientRects().length && !e.closest('[hidden]') && getComputedStyle(e).visibility !== 'hidden'`;
    // What a list shows: the goal titles on screen, its empty or more-matches words, and the Show button with its size.
    const seen = scope => ev(`(() => { const p = document.querySelector('${scope}'), vis = ${vis};
        const titles = [...p.querySelectorAll('.goal-decision-head')].filter(vis).map(h => (h.querySelector('.goal-decision-title, .ir-name')?.textContent || '').replace(/^#\\d+\\s+/, '').replace(/goal #\\d+.*$/, '').trim());
        const words = [...p.querySelectorAll('.empty-state-line, .goals-other-states')].filter(vis).map(e => e.textContent.replace(/\\s+/g, ' ').trim()).join(' | ');
        const b = [...p.querySelectorAll('button')].filter(vis).find(x => /^Show (them|it)$/.test(x.textContent.trim())), r = b?.getBoundingClientRect();
        return { titles, words, show: b ? b.textContent.trim() : '', w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 }; })()`);
    const stateIs = (scope, word) => ev(`(() => { const p = document.querySelector('${scope}'); const b = p.querySelector('.gc-states.filter-menu>button, .filter-menu>button'); if (b) return new RegExp('${word}').test(b.textContent); const s = [...p.querySelectorAll('select')].find(x => /Show goals that are/i.test(x.getAttribute('aria-label') || '')); return !!s && new RegExp('${word}', 'i').test(s.selectedOptions[0]?.textContent || s.value); })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // ── the Inbox Goals folder ──
        for (const [label, w, h, mobile] of [['Inbox 1280', 1280, 800, false], ['Inbox 390', 390, 844, true]]) {
            const scope = '#group-table-view';
            for (const [query, want] of [['webhook', { titles: [], words: /No active goal matches\. 2 done or dropped goals match\./, show: 'Show them', after: ['Webhook retries', 'Webhook v1 idea'] }],
                ['tamarind', { titles: ['Ship the installer'], words: /1 more done goal matches\./, show: 'Show it', after: ['Ship the installer', 'Webhook retries'] }]]) {
                const at = `${label} '${query}'`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
                await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {} true`);
                await ev(`(() => { const R = window.fetch, G = ${JSON.stringify(INBOX_GOALS)}, T = ${JSON.stringify(TOTALS)}; window.__goalReads = [];
                    window.fetch = (u, o) => { if (!/\\/api\\/goals(\\?|$)/.test(String(u))) return R(u, o); const state = new URL(String(u), location.href).searchParams.get('state'); window.__goalReads.push(state || 'open');
                        const rows = state ? G.filter(x => state.split(',').includes(x.state)) : G.filter(x => !['done', 'dropped'].includes(x.state));
                        return Promise.resolve(new Response(JSON.stringify({ goals: rows, next_cursor: '', state_counts: T }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }; return true; })()`);
                await ev(`window.switchNavTab('hub-inbox'); true`);
                if (mobile) { await waitFor(`!!document.querySelector('.view-list select')`, `${at}: the folder picker`, 10000); await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'goals'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); }
                else { await waitFor(`!!document.querySelector('.view-list-item[data-key="goals"]')`, `${at}: the folders`, 10000); await ev(`document.querySelector('.view-list-item[data-key="goals"]').click(); true`); }
                await waitFor(`document.querySelectorAll('${scope} .goal-decision-head').length >= 2 && !!document.querySelector('.inbox-folder-toolbar .gc-states.filter-menu')`, `${at}: the goals`, 10000); await settle(400);
                check(`${at}: the folder opens on Active`, await stateIs(scope, 'Active'));
                if (!mobile) {
                    // MUST 1: the box is in the toolbar row at the top, not behind Filters
                    const box = await ev(`(() => { const vis = ${vis}, i = [...document.querySelectorAll('${scope} .gc-toolbar input[type=search]')].find(vis), r = i?.getBoundingClientRect(), bar = document.querySelector('${scope} .gc-toolbar .list-bar-search-row')?.getBoundingClientRect();
                        return { shown: !!i, inFilters: !!i?.closest('.list-bar-menu'), inRow: !!i?.closest('.list-bar-search-row'), w: r ? Math.round(r.width) : 0, top: r && bar ? Math.round(r.top - bar.top) : -1, barH: bar ? Math.round(bar.height) : 0 }; })()`);
                    check(`${at}: the search box shows without opening Filters`, box.shown && !box.inFilters && box.inRow && box.w >= 160, JSON.stringify(box));
                    check(`${at}: the toolbar stays one row`, box.barH > 0 && box.barH <= 60, JSON.stringify(box));
                    if (!box.shown) { await ev(`document.querySelector('${scope} .gc-toolbar .list-bar-toggle').click(); true`); await settle(200); } // the old page: the box is behind Filters
                    await ev(`(() => { const i = [...document.querySelectorAll('${scope} .gc-toolbar input[type=search]')].find(${vis}); i.focus(); i.value = '${query}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                } else {
                    // the phone: the top bar's magnifier is the page's search (every Inbox page, mock v4), a 44 px target
                    const find = await ev(`(() => { const b = [...document.querySelectorAll('.phone-bar .phone-bar-find')].find(${vis}), r = b?.getBoundingClientRect(); return { shown: !!b, w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0, top: r ? Math.round(r.top) : -1, name: b?.getAttribute('aria-label') || '' }; })()`);
                    check(`${at}: the top bar's search shows on Goals, 44 px`, find.shown && find.w >= 44 && find.h >= 44 && find.top < 80 && /goal/i.test(find.name), JSON.stringify(find));
                    await ev(`document.querySelector('.phone-bar .phone-bar-find').click(); true`);
                    await ev(`(() => { const i = [...document.querySelectorAll('.phone-bar .phone-bar-search')].find(${vis}); i.value = '${query}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                }
                await waitFor(`(() => { const p = document.querySelector('${scope}'); return [...p.querySelectorAll('button')].some(b => /^Show (them|it)$/.test(b.textContent.trim()) && b.getClientRects().length); })()`, `${at}: the other states' matches are offered`, 10000).catch(() => {});
                await settle(300);
                const s = await seen(scope);
                check(`${at}: shows ${JSON.stringify(want.titles)} under Active`, JSON.stringify(s.titles) === JSON.stringify(want.titles), JSON.stringify(s));
                check(`${at}: says what the other states hold`, want.words.test(s.words), JSON.stringify(s));
                check(`${at}: never a bare 'No goal matches'`, !/No goal matches the search and filters/.test(s.words), JSON.stringify(s));
                check(`${at}: one click shows them (${want.show})`, s.show === want.show && (!mobile || (s.h >= 44 && s.w >= 44)), JSON.stringify(s));
                await shot(`goal-search-${label.replace(/\s+/g, '-').toLowerCase()}-${query}`);
                await ev(`[...document.querySelector('${scope}').querySelectorAll('button')].find(x => /^Show (them|it)$/.test(x.textContent.trim()) && x.getClientRects().length)?.click(); true`);
                await waitFor(`(() => { const t = [...document.querySelectorAll('${scope} .goal-decision-head')].map(h => h.textContent); return ${JSON.stringify(want.after)}.every(w => t.some(x => x.includes(w))); })()`, `${at}: Show shows them`, 8000).catch(() => {});
                await settle(300);
                const after = await seen(scope);
                check(`${at}: after Show, ${JSON.stringify(want.after)} are listed`, want.after.every(t => after.titles.some(x => x.includes(t))), JSON.stringify(after));
                check(`${at}: after Show, State is All`, await stateIs(scope, 'All'));
                await ev(`try { localStorage.removeItem('coral-inbox-goals-filters'); } catch {} true`);
            }
        }
        // ── the team page's Goals tab ──
        for (const [label, w, h, mobile] of [['team page 1280', 1280, 800, false], ['team page 390', 390, 844, true]]) {
            const panel = '#team-panel-goals';
            for (const [query, want] of [['webhook', { titles: [], words: /No active goal matches\. 2 done or dropped goals match\./, show: 'Show them', after: ['Webhook retries', 'Webhook v1 idea'] }],
                ['tamarind', { titles: ['Ship the new installer'], words: /1 more done goal matches\./, show: 'Show it', after: ['Ship the new installer', 'Webhook retries'] }]]) {
                const at = `${label} '${query}'`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
                await seed(ev, TEAM); if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
                await ev(GOALS_STUB);
                await ev(`window.__goals = window.__goals.map(x => x.id === 1 ? { ...x, outcome: 'One step, tamarind.' } : x.id === 4 ? { ...x, title: 'Webhook retries', outcome: 'Tamarind sorted.' } : x.id === 5 ? { ...x, title: 'Webhook v1 idea' } : x); true`);
                await openTeam(ev, waitFor, TEAM).catch(() => {});
                await goTab(ev, settle, 'Goals'); await waitFor(`document.querySelectorAll('${panel} .goal-decision-head').length >= 1`, `${at}: the goals`, 10000); await settle(400);
                // 1280: the tab's own box; a phone: the header's magnifier stands in for it (every page's search on a phone, mock v4), a 44 px target at the top
                const box = await ev(`(() => { const vis = ${vis}, i = document.querySelector('${panel} #goals-search'); if (vis(i)) return { box: true };
                    const b = [...document.querySelectorAll('button')].filter(vis).find(x => /search/i.test(x.getAttribute('aria-label') || '') && x.getBoundingClientRect().top < 200), r = b?.getBoundingClientRect();
                    return { box: false, find: !!b, name: b?.getAttribute('aria-label') || '', w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0, cls: b?.className || '' }; })()`);
                check(`${at}: the search shows at the top`, mobile ? box.box || (box.find && box.w >= 44 && box.h >= 44) : box.box, JSON.stringify(box));
                if (mobile && !box.box) { await ev(`[...document.querySelectorAll('button')].find(x => /search/i.test(x.getAttribute('aria-label') || '') && x.getClientRects().length && x.getBoundingClientRect().top < 200).click(); true`); await settle(200); }
                await ev(`(() => { const i = document.querySelector('${panel} #goals-search'); i.focus(); i.value = '${query}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await waitFor(`[...document.querySelector('${panel}').querySelectorAll('button')].some(b => /^Show (them|it)$/.test(b.textContent.trim()) && b.getClientRects().length)`, `${at}: the other states' matches are offered`, 8000).catch(() => {});
                await settle(300);
                const s = await seen(panel);
                check(`${at}: shows ${JSON.stringify(want.titles)} under Active`, JSON.stringify(s.titles) === JSON.stringify(want.titles), JSON.stringify(s));
                check(`${at}: says what the other states hold`, want.words.test(s.words), JSON.stringify(s));
                check(`${at}: one click shows them (${want.show})`, s.show === want.show && (!mobile || (s.h >= 44 && s.w >= 44)), JSON.stringify(s));
                await shot(`goal-search-${label.replace(/\s+/g, '-')}-${query}`);
                await ev(`[...document.querySelector('${panel}').querySelectorAll('button')].find(x => /^Show (them|it)$/.test(x.textContent.trim()) && x.getClientRects().length)?.click(); true`);
                await settle(400);
                const after = await seen(panel);
                check(`${at}: after Show, ${JSON.stringify(want.after)} are listed`, want.after.every(t => after.titles.some(x => x.includes(t))), JSON.stringify(after));
                check(`${at}: after Show, State is All`, await stateIs(panel, 'All'));
            }
        }
        // ── a goal page's Tasks tab (opens on Open): the same rule for the tasks a search finds in Done ──
        const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
        for (const [sid, jt] of [['orch', 'Orchestrator'], ['be', 'Backend Dev']]) await api('POST', `/api/board/${TASKS_TEAM}/subscribe`, { subscriber_id: sid, job_title: jt });
        const made = await api('POST', `/api/board/${TASKS_TEAM}/goals`, { subscriber_id: 'Operator', title: 'Webhooks', outcome: 'x', done_when: 'y' }), G = made.body.id;
        await api('PATCH', `/api/board/${TASKS_TEAM}/goals/${G}`, { subscriber_id: 'Operator', state: 'active' });
        const mk = async title => { const r = await api('POST', `/api/board/${TASKS_TEAM}/tasks`, { title, body: 'x', created_by: 'orch', priority: 'medium', assigned_to: 'be', goal_id: G }); return r.body.id || r.body.task?.id; };
        const done = await mk('Webhook docs'); await mk('Webhook retry'); await mk('Ship it');
        await api('POST', `/api/board/${TASKS_TEAM}/tasks/claim`, { subscriber_id: 'be', task_id: done }); await api('POST', `/api/board/${TASKS_TEAM}/tasks/${done}/complete`, { subscriber_id: 'be', message: 'done', outcome: 'success' });
        for (const [label, w, h, mobile] of [['goal Tasks 1280', 1280, 900, false], ['goal Tasks 390', 390, 844, true]]) {
            const host = '#team-panel-goals';
            for (const [query, want] of [['docs', { titles: [], words: /No open task matches\. 1 done task matches\./, show: 'Show it', after: ['Webhook docs'] }], ['webhook', { titles: ['Webhook retry'], words: /1 more done task matches\./, show: 'Show it', after: ['Webhook retry', 'Webhook docs'] }]]) {
                const at = `${label} '${query}'`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: `${BASE}/team/${TASKS_TEAM}/goals/${G}` }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
                await waitFor(`document.querySelectorAll('${host} .goal-list .ir-row[data-task-id]').length >= 2 && !!document.querySelector('${host} .goal-tasks-bar input[type=search]')`, `${at}: the open tasks`, 15000).catch(() => {});
                await ev(`(() => { const i = document.querySelector('${host} .goal-tasks-bar input[type=search]'); i.focus(); i.value = '${query}'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                await settle(500);
                const s = await ev(`(() => { const p = document.querySelector('${host}'), vis = ${vis};
                    const titles = [...p.querySelectorAll('.goal-list .ir-row[data-task-id]')].filter(vis).map(r => r.querySelector('.ir-name')?.textContent.trim() || r.textContent.trim());
                    const words = [...p.querySelectorAll('.empty-state-line, .goals-other-states')].filter(vis).map(e => e.textContent.replace(/\\s+/g, ' ').trim()).join(' | ');
                    const b = [...p.querySelectorAll('button')].filter(vis).find(x => /^Show (them|it)$/.test(x.textContent.trim())), r = b?.getBoundingClientRect();
                    return { titles, words, show: b ? b.textContent.trim() : '', w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 }; })()`);
                check(`${at}: shows ${JSON.stringify(want.titles)} under Open`, want.titles.every(x => s.titles.some(y => y.includes(x))) && s.titles.length === want.titles.length, JSON.stringify(s));
                check(`${at}: says what Done holds`, want.words.test(s.words), JSON.stringify(s));
                check(`${at}: one click shows it (${want.show})`, s.show === want.show && (!mobile || (s.h >= 44 && s.w >= 44)), JSON.stringify(s));
                await shot(`goal-search-${label.replace(/\s+/g, '-')}-${query}`);
                await ev(`[...document.querySelector('${host}').querySelectorAll('button')].find(x => /^Show (them|it)$/.test(x.textContent.trim()) && x.getClientRects().length)?.click(); true`);
                await settle(400);
                const after = await ev(`[...document.querySelectorAll('${host} .goal-list .ir-row[data-task-id]')].filter(${vis}).map(r => r.textContent)`);
                check(`${at}: after Show, ${JSON.stringify(want.after)} are listed and the search is kept`, want.after.every(x => after.some(y => y.includes(x))) && await ev(`document.querySelector('${host} .goal-tasks-bar input[type=search]')?.value === '${query}'`), JSON.stringify(after));
            }
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: the Goals search shows at the top without Filters, and a search that Active hides matches of says how many done or dropped goals match, with one 44 px click to show them (Inbox 1280 and 390, team page 1280 and 390, a goal page's Tasks tab 1280 and 390)`);
    } finally { await removeBoards(ev, [TEAM, TASKS_TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
