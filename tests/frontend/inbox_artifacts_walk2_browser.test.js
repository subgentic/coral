// Walk 2 fixes on the Inbox Artifacts page (task #23301): a .docx's Type is 'Word document'; Group by Goal is not a filter (no badge); with the side panel open the list stays readable. The mock v4 world below.
// (was: The Inbox Artifacts page against inbox mock v4 (task #22620, UI/UX round 2 on task #22473). At 1280 px the table shows Size between Type and Team and a Team column (a team link) before Uploaded by; the
// toolbar reads search, "Group by: None", then Filters at the far right. The Operator's comment on the task: the star right after the checkbox, and the toolbar on the title's line. At 390 px the toolbar is Sort and Group only: no Select button and no filter icon. Dark and light.
// The route is stood in by a fetch wrapper: two teams, four files of the mock's sizes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const W = require('./helpers/wait');

const WORLD = `(() => {
    const real = window.fetch;
    const at = m => new Date(Date.now() - m * 60000).toISOString();
    const F = [['checkout-mock-v3.html', 'text/html', 48 * 1024, 'harbor-web'], ['sync-conflict-diagram.png', 'image/png', 184 * 1024, 'lantern-app'], ['empty-cart-copy.md', 'text/markdown', 6 * 1024, 'harbor-web'], ['lamp-schedule.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 1200, 'lantern-app']];
    const A = F.map(([name, media_type, size, team], i) => ({ id: String(i + 1).padStart(64, '0'), name, media_type, size, created_at: at((i + 1) * 20), task_id: i + 1, task_title: 'Task ' + (i + 1), goal_id: i % 2 + 1, goal_title: ['Light the east pier', 'Order lamp glass'][i % 2], source: 'task', uri: 'coral://artifacts/' + String(i + 1).padStart(64, '0'),
        available: true, inline: false, reference_count: 1, board_id: team, team, starred: i === 0, uploader: ['UI Designer', 'API Builder', 'Docs Writer', 'Release Pilot'][i] }));
    const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
    window.fetch = (u, o = {}) => {
        const p = new URL(String(u), location.origin).pathname;
        if (p === '/api/team-artifacts') return json({ artifacts: A, limit: 100, offset: 0, has_more: false, truncated: false, total: 4, all: 4, teams: [{ board_id: 'harbor-web', team: 'harbor-web', all: 2 }, { board_id: 'lantern-app', team: 'lantern-app', all: 2 }] });
        if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
        return real(u, o);
    };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle } = W.bind(ev), coralReady = W.coralReady;
    const problems = [];
    const check = (ok, what, detail) => { if (!ok) problems.push(what + (detail === undefined ? '' : ' ' + detail)); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile, theme] of [['1280 dark', 1280, 800, false, 'dark'], ['1280 light', 1280, 800, false, 'light'], ['390 dark', 390, 844, true, 'dark'], ['390 light', 390, 844, true, 'light']]) {
            const at = label + ': ';
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.removeItem('coral-team-artifacts-filters:@inbox'); localStorage.removeItem('coral-artifact-table-sort'); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); true`);
            await ev(WORLD);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('artifacts')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length === 4`, `${at}four rows`, 10000);
            await settle(300);
            const seenFn = `const seen = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';`;
            const kinds = await ev(`(() => { ${seenFn} return [...document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]')].map(r => [r.textContent.replace(/\\s+/g, ' '), (r.querySelector('[data-col=type]') || {}).textContent]); })()`);
            const docx = kinds.find(k => /lamp-schedule/.test(k[0]));
            check(docx && (mobile ? /Word document/.test(docx[0]) : (docx[1] || '').trim() === 'Word document'), `${at}a .docx's Type says Word document, not File (item 1)`, JSON.stringify(docx));
            const badge = () => ev(`(() => { ${seenFn} const b = document.querySelector('#group-table-view .list-bar-toggle .chip-count'); return { shown: seen(b), text: b ? b.textContent : null }; })()`);
            if (!mobile) {
                // the beta tester pressed the column heads first: the sort they left is not the default
                await ev(`document.querySelector('#group-table-view .ia-table .ir-head [data-col=type] .ir-sort').click(); true`);
                await settle(500);
                await ev(`[...document.querySelectorAll('#group-table-view .artifact-table-controls button')].find(b => /^Group by/.test(b.textContent)).click(); true`);
                await waitFor(`!!document.querySelector('#group-table-view .ia-table.ir-has-fold .artifact-goal-head') && /Group by: Goal/.test(document.querySelector('#group-table-view .artifact-table-controls').textContent)`, `${at}grouped by goal`, 8000);
                await settle(300);
                const b = await badge();
                check(!b.shown, `${at}Group by Goal is not a filter: the Filters icon has no badge (item 8)`, JSON.stringify(b));
            }
            if (!mobile) {
                // item 2: open a file in the side panel; the list stays readable
                await ev(`document.querySelector('#group-table-view .ia-table .ir-row[data-key] .ir-title, #group-table-view .ia-table .ir-row[data-key] [data-col=name] button').click(); true`);
                await settle(900);
                const q = await ev(`(() => { ${seenFn} const view = document.getElementById('group-table-view'), list = view.querySelector('.ia-table'), pane = document.querySelector('.detail-pane:not([hidden]), #detail-pane:not([hidden])');
                    const rows = [...list.querySelectorAll('.ir-row[data-key]')].filter(seen);
                    const cut = [...list.querySelectorAll('.ir-title')].filter(seen).filter(e => e.scrollWidth > e.clientWidth + 1).length;
                    return { listW: Math.round(list.getBoundingClientRect().width), paneW: pane ? Math.round(pane.getBoundingClientRect().width) : 0, phoneLayout: !list.classList.contains('ir-table'), cls: String(list.className), rows: rows.map(r => ({ h: Math.round(r.getBoundingClientRect().height), type: seen(r.querySelector('[data-col=type]')), size: seen(r.querySelector('[data-col=size]')), by: ((r.querySelector('[data-col=agent]') || {}).textContent || '').trim(), titleCut: [...r.querySelectorAll('.ir-title')].some(e => e.scrollWidth > e.clientWidth + 1) })), cut, wide: view.scrollWidth <= view.clientWidth + 1 }; })()`);
                console.log(at + 'pane open', JSON.stringify(q));
                await shot('artifacts-walk2-pane-' + label.replace(/ /g, '-'));
                // readable: every row shows its Type and Size, or the list has dropped to the phone row layout (the facts under the name); a name is never cut to nothing; no sideways scroll
                const heads = await ev(`(() => { ${seenFn} return [...document.querySelectorAll('#group-table-view .artifact-goal-head')].filter(seen).map(h => { const t = h.querySelector('.ir-title'), c = h.querySelector('.ir-context, .artifact-goal-caption'); return { title: t ? t.textContent.trim() : '', cut: !!t && t.scrollWidth > t.clientWidth + 1, summaryLines: c ? Math.round(c.getBoundingClientRect().height / parseFloat(getComputedStyle(c).lineHeight || 16)) : 0, summary: c ? c.textContent.trim() : '' }; }); })()`);
                check(heads.length === 2 && heads.every(x => !x.cut && x.summaryLines <= 1 && /artifacts?/.test(x.summary)), `${at}grouped by goal with the panel open: a goal head's title is whole and its count is one line (item 2)`, JSON.stringify(heads));
                const full = q.rows.every(r => r.type && r.size && !r.titleCut), compact = q.phoneLayout;
                check(q.rows.length === 4 && (full || compact) && q.wide, `${at}the side panel is open: the list shows Type and Size or drops to the phone row layout (item 2)`, JSON.stringify(q));
            }
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Artifacts walk 2:\n  ' + problems.join('\n  '));
    console.log('PASS Artifacts walk 2: Word document, no badge for Group by, a readable list beside the side panel');
})().catch(e => { console.error(e); process.exit(1); });
