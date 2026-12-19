// Task #27669 (the Operator: 'We also need to do a better job of separating out the terminal from agents. Its getting caught up in the tasks/no task/sleeping etc. Terminals should never be put
// to sleep, if they are just remove them from the list.'): in an open team (the sidebar's Teams view at 1280, the phone's team sheet at 390) a plain terminal is in its own Terminals group,
// last, never under On a task / No task / Sleeping; an asleep terminal (its shell is gone) is not listed anywhere and is not counted in the team's asleep or agent counts.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const shotOf = require('./helpers/browser_shot');

const TEAM = 'term-alpha';
const one = (j, who, o = {}) => ({ session_id: `${TEAM}-${j}`, name: `${TEAM}-${j}`, agent_type: 'claude', working_directory: '/tmp/' + TEAM, board_project: TEAM, display_name: who, board_is_orchestrator: j === 0, sleeping: false, working: false, summary: 'Work for ' + TEAM, last_message: { at: new Date(Date.UTC(2026, 0, 1, 12, 30 - j)).toISOString() }, ...o });
const sessions = [
    one(0, 'Orchestrator'),
    one(1, 'Lead Dev', { working: true }),
    one(2, 'Reviewer'),
    one(3, 'Sleepy Agent', { sleeping: true }),
    one(4, 'Build Shell', { agent_type: 'terminal' }),
    one(5, 'Gone Shell', { agent_type: 'terminal', sleeping: true, sleep_reason: 'terminal_gone' }),
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = shotOf(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = String(width), ROW = mobile ? '#mobile-session-list .desktop-team-row' : '#live-sessions-list .desktop-team-row';
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`(() => { localStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-phone-agents-view', 'teams'); localStorage.setItem('coral-sleeping-expanded:' + ${JSON.stringify(TEAM)}, 'true'); window.switchNavTab(${mobile ? "'home'" : "'agents'"}); return true; })()`);
            await ev(`window._coralSetLiveSessions(${JSON.stringify(sessions)}); true`);
            await waitFor(`document.querySelectorAll('${ROW}').length === 1`, `${at}: the team row`, 10000);
            await waitFor(`!/Loading counts/.test(document.querySelector('${ROW}').textContent)`, `${at}: the team's counts are drawn`, 5000); // the counts arrive after the row (Loading counts…); the row's second line says only needs you, working, Idle or all-asleep (the approved Calm Tree list, task #27667), so the one asleep agent, not the gone terminal, is checked in the Sleeping fold's label and the roster below
            let seen;
            if (!mobile) {
                await ev(`document.querySelector('.desktop-team-fold').click(); true`);
                await waitFor(`!!document.querySelector('.desktop-team-agents .status-sub')`, `${at}: the open team draws its groups`, 5000);
                seen = await ev(`(() => { const list = document.querySelector('.desktop-team-agents'), items = [...list.children], heads = items.filter(li => li.matches('.status-sub, .sleeping-summary-row'));
                    const term = items.findIndex(li => li.textContent.trim().startsWith('Terminals')), shell = items.findIndex(li => li.textContent.includes('Build Shell'));
                    return { heads: heads.map(h => h.querySelector('.status-name')?.textContent), last: heads.at(-1) === items[term], under: shell > term && items.slice(term + 1).every(li => !li.matches('.status-sub, .sleeping-summary-row')),
                        shells: items.filter(li => li.textContent.includes('Build Shell')).length, gone: document.getElementById('live-sessions-list')?.textContent.includes('Gone Shell') ?? true, sleepy: list.textContent.includes('Sleepy Agent'),
                        sleepLabel: list.querySelector('.sleeping-summary-row button')?.getAttribute('aria-label'), wide: document.documentElement.scrollWidth <= innerWidth }; })()`);
                assert.deepEqual(seen.heads.filter(h => h !== 'Sleeping'), ['On a task', 'No task', 'Terminals'].filter(h => seen.heads.includes(h)), `${at}: the groups in order, Terminals among them (${seen.heads})`);
                assert.ok(seen.heads.includes('Terminals'), `${at}: a Terminals group (${seen.heads})`);
                assert.ok(seen.last, `${at}: Terminals is the last group, after Sleeping (${seen.heads})`);
                assert.equal(seen.sleepLabel, `Sleeping 1 in ${TEAM}`, `${at}: Sleeping holds the asleep agent only`);
            } else {
                await ev(`document.querySelector('#mobile-session-list .desktop-team-fold').click(); true`); // the row opens and closes the team's agents (the approved Calm Tree list, task #27667); a team agent's row opens the team chat
                await waitFor(`!!document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item')`, `${at}: the open team lists its agents`, 5000);
                await ev(`document.querySelector('#mobile-session-list .desktop-team-agents .session-group-item').click(); true`);
                await waitFor(`!!document.querySelector('[data-phone-team-roster]')`, `${at}: the team chat`, 5000);
                assert.equal(await ev(`document.querySelector('[data-phone-team-roster]').getAttribute('aria-label')`), 'Team roster, 4 agents', `${at}: the roster counts agents, not terminals`);
                await ev(`document.querySelector('[data-phone-team-roster]').click(); true`);
                await waitFor(`!!document.querySelector('.phone-team-sheet[open]')`, `${at}: the team sheet`, 5000);
                seen = await ev(`(() => { const d = document.querySelector('.phone-team-sheet'), kids = [...d.children], heads = [...d.querySelectorAll('.phone-teams-section strong')].map(h => h.textContent);
                    const rows = [...d.querySelectorAll('.phone-team-sheet-agent')].map(r => r.querySelector('strong').textContent), termAt = kids.findIndex(k => k.textContent.startsWith('TERMINALS'));
                    return { heads, rows, under: kids[termAt + 1]?.textContent.includes('Build Shell') && kids.slice(termAt + 1).filter(k => k.matches('.phone-team-sheet-agent')).length === 1,
                        shells: rows.filter(r => r === 'Build Shell').length, gone: d.textContent.includes('Gone Shell'), sleepy: rows.includes('Sleepy Agent'), afterSleep: kids.findIndex(k => k.textContent.includes('Sleepy Agent')) < termAt,
                        head: d.querySelector('.phone-team-sheet-head small').textContent, h: Math.round(d.querySelector('.phone-team-sheet-agent').getBoundingClientRect().height), wide: document.documentElement.scrollWidth <= innerWidth }; })()`);
                assert.deepEqual(seen.heads, ['TEAM AGENTS · 4', 'TERMINALS · 1'], `${at}: agents, then a Terminals group (${seen.heads})`);
                assert.ok(seen.afterSleep, `${at}: Terminals is last, after the asleep agents`);
                assert.match(seen.head, /^4 agents/, `${at}: the sheet counts agents, not terminals`);
                assert.ok(seen.h >= 44, `${at}: rows stay 44 px targets (${seen.h})`);
            }
            assert.ok(seen.under, `${at}: the terminal is under the Terminals heading and nothing else is`);
            assert.equal(seen.shells, 1, `${at}: the terminal is listed once, only in Terminals`);
            assert.equal(seen.gone, false, `${at}: an asleep terminal is not listed anywhere`);
            assert.ok(seen.sleepy, `${at}: an asleep agent is still listed`);
            assert.ok(seen.wide, `${at}: no sideways scroll`);
            await shot(`team-terminals-group-${at}`);
        }
        console.log('team_terminals_group_browser: terminals in their own last group at 1280 and on the phone sheet at 390; an asleep terminal is not listed or counted');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
