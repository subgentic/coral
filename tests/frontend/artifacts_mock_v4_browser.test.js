// The Inbox Artifacts page against inbox mock v4 (task #22620, UI/UX round 2 on task #22473). At 1280 px the table shows Size between Type and Team and a Team column (a team link) before Uploaded by; the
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
    const F = [['checkout-mock-v3.html', 'text/html', 48 * 1024, 'harbor-web'], ['sync-conflict-diagram.png', 'image/png', 184 * 1024, 'lantern-app'], ['empty-cart-copy.md', 'text/markdown', 6 * 1024, 'harbor-web'], ['q3-load-baseline.csv', 'text/csv', 1258291, 'lantern-app']];
    const A = F.map(([name, media_type, size, team], i) => ({ id: String(i + 1).padStart(64, '0'), name, media_type, size, created_at: at((i + 1) * 20), task_id: i + 1, task_title: 'Task ' + (i + 1), source: 'task', uri: 'coral://artifacts/' + String(i + 1).padStart(64, '0'),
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
            await ev(`localStorage.removeItem('coral.inbox.tab'); localStorage.removeItem('coral-team-artifacts-filters:@inbox'); localStorage.removeItem('coral-artifact-table-sort'); document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)}); ${WORLD}`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await ev(`import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('artifacts')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .ia-table .ir-row[data-key]').length === 4`, `${at}four rows`, 10000);
            await settle(300);
            const m = await ev(`(() => {
                const view = document.getElementById('group-table-view'), row = view.querySelector('.list-bar-search-row'), seen = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                const box = e => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
                const head = [...view.querySelectorAll('.ia-table .ir-head [data-col]')].filter(seen).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(c => c.dataset.col);
                const rowCols = first => first ? [...first.querySelectorAll('[data-col], .ir-sel')].filter(seen).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(c => c.dataset.col || 'sel').filter((c, i, a) => a.indexOf(c) === i) : [];
                const title = view.querySelector('#group-table-title');
                const first = view.querySelector('.ia-table .ir-row[data-key]'), cell = k => first && first.querySelector('[data-col=' + k + ']');
                const controls = row ? [...row.querySelectorAll('button, select, input')].filter(seen).filter(e => e.getBoundingClientRect().height > 2).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
                    .map(e => ({ text: (e.matches('input') ? 'search' : e.textContent.trim()) || e.getAttribute('aria-label') || '', cls: String(e.className), ...box(e) })) : [];
                const list = view.querySelector('.ia-table'), hc = k => view.querySelector('.ia-table .ir-head [data-col=' + k + ']'), inCol = k => { const c = cell(k), h = hc(k); if (!seen(c) || !seen(h)) return null; const a = c.getBoundingClientRect(), b = h.getBoundingClientRect(), t = c.querySelector('a, button, span') || c, r = t.getBoundingClientRect(); return [Math.round(a.left - b.left), Math.round(r.right - b.right)]; };
                return { head, size: seen(cell('size')) ? cell('size').textContent.trim() : null, team: seen(cell('team')) ? cell('team').textContent.trim() : null, teamLink: !!(cell('team') && cell('team').querySelector('a, button, [role=link]')),
                    controls, row: row && box(row), starX: first && seen(first.querySelector('.ir-star, .ir-star-mark')) ? [first.querySelector('.ir-sel, [data-col=sel]'), first.querySelector('.ir-star, .ir-star-mark'), first.querySelector('.ir-name')].map(e => e ? Math.round(e.getBoundingClientRect().left) : -1) : null, title: seen(title) ? box(title) : null, teamFit: inCol('team'), toggleBox: row && seen(row.querySelector('.list-bar-toggle')) ? box(row.querySelector('.list-bar-toggle')) : null, rowOrder: rowCols(view.querySelector('.ia-table .ir-row[data-key]')), toggle: seen(row && row.querySelector('.list-bar-toggle')), select: seen(view.querySelector('.dt-select-toggle')), wide: list ? list.scrollWidth <= list.clientWidth + 1 : false, tableW: list ? Math.round(list.getBoundingClientRect().width) : 0 }; })()`);
            if (!mobile) {
                const i = k => m.head.indexOf(k);
                check(i('size') > i('type') && i('size') < i('team') && i('type') >= 0, `${at}Size is between Type and Team (MUST 1)`, JSON.stringify(m.head));
                check(m.size === '48 KB', `${at}a row's Size reads 48 KB`, JSON.stringify(m.size));
                check(i('team') >= 0 && i('team') < i('agent'), `${at}Team is before Uploaded by (MUST 2)`, JSON.stringify(m.head));
                check(m.teamFit && Math.abs(m.teamFit[0]) <= 1 && m.teamFit[1] <= 1, `${at}the team link sits in its column, under its header`, JSON.stringify(m.teamFit));
                check(m.team === 'harbor-web' && m.teamLink, `${at}a row's Team is its team, as a link`, JSON.stringify([m.team, m.teamLink]));
                check(m.wide, `${at}no sideways scroll in the table`, String(m.tableW));
                check(m.starX && m.starX[0] < m.starX[1] && m.starX[1] < m.starX[2], `${at}a starred file's star sits between its checkbox and its name`, JSON.stringify(m.starX));
                check(m.head[0] === 'sel' && m.head[1] === 'star' && m.head[2] === 'name' && m.rowOrder[0] === 'sel' && m.rowOrder[1] === 'star' && m.rowOrder[2] === 'name', `${at}the star is right after the checkbox, before the name, in the head and the rows (the Operator's comment)`, JSON.stringify([m.head, m.rowOrder]));
                const t = m.controls.map(c => c.text), g = m.controls.find(c => /^Group/.test(c.text)), f = m.controls.find(c => /list-bar-toggle/.test(c.cls)), s = m.controls.find(c => c.text === 'search');
                check(m.title && s && m.title.b <= s.t + 1 && Math.abs(m.title.l - s.l) <= 2, `${at}the title is on row 1; the search, Group by and Filters are on row 2 under it, from the title's left edge (task #23103)`, JSON.stringify([m.title, s]));
                check(g && g.text === 'Group by: None', `${at}the toolbar says "Group by: None" (MUST 3)`, JSON.stringify(t));
                const between = g && f ? m.controls.filter(c => c.l >= g.r && c.r <= f.l) : [], rowSize = between.length > 0 && between.every(c => / rows on every list$/.test(c.text)), beforeF = rowSize ? between.at(-1) : g; // the Row size toggle (310881f520, #24206) sits between Group by and Filters, as on the Inbox bar
                check(s && g && f && s.r <= g.l && g.l - s.r <= 16 && (between.length === 0 || (rowSize && between[0].l - g.r <= 24)) && beforeF.r <= f.l && f.l - beforeF.r <= 24 && Math.abs(g.t - s.t) <= 4 && Math.abs(f.t - s.t) <= 12 && m.controls.at(-1) === f, `${at}search, Group by, (Row size), then Filters, in that order on row 2, together at the left (MUST 3, task #23103)`, JSON.stringify(m.controls.map(c => [c.text, c.l, c.r]).concat([['row', m.row && m.row.r]])));
                await shot('artifacts-mock-v4-' + label.replace(/ /g, '-'));
                await ev(`[...document.querySelectorAll('#group-table-view .artifact-table-controls button')].find(b => /^Group by/.test(b.textContent)).click(); true`);
                await waitFor(`!!document.querySelector('#group-table-view .ia-table.ir-has-fold .artifact-goal-head') && /Group by: Goal/.test(document.querySelector('#group-table-view .artifact-table-controls').textContent)`, `${at}grouped by goal`, 8000);
                await settle(300);
                const gq = await ev(`(() => { const seen = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden', L = e => Math.round(e.getBoundingClientRect().left);
                    const head = [...document.querySelectorAll('#group-table-view .ia-table .ir-head [data-col]')].filter(seen).sort((a, b) => L(a) - L(b)).map(c => c.dataset.col);
                    const g = document.querySelector('#group-table-view .artifact-goal-head'), gn = g && g.querySelector('.ir-name-cell'), hs = document.querySelector('#group-table-view .ia-table .ir-head [data-col=star]');
                    const list = document.querySelector('#group-table-view .ia-table');
                    const tt = g && g.querySelector('.ir-name-cell .ir-title, .ir-name-cell .ir-name'), tm = g && g.querySelector('.ir-team'), nh = document.querySelector('#group-table-view .ia-table .ir-head [data-col=name]');
                    return { head, title: seen(tt) ? [L(tt), Math.round(tt.getBoundingClientRect().right)] : null, team: seen(tm) ? [L(tm)] : null, nameHead: nh ? Math.round(nh.getBoundingClientRect().left) : 0, goalName: gn && hs ? [L(gn), Math.round(hs.getBoundingClientRect().right)] : null, wide: list.scrollWidth <= list.clientWidth + 1 }; })()`);
                check(gq.head[0] === 'sel' && gq.head[1] === 'star' && gq.head[2] === 'name' && gq.wide, `${at}grouped, the star is still right after the checkbox`, JSON.stringify(gq));
                check(gq.title && gq.team && gq.title[0] <= gq.team[0] && gq.title[1] >= gq.nameHead - 2, `${at}grouped, a goal head's title is in the name column with its team under it`, JSON.stringify([gq.title, gq.team, gq.nameHead]));
            } else {
                const t = m.controls.map(c => c.text);
                check(t.length === 2 && /^Sort: /.test(t[0]) && t[1] === 'Group: None', `${at}the toolbar is Sort and Group only (MUST 4)`, JSON.stringify(t));
                check(!m.select && !m.toggle, `${at}no Select button and no filter icon on a phone (MUST 4)`, JSON.stringify([m.select, m.toggle]));
            }
            await shot('artifacts-mock-v4-' + label.replace(/ /g, '-') + (mobile ? '' : '-grouped'));
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Artifacts vs mock v4:\n  ' + problems.join('\n  '));
    console.log('PASS Artifacts vs mock v4: Size and Team columns at 1280, Group by and Filters at the far right; Sort and Group only at 390');
})().catch(e => { console.error(e); process.exit(1); });
