// #24426 (mock #24411): Needs you groups indent checkbox + row together (28 px/depth desktop,
// 16 px/depth phone) with the vertical .ir-rail group bar removed. Ungrouped rows stay flush
// left with goal heads and Select all; Compact indents checkbox+icon+title while right columns
// stay locked; phone keeps >= 44 px tap targets and avoids squeezing titles.
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { swapTheme } = require('./helpers/theme');
const { TOUCH_AREA } = require('./helpers/touch_area');
const team = 'indent-' + Date.now().toString(36);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-group-review-goal'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.setItem('coral-inbox-needs-show-tasks', 'off'); localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1');`,
        });

        let goals = null;
        for (const [w, h, mobile] of [[1280, 1200, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({
                features: [
                    { name: 'pointer', value: mobile ? 'coarse' : 'fine' },
                    { name: 'hover', value: mobile ? 'none' : 'hover' },
                ],
            });
            await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await install();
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

            // 1. No vertical .ir-rail bar in either theme.
            for (const theme of ['dark', 'light']) {
                await swapTheme(ev, theme);
                await ev(framesJs(3));
                const rails = await ev(`(() => [...document.querySelectorAll('${T} .ir-row > .ir-rail')].map(el => {
                    const cs = getComputedStyle(el), bef = getComputedStyle(el, '::before'), aft = getComputedStyle(el, '::after');
                    return { bg: cs.backgroundImage, bl: cs.borderLeftWidth, br: cs.borderRightWidth, bef: bef.content, aft: aft.content };
                }))()`);
                assert.ok(rails.length >= 6, `${at}${theme}: rows carry .ir-rail spacer`);
                for (const r of rails) {
                    assert.equal(r.bg, 'none', `${at}${theme}: .ir-rail must have no vertical bar gradient: ${JSON.stringify(r)}`);
                    assert.equal(r.bl, '0px', `${at}${theme}: .ir-rail must have no left border`);
                    assert.equal(r.br, '0px', `${at}${theme}: .ir-rail must have no right border`);
                }
            }

            if (!mobile) {
                const m = await ev(`(() => {
                    const L = e => Math.round(e.getBoundingClientRect().left);
                    const list = document.querySelector('${T} .nl-list');
                    const goal = document.querySelector('${T} .nl-group-head.nl-goal');
                    const grouped = [...document.querySelectorAll('${T} .nl-row[data-depth="1"]')];
                    const ungrouped = document.querySelector('${T} .nl-row[data-depth="0"]');
                    const selAll = document.querySelector('${T} .nl-summary .nl-check');
                    return {
                        step: parseFloat(getComputedStyle(list).getPropertyValue('--ir-step')),
                        selAllL: L(selAll),
                        goalFlagL: L(goal.querySelector(':scope > .ir-kind')),
                        goalTitleL: L(goal.querySelector('.ir-title')),
                        ungroupedBoxL: L(ungrouped.querySelector('[data-ir-ctl=select]')),
                        ungroupedIconL: L(ungrouped.querySelector(':scope > .ir-kind')),
                        ungroupedTitleL: L(ungrouped.querySelector('.ir-title')),
                        grouped: grouped.map(r => ({
                            boxL: L(r.querySelector('[data-ir-ctl=select]')),
                            iconL: L(r.querySelector(':scope > .ir-kind')),
                            titleL: L(r.querySelector('.ir-title')),
                        })),
                    };
                })()`);
                assert.equal(m.step, 28, `${at}--ir-step is 28 px on desktop: ${JSON.stringify(m)}`);
                assert.ok(Math.abs(m.goalFlagL - m.ungroupedBoxL) <= 1, `${at}goal flag and ungrouped checkbox sit flush left: ${JSON.stringify(m)}`);
                assert.ok(Math.abs(m.selAllL - m.ungroupedBoxL) <= 2, `${at}Select all aligns with ungrouped checkbox: ${JSON.stringify(m)}`);
                for (const g of m.grouped) {
                    assert.ok(Math.abs(g.boxL - m.goalTitleL) <= 1, `${at}grouped checkbox x (${g.boxL}) matches goal title x (${m.goalTitleL}): ${JSON.stringify(m)}`);
                    assert.ok(Math.abs(g.boxL - m.ungroupedBoxL - 28) <= 1, `${at}grouped checkbox indents 28 px from ungrouped checkbox: ${JSON.stringify(m)}`);
                    assert.ok(Math.abs(g.iconL - m.ungroupedIconL - 28) <= 1, `${at}grouped icon indents 28 px: ${JSON.stringify(m)}`);
                    assert.ok(Math.abs(g.titleL - m.ungroupedTitleL - 28) <= 1, `${at}grouped title indents 28 px: ${JSON.stringify(m)}`);
                }

                // Select/checked state: full-width highlight, indented grouped checkbox, flush ungrouped checkbox.
                await ev(`(() => {
                    document.querySelector('${T} .nl-row[data-depth="1"] [data-ir-ctl=select]').click();
                    document.querySelector('${T} .nl-row[data-depth="0"] [data-ir-ctl=select]').click();
                    return true;
                })()`);
                await waitFor(`(document.querySelector('${T} .nl-summary strong')?.textContent || '') === '2 selected'`, `${at}2 selected`, 5000);
                const selBox = await ev(`(() => {
                    const list = document.querySelector('${T} .nl-list').getBoundingClientRect();
                    const gRow = document.querySelector('${T} .nl-row[data-depth="1"]').getBoundingClientRect();
                    const uRow = document.querySelector('${T} .nl-row[data-depth="0"]').getBoundingClientRect();
                    return { listL: Math.round(list.left), listR: Math.round(list.right), gL: Math.round(gRow.left), gR: Math.round(gRow.right), uL: Math.round(uRow.left), uR: Math.round(uRow.right) };
                })()`);
                assert.ok(Math.abs(selBox.gL - selBox.uL) <= 1 && Math.abs(selBox.gR - selBox.uR) <= 1 && Math.abs(selBox.gL - selBox.listL) <= 2, `${at}checked highlight spans full row width: ${JSON.stringify(selBox)}`);
                await ev(`document.querySelector('${T} .nl-summary .btn-quiet:last-child')?.click(); true`);
                await waitFor(`!/selected/.test(document.querySelector('${T} .nl-summary strong')?.textContent || '')`, `${at}selection cleared`, 5000);

                // Depth 2 with Show tasks On.
                await ev(`document.querySelector('.nl-show-tasks > button').click(); true`);
                await waitFor(`document.querySelectorAll('${T} .nl-task[data-depth="1"]').length === 3 && document.querySelectorAll('${T} .nl-row[data-depth="2"]').length === 3`, `${at}Show tasks On renders depth-1 task grouping headers and depth-2 files`, 10000);
                await ev(framesJs(4));
                const d2 = await ev(`(() => {
                    const L = e => Math.round(e.getBoundingClientRect().left);
                    const goal = document.querySelector('${T} .nl-group-head.nl-goal');
                    const task = document.querySelector('${T} .nl-task[data-depth="1"]');
                    const file2 = document.querySelector('${T} .nl-row[data-depth="2"]');
                    const ungrouped = document.querySelector('${T} .nl-row[data-depth="0"]');
                    const rail2 = getComputedStyle(file2.querySelector(':scope > .ir-rail')).backgroundImage;
                    return {
                        goalTitleL: L(goal.querySelector('.ir-title')),
                        ungroupedBoxL: L(ungrouped.querySelector('[data-ir-ctl=select]')),
                        taskHasCheckbox: !!task.querySelector('[data-ir-ctl=select]'),
                        taskIconL: L(task.querySelector(':scope > .ir-kind')),
                        file2BoxL: L(file2.querySelector('[data-ir-ctl=select]')),
                        rail2,
                    };
                })()`);
                assert.equal(d2.rail2, 'none', `${at}depth-2 row has no .ir-rail vertical bar`);
                assert.equal(d2.taskHasCheckbox, false, `${at}task grouping header has no checkbox (#24906): ${JSON.stringify(d2)}`);
                assert.ok(d2.taskIconL <= d2.file2BoxL, `${at}task icon is at or left of child checkbox (#24906): ${JSON.stringify(d2)}`);
                assert.ok(Number.isFinite(d2.file2BoxL), `${at}depth-2 child item retains its checkbox: ${JSON.stringify(d2)}`);
                assert.ok(Math.abs(d2.file2BoxL - d2.ungroupedBoxL - 56) <= 1, `${at}depth-2 checkbox is +56 px from ungrouped checkbox: ${JSON.stringify(d2)}`);

                // Real live Needs you Compact view (data-row-size="compact" on #group-table-view .nl-list):
                // header ITEM flush left, fold header text hidden, UPDATED right-aligned, checkbox+icon+title
                // indent by 28 px/depth across depth 1 and depth 2 while right columns stay locked, status chips
                // stay unclipped, and filename + version never collide.
                await ev(`(() => { window.__prevRowSize = document.documentElement.dataset.rowSize; document.documentElement.dataset.rowSize = 'compact'; return true; })()`);
                await ev(framesJs(3));
                const compactD2 = await ev(`(() => {
                    const list = document.querySelector('${T} .nl-list');
                    const head = list.querySelector('.ir-mode-head');
                    const goal = list.querySelector('.nl-group-head.nl-goal');
                    const task1 = list.querySelector('.nl-task[data-depth="1"]');
                    const file2 = list.querySelector('.nl-row[data-depth="2"]');
                    const u0 = list.querySelector('.nl-row[data-depth="0"]');
                    const L = e => e ? Math.round(e.getBoundingClientRect().left) : null;
                    const Rgt = e => e ? Math.round(e.getBoundingClientRect().right) : null;
                    const read = r => {
                        const st = r.querySelector('.ir-status');
                        const pill = st?.querySelector('.chip:last-child');
                        const nm = r.querySelector('.ir-name');
                        const ver = r.querySelector('.ir-ver');
                        return {
                            h: Math.round(r.getBoundingClientRect().height),
                            selL: L(r.querySelector('[data-ir-ctl=select]')),
                            kindL: L(r.querySelector(':scope > .ir-kind')),
                            nameL: L(nm),
                            nameR: Rgt(nm),
                            verL: L(ver),
                            statusL: L(st?.querySelector('.chip:not(.ir-new)') || st), // the status chip: New has its own column before it (task #24523)
                            newL: L(st?.querySelector('.chip.ir-new')),
                            newR: Rgt(st?.querySelector('.chip.ir-new')),
                            statusR: Rgt(st),
                            pillR: Rgt(pill),
                            teamL: L(r.querySelector('.ir-team')),
                            agentL: L(r.querySelector('.ir-agent')),
                            timeR: Rgt(r.querySelector('.ir-time')),
                            foldL: L(r.querySelector('.ir-fold')),
                            railDisp: getComputedStyle(r.querySelector(':scope > .ir-rail')).display,
                        };
                    };
                    const foldText = head?.querySelector('[data-col=fold] .ir-head-text');
                    return {
                        headDisplay: head ? getComputedStyle(head).display : null,
                        headItemL: L(head?.querySelector('[data-col=name]')),
                        headStatusL: L(head?.querySelector('[data-col=status]')),
                        headTeamL: L(head?.querySelector('[data-col=team]')),
                        headAgentL: L(head?.querySelector('[data-col=agent]')),
                        headUpdatedR: Rgt(head?.querySelector('[data-col=updated]')),
                        foldTextHidden: !foldText || getComputedStyle(foldText).display === 'none',
                        goal: read(goal), task1: read(task1), file2: read(file2), u0: read(u0),
                    };
                })()`);
                assert.equal(compactD2.headDisplay, 'grid', `${at}live Compact shows .ir-mode-head: ${JSON.stringify(compactD2)}`);
                assert.equal(compactD2.foldTextHidden, true, `${at}Compact fold header hides truncated label: ${JSON.stringify(compactD2)}`);
                assert.ok(compactD2.goal.h <= 42 && compactD2.task1.h <= 42 && compactD2.file2.h <= 42 && compactD2.u0.h <= 42, `${at}live Compact rows stay single-line compact: ${JSON.stringify(compactD2)}`);
                assert.equal(compactD2.task1.railDisp, 'none', `${at}Compact hides .ir-rail`);
                assert.ok(Math.abs(compactD2.headItemL - compactD2.goal.kindL) <= 1 && Math.abs(compactD2.goal.kindL - compactD2.u0.selL) <= 1, `${at}Compact ITEM header, goal flag, and ungrouped checkbox align flush left: ${JSON.stringify(compactD2)}`);
                assert.ok(Math.abs(compactD2.u0.kindL - compactD2.u0.selL - 28) <= 2, `${at}Compact checkbox-to-icon step is ~28 px (no 26 px air gap): ${JSON.stringify(compactD2)}`);
                assert.equal(compactD2.task1.selL, null, `${at}Compact task grouping header has no checkbox (#24906): ${JSON.stringify(compactD2)}`);
                assert.ok(compactD2.task1.kindL <= compactD2.file2.selL, `${at}Compact task icon sits at or left of child checkbox (#24906): ${JSON.stringify(compactD2)}`);
                assert.ok(Math.abs(compactD2.file2.selL - compactD2.u0.selL - 56) <= 1, `${at}Compact depth-2 child checkbox retains +56 px indent: ${JSON.stringify(compactD2)}`);
                assert.ok(compactD2.file2.verL != null && compactD2.file2.nameR <= compactD2.file2.verL - 4, `${at}Compact filename does not collide with version: ${JSON.stringify(compactD2.file2)}`);
                assert.ok(compactD2.file2.pillR <= compactD2.file2.statusR + 1, `${at}Compact New + To review stay unclipped inside status track: ${JSON.stringify(compactD2.file2)}`);
                for (const row of [compactD2.goal, compactD2.file2, compactD2.u0]) {
                    assert.ok(Math.abs(row.statusL - compactD2.headStatusL) <= 1, `${at}Compact Status column stays locked: ${JSON.stringify(compactD2)}`);
                    assert.ok(Math.abs(row.timeR - compactD2.headUpdatedR) <= 1, `${at}Compact Updated header and row times align at right edge: ${JSON.stringify(compactD2)}`);
                    assert.ok(Math.abs(row.foldL - compactD2.goal.foldL) <= 1, `${at}Compact Fold column stays locked: ${JSON.stringify(compactD2)}`);
                }
                assert.ok(Math.abs(compactD2.goal.teamL - compactD2.headTeamL) <= 1 && Math.abs(compactD2.u0.teamL - compactD2.headTeamL) <= 1, `${at}Compact Team column stays locked: ${JSON.stringify(compactD2)}`);
                assert.equal(compactD2.task1.teamL, null, `${at}task grouping headers omit Team (#24906)`);
                // task #24523: New has its own column before Status (same x on every row, clear of the chip), and item rows under their team's goal show the team too.
                const fresh = [compactD2.goal, compactD2.file2, compactD2.u0].filter(r => r.newL != null);
                assert.ok(fresh.length >= 3, `${at}Compact rows carry New: ${JSON.stringify(compactD2)}`);
                for (const row of fresh) {
                    assert.ok(Math.abs(row.newL - fresh[0].newL) <= 1, `${at}Compact New sits at one x on every row: ${JSON.stringify(fresh)}`);
                    assert.ok(row.newR <= compactD2.headStatusL - 8, `${at}Compact New ends before the Status column: ${JSON.stringify(row)}`);
                }
                assert.ok(compactD2.file2.teamL != null && Math.abs(compactD2.file2.teamL - compactD2.headTeamL) <= 1, `${at}Compact item rows show their team; task grouping headers omit it: ${JSON.stringify(compactD2)}`);
                // task #24523: a hovered goal row's Open goal sits in the time's place; the time gives way, no digit peeks out beside the button.
                const gp = await ev(`(() => { const r = document.querySelector('${T} .nl-group-head.nl-goal .ir-name').getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: gp.x, y: gp.y });
                await ev(framesJs(3));
                const hover = await ev(`(() => { const goal = document.querySelector('${T} .nl-group-head.nl-goal'), b = goal.querySelector('.ir-actions .btn'), t = goal.querySelector('.ir-time'); const br = b.getBoundingClientRect(), tr = t.getBoundingClientRect(); return { hovered: goal.matches(':hover'), btnVis: getComputedStyle(goal.querySelector('.ir-actions')).visibility, timeVis: getComputedStyle(t).visibility, overlap: br.left < tr.right && br.right > tr.left }; })()`);
                assert.ok(hover.hovered && hover.btnVis === 'visible', `${at}Compact goal row shows Open goal on hover: ${JSON.stringify(hover)}`);
                assert.ok(!hover.overlap || hover.timeVis === 'hidden', `${at}Compact Open goal never covers a visible time: ${JSON.stringify(hover)}`);
                const ask = await ev(`(() => { const r = document.querySelector('${T} .nl-question'), b = r.querySelector('button[aria-label^="Answer the question of"]'), t = r.querySelector('.ir-time'); const br = b.getBoundingClientRect(), tr = t.getBoundingClientRect(); return { btnVis: getComputedStyle(b).visibility, timeVis: getComputedStyle(t).visibility, overlap: br.left < tr.right && br.right > tr.left }; })()`);
                // task #26216 (the Operator's v2.1.45 report): with a mouse, a question's Answer shows only while its row is hovered or focused; at rest the row shows its Updated time. Answer is the row's hover action, which opens the question (task #27128).
                assert.ok(ask.btnVis === 'hidden' && ask.timeVis === 'visible', `${at}Compact Answer stays hidden at rest and the time shows: ${JSON.stringify(ask)}`);
                const qp = await ev(`(() => { const r = document.querySelector('${T} .nl-question .ir-name').getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + r.height / 2) }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: qp.x, y: qp.y });
                await ev(framesJs(3));
                const askHover = await ev(`(() => { const r = document.querySelector('${T} .nl-question'), b = r.querySelector('button[aria-label^="Answer the question of"]'), t = r.querySelector('.ir-time'); const br = b.getBoundingClientRect(), tr = t.getBoundingClientRect(); return { hovered: r.matches(':hover'), btnVis: getComputedStyle(b).visibility, timeVis: getComputedStyle(t).visibility, overlap: br.left < tr.right && br.right > tr.left }; })()`);
                assert.ok(askHover.hovered && askHover.btnVis === 'visible' && (!askHover.overlap || askHover.timeVis === 'hidden'), `${at}Compact Answer shows on hover and never over a visible time: ${JSON.stringify(askHover)}`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 });
                await ev(framesJs(2));
                assert.equal(await ev(`getComputedStyle(document.querySelector('${T} .nl-group-head.nl-goal .ir-time')).visibility`), 'visible', `${at}Compact goal time is back at rest`);
                assert.ok(compactD2.task1.agentL === null && Math.abs(compactD2.file2.agentL - compactD2.headAgentL) <= 1 && Math.abs(compactD2.u0.agentL - compactD2.headAgentL) <= 1, `${at}Compact item Agent column stays locked; task grouping headers omit it: ${JSON.stringify(compactD2)}`);

                // Show tasks Off in live Compact: depth-1 files align directly under goal title, right columns locked.
                await ev(`document.querySelector('.nl-show-tasks > button').click(); true`);
                await waitFor(`!document.querySelector('${T} .nl-task') && document.querySelectorAll('${T} .nl-row[data-depth="1"]').length === 3`, `${at}Compact Show tasks Off`, 8000);
                await ev(framesJs(3));
                const compactD1 = await ev(`(() => {
                    const list = document.querySelector('${T} .nl-list');
                    const head = list.querySelector('.ir-mode-head');
                    const goal = list.querySelector('.nl-group-head.nl-goal');
                    const d1 = list.querySelector('.nl-row[data-depth="1"]');
                    const u0 = list.querySelector('.nl-row[data-depth="0"]');
                    const L = e => e ? Math.round(e.getBoundingClientRect().left) : null;
                    const Rgt = e => e ? Math.round(e.getBoundingClientRect().right) : null;
                    const out = {
                        d1H: Math.round(d1.getBoundingClientRect().height),
                        goalNameL: L(goal.querySelector('.ir-name')),
                        d1SelL: L(d1.querySelector('[data-ir-ctl=select]')),
                        d1KindL: L(d1.querySelector(':scope > .ir-kind')),
                        u0SelL: L(u0.querySelector('[data-ir-ctl=select]')),
                        d1NameR: Rgt(d1.querySelector('.ir-name')),
                        d1VerL: L(d1.querySelector('.ir-ver')),
                        d1StatusL: L(d1.querySelector('.ir-status > .chip:not(.ir-new)')),
                        headStatusL: L(head.querySelector('[data-col=status]')),
                        d1PillR: Rgt(d1.querySelector('.ir-status .chip:last-child')),
                        d1StatusR: Rgt(d1.querySelector('.ir-status')),
                    };
                    if (window.__prevRowSize) document.documentElement.dataset.rowSize = window.__prevRowSize; else delete document.documentElement.dataset.rowSize;
                    return out;
                })()`);
                assert.ok(compactD1.d1H <= 42, `${at}Compact depth-1 file stays compact: ${JSON.stringify(compactD1)}`);
                assert.ok(Math.abs(compactD1.d1SelL - compactD1.goalNameL) <= 1 && Math.abs(compactD1.d1SelL - compactD1.u0SelL - 28) <= 1, `${at}Compact depth-1 file checkbox aligns with goal title (+28 px): ${JSON.stringify(compactD1)}`);
                assert.ok(Math.abs(compactD1.d1KindL - compactD1.d1SelL - 28) <= 2, `${at}Compact depth-1 checkbox-to-icon step is ~28 px: ${JSON.stringify(compactD1)}`);
                assert.ok(Math.abs(compactD1.d1StatusL - compactD1.headStatusL) <= 1, `${at}Compact depth-1 Status stays locked: ${JSON.stringify(compactD1)}`);
                assert.ok(compactD1.d1PillR <= compactD1.d1StatusR + 1, `${at}Compact depth-1 New + To review stay unclipped: ${JSON.stringify(compactD1)}`);
                assert.ok(compactD1.d1VerL != null && compactD1.d1NameR <= compactD1.d1VerL - 4, `${at}Compact depth-1 filename clears version: ${JSON.stringify(compactD1)}`);
            } else {
                // Phone 390 px: Rest state
                const rest = await ev(`(() => {
                    const L = e => Math.round(e.getBoundingClientRect().left);
                    const W = e => Math.round(e.getBoundingClientRect().width);
                    const list = document.querySelector('${T} .nl-list');
                    const goal = document.querySelector('${T} .nl-group-head.nl-goal');
                    const g1 = document.querySelector('${T} .nl-row[data-depth="1"]');
                    const u0 = document.querySelector('${T} .nl-row[data-depth="0"]');
                    const ms = document.getElementById('main-stage');
                    const gt = goal.querySelector('.ir-time')?.getBoundingClientRect();
                    const gf = goal.querySelector('.ir-fold')?.getBoundingClientRect();
                    return {
                        step: parseFloat(getComputedStyle(list).getPropertyValue('--ir-step')),
                        goalFlagL: L(goal.querySelector(':scope > .ir-kind')),
                        uIconL: L(u0.querySelector(':scope > .ir-kind')),
                        gIconL: L(g1.querySelector(':scope > .ir-kind')),
                        gTitleW: W(g1.querySelector('.ir-title')),
                        goalTimeFoldOverlap: !!(gt && gf && !(gt.bottom <= gf.top + 1 || gt.top >= gf.bottom - 1 || gt.right <= gf.left + 1 || gt.left >= gf.right - 1)),
                        sideways: ms.scrollWidth > ms.clientWidth,
                    };
                })()`);
                assert.equal(rest.step, 16, `${at}--ir-step is 16 px on phone: ${JSON.stringify(rest)}`);
                assert.ok(Math.abs(rest.goalFlagL - rest.uIconL) <= 1, `${at}phone rest goal flag sits flush with ungrouped icon (no +7px shift): ${JSON.stringify(rest)}`);
                assert.ok(Math.abs(rest.gIconL - rest.uIconL - 16) <= 1, `${at}phone rest grouped icon indents 16 px: ${JSON.stringify(rest)}`);
                assert.ok(rest.gTitleW >= 220, `${at}phone rest grouped title is not squeezed (${rest.gTitleW} px, with #24237 62 px timestamp reserve)`);
                assert.equal(rest.goalTimeFoldOverlap, false, `${at}phone goal head time and fold chevron do not overlap: ${JSON.stringify(rest)}`);
                assert.equal(rest.sideways, false, `${at}no sideways scroll at rest`);

                // Phone 390 px: Select mode + 44 px tap targets
                await ev(`document.querySelector('.nl-phone-select').click(); true`);
                await waitFor(`!!document.querySelector('${T} .ir-list.ir-selecting')`, `${at}phone Select mode on`, 5000);
                await ev(framesJs(3));
                const sel = await ev(`(() => {
                    const B = e => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) }; };
                    const list = B(document.querySelector('${T} .nl-list'));
                    const goal = document.querySelector('${T} .nl-group-head.nl-goal');
                    const g1 = document.querySelector('${T} .nl-row[data-depth="1"]');
                    const u0 = document.querySelector('${T} .nl-row[data-depth="0"]');
                    const hits = [...document.querySelectorAll('${T} .nl-row .nl-row-hit')].filter(e => e.getClientRects().length).map(e => ({ depth: e.closest('.ir-row').dataset.depth, ...B(e) }));
                    const btns = [...document.querySelectorAll('${T} .ir-more, ${T} .ir-fold:not(:empty)')].filter(e => e.getClientRects().length).map(${TOUCH_AREA}); /* its touch area: a pill row's ⋯ is the pill's 28 px with a 44 px ::after (task #26221) */
                    const choices = [...document.querySelectorAll('${T} .nl-row[data-depth="0"] .nl-actions .btn')].filter(e => e.getClientRects().length).map(${TOUCH_AREA}) /* a 28 px pill with its 44 px ::after (task #26221): the touch area is measured */;
                    return {
                        list,
                        goalHasBox: !!goal.querySelector('input[type=checkbox]'),
                        goalFlagL: B(goal.querySelector(':scope > .ir-kind')).l,
                        uBoxL: B(u0.querySelector('[data-ir-ctl=select]')).l,
                        gBoxL: B(g1.querySelector('[data-ir-ctl=select]')).l,
                        gTitleW: B(g1.querySelector('.ir-title')).w,
                        hits, btns, choices,
                    };
                })()`);
                assert.equal(sel.goalHasBox, false, `${at}goal head has no checkbox in Select mode`);
                assert.ok(Math.abs(sel.goalFlagL - sel.uBoxL) <= 2, `${at}goal flag aligns with ungrouped checkbox in Select mode: ${JSON.stringify(sel)}`);
                assert.ok(Math.abs(sel.gBoxL - sel.uBoxL - 16) <= 1, `${at}phone Select grouped checkbox indents 16 px: ${JSON.stringify(sel)}`);
                assert.ok(sel.gTitleW >= 200, `${at}phone Select grouped title is not squeezed (${sel.gTitleW} px, with #24237 62 px timestamp reserve)`);
                assert.ok(sel.hits.length === 4, `${at}all 4 selectable rows expose checkbox hit areas`);
                for (const hit of sel.hits) {
                    assert.ok(hit.w >= 44 && hit.h >= 44, `${at}checkbox hit target is >= 44x44: ${JSON.stringify(hit)}`);
                    if (hit.depth === '1') assert.ok(hit.l >= sel.list.l, `${at}indented checkbox hit target stays inside card: ${JSON.stringify({ hit, list: sel.list })}`);
                }
                for (const b of sel.btns) assert.ok(b.w >= 44 && b.h >= 44, `${at}more/fold target is >= 44x44: ${JSON.stringify(b)}`);
                for (const c of sel.choices) assert.ok(c.h >= 44, `${at}ask choice button's touch area is >= 44 px tall: ${JSON.stringify(c)}`);
                await ev(`document.querySelector('.nl-phone-select').click(); true`);
                await waitFor(`!document.querySelector('${T} .ir-list.ir-selecting')`, `${at}phone Select mode off`, 5000);

                // Phone 390 px with Compact desktop preference still stays Normal.
                await ev(`document.documentElement.dataset.rowSize = 'compact'; true`);
                await ev(framesJs(3));
                const phoneCompact = await ev(`(() => {
                    const list = document.querySelector('${T} .nl-list');
                    const head = list.querySelector('.ir-mode-head');
                    const out = { rowSize: list.rowSize, headDisplay: head ? getComputedStyle(head).display : null, rowH: Math.round(list.querySelector('.nl-row[data-depth="1"]').getBoundingClientRect().height) };
                    delete document.documentElement.dataset.rowSize;
                    return out;
                })()`);
                assert.equal(phoneCompact.rowSize, 'normal', `${at}phone keeps Normal rowSize when data-row-size="compact": ${JSON.stringify(phoneCompact)}`);
                assert.equal(phoneCompact.headDisplay, 'none', `${at}phone hides Compact header: ${JSON.stringify(phoneCompact)}`);
                assert.ok(phoneCompact.rowH > 60, `${at}phone keeps multi-line Normal rows: ${JSON.stringify(phoneCompact)}`);
            }
            console.log(`ok ${w}`);
        }
        console.log('PASS Needs you group indent: no .ir-rail bar, 28px desktop / 16px phone indent, depth 2, Compact columns locked, 44px phone targets');
    } finally {
        await removeBoards(ev, [team]).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
