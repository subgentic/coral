// A team's Artifacts tab on the shared rows (task #23703, the Operator's photo of a team's list through a self-hosted Hub): the uploader's long name beside a populated status and the time never paints over a
// neighbour, at 1280, 1024 touch and 390, and the uploader shows once. The overlap reader has negative controls (helpers/artifacts_overlap.js). The artifact list is stubbed in the page; isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const { overJs, controls } = require('./helpers/artifacts_overlap');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-hubov-${Date.now() % 100000}`;
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; const fs = require('node:fs'); fs.mkdirSync(d, { recursive: true }); await settle(350); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const stub = () => ev(`(() => { const R = window.fetch.bind(window);
        const ALL = [
          { id: '${A}', name: 'cost-analysis.md', media_type: 'text/markdown', size: 4200, task_id: 12, task_title: 'Audit settings', created_at: '2026-10-25T06:00:00Z', uri: 'coral://artifacts/${A}', available: true, produced_by: 'Orchestrator', source: 'task', tags: ['for review'], board_id: ${JSON.stringify(TEAM)}, team: ${JSON.stringify(TEAM)} },
          { id: '${B}', name: 'enrichment-plan.md', media_type: 'text/markdown', size: 900, task_id: 13, task_title: 'Plan', created_at: '2026-10-24T06:00:00Z', uri: 'coral://artifacts/${B}', available: true, produced_by: 'Orchestrator', source: 'task', tags: ['approved'], board_id: ${JSON.stringify(TEAM)}, team: ${JSON.stringify(TEAM)} },
          { id: '${C}', name: 'review-notes.md', media_type: 'text/markdown', size: 1500, task_id: 13, task_title: 'Plan', created_at: '2026-10-23T06:00:00Z', uri: 'coral://artifacts/${C}', available: true, produced_by: 'Reviewer', source: 'task', tags: ['changes requested'], board_id: ${JSON.stringify(TEAM)}, team: ${JSON.stringify(TEAM)} }];
        const j = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (/^\\/api\\/board\\/[^/]+\\/artifacts$/.test(url.pathname)) return j({ project: ${JSON.stringify(TEAM)}, artifacts: ALL, has_more: false, total: ALL.length, all: ALL.length });
            if (url.pathname === '/api/system/artifact-store/kept') return j({ kept: [] });
            return R(u, o); }; return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, touch] of [['1280', 1280, 900, false, false], ['1024 touch', 1024, 768, false, true], ['390', 390, 844, true, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: touch });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await stub(); await openTeam(ev, waitFor, TEAM); await goTab(ev, settle, 'Artifacts');
            await waitFor(`document.querySelectorAll('#team-panel-artifacts .ia-table .ir-row[data-key]').length >= 3`, `${label}: the three artifacts`, 10000);
            const scope = '#team-panel-artifacts .ia-table';
            const rest = await ev(overJs(scope));
            check(`${label}: the team's Artifacts rows (a populated status and the uploader's name) paint over no neighbour`, rest.length === 0, JSON.stringify(rest));
            await shot(`team-artifacts-hub-${label}-before-long`);
            const seeded = await ev(`(() => { let n = 0; for (const e of document.querySelectorAll('${scope} .ir-row[data-key] .ir-agent-name')) { e.textContent = 'Orchestrator-of-the-enrichment-platform'; n++; } const rows = [...document.querySelectorAll('${scope} .ir-row[data-key]:not(.artifact-goal-head)')].filter(r => r.getClientRects().length); return { names: n, status: rows.filter(r => r.querySelector('.ir-status')?.textContent.trim()).length, once: rows.map(r => (r.textContent.match(/Orchestrator/g) || []).length) }; })()`);
            await shot(`team-artifacts-hub-${label}`);
            const over = await ev(overJs(scope));
            check(`${label}: with a long uploader name and a populated status no cell paints over its neighbour, and the uploader shows once`, (mobile || seeded.names >= 2) && seeded.status >= 1 && seeded.once.every(n => n === (mobile ? 0 : 1) || n === 0) && over.length === 0, JSON.stringify({ seeded, over }));
            if (!mobile) await controls(ev, check, label, scope); // a phone's strip has no team text or uploader name that can run over a neighbour (inbox_team_labels holds the 390 controls)
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} team Artifacts overlap checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
