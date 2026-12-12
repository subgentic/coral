// The Board is open by default in the right sidebar for an agent on a team (task #26027, the Operator: "Let's have the board show by default in the right side bar for agent teams"): selecting a team
// agent with no tab chosen shows the Board panel; an agent on no team keeps today's default (Files); a tab the person chose (or last used) wins; at 390 px nothing opens an overlay on its own.
// Mock agents in the harness (agent_view_harness.js) on the isolated dev server. 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const fresh = async () => {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
                await ev(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('coral-agentic-tab')) localStorage.removeItem(k); return true; })()`);
            };
            const pick = async (name, board) => {
                await ev(`window.__m.add(${JSON.stringify(name)}, 'B', 1, { sleeping: false, board_project: ${JSON.stringify(board)} }); true`);
                await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === ${JSON.stringify(name)})`, `${w}: ${name} in the list`, 8000);
                await ev(`window.selectLiveSession(${JSON.stringify(name)}, 'claude', ${JSON.stringify(name + '-id')}, 'local'); true`);
            };
            const open = () => ev(`(() => { const p = document.querySelector('#agentic-block-top .agentic-panel.active'); const t = document.querySelector('#agentic-block-top .agentic-tab.active'); return { panel: p && p.id, tab: t && t.id }; })()`);
            const wantOpen = (id, label) => waitFor(`(() => { const p = document.querySelector('#agentic-block-top .agentic-panel.active'); return !!p && p.id === 'agentic-panel-${id}'; })()`, `${w}: ${label}`, 8000);

            await fresh(); await pick('bd-team-agent', 'bd-team');
            await wantOpen('board', 'a team agent opens on the Board');
            assert.equal((await open()).tab, 'agentic-tab-board', `${w}: the Board tab is the pressed one`);
            if (mobile) assert.equal(await ev(`(() => { const d = document.getElementById('agentic-state'); return d.getBoundingClientRect().width > 50 && !d.classList.contains('collapsed') && getComputedStyle(d).visibility !== 'hidden' && d.getBoundingClientRect().left < innerWidth - 20; })()`), false, `${w}: no overlay opens by itself`);

            await fresh(); await pick('bd-solo-agent', null);
            await wantOpen('files', 'an agent on no team keeps Files');

            await fresh(); await ev(`localStorage.setItem('coral-agentic-tab-top', 'info'); true`); await pick('bd-team-agent2', 'bd-team');
            await wantOpen('info', 'a tab the person chose wins over the Board');

            await fresh(); await pick('bd-team-agent3', 'bd-team'); await wantOpen('board', 'first visit: Board');
            await ev(`document.getElementById('agentic-tab-info').click(); true`); await wantOpen('info', 'the person picks Info');
            await pick('bd-team-agent4', 'bd-team'); await wantOpen('info', 'the next team agent keeps their pick');
        }
    } finally { try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
