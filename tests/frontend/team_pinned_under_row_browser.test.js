// Task #27639 (the Operator: 'Pinning an agent to the orchestrator should have them show at the team level too'): a team's pinned agents are short rows right under the team row, in the
// sidebar's Teams view while the team is folded (1280) and on the phone's Teams page (390). One click or tap opens the agent; the Orchestrator is not listed; unpinning takes the row away.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const shotOf = require('./helpers/browser_shot');

const sessions = () => ['pin-alpha', 'pin-bravo'].flatMap(team => ['Orchestrator', 'Lead Dev', 'DevOps', 'Reviewer'].map((who, j) => ({ session_id: `${team}-${j}`, name: `${team}-${j}`, agent_type: 'claude', working_directory: '/tmp/' + team, board_project: team, display_name: who, board_is_orchestrator: j === 0, sleeping: false, working: team === 'pin-alpha' && j === 2, summary: 'Work for ' + team, last_message: { at: new Date(Date.UTC(2026, 0, 1, 12, 30 - j)).toISOString() } })));
const pin = list => `(() => { T.state.settings.pinned_agents = ${JSON.stringify(JSON.stringify(list))}; window._coralSetLiveSessions(${JSON.stringify(sessions())}); return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = shotOf(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = String(width), host = mobile ? '#mobile-session-list' : '#live-sessions-list', ROW = host + ' .desktop-team-row';
            const pinRow = host + ' .team-pins ' + (mobile ? '.session-group-item' : '.team-pin-row'), pinName = mobile ? '.session-label-name' : '.team-pin-name', pinState = mobile ? '.session-status-line' : '.team-pin-state';
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-phone-agents-view', 'teams'); ${mobile ? 'window.__coral._goHome()' : "window.switchNavTab('agents')"}; return true; })()`);
            await ev(`window._coralSetLiveSessions(${JSON.stringify(sessions())}); true`);
            await waitFor(`document.querySelectorAll('${ROW}').length === 2`, `${at}: two team rows`, 10000);
            const key = await ev(`(() => { const r = [...document.querySelectorAll('${ROW}')].find(r => r.textContent.includes('pin-alpha')); return r.dataset.teamKey || r.querySelector('[data-team]').dataset.team; })()`);
            assert.equal(await ev(`document.querySelectorAll('${pinRow}').length`), 0, `${at}: nothing pinned, no pinned rows`);

            await ev(pin([{ team: key, id: 'pin-alpha-2' }, { team: key, id: 'pin-alpha-1' }]));
            await waitFor(`document.querySelectorAll('${pinRow}').length === 2`, `${at}: the two pinned agents show under their team`, 5000);
            const seen = await ev(`(() => { const team0 = [...document.querySelectorAll('${ROW}')].find(r => r.textContent.includes('pin-alpha')), team = team0.closest('.phone-team-line') || team0, pins = document.querySelector('${host} .team-pins'), a = team.getBoundingClientRect(), p = pins.getBoundingClientRect(), other = [...document.querySelectorAll('${ROW}')].find(r => r.textContent.includes('pin-bravo')).getBoundingClientRect();
                return { names: [...pins.querySelectorAll('${pinName}')].map(n => n.textContent), states: [...pins.querySelectorAll('${pinState}')].map(n => n.textContent), under: pins.closest('.desktop-team-row') === team && p.top >= team.querySelector('.desktop-team-line').getBoundingClientRect().bottom - 1 && (p.bottom <= other.top + 1 || other.bottom <= a.top + 1), heights: [...pins.querySelectorAll('${mobile ? '.session-group-item' : '.team-pin-row'}')].map(b => Math.round(b.getBoundingClientRect().height)), label: pins.getAttribute('aria-label'), wide: document.documentElement.scrollWidth <= innerWidth, dbg: JSON.stringify({ a: [a.top, a.bottom], p: [p.top, p.bottom], o: [other.top, other.bottom], line: team.querySelector('.desktop-team-line')?.getBoundingClientRect().bottom, inTeam: pins.closest('${ROW}') === team, n: document.querySelectorAll('${host} .team-pins').length }) }; })()`);
            assert.deepEqual(seen.names, ['DevOps', 'Lead Dev'], `${at}: the pinned agents in pin order, the Orchestrator not among them`);
            assert.equal(seen.states[0], 'Working', `${at}: the row says the agent's state`);
            assert.ok(seen.under, `${at}: the pins sit right under their own team row, not over the other team ${seen.dbg}`);
            assert.ok(seen.heights.every(h => h >= (mobile ? 44 : 22)), `${at}: each row is a ${mobile ? 44 : 22} px target (the approved Calm Tree list: one compact line on the desktop, task #27667) (${seen.heights})`);
            assert.equal(seen.label, 'Pinned in pin-alpha', `${at}: the group is named for its team`);
            assert.ok(seen.wide, `${at}: no sideways scroll`);
            await shot(`team-pinned-under-row-${at}`);

            await ev(`document.querySelector('${pinRow}').click(); true`);
            await waitFor(`T.state.currentSession?.session_id === 'pin-alpha-2'`, `${at}: one click opens the pinned agent`, 5000);
            if (mobile) await ev(`document.querySelector('[data-on-click="mobile-back"]')?.click(); true`);
            if (mobile) { // an open team lists its agents under the row (task #27625): the short pinned rows step aside, so a pinned agent shows once
                const expand = `[...document.querySelectorAll('${host} .desktop-team-fold')].find(b => b.dataset.team === ${JSON.stringify(key)})`;
                await waitFor(`!!(${expand})`, `${at}: back on the Teams list`, 5000);
                await ev(`${expand}.click(); true`);
                await waitFor(`!!document.querySelector('${host} .desktop-team-agents') && !document.querySelector('${host} .team-pins') && [...document.querySelectorAll('${host} .session-group-item')].filter(b => /^DevOps/.test(b.querySelector('.session-label-name, .team-pin-name')?.textContent || '')).length === 1`, `${at}: an open team shows each pinned agent once`, 5000);
                await ev(`${expand}.click(); true`);
                await waitFor(`!document.querySelector('${host} .desktop-team-agents:not(.team-pins)') && document.querySelectorAll('${pinRow}').length === 2`, `${at}: closed again, the pinned rows are back`, 5000);
            }

            if (!mobile) { // opening a pinned agent opens its team (a jump reveals its row): an open team lists its members (the pins under the orchestrator, as before), not the short rows
                const fold = `[...document.querySelectorAll('.desktop-team-fold')].find(b => b.dataset.team === ${JSON.stringify(key)})`;
                await ev(`${fold}.getAttribute('aria-expanded') === 'true' || ${fold}.click(); true`);
                await waitFor(`document.querySelector('.desktop-team-row.is-open .desktop-team-agents') && !document.querySelector('.desktop-team-row.is-open .team-pins')`, `${at}: an open team has no short pinned rows`, 5000);
                await ev(`${fold}.click(); true`);
                await waitFor(`!document.querySelector('.desktop-team-row.is-open') && document.querySelectorAll('${pinRow}').length === 2`, `${at}: folded again, the pinned rows are back`, 5000);
            }
            await ev(pin([{ team: key, id: 'pin-alpha-1' }]));
            await waitFor(`[...document.querySelectorAll('${host} .team-pins ${pinName}')].map(n => n.textContent).join() === 'Lead Dev'`, `${at}: unpinning DevOps takes its row away`, 5000);
            await ev(pin([]));
            await waitFor(`!document.querySelector('${host} .team-pins')`, `${at}: no pins, no rows`, 5000);
        }
        console.log('team_pinned_under_row_browser: pinned agents under the folded team at 1280 and on the phone at 390; click opens; unpin removes; open team unchanged');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
