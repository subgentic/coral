// The Analytics tab's "Tokens per commit" section (#7526, UI/UX's pace r2): for one team, tokens per landed commit over the last 24 hours against the 7 days before, the usual line, a bar a day, who spends, and how it is counted. Counts come from
// GET /api/board/<team>/spend?range=24h|7d (stubbed here: the page divides); tokens are input plus output with the cache reads beside them; an agent with no token source is "Not measured" in one cell, never zero; the Orchestrator's commits read "team";
// an author that matches no agent is "Unattributed"; no commit is said, not divided by zero. Task #24410 (the approved mock of task #24403) re-laid both views out: six tiles (label, value, one line), then the chart
// and the table side by side in two cards; "How it is counted", the chart captions and the table glossaries moved behind info icons that open one modal, and are pinned there. 1280 and 390 px, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const sceneShots = require('./helpers/scene_shots');
const { coralReady } = require('./helpers/wait');
const TEAM = 'coral-go-team';
const FIX = { board: TEAM, range_hours: 24, generated_at: '2026-10-25T10:00:00Z',
    tokens: { window: { input: 2000000, output: 1100000, cache_read: 61000000, cache_write: null }, usual: { input: 6000000, output: 3000000, cache_read: 90000000, cache_write: null } },
    commits: { available: true, repo: 'coral', branch: 'main', window: 6, usual: 25, unattributed: 1, capped: false, queue_landed: {} }, tool_calls: { window: 420, usual: 1500, measured_agents: 3, of_agents: 4 },
    per_day: [0, 1, 2, 3, 4, 5, 6].map(i => ({ day: `2026-10-${19 + i}`, tokens: i === 6 ? 3100000 : 1200000 + i * 20000, commits: i === 2 ? 0 : (i === 6 ? 6 : 3), tool_calls: i === 6 ? 420 : 200 })),
    per_hour: Array.from({ length: 24 }, (_, h) => ({ hour: `2026-10-25T${String(h).padStart(2, '0')}:00:00Z`, tokens: 100000, commits: h % 4 === 0 ? 1 : 0, tool_calls: 30 })),
    task_time: { window: { done: 14, median_s: 2280, p90_s: 7500, wait_median_s: 720, review_median_s: 2820, rounds_mean: 1.6, sent_back: 3 }, usual: { done: 77, median_s: 1860, p90_s: 6000 },
        per_day: [3, 2, 0, 1, 4, 2, 14].map((n, i) => ({ day: `2026-10-${19 + i}`, done: n })), per_hour: Array.from({ length: 24 }, (_, h) => ({ hour: `2026-10-25T${String(h).padStart(2, '0')}:00:00Z`, done: h % 3 === 0 ? 1 : 0 })),
        agents: [{ name: 'Frontend Dev', done: 5, median_s: 3120, sent_back: 2 }, { name: 'Backend Dev', done: 3, median_s: 2040, sent_back: 0 }] },
    agents: [{ name: 'Frontend Dev', role: 'Developer', tokens: 800000, share: 0.26, commits: 2, cache_reads: 14000000, tool_calls: 120, tool_calls_measured: true, measured: true },
        { name: 'Orchestrator', role: 'Orchestrator', orchestrator: true, tokens: 600000, share: 0.19, commits: 0, cache_reads: 12000000, tool_calls: 90, tool_calls_measured: true, measured: true },
        { name: 'Gemini Dev', role: 'Developer', tokens: null, share: null, commits: 2, cache_reads: null, tool_calls: null, tool_calls_measured: false, measured: false },
        { name: 'Unattributed', role: '', tokens: null, share: null, commits: 1, cache_reads: null, tool_calls: null, measured: false }], measured_agents: 3, of_agents: 4 };

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const results = [];
    const shot = sceneShots(Page, 'analytics-spend');
    const run = async (name, fn) => { try { await fn(); results.push([name, null]); console.log('   ok   ' + name); } catch (e) { results.push([name, e]); console.log('   FAIL ' + name + ': ' + String(e.message).slice(0, 300)); } };
    const text = sel => ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
    const tiles = id => ev(`[...document.querySelectorAll('#${id} .atab-kpi')].map(t => [t.querySelector('.atab-kpi-k').textContent.trim(), t.querySelector('.atab-kpi-v').textContent.trim(), (t.querySelector('.an-tile-d') || {}).textContent || ''])`);
    // opens the info modal of the icon `sel`, returns its body's text (and its terms), and shuts it (task #24410)
    const info = async sel => { await ev(`document.querySelector(${JSON.stringify(sel)}).click(); true`); await waitFor(`!!document.querySelector('.ainfo-modal')`, 'the info modal of ' + sel, 4000);
        const r = await ev(`({ text: document.querySelector('.ainfo-modal .ainfo-body').textContent.replace(/\\s+/g, ' ').trim(), terms: [...document.querySelectorAll('.ainfo-modal .ainfo-body dt')].map(d => d.textContent), head: document.querySelector('.ainfo-modal h3').textContent })`);
        await ev(`document.querySelector('.ainfo-modal .ainfo-x').click(); true`); await waitFor(`!document.querySelector('.ainfo-modal')`, 'the modal shut', 4000); return r; };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__spendReq = []; window.__spendPaths = []; window.__spend = ${JSON.stringify(FIX)}; window.__spendStatus = 200; const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (/\\/api\\/(?:remote\\/[^/]+\\/api\\/)?board\\/[^/]+\\/spend$/.test(url.pathname)) { window.__spendReq.push(url.search); window.__spendPaths.push(url.pathname); return Promise.resolve(new Response(JSON.stringify(window.__spend), { status: window.__spendStatus, headers: { 'Content-Type': 'application/json' } })); }
                return R(u, o); };
            window._coralSetLiveSessions([{ session_id: 'a-1', name: 'a-1', agent_type: 'claude', board_project: '${TEAM}', display_name: 'Frontend Dev', working_directory: '/tmp/x' }]); return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`document.querySelectorAll('#cost-spend .atab-kpi').length >= 6`, 'the section', 10000);
        await run('the numbers: tokens per commit against usual, tool calls, commits, usual commits, cache reads (not in the total)', async () => {
            // the six tiles of the approved mock (task #24410): the change against usual is the first tile's line, with its arrow, amber as the page warns at 30% above
            assert.deepEqual(await tiles('cost-spend'), [['Tokens per commit', '516.7K', '\u25b2 44% above usual'], ['Usual', '360K', '7 days before'], ['Tool calls per commit', '70', '3 of 4 agents measured'], ['Commits landed', '6', '1 unattributed'], ['Usual commits', '25', '7 days before'], ['Cache reads', '61M', '']]);
            assert.ok(await ev(`document.querySelector('#cost-spend .atab-kpi .atab-kpi-d').classList.contains('an-warn')`), 'the change is amber: 44% is past the 30% the page warns at');
            assert.equal(await ev(`document.querySelectorAll('#cost-spend .spend-headline, #cost-spend .spend-sub').length`), 0, 'no summary sentence and no team line when the tiles have the numbers (task #24410)');
            assert.match((await info('#cost-spend .atab-kpi .ainfo-btn[data-info="Cache reads"]')).text, /not in the Tokens figure/, '"not in the total" is behind the Cache reads icon');
        });
        await run('one bar a day, today amber when 30% above usual, the usual line', async () => {
            const b = await ev(`(() => ({ bars: document.querySelectorAll('#cost-spend .spend-bar').length, high: [...document.querySelectorAll('#cost-spend .spend-bar')].map(x => x.classList.contains('spend-bar-high')), usual: !!document.querySelector('#cost-spend .spend-usual'), label: document.querySelector('#cost-spend .spend-bars').getAttribute('aria-label') }))()`);
            assert.equal(b.bars, 6, 'a day with no commit has no bar, not a stub'); assert.deepEqual(b.high, [false, false, false, false, false, true]); assert.equal(b.usual, true); assert.match(b.label, /usual 360K/);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-spend .spend-xaxis span')].map(x => x.textContent)`), ['Oct 19', 'Oct 20', 'Oct 21', 'Oct 22', 'Oct 23', 'Oct 24', 'Oct 25'], 'a day under each bar, as the mock says it');
            // what the dashed line and the amber bar mean is behind the chart's icon, not a caption (task #24410, the mock's section 4)
            assert.ok(!/Dashed line/.test(await text('#cost-spend')), 'no caption under the chart');
            const about = await info('#cost-spend .spend-box .ainfo-btn[data-info="Tokens per commit, each day"]');
            assert.match(about.text, /The dashed line is the usual figure, from the 7 days before\. The last bar is amber when it is 30% above\./);
        });
        await run('who spends: a Not measured note, team for the Orchestrator, an Unattributed row', async () => {
            const t = await ev(`[...document.querySelectorAll('#cost-spend .dt-table tbody tr')].map(r => [...r.children].map(c => c.textContent.trim()))`);
            assert.deepEqual(t[0], ['Frontend Dev', '800K', '26%', '2', '14M', '120']); assert.deepEqual(t[1], ['Orchestrator', '600K', '19%', 'team', '12M', '90']);
            assert.deepEqual(t[2], ['Gemini DevNot measured', '', '', '', '', '']); assert.deepEqual(t[3], ['UnattributedCommits whose author matches no agent', '', '', '', '', '']); // the note is under the name: no zeros, no dashes in the figure cells
            // "How it is counted" is no fold on the page: it is behind the Tokens per commit tile's icon (task #24410, the mock's section 4)
            assert.equal(await ev(`document.querySelectorAll('#cost-spend .spend-how, #cost-spend details').length`), 0, 'no How it is counted fold');
            const how = (await info('#cost-spend .atab-kpi .ainfo-btn[data-info="Tokens per commit"]')).text;
            assert.match(how, /counts, not proof of who did the work/); assert.match(how, /shared by several teams, Unattributed can include other teams/);
        });
        await run('commits that could not be read are said with their reason, not as zero', async () => {
            await ev(`window.__spend = { ...window.__spend, commits: { available: false, reason: "the repository's history could not be read", window: null, usual: null, unattributed: 0 } }; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`/Commits could not be read/.test((document.querySelector('#cost-spend .spend-headline') || {}).textContent || '')`, 'the reason', 6000);
            assert.equal(await text('#cost-spend .spend-headline'), 'Commits could not be read: the repository\'s history could not be read. 3.1M tokens were spent.');
            await ev(`window.__spend = ${JSON.stringify(FIX)}; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`document.querySelector('#cost-spend .atab-kpi .atab-kpi-v')?.textContent === '516.7K' && !document.querySelector('#cost-spend .spend-headline')`, 'back to normal: the tiles say it, the sentence is gone (task #24410)', 6000);
        });
        await run('the trend toggles: Tool calls changes the chart and its name, Hourly draws 24 hours', async () => {
            const pick = (group, key) => ev(`document.querySelector('#cost-spend .spend-toggle[aria-label="${group}"] [data-key="${key}"]').click(); true`);
            await pick('Trend shows', 'tools');
            assert.match(await text('#cost-spend .spend-box h3.atab-h'), /Tool calls per commit, each day/);
            assert.match(await ev(`document.querySelector('#cost-spend .spend-bars').getAttribute('aria-label')`), /Tool calls per commit each day/);
            await pick('Trend by', 'hour');
            assert.match(await text('#cost-spend .spend-box h3.atab-h'), /Tool calls per commit, each hour/);
            assert.equal(await ev(`document.querySelectorAll('#cost-spend .spend-bar-col').length`), 24, '24 hours');
            assert.equal(await ev(`document.querySelectorAll('#cost-spend .spend-bar').length`), 6, 'only the hours with a commit have a bar');
            await pick('Trend shows', 'tokens'); await pick('Trend by', 'day');
            assert.match(await text('#cost-spend .spend-box h3.atab-h'), /Tokens per commit, each day/);
        });
        await run('shots of the two views (CORAL_SCREENSHOT_DIR)', async () => {
            const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return;
            const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true });
            for (const [key, name] of [['per-commit', 'tokens-per-commit'], ['task-time', 'task-time']]) {
                await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView(${JSON.stringify(key)}); return true; })()`);
                await new Promise(r => setTimeout(r, 600)); // sleep-ok: the view draws after the choice
                fs.writeFileSync(`${d}/analytics-${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            }
        });
        await run('the two views are one page shape (#7688, task #24410): the tiles, then the chart and the table side by side in two cards with the same header', async () => {
            assert.equal(await ev(`document.querySelectorAll('#cost-task-time .spend-headline').length`), 0, 'tasks were done: the tiles say it, no summary sentence');
            const shape = await ev(`(() => { const out = {}; for (const id of ['cost-spend', 'cost-task-time']) { const r = document.getElementById(id), body = r.querySelector('.spend-body, .time-body'), row = body && body.querySelector(':scope > .an-row'), cards = row ? [...row.children] : [];
                out[id] = { kids: body ? [...body.children].map(e => e.className.split(' ')[0]).join(',') : null, cards: cards.map(c => [c.classList.contains('an-card'), !!c.querySelector(':scope > .an-ch > h3.atab-h')].join('/')), folds: r.querySelectorAll('details').length }; } return out; })()`);
            for (const id of ['cost-spend', 'cost-task-time']) {
                assert.equal(shape[id].kids, 'an-tiles,an-row', id + ': the tiles, then one row: ' + JSON.stringify(shape));
                assert.deepEqual(shape[id].cards, ['true/true', 'true/true'], id + ': the chart and the table are each a card with a title in its header: ' + JSON.stringify(shape));
                assert.equal(shape[id].folds, 0, id + ': no How it is counted fold');
            }
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView('task-time'); return true; })()`);
            await waitFor(`document.querySelector('#cost-task-time .an-row')?.getBoundingClientRect().width > 0`, 'Task time on screen', 6000);
            const side = await ev(`(() => { const [a, b] = [...document.querySelector('#cost-task-time .an-row').children].map(c => c.getBoundingClientRect()); return { top: Math.abs(a.top - b.top) < 2, left: a.right <= b.left }; })()`);
            assert.deepEqual(side, { top: true, left: true }, 'at 1280 the chart and the table share a row');
            assert.match((await info('#cost-task-time .atab-kpi .ainfo-btn[data-info="Median time"]')).text, /middle time from claimed to done/, '"claimed to done" is behind the Median time icon');
            assert.match((await info('#cost-task-time .atab-kpi .ainfo-btn[data-info="In review"]')).text, /from assignment to approval/, '"assignment to approval" is behind the In review icon');
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'analytics_views.js'); m.selectView('per-commit'); return true; })()`);
        });
        await run('the tables explain their words behind an (i) (#10001, task #24410): Who spends and By agent each have one, and it opens the modal on the glossary', async () => {
            for (const [id, key, words] of [['cost-spend', 'Who spends', ['Tokens', 'Share', 'Commits', 'Cache reads', 'Tool calls']], ['cost-task-time', 'Task time by agent', ['Tasks done', 'Median time', 'Sent back']]]) {
                const btn = await ev(`(() => { const b = document.querySelector('#${id} .spend-who h3.atab-h .ainfo-btn'); return b && [b.dataset.info, b.getAttribute('aria-haspopup')]; })()`);
                assert.deepEqual(btn, [key, 'dialog'], id + ': an (i) in the title that opens a dialog');
                assert.deepEqual((await info(`#${id} .spend-who h3.atab-h .ainfo-btn`)).terms, words, id + ': the words of its table');
            }
        });
        await run('Task time: six tiles, tasks done with Daily and Hourly, by agent; a measure the endpoint does not return is left out', async () => {
            assert.deepEqual(await tiles('cost-task-time'), [['Tasks done', '14', 'usual 11 a day'], ['Median time', '38 min', 'usual 31 min'], ['Slowest 1 in 10', '2 h 05 min', 'usual 1 h 40 min'], ['Wait to be claimed', '12 min', ''], ['In review', '47 min', ''], ['Sent back 2+ times', '3 of 14', '1.6 rounds average']], 'the six tiles of the approved mock (task #24410)');
            assert.equal(await ev(`document.querySelectorAll('#cost-task-time .spend-bar').length`), 6, 'the day with no task done has no bar');
            await ev(`window.__spend.task_time.per_day[window.__spend.task_time.per_day.length - 1].done = 99; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`document.querySelectorAll('#cost-task-time .spend-bar').length > 0`, 'the chart again', 6000);
            assert.equal(await ev(`document.querySelectorAll('#cost-task-time .spend-bar-high').length`), 0, 'more tasks done than usual is not drawn in the warning colour');
            assert.equal(await ev(`document.querySelectorAll('#cost-task-time .spend-box .spend-note').length`), 0, 'no caption under the chart: it is behind the icon (task #24410)');
            assert.ok(!/amber/.test((await info('#cost-task-time .spend-box .ainfo-btn[data-info="Tasks done"]')).text), 'and its explanation does not promise amber');
            await ev(`document.querySelector('#cost-task-time .spend-toggle [data-key="hour"]').click(); true`);
            assert.equal(await ev(`document.querySelectorAll('#cost-task-time .spend-bar-col').length`), 24);
            await ev(`document.querySelector('#cost-task-time .spend-toggle [data-key="day"]').click(); true`);
            const rows = await ev(`[...document.querySelectorAll('#cost-task-time .dt-table tbody tr')].map(r => [...r.children].map(c => c.textContent.trim()))`);
            assert.deepEqual(rows, [['Frontend Dev', '5', '52 min', '2'], ['Backend Dev', '3', '34 min', '0']]);
            await ev(`delete window.__spend.task_time.window.p90_s; delete window.__spend.task_time.window.wait_median_s; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`document.querySelectorAll('#cost-task-time .atab-kpi').length === 4`, 'two measures left out', 6000);
            assert.ok(!(await ev(`document.getElementById('cost-task-time').textContent`)).match(/Slowest 1 in 10|Wait to be claimed/), 'no slowest and no wait tile, and no 0 or dash in their place');
            await ev(`window.__spend = ${JSON.stringify(FIX)}; true`);
        });
        await run('no commit landed is said, not divided by zero', async () => {
            await ev(`window.__spend = { ...window.__spend, commits: { window: 0, usual: 25, unattributed: 0 } }; true`); await ev(`window._refreshCostDashboard ? window._refreshCostDashboard({ force: true }) : 0; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`/No commit landed/.test((document.querySelector('#cost-spend .spend-headline') || {}).textContent || '')`, 'the no-commit headline', 6000);
            assert.equal(await text('#cost-spend .spend-headline'), 'No commit landed in 24 h. 3.1M tokens were spent.');
        });
        await run('Tokens per commit says it needs a git folder when none of the team is in one (#10482)', async () => {
            await ev(`window.__spend = { ...window.__spend, commits: { available: false, reason: "no repository found for this board's agents", window: 0, usual: 0, unattributed: 0 } }; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`/git folder/.test((document.querySelector('#cost-spend .spend-headline') || {}).textContent || '')`, 'the git folder line', 6000);
            assert.equal(await text('#cost-spend .spend-headline'), 'Tokens per commit needs a git folder, and none of this team\'s agents is in one. 3.1M tokens were spent. Start the team in a folder that is a git repository (run git init in it) to see this.');
            await ev(`window.__spend = ${JSON.stringify(FIX)}; true`);
        });
        await run('a repository lookup that ran out of time says so and to Refresh, never "run git init" (task #24760)', async () => {
            await ev(`window.__spend = { ...window.__spend, commits: { available: false, reason: "reading the repository took too long; Refresh to try again", window: 0, usual: 0, unattributed: 0 } }; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`/took too long/.test((document.querySelector('#cost-spend .spend-headline') || {}).textContent || '')`, 'the took too long line', 6000);
            assert.equal(await text('#cost-spend .spend-headline'), 'Commits could not be read: reading the repository took too long; Refresh to try again. 3.1M tokens were spent.');
            await ev(`window.__spend = ${JSON.stringify(FIX)}; true`);
        });
        await run('the 7 day range asks range=7d; a 404 says there is no data', async () => {
            await ev(`document.getElementById('cost-time-range').value = 'week'; document.getElementById('cost-time-range').dispatchEvent(new Event('change', { bubbles: true })); true`);
            await waitFor(`window.__spendReq.some(s => /range=7d/.test(s))`, 'a request with range=7d', 6000);
            await waitFor(`document.querySelector('#cost-spend .spend-toggle[aria-label="Trend by"] [data-key="hour"]')?.disabled === true`, 'Hourly is off for 7 days', 6000);
            // the reason is in words behind the chart's icon, not only in the disabled button's tooltip, which a keyboard or a touch never shows (task #24410)
            assert.match((await info('#cost-spend .spend-box .ainfo-btn[data-info="Tokens per commit, each day"]')).text, /Hourly is for the last 24 hours\./);
            assert.match((await info('#cost-task-time .spend-box .ainfo-btn[data-info="Tasks done"]')).text, /Hourly is for the last 24 hours\./, 'Tasks done says it too');
            await ev(`window.__spendStatus = 404; true`); await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`/No spend data for this team yet/.test(document.getElementById('cost-spend').textContent)`, 'the no-data line', 6000);
        });
        await run('at 390 px nothing is wider than the screen', async () => {
            await ev(`window.__spendStatus = 200; window.__spend = ${JSON.stringify(FIX)}; document.getElementById('cost-time-range').value = 'day'; true`);
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await Emulation.setTouchEmulationEnabled({ enabled: true });
            // The earlier capture visits Task time; this measurement is Tokens per commit.
            await ev(`import((window.__coralStatic || '/static/') + 'analytics_views.js').then(m => { m.selectView('per-commit'); return true; })`);
            await ev(`(() => { const s = document.querySelector('#cost-spend-section .eff-pick'); if (s && s.value !== 'all') { s.value = 'all'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`); // the tiles are the All grouping's: Tokens per commit opens on Model (#9236)
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`document.querySelectorAll('#cost-spend .atab-kpi').length >= 6 && document.querySelector('#cost-spend .atab-kpi')?.getBoundingClientRect().width > 0`, 'Tokens per commit refreshed and visible on the phone', 6000);
            assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true);
            // The missing-data headline is words, unlike the numeric tiles: it must remain inside its tile on a phone (#8609).
            await ev(`window.__spend.tool_calls.measured_agents = 0; true`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            // the Tool calls per commit tile is the third of the six (task #24410)
            await waitFor(`document.querySelectorAll('#cost-spend .atab-kpi .atab-kpi-v')[2]?.textContent === 'Not measured' && document.querySelectorAll('#cost-spend .atab-kpi')[2]?.getBoundingClientRect().width > 0`, 'the word headline', 6000);
            const words = await ev(`(() => { const cards = [...document.querySelectorAll('#cost-spend .atab-kpi')], e = cards[2].querySelector('.atab-kpi-v'), box = cards[2].getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(e); const rects = [...range.getClientRects()]; return { text: e.textContent, fits: rects.length > 0 && rects.every(r => r.left >= box.left + 10 && r.right <= box.right - 10), overlaps: cards.some((c, i) => cards.slice(i + 1).some(d => { const a = c.getBoundingClientRect(), b = d.getBoundingClientRect(); return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1; })) }; })()`);
            assert.deepEqual(words, { text: 'Not measured', fits: true, overlaps: false }, 'the whole word headline fits without colliding with another tile');
            await shot('word-headline-390');
        });
        await run('through a hub a remote team\'s spend is read on its own machine (/api/remote/<server>/api/board/<team>/spend), never on the hub itself (#8693)', async () => {
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await ev(`(() => { window.__spendPaths = []; try { localStorage.removeItem('coral-analytics-spend-team'); } catch {} window._coralSetLiveSessions([{ session_id: 'r-1', name: 'r-1', agent_type: 'claude', server: 'box-2', board_project: 'remote-team', display_name: 'Remote Dev', working_directory: '/tmp/x' }]); return true; })()`);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`window.__spendPaths.length > 0`, 'the spend read for the remote team', 8000);
            const paths = await ev(`window.__spendPaths`);
            assert.deepEqual([...new Set(paths)], ['/api/remote/box-2/api/board/remote-team/spend'], 'the read goes through the hub to box-2: ' + JSON.stringify(paths));
        });
        await run('two teams called alpha on two computers are two team buttons under the "All teams" total, told apart by their computer (#8774); there is no second Team select, and a button sets the page bar\'s Team (tasks #24760, #24779)', async () => {
            await ev(`(async () => { const st = (await import((window.__coralStatic || '/static/') + 'state.js')).state; st.hub = true; st.servers = [{ id: 'box-2', label: 'Box Two', status: 'online' }];
                window._coralSetLiveSessions([{ session_id: 'a-l', name: 'a-l', agent_type: 'claude', board_project: 'alpha', display_name: 'Local Dev', working_directory: '/tmp/x' }, { session_id: 'a-r', name: 'a-r', agent_type: 'claude', server: 'box-2', board_project: 'alpha', display_name: 'Remote Dev', working_directory: '/tmp/x' }]);
                const m = await import((window.__coralStatic || '/static/') + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            assert.equal(await ev(`document.getElementById('cost-team').value`), '', 'the page bar says All teams');
            await waitFor(`document.querySelectorAll('#cost-spend .spend-pick-btn').length >= 2`, 'the team buttons', 8000);
            const opts = await ev(`[...document.querySelectorAll('#cost-spend .spend-pick-btn')].map(b => b.textContent)`);
            assert.equal(opts.length, 2, JSON.stringify(opts));
            assert.notEqual(opts[0], opts[1], 'the two labels differ: ' + JSON.stringify(opts));
            assert.ok(opts.some(t => /This computer/.test(t)) && opts.some(t => /Box Two/.test(t)), JSON.stringify(opts));
            assert.match(await text('#cost-spend .spend-all-note'), /^All 2 teams together\./, 'the card adds the teams up (task #24779)');
            assert.equal(await ev(`[...document.querySelectorAll('#cost-spend select')].filter(s => s.getClientRects().length).length`), 0, 'no Team select in the card: the page bar\'s is the one');
            await ev(`document.querySelector('#cost-spend .spend-pick').scrollIntoView({ block: 'center' }); true`);
            await shot('team-picker-1280');
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await ev(`document.querySelector('#cost-spend .spend-pick').scrollIntoView({ block: 'center' }); true`);
            const tall = await ev(`[...document.querySelectorAll('#cost-spend .spend-pick-btn')].map(b => Math.round(b.getBoundingClientRect().height))`);
            assert.ok(tall.every(h => h >= 44), 'a phone\'s team buttons are 44 px tall: ' + JSON.stringify(tall));
            await shot('team-picker-390');
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await ev(`window.__spendPaths = []; [...document.querySelectorAll('#cost-spend .spend-pick-btn')].find(b => /Box Two/.test(b.textContent)).click(); true`);
            await waitFor(`document.getElementById('cost-team').value === '@box-2/alpha'`, 'the page bar\'s Team is the team picked', 6000);
            await waitFor(`window.__spendPaths.includes('/api/remote/box-2/api/board/alpha/spend')`, 'the picked team\'s spend is read', 8000);
            await waitFor(`!document.querySelector('#cost-spend .spend-pick-btn')`, 'the card shows the team, not the buttons', 6000);
            await ev(`(() => { const s = document.getElementById('cost-team'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); // back to All teams
        });
        await run('every team with a board is a team button under the "All teams" total, with no agent running (#8811): this computer\'s and each online computer\'s, by their computer, and the spend is read for the one chosen', async () => {
            await ev(`(async () => { const S = window.__coralStatic || '/static/'; const st = (await import(S + 'state.js')).state; st.hub = true; st.servers = [{ id: 'box-3', label: 'Box Three', status: 'online' }];
                window._coralSetLiveSessions([]); window.__spendPaths = [];
                const R = window.fetch; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname.replace(/^\\/api\\/remote\\/box-3/, '');
                    if (p === '/api/board/projects') return Promise.resolve(new Response(JSON.stringify(url.pathname.startsWith('/api/remote/box-3/') ? [{ board_id: 'b-deep000001', board_label: 'Deep team' }] : [{ board_id: 'quiet-team', board_label: 'quiet-team' }]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    return R(u, o); };
                const m = await import(S + 'cost_dashboard.js'); await m._refreshCostDashboard({ force: true }); return true; })()`);
            await waitFor(`[...document.querySelectorAll('#cost-spend .spend-pick-btn')].some(b => /Deep team/.test(b.textContent))`, 'the buttons with the boards\' teams', 8000);
            const opts = await ev(`[...document.querySelectorAll('#cost-spend .spend-pick-btn')].map(b => b.textContent)`);
            assert.ok(opts.some(t => /quiet-team · This computer/.test(t)) && opts.some(t => /Deep team · Box Three/.test(t)), JSON.stringify(opts));
            await ev(`[...document.querySelectorAll('#cost-spend .spend-pick-btn')].find(b => /Deep team/.test(b.textContent)).click(); true`);
            await waitFor(`document.getElementById('cost-team').value === '@box-3/b-deep000001'`, 'the page bar\'s Team is the team picked', 6000);
            await waitFor(`window.__spendPaths.some(p => p === '/api/remote/box-3/api/board/b-deep000001/spend')`, 'the spend read for the remote team with no agent', 8000);
        });
        // "All teams" from a map of team -> /spend answer: a fetch stub answers each team's spend, and the page bar is set to All teams
        const allTeams = async (byExpr, names) => {
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await ev(`(async () => { const S = window.__coralStatic || '/static/'; const st = (await import(S + 'state.js')).state; st.hub = false; st.servers = [];
                const day = (d, c) => ({ day: '2026-10-' + d, tokens: c * 1000, cache_read: 0, commits: c, tool_calls: c });
                const base = (tokens, landed) => ({ ...${JSON.stringify(FIX)}, tokens: { window: { input: tokens, output: 0, cache_read: 10, cache_write: null }, usual: { input: tokens * 2, output: 0, cache_read: 0, cache_write: null } },
                    commits: { available: true, repo: 'coral', branch: 'main', window: landed.filter(l => l.w).length, usual: landed.filter(l => !l.w).length, unattributed: 0, capped: false, queue_landed: {}, landed }, per_hour: [],
                    per_day: [day(24, 0), day(25, landed.filter(l => l.w).length)], tool_calls: { window: 10, usual: 20, measured_agents: 1, of_agents: 2 } });
                const older = (tokens, win, usual) => { const d = base(tokens, []); d.commits = { available: true, window: win, usual, unattributed: 0, capped: false, queue_landed: {} }; d.per_day = [day(24, 0), day(25, win)]; return d; };
                window.__spendBy = ${byExpr};
                window.__spendPaths = []; const R = window.fetch;
                window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), m = url.pathname.match(/\\/api\\/board\\/([^/]+)\\/spend$/);
                    if (window.__spendBy && url.pathname === '/api/board/projects') return Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    if (m && window.__spendBy && window.__spendBy[decodeURIComponent(m[1])]) { window.__spendPaths.push(url.pathname); return Promise.resolve(new Response(JSON.stringify(window.__spendBy[decodeURIComponent(m[1])]), { status: 200, headers: { 'Content-Type': 'application/json' } })); }
                    return R(u, o); };
                window._coralSetLiveSessions(${JSON.stringify(names)}.map((t, i) => ({ session_id: 't-' + i, name: 't-' + i, agent_type: 'claude', board_project: t, display_name: 'Dev ' + i, working_directory: '/tmp/x' })));
                const sel = document.getElementById('cost-team'); sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`/All ${names.length} teams together/.test(((document.querySelector('#cost-spend .spend-all-note') || {}).textContent) || '') && document.querySelectorAll('#cost-spend .atab-kpi').length >= 6`, 'the all-teams total', 10000);
        };
        const shots = async (tag) => {
            await shot(tag + '-1280');
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await waitFor(`document.querySelector('#cost-spend .spend-all-note').getBoundingClientRect().width > 0`, 'the total at 390', 4000);
            await shot(tag + '-390');
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        };
        await run('"All teams" is one total: tokens and tool calls added, a commit two teams share counted once; the table is the teams (task #24779)', async () => {
            await allTeams(`{
                'team-a': base(1000000, [{ h: 'aaaaaaaaaaa1', w: true, day: '2026-10-25' }, { h: 'shared000001', w: true, day: '2026-10-25' }, { h: 'aaaaaaaaaaa3', day: '2026-10-24' }]),
                'team-b': base(3000000, [{ h: 'shared000001', w: true, day: '2026-10-25' }, { h: 'bbbbbbbbbbb4', w: true, day: '2026-10-25' }]) }`, ['team-a', 'team-b']);
            const all = await tiles('cost-spend');
            assert.deepEqual(all.map(t => t.slice(0, 2)), [['Tokens per commit', '1.3M'], ['Usual', '8M'], ['Tool calls per commit', '6.7'], ['Commits landed', '3'], ['Usual commits', '1'], ['Cache reads', '20']],
                'tokens 4M over 3 commits (a1, shared once, b4): ' + JSON.stringify(all));
            assert.ok(!all.some(t => /may/.test(t.join(' '))), 'every team sent its hashes: no tile is qualified: ' + JSON.stringify(all));
            assert.equal(await text('#cost-spend .spend-all-note .spend-note'), 'All 2 teams together. 1 commit is in more than one team\'s repository and counted once.');
            const rows = await ev(`[...document.querySelectorAll('#cost-spend .spend-who tbody tr')].map(r => r.querySelector('td').textContent.trim())`);
            assert.deepEqual(rows.map(r => r.split(/\s/)[0]).sort(), ['team-a', 'team-b'], 'the rows are the teams: ' + JSON.stringify(rows));
            assert.equal(await ev(`document.querySelector('#cost-spend .spend-who th').textContent.trim()`), 'Team');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-spend .spend-all-note .spend-pick-btn')].map(b => b.textContent).sort()`), ['team-a', 'team-b'], 'each team is still a button');
            await shots('all-teams');
            await ev(`window.__spendBy = null; true`);
        });
        await run('"All teams" with an older Coral that sends no hashes: a commit it shares counts twice, and the card says so instead of promising one count (task #24779 review)', async () => {
            await allTeams(`{ 'team-new': base(1000000, [{ h: 'shared000001', w: true, day: '2026-10-25' }]), 'team-old': older(1000000, 1, 0) }`, ['team-new', 'team-old']);
            const all = await tiles('cost-spend');
            assert.deepEqual(all.map(t => t.slice(0, 2)), [['Tokens per commit', '1M'], ['Usual', '—'], ['Tool calls per commit', '10'], ['Commits landed', '2'], ['Usual commits', '0'], ['Cache reads', '20']],
                'the shared commit is counted by both teams: 2M over 2: ' + JSON.stringify(all));
            const tile = (label) => all.find(t => t[0] === label).join(' ');
            assert.match(tile('Commits landed'), /may double-count/, 'the commit count is marked: ' + JSON.stringify(all));
            assert.match(tile('Tokens per commit'), /may be too low/, 'the ratio is marked: ' + JSON.stringify(all));
            const note = await text('#cost-spend .spend-all-note .spend-note');
            assert.equal(note, 'All 2 teams together. team-old runs an older Coral that does not list its commits, so a commit it shares with another team may be counted twice: Commits landed may be too high and Tokens per commit too low.');
            assert.doesNotMatch(note, /counted once/, 'no promise of one count');
            await shots('all-teams-mixed');
            await ev(`window.__spendBy = null; true`);
        });
    } finally { await client.close(); }
    const bad = results.filter(r => r[1]); console.log(`${results.length - bad.length}/${results.length} scenarios pass`); if (bad.length) { console.error('FAIL: ' + bad.map(r => r[0]).join('; ')); process.exit(1); }
})().catch(e => { console.error(e); process.exit(1); });
