// #27207. Cmd+K opens a team file below the fold. Its preview must not undo the jump,
// or follow the file when the reader explicitly asks for a different order or filter.
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { install: installTeam, seed } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady, framesJs } = require('./helpers/wait');
const team = 'qa-art-place-' + Date.now() % 100000;
const hex = n => n.toString(16).padStart(64, '0');
const panel = '#team-panel-artifacts';
const row = n => `document.querySelector('${panel} [data-artifact-id="${hex(n)}"]')?.closest('.ir-row')`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, mobile, deviceScaleFactor: 1 });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'liveListLoaded', 'settings'); await installTeam(ev); await seed(ev, team);
            await ev(`(() => {
                const original = window.fetch, hex = ${hex}, team = '${team}';
                const files = Array.from({ length: 50 }, (_, i) => ({
                    id: hex(i + 1), uri: 'coral://artifacts/' + hex(i + 1), name: 'Report ' + (2040 - i) + '.md',
                    available: true, media_type: 'text/markdown', size: 30, source: 'uploaded', produced_by: 'Writer',
                    created_at: new Date(Date.now() - i * 60000).toISOString()
                }));
                window.fetch = (input, opts) => {
                    const u = new URL(input?.url || input, location.href);
                    if (u.pathname === '/api/board/' + team + '/artifacts') {
                        const artifacts = files.filter(f => f.name.includes(u.searchParams.get('q') || ''));
                        if (u.searchParams.get('sort') === 'name') artifacts.reverse();
                        return Promise.resolve(Response.json({ project: team, artifacts, has_more: false, total: artifacts.length, all: files.length }));
                    }
                    if (u.pathname === '/api/artifacts/' + hex(20)) return Promise.resolve(new Response('# Report', { headers: { 'Content-Type': 'text/markdown' } }));
                    return original(input, opts);
                };
                localStorage.removeItem('coral-artifact-table-sort');
                window.openTeamPage(team, { tab: 'artifacts', query: 'Report', file: hex(20), fileName: files[19].name });
                return true;
            })()`);
            const check = async (action, n) => {
                await ev('document.fonts.ready.then(() => true)'); await ev(framesJs(20));
                const y = await ev(`Math.round(${row(n)}?.getBoundingClientRect().top)`);
                console.log(width, action, y);
                if (!(y > 0 && y < height - 20)) failures.push(`${width} ${action} row off screen at ${y}`);
            };
            await waitFor(`${row(20)}?.getAttribute('aria-current') === 'true' && !!window.__tp.pane()?.querySelector('.detail-doc')`, 'Cmd+K preview', 12000);
            await check('Cmd+K', 20);
            const center = () => ev(`${row(20)}.scrollIntoView({ block: 'center', behavior: 'instant' }); true`);
            await center();
            await ev(`[...document.querySelectorAll('${panel} button')].find(b => /^(Name|Sort: Updated)/.test(b.textContent.trim())).click(); true`);
            await waitFor(`document.querySelector('${panel} [data-artifact-id]')?.dataset.artifactId === '${hex(50)}'`, 'name order', 8000);
            await check('sort', 50);
            await center();
            await ev(`(() => { const q = document.querySelector('#team-page-view .list-bar-search'); q.value = 'Report 20'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`!!${row(20)} && !${row(50)} && !!${row(41)}`, 'filtered files', 8000);
            await check('filter', 41);
        }
        if (failures.length) throw Error(failures.join('\n'));
    } finally { await removeBoards(ev, [team]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
