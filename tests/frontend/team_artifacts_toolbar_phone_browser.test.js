// Task #27173: the team Artifacts toolbar at 390 (Beta Tester 2, a remote team through a Hub): its buttons read 'Sort: U' and 'Grou', cut off by an ellipsis. Every button shows its whole label at 390, 390 with 150% text, and 360.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const TEAM = `qa-tbclip-${Date.now() % 100000}`;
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
        for (const [label, w, h, size] of [['390', 390, 844, ''], ['390 150% text', 390, 844, '150'], ['360', 360, 740, '']]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            if (size) await ev(`document.documentElement.setAttribute('data-text-size', ${JSON.stringify(size)}); true`);
            await seed(ev, TEAM); await stub(); await openTeam(ev, waitFor, TEAM); await goTab(ev, settle, 'Artifacts');
            await waitFor(`document.querySelectorAll('#team-panel-artifacts .ia-table .ir-row[data-key]').length >= 3`, `${label}: the three artifacts`, 10000);
            await settle(300);
            const m = await ev(`(() => { const bar = document.querySelector('#team-panel-artifacts .artifact-table-controls'), row = bar && bar.parentElement, vw = document.documentElement.clientWidth;
                const btns = [...(row ? row.querySelectorAll('button') : [])].filter(b => b.getClientRects().length > 0 && b.getBoundingClientRect().height > 2 && b.textContent.trim());
                return { vw, btns: btns.map(b => ({ text: b.textContent.trim(), cut: b.scrollWidth - b.clientWidth, right: Math.round(b.getBoundingClientRect().right), w: Math.round(b.getBoundingClientRect().width) })) }; })()`);
            await shot(`team-artifacts-toolbar-${label.replace(/ /g, '-')}`);
            check(`${label}: the team Artifacts toolbar has Sort and Group`, m.btns.some(b => /^Sort/.test(b.text)) && m.btns.some(b => /^Group/.test(b.text)), JSON.stringify(m));
            check(`${label}: no toolbar button's label is cut off and none runs past the screen`, m.btns.every(b => b.cut <= 1 && b.right <= m.vw), JSON.stringify(m.btns));
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} team Artifacts toolbar checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
