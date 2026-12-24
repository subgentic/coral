// task #24519 (the Operator, 12-05): Needs you grouped by goal says how many items are to review inside each goal in Compact too, muted on the goal's one line after its title, in the words
// Normal puts under the title ("2 to review"); Normal keeps the count on the context line, and the phone (mock c504dec0, task #26221) only in the name's label. No count when zero.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const team = 'gcount-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await seedNeedsDefaults(Page);
        let goals = null;
        for (const [w, h, mobile, size] of [[1280, 1200, false, 'compact'], [1280, 1200, false, 'normal'], [390, 844, true, 'compact']]) {
            const at = `${w} px ${size}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'pointer', value: mobile ? 'coarse' : 'fine' }, { name: 'hover', value: mobile ? 'none' : 'hover' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.setItem('coral-inbox-needs-show-tasks', 'off'); localStorage.setItem('coral-row-size', '${size}'); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!goals) {
                for (const who of ['Orchestrator', 'Backend Dev']) {
                    assert.equal(await ev(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'${who}',job_title:'${who}'})}).then(r=>r.status)`), 200);
                }
                goals = {};
                for (const [k, title] of [
                    ['a', 'A new user gets from install to a working team'],
                    ['b', 'Team memory (Distributed notes and board recall)'],
                ]) {
                    goals[k] = await ev(`fetch('/api/board/${team}/goals',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Operator',title:${JSON.stringify(title)},outcome:'x',done_when:'y',driver:'Orchestrator'})}).then(r=>r.json()).then(g=>g.id)`);
                    assert.ok(Number(goals[k]) > 0, `goal ${k} created`);
                }
            }

            const G = goals;
            await ev(`(() => {
                const hex = n => n.toString(16).padStart(64, '0'), ago = m => new Date(Date.now() - m * 60000).toISOString();
                const file = (n, name, m, goal, title, task, taskTitle, q) => ({
                    id: hex(n), name, media_type: 'text/markdown', size: 30, created_at: ago(m),
                    task_id: task, task_title: taskTitle, source: 'upload', available: true,
                    produced_by: 'Backend Dev', tags: ['for review'], review_question: q,
                    uri: 'coral://artifacts/' + hex(n), file_id: hex(n).slice(0, 32), goal_id: goal, goal_title: title, version: 1, version_line: 'version 1 of ' + name,
                });
                const items = [
                    file(1, 'report-2415-walkthrough.md', 12, ${G.a}, 'A new user gets from install to a working team', 2415, 'Walkthrough report 2415', 'Getting started walkthrough: ready for v2.1.30?'),
                    file(2, 'report-2432-first-open.md', 18, ${G.a}, 'A new user gets from install to a working team', 2432, 'First open checklist 2432', 'First open: onboarding banner and welcome checklist OK?'),
                    file(3, 'team-memory-defaults.md', 42, ${G.b}, 'Team memory (Distributed notes and board recall)', 2436, 'Retention defaults 2436', 'Approve the retention defaults for team memory?'),
                ];
                const TASKS = {
                    2415: ['Walkthrough report 2415', 'in_progress', 'Backend Dev', ${G.a}],
                    2432: ['First open checklist 2432', 'in_progress', 'Backend Dev', ${G.a}],
                    2436: ['Retention defaults 2436', 'in_progress', 'Backend Dev', ${G.b}],
                };
                const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                window.fetch = (url, opts = {}) => {
                    const pageURL = new URL(String(url), location.href);
                    if (pageURL.pathname === '/api/board/tasks' && pageURL.searchParams.has('id')) {
                        const ids = pageURL.searchParams.getAll('id').map(Number);
                        return json({ tasks: ids.filter(i => TASKS[i]).map(i => ({ id: i, title: TASKS[i][0], status: TASKS[i][1], assigned_to: TASKS[i][2], goal_id: TASKS[i][3], board_id: '${team}' })) });
                    }
                    if (pageURL.pathname === '/api/team-artifacts') {
                        const page = window.__reviewFixturePage(pageURL, location.href, { '${team}': items });
                        if (page) return json(page);
                    }
                    if (pageURL.pathname === '/api/operator-asks') return json([
                        { board: '${team}', kind: 'ask', id: 701, asker: 'Orchestrator', text: 'OK to run one real smoke check against the test build?', options: ['1. A tester pairs a real Mac', '2. Skip for now'], at: ago(4) },
                    ]);
                    const u = window.__reviewFixtureURL(String(url), location.origin);
                    if (u.pathname === '/api/board/${team}/artifacts' && (opts.method || 'GET') === 'GET') return json({ project: '${team}', artifacts: items, has_more: false });
                    return R(url, opts);
                };
                return true;
            })()`);

            await ev(`Promise.all([import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)), import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true))]).then(() => true)`);
            await ev(`(async () => { const m = await import(${S} + 'inbox_tab.js'); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true)`);
            await waitFor(`document.querySelectorAll('${T} .nl-group-head.nl-goal').length === 2 && document.querySelectorAll('${T} .nl-row').length === 4`, `${at}two goals, three grouped files, one ungrouped ask`, 20000);
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
            await waitFor(`document.querySelectorAll('${T} .nl-row[data-depth="1"]').length === 3 && document.querySelectorAll('${T} .nl-row[data-depth="0"]').length === 1`, `${at}expanded groups with 3 grouped and 1 ungrouped row`, 10000);
            await ev(framesJs(4));
            for (const theme of ['dark', 'light']) {
                await swapTheme(ev, theme); await ev(framesJs(3));
                if (process.env.CORAL_SCREENSHOT_DIR) { require('fs').mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); require('fs').writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/goal-count-${w}-${size}-${theme}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                const heads = await ev(`[...document.querySelectorAll('${T} .nl-group-head.nl-goal')].map(h => { const cell = h.querySelector('.ir-mode-namecell'), c = h.querySelector('.ir-context'), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none', nm = h.querySelector('.ir-name'), st = h.querySelector('.ir-side > .ir-status'), r = e => e.getBoundingClientRect(), after = cell ? getComputedStyle(cell, '::after').content : 'none', note = !/^(none|normal)$/.test(after) ? after.replace(/^"|"$/g, '') : '';
                    return { title: nm.textContent.trim(), label: nm.getAttribute('aria-label') || '', note, ctx: vis(c) ? c.textContent.replace(/\\s+/g, ' ').trim() : '', sameLine: note ? Math.abs(r(cell).top + r(cell).height / 2 - (r(nm).top + r(nm).height / 2)) <= 6 : null, clear: note && st && vis(st) ? r(cell).right <= r(st).left + 1 : null, h: Math.round(r(h).height), scroll: document.documentElement.scrollWidth - innerWidth, titleText: h.querySelector('.nl-title').textContent }; })`);
                assert.equal(heads.length, 2, `${at}${theme}: two goal heads`);
                for (const g of heads) {
                    if (size === 'compact' && !mobile) {
                        assert.match(g.note, /to review/, `${at}${theme}: the goal says how many are to review on its one line: ` + JSON.stringify(g));
                        assert.match(g.label, /to review/, `${at}${theme}: a screen reader hears the count in the name's label: ` + JSON.stringify(g));
                        assert.equal(g.sameLine, true, `${at}${theme}: after its title, on the title's line: ` + JSON.stringify(g));
                        assert.ok(g.clear !== false, `${at}${theme}: clear of the Status column: ` + JSON.stringify(g));
                        assert.equal(g.ctx, '', `${at}${theme}: the context line is not drawn in Compact`);
                        assert.ok(!/to review/.test(g.titleText), `${at}${theme}: the title's own text stays the title`); assert.ok(g.h <= 48, `${at}${theme}: one line: ` + g.h);
                    } else if (mobile) { // the approved phone mock (task #26221, c504dec0): a goal head is its title and status only; the count is still heard in the name's label
                        assert.equal(g.note, '', `${at}${theme}: the phone draws no count after the title`);
                        assert.equal(g.ctx, '', `${at}${theme}: the phone draws no count line under the title (mock c504dec0): ` + JSON.stringify(g));
                        assert.match(g.label, /to review/, `${at}${theme}: a screen reader hears the count in the name's label: ` + JSON.stringify(g));
                    } else {
                        assert.equal(g.note, '', `${at}${theme}: Normal says the count once, on the context line`);
                        assert.match(g.ctx, /to review/, `${at}${theme}: the count under the title: ` + JSON.stringify(g));
                    }
                    assert.ok(g.scroll <= 1, `${at}${theme}: no sideways scroll`);
                }
            }
            console.log(`PASS ${at}goal heads count what is to review`);
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
