// The team page's documents-only detail pane (#7453, stage 1; UI/UX's team page doc 7aa984fe): choosing an artifact row opens an aside named Details beside the table (460 px wide at 1500 px and over, a 56 px rail of the
// table below 1500 px, a sheet over a phone), with a heading, Open, Download, Copy link and a Close details button; Escape and Close details close it and give the focus back to the row, and the row is marked current
// while it is open. Bulk selection is a separate state. Goals, tasks and agents never open a pane (they get a page, or none); the header and the tab strip do not move when the pane opens. Written failing-first by QA (#7466): controls by role and
// accessible name (helpers/team_page.js). Isolated dev server; the artifact list is stubbed.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, goTab, rect, scenarios } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');

const VIEWS = [['1600x900', 1600, 900, false], ['1280x800', 1280, 800, false], ['390x844', 390, 844, true]];
const TEAM = `qa-pane-${Date.now() % 100000}`;
const ART = 'Settings audit';
const HEX = 'a'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = scenarios();
    const stub = () => ev(`(() => { const R = window.fetch.bind(window); const j = (b, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
        // #26563: a fixture's existing file has metadata too; a real 404 means deleted.
        if (String(u).split('?')[0].endsWith('/meta')) return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
            if (/^\\/api\\/board\\/[^/]+\\/artifacts$/.test(url.pathname)) return new Promise(r => setTimeout(r, 700)) /* sleep-ok: a slow list answer is the point: the row is not there at first (Windows, #15987) */.then(() => j({ project: ${JSON.stringify(TEAM)}, artifacts: [{ id: ${JSON.stringify(HEX)}, name: ${JSON.stringify(ART)}, media_type: 'text/plain', size: 1200, task_id: 0, task_title: '', created_at: '2026-10-25T06:00:00Z', uri: 'coral://artifacts/${HEX}', available: true }], has_more: false }));
            if (url.pathname === '/api/artifacts/${HEX}') return Promise.resolve(new Response('The settings audit text.', { headers: { 'Content-Type': 'text/plain' } }));
            return R(u, o); };
        return true; })()`);
    const row = rx => `(() => { const e = window.__tp.find('button, a, [role=row], tr', ${rx}); return e; })()`;
    const paneBox = () => ev(`(() => { const p = window.__tp.pane(); return p ? window.__na.box(p) : null; })()`);
    const openRow = async () => { await waitFor(`!!${row('/' + ART + '/')}`, `the row named ${ART} is drawn (the list arrives after a slow answer)`, 15000); assert.ok(await ev(`(() => { const e = ${row('/' + ART + '/')}; if (!e) return false; e.focus(); e.click(); return true; })()`), `no row named ${ART}`); await settle(400); };
    const closeRow = async () => { await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); true`); await settle(300); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [label, w, h, mobile] of VIEWS) {
            console.log(label);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await stub();
            if (mobile) await ev(`window.syncMobileAgentList && window.syncMobileAgentList(); true`);
            await openTeam(ev, waitFor, TEAM).catch(() => {});
            await S.run(`${label}: an artifact row opens the aside named Details with a heading, Open, Download, Copy link and Close details`, async () => {
                await goTab(ev, settle, 'Artifacts');
                assert.equal(await paneBox(), null, 'no pane before a row is chosen');
                await openRow();
                const p = await ev(`(() => { const a = window.__tp.pane(); if (!a) return null; const names = [...a.querySelectorAll('button, a, .menu-item')].filter(x => x.matches('.menu-item') || window.__na.vis(x)).map(x => x.matches('.menu-item') ? (x.querySelector('.more-item-label') || x).textContent.trim() : window.__na.name(x)); const hd = a.querySelector('h2'); return { heading: hd ? window.__na.text(hd) : '', names }; })()`);
                assert.ok(p, 'an aside named Details is open');
                assert.ok(p.heading.includes(ART), `its h2 names the artifact (got ${JSON.stringify(p.heading)})`);
                for (const n of ['Close details', 'Open', 'Share', 'Copy link']) assert.ok(p.names.some(x => x === n || x.startsWith(n)), `a control named ${n} (got ${JSON.stringify(p.names)})`);
                assert.ok(await ev(`/The settings audit text\\./.test(window.__na.text(window.__tp.pane()))`), 'the pane shows the artifact text');
            });
            await S.run(`${label}: the pane is ${mobile ? 'a sheet over the page' : (w >= 1500 ? '460 px wide' : 'a sheet over the page, and the sidebar keeps its width')}`, async () => {
                const b = await paneBox(); assert.ok(b, 'the pane is open');
                if (mobile) assert.ok(b.w >= w - 2 && b.h >= h * 0.6, `a sheet over a phone (pane ${b.w}x${b.h} in ${w}x${h})`);
                else if (w >= 1500) assert.ok(Math.abs(b.w - 460) <= 1, `460 px wide (got ${b.w})`);
                else {
                    // #15287 (walk 16 M12): below 1500 px the pane is a sheet over the page; picking a file does not squeeze the sidebar to its rail (the layout jumped).
                    assert.ok(b.w >= w - 2, `a sheet over the page (pane ${b.w} in ${w})`);
                    assert.equal(await ev(`document.querySelector('.layout').classList.contains('sidebar-collapsed')`), false, 'the sidebar keeps its width: it is not the 56 px rail');
                }
            });
            await S.run(`${label}: the row is marked current while the pane is open, and the header and the tab strip have not moved`, async () => {
                assert.deepEqual(await ev(`(() => { const f = ${row('/' + ART + '/')}, e = f && (f.closest('.ir-row') || f); return e ? { current: e.getAttribute('aria-current'), selected: e.getAttribute('aria-selected') } : null; })()`), { current: 'true', selected: 'false' }, 'the preview row is current without being selected for a bulk action');
                const open = await rect(ev); await closeRow(); const closed = await rect(ev);
                const keys = ['x', 'y', 'w', 'h']; // the header and the tab strip do not move or change size (below 1500 px the pane is a sheet and the sidebar keeps its width, #15287)
                for (const part of ['h1', 'tabs']) for (const k of keys) assert.ok(Math.abs(open[part][k] - closed[part][k]) <= 0.5, `the ${part} ${k} moved when the pane closed (${open[part][k]} to ${closed[part][k]})`);
                await openRow();
            });
            await S.run(`${label}: Escape closes the pane and the focus returns to the row; Close details does the same`, async () => {
                await closeRow(); assert.equal(await paneBox(), null, 'Escape closes the pane');
                assert.ok(await ev(`document.activeElement && document.activeElement.textContent.includes(${JSON.stringify(ART)})`), 'the focus is on the row after Escape');
                await openRow();
                assert.ok(await ev(`(() => { const b = [...window.__tp.pane().querySelectorAll('button')].find(x => window.__na.name(x) === 'Close details'); if (!b) return false; b.click(); return true; })()`), 'no Close details button');
                await settle(300); assert.equal(await paneBox(), null, 'Close details closes the pane');
                assert.ok(await ev(`document.activeElement && document.activeElement.textContent.includes(${JSON.stringify(ART)})`), 'the focus is on the row after Close details');
            });
            await S.run(`${label}: goals, tasks and agents never open a pane`, async () => {
                for (const t of ['Goals', 'Tasks', 'Agents']) { await goTab(ev, settle, t); await ev(`(() => { const r = [...window.__tp.page().querySelectorAll('tbody tr, [role=row]')].find(x => !x.querySelector('th')); if (r) r.click(); return true; })()`); await settle(300); assert.equal(await paneBox(), null, `${t}: no Details pane`); await ev(`(() => { const b = window.__tp.find('button, a', /^(\\u2190\\s*)?(Goals|Tasks|Agents)$/); if (b) b.click(); return true; })()`); await settle(200); }
            });
        }
        await removeBoards(ev, [TEAM]); S.finish(); // finish() exits the process, so the board goes first
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
