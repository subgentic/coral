// A goal's Artifacts tab sits on the shared rows exactly as the team's Artifacts tab does (task #23709, Codex Designer round 1): at 1280 every
// data cell of a row lies under its own header cell (Type, Size, Uploaded by, Status, Updated: no Team track the fold layout does not have), the
// uploader shows by name and the status in its pill; at 390 a goal's file row is as tall as the team's and the list starts at the team's gutter.
// The same stubbed artifact list feeds both views; isolated dev server, the board is removed again.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const sceneShots = require('./helpers/scene_shots');
const H = n => n.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'gag-' + Date.now().toString(36);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const api = (method, path, body) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const load = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings'); };
    let G = 0;
    const stub = () => ev(`(() => { const R = window.fetch.bind(window);
        const mk = (c, name, task, title, by, tag, day) => ({ id: c.repeat(64), name, media_type: 'text/markdown', size: 4200, task_id: task, task_title: title, goal_id: ${G}, goal_title: 'Ship it', created_at: '2026-10-' + day + 'T06:00:00Z', uri: 'coral://artifacts/' + c.repeat(64), available: true, produced_by: by, uploader: by, source: 'task', tags: tag ? [tag] : [], board_id: ${JSON.stringify(B)}, team: ${JSON.stringify(B)} });
        const ALL = [mk('a', 'cost-analysis.md', 12, 'Audit settings', 'Orchestrator', 'for review', 25), mk('b', 'enrichment-plan.md', 13, 'Plan', 'Backend Dev', 'approved', 24), mk('c', 'review-notes.md', 13, 'Plan', 'Backend Dev', 'changes requested', 23)];
        const j = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (/^\\/api\\/board\\/[^/]+\\/artifacts$/.test(url.pathname)) return j({ project: ${JSON.stringify(B)}, artifacts: ALL, has_more: false, total: ALL.length, all: ALL.length });
            if (url.pathname === '/api/system/artifact-store/kept') return j({ kept: [] });
            return R(u, o); }; return true; })()`);
    // Each header cell and the row's cell of the same column: the row's cell lies inside the header's span (2 px), per column.
    const alignJs = scope => `(() => { const root = document.querySelector(${JSON.stringify(scope)}); const row = [...root.querySelectorAll('.ir-row[data-key]:not(.artifact-goal-head)')].find(r => r.getClientRects().length);
        const out = []; for (const h of root.querySelectorAll('.ir-hcell[data-col]')) { const k = h.dataset.col; if (k === 'name' || !h.getClientRects().length) continue; const hr = h.getBoundingClientRect();
            const cell = row.querySelector('[data-col="' + k + '"]'); if (!cell) { out.push({ k, missing: true }); continue; } const r = cell.getBoundingClientRect();
            out.push({ k, label: h.textContent.trim(), hl: Math.round(hr.left), hr: Math.round(hr.right), cl: Math.round(r.left), cr: Math.round(r.right), ok: Math.abs(r.left - hr.left) <= 2 || Math.abs(r.right - hr.right) <= 2 }); }
        const heads = [...root.querySelectorAll('.ir-hcell[data-col]')].map(h => h.dataset.col); const cols = [...row.querySelectorAll('[data-col]')].map(c => c.dataset.col).filter(k => k !== 'name');
        return { out, heads, cols, agent: (row.querySelector('.ir-agent-name') || {}).textContent || '', status: (row.querySelector('.ir-status') || {}).textContent || '' }; })()`;
    const addJs = scope => `(() => { const root = document.querySelector(${JSON.stringify(scope)}); const b = root.querySelector('.share-drop-add'); const bar = root.querySelector('.list-bar-search-row'); const search = root.querySelector('input[type=search], input[type=text], .list-bar-search'); if (!b) return { none: true }; const r = b.getBoundingClientRect(), br = (bar || b).getBoundingClientRect(), g = root.querySelector('.artifact-table-controls button[aria-pressed]') ; return { text: b.textContent.trim(), inBar: !!bar && bar.contains(b), right: Math.round(r.right), barRight: Math.round(br.right), top: Math.round(r.top), barTop: Math.round(br.top), barBottom: Math.round(br.bottom), onlyOne: root.querySelectorAll('.share-drop-add').length, vw: innerWidth }; })()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await load('/');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' })).status < 300);
        const g = await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'Ship it', outcome: 'o', done_when: 'd' }); assert.equal(g.status, 201, JSON.stringify(g)); G = g.body.id;
        assert.equal((await api('PATCH', `/api/board/${B}/goals/${G}`, { subscriber_id: 'Operator', state: 'active' })).status, 200);
        await ev(`import(${'(window.__coralStatic || "/static/")'} + 'state.js').then(m => { m.state.selectedTeam = ${JSON.stringify(B)}; return true; })`);
        const goalTab = async () => { await load(`/team/${B}/goals/${G}`); await stub(); await waitFor(`!!document.querySelector('#team-panel-goals #goal-tab-artifacts')`, 'the Artifacts tab', 15000); await ev(`document.querySelector('#team-panel-goals #goal-tab-artifacts').click(); true`); await waitFor(`document.querySelectorAll('#team-panel-goals .goal-artifacts-list .ir-row[data-key]:not(.artifact-goal-head)').length === 3`, 'the three files', 15000); };
        const teamTab = async () => { await load(`/team/${B}`); await stub(); await waitFor(`!!document.getElementById('team-tab-artifacts')`, 'the team tab', 15000); await ev(`document.getElementById('team-tab-artifacts').click(); true`); await waitFor(`document.querySelectorAll('#team-page-view .ir-row[data-key]:not(.artifact-goal-head)').length === 3`, 'the team rows', 15000); };

        // 1280: header and data tracks line up, the uploader and the status are named
        await goalTab();
        const d = await ev(alignJs('#team-panel-goals .goal-artifacts-list .ia-table'));
        check('1280: every data cell is aligned to its own header cell (left or right edge, as the column\'s alignment)', d.out.length >= 4 && d.out.every(c => c.ok), JSON.stringify(d.out));
        check('1280: the header has Uploaded by, Status and Updated by name, and no cell lacks a header', d.heads.includes('agent') && d.heads.includes('time') && d.out.every(c => !c.missing) && /Uploaded by/i.test(await ev(`document.querySelector('#team-panel-goals .ir-hcell[data-col=agent]').textContent`)), JSON.stringify({ heads: d.heads, cols: d.cols }));
        check('1280: the uploader shows by name and the status in its pill', /\S/.test(d.agent) && /review|approved|changes/i.test(d.status), JSON.stringify({ agent: d.agent, status: d.status }));

        const ga = await ev(addJs('#team-panel-goals .goal-artifacts-list'));
        await teamTab(); const ta = await ev(addJs('#team-page-view'));
        await goalTab();
        const ga2 = await ev(addJs('#team-panel-goals .goal-artifacts-host'));
        check('1280: the goal tab has one Add files button, in its toolbar, at the right end as the team tab\'s Upload file', ga2.onlyOne === 1 && ga2.inBar && /Add files/.test(ga2.text) && Math.abs(ga2.right - ga2.barRight) <= 24 && ga2.top >= ga2.barTop - 2 && ga2.top < ga2.barBottom, JSON.stringify({ goal: ga2, team: ta }));
        // 390: a goal's file row is as tall as the team's, the list starts at the team's gutter
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        const geo = scope => `(() => { const root = document.querySelector(${JSON.stringify(scope)}); const rows = [...root.querySelectorAll('.ir-row[data-key]:not(.artifact-goal-head)')].filter(r => r.getClientRects().length); const list = root.querySelector('.ir-list') || root; return { h: rows.map(r => Math.round(r.getBoundingClientRect().height)), left: Math.round(list.getBoundingClientRect().left), rowLeft: Math.round(rows[0].getBoundingClientRect().left), nameLeft: Math.round((rows[0].querySelector('.ir-name') || rows[0]).getBoundingClientRect().left) }; })()`;
        await goalTab();
        const gp = await ev(geo('#team-panel-goals .goal-artifacts-list .ia-table'));
        await teamTab();
        const tp = await ev(geo('#team-page-view .ia-table'));
        await ev(`[...document.querySelectorAll('#team-page-view .artifact-table-controls button')].find(b => /^Group/.test(b.textContent)).click(); true`);
        await waitFor(`document.querySelectorAll('#team-page-view .ia-table .artifact-goal-head').length >= 1`, 'the team rows grouped by goal', 8000);
        const tg = await ev(geo('#team-page-view .ia-table'));
        check('390: the goal tab\'s file rows are as tall as the team tab\'s (to a pixel)', gp.h.length === 3 && tp.h.length === 3 && gp.h.every((n, i) => Math.abs(n - tp.h[i]) <= 1), JSON.stringify({ goal: gp.h, team: tp.h }));
        check('390: the list and its rows start at the team tab\'s gutter', gp.left === tp.left && gp.rowLeft === tp.rowLeft, JSON.stringify({ goal: gp.left + '/' + gp.rowLeft, team: tp.left + '/' + tp.rowLeft }));
        check('390: a goal\'s task-grouped file rows sit as the team\'s grouped rows do (height, left edge, name indent)', gp.h.every((n, i) => n === tg.h[i]) && gp.nameLeft === tg.nameLeft && gp.rowLeft === tg.rowLeft, JSON.stringify({ goal: gp.h.concat(gp.nameLeft), team: tg.h.concat(tg.nameLeft) }));
        const shot = sceneShots(Page, 'g23709'); // the review shots (CORAL_SCREENSHOT_DIR): the goal tab next to the team tab, 1280 and 390, light and dark
        if (process.env.CORAL_SCREENSHOT_DIR) for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile });
            for (const th of ['light', 'dark']) {
                await goalTab(); await setTheme(ev, th); await ev(`document.querySelector('#team-panel-goals .goal-artifacts-list').scrollIntoView(); true`); await waitFor(`document.documentElement.getAttribute('data-theme') === ${JSON.stringify(th)}`, 'theme', 5000); await shot(`goal-${w}-${th}`);
                await teamTab(); await setTheme(ev, th); await waitFor(`document.documentElement.getAttribute('data-theme') === ${JSON.stringify(th)}`, 'theme', 5000); await shot(`team-${w}-${th}`);
            }
        }
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} goal Artifacts geometry checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
