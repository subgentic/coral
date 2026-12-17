// Task #27173: the team Artifacts toolbar at 390 (Beta Tester 2, a remote team through a Hub): its buttons read 'Sort: U' and 'Grou', cut off by an ellipsis. Every button shows its whole label at 390, 390 with 150% text, and 360.
// Task #27475: and the row is one line (mock v4) at 390, 360 and 320 with 100% text: Upload is its + (44x44, named "Upload file"); where the row is too narrow Sort and Group show their value, their names stay whole. 1280 keeps its words.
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
    const stub = empty => ev(`(() => { const R = window.fetch.bind(window);
        const ALL = ${!!empty} ? [] : [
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
        for (const [label, w, h, size, empty] of [['empty 390', 390, 844, '', true], ['empty 360', 360, 740, '', true], ['empty 320', 320, 700, '', true], ['390', 390, 844, ''], ['390 150% text', 390, 844, '150'], ['360', 360, 740, ''], ['320', 320, 700, ''], ['1280', 1280, 800, '']]) {
            const desk = w > 767;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: !desk }); await Emulation.setTouchEmulationEnabled({ enabled: !desk });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            if (size) await ev(`document.documentElement.setAttribute('data-text-size', ${JSON.stringify(size)}); true`);
            await seed(ev, TEAM); await stub(empty); await openTeam(ev, waitFor, TEAM); await goTab(ev, settle, 'Artifacts');
            if (empty) {
                await waitFor(`document.querySelector('#team-panel-artifacts .empty-state-hint') && document.querySelector('#team-panel-artifacts .share-drop-add')`, `${label}: empty tab and Upload`);
                const upload = await ev(`(() => {
                    const b = document.querySelector('#team-panel-artifacts .share-drop-add'), r = b.getBoundingClientRect();
                    const word = b.querySelector('.share-drop-label'), wr = word.getBoundingClientRect();
                    const row = b.closest('.list-bar-search-row');
                    return { name: b.getAttribute('aria-label'), text: word.innerText.trim(), visible: wr.width > 0 && wr.left >= r.left && wr.right <= r.right,
                        left: r.left, right: r.right, height: r.height, overflow: row.scrollWidth - row.clientWidth, oneLine: [...row.children].every(el => {
                            const other = el.getBoundingClientRect();
                            return !other.width || !other.height || el === b || (other.top < r.bottom && other.bottom > r.top && (other.right <= r.left || other.left >= r.right));
                        }) };
                })()`);
                check(`${label}: Upload is visible, named and fits the phone`, upload.name === 'Upload file' && upload.text === 'Upload' && upload.visible &&
                    upload.height >= 44 && upload.left >= 0 && upload.right <= w && upload.overflow <= 1 && upload.oneLine, JSON.stringify(upload));
                continue;
            }
            await waitFor(`document.querySelectorAll('#team-panel-artifacts .ia-table .ir-row[data-key]').length >= 3`, `${label}: the three artifacts`, 10000);
            await settle(300);
            const m = await ev(`(() => { const bar = document.querySelector('#team-panel-artifacts .artifact-table-controls'), row = bar && bar.parentElement, vw = document.documentElement.clientWidth;
                const btns = [...(row ? row.querySelectorAll('button') : [])].filter(b => b.getClientRects().length > 0 && b.getBoundingClientRect().height > 2 && b.textContent.trim());
                const add = row && row.querySelector('.share-drop-add'), ar = add && add.getBoundingClientRect();
                return { vw, btns: btns.map(b => ({ text: b.textContent.trim(), shown: b.innerText.replace(/\\s+/g, ' ').trim(), name: b.getAttribute('aria-label') || b.textContent.trim(), cut: b.scrollWidth - b.clientWidth, right: Math.round(b.getBoundingClientRect().right), w: Math.round(b.getBoundingClientRect().width) })),
                    lines: new Set([...(row ? row.children : [])].filter(k => k.getClientRects().length && k.getBoundingClientRect().width > 2).map(k => { const r = k.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 10); })).size,
                    add: add ? { name: add.getAttribute('aria-label'), shown: add.innerText.replace(/\\s+/g, ' ').trim(), w: Math.round(ar.width), h: Math.round(ar.height) } : null }; })()`);
            await shot(`team-artifacts-toolbar-${label.replace(/ /g, '-')}`);
            check(`${label}: the team Artifacts toolbar has Sort and Group`, (desk || m.btns.some(b => /^Sort/.test(b.text))) && m.btns.some(b => /^Group/.test(b.text)), JSON.stringify(m)); // a desktop sorts by its column heads
            check(`${label}: no toolbar button's label is cut off and none runs past the screen`, m.btns.every(b => b.cut <= 1 && b.right <= m.vw), JSON.stringify(m.btns));
            const sortB = m.btns.find(b => /^Sort/.test(b.text)), groupB = m.btns.find(b => /^Group/.test(b.text));
            if (desk) { // the desktop keeps its words: no key hidden, Upload says Upload file
                check(`${label}: the desktop's Group by and Upload keep their words`, groupB && /^Group by: /.test(groupB.shown) && m.add && /Upload file/.test(m.add.shown), JSON.stringify({ groupB, add: m.add }));
                continue;
            }
            check(`${label}: Sort and Group keep their whole names ("Sort: …", "Group: …") whatever they show`, sortB && /^Sort: \S/.test(sortB.name) && groupB && /^Group: \S/.test(groupB.name) && sortB.name.endsWith(sortB.shown.replace(/^Sort: /, '')) && groupB.name.endsWith(groupB.shown.replace(/^Group: /, '')), JSON.stringify({ sortB, groupB }));
            check(`${label}: Upload is a 44x44 + named "Upload file"`, m.add && m.add.name === 'Upload file' && m.add.w >= 44 && m.add.w <= 46 && m.add.h >= 44, JSON.stringify(m.add));
            if (!size) check(`${label}: the toolbar is one line (mock v4)`, m.lines === 1, String(m.lines));
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
    if (results.some(r => !r)) { console.error(`${results.filter(r => !r).length} of ${results.length} failed`); process.exit(1); }
    console.log(`\nAll ${results.length} team Artifacts toolbar checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
