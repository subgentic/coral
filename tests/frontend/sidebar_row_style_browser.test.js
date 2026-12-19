// One row style for every sidebar list (#9926, the operator's): the Inbox's view list, the agent list, the Analytics views and the Settings tabs read the same. A row at rest is 14 px / 400 in
// the secondary colour, the current one 14 / 600 in the primary colour (the Slack model: quiet, and the one you are on is bold), every row 36 px (the agent list: 33 and every name 600, the approved sidebar mock v2, #22105), and the team heading of the agent list is the strong
// text. A row that needs you says so with its dot or chip, never with louder text. Both themes at 1280, the numbers read from the real page against the tokens.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { openDesktopTeams } = require('./helpers/desktop_teams_fixture');
const { coralReady } = require('./helpers/wait');

const uid = n => '0000' + String(n).padStart(4, '0') + '-0000-4000-8000-000000000000';
const SESSIONS = Array.from({ length: 4 }, (_, i) => { const n = i + 1; return { name: 'ag-' + n, session_id: uid(n), agent_type: 'claude', server: 'local', status: 'idle', summary: 'Task ' + n, display_name: 'Agent ' + n, working_directory: '/repo/team-a', branch: 'main', board_project: 'team-a', staleness_seconds: 100 * n, token_cost_usd: n, working: n === 2, waiting_for_input: n === 1, sleeping: n === 4 }; });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { const st = window.__coralStatic || '/static/'; const ws = await import(st + 'websocket.js'); const render = await import(st + 'render.js'); const { state } = await import(st + 'state.js');
            if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
            localStorage.clear(); state.hub = false; window.__T = { ws, render, state };
            ws.handleCoralMessage({ type: 'coral_update', servers: [], sessions: ${JSON.stringify(SESSIONS)} }); render.flushLiveSessionsRender(); render.renderLiveSessions(state.liveSessions); return true; })()`);
        await openDesktopTeams(ev); // #27886: the desktop list is Teams; open its rosters to see the agents
        await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length >= 3`, 'the agents', 8000);
        // the colour a token resolves to, as the page computes it (rgb), and a row's label look
        const tok = name => ev(`(() => { const i = document.createElement('i'); i.style.color = 'var(${name})'; document.body.append(i); const c = getComputedStyle(i).color; i.remove(); return c; })()`);
        const look = (rowSel, labelSel, which) => ev(`(() => { const rows = [...document.querySelectorAll(${JSON.stringify(rowSel)})].filter(e => e.getClientRects().length); const row = rows.find(${which}); if (!row) return null; const l = ${labelSel ? `row.querySelector(${JSON.stringify(labelSel)}) || row` : 'row'}, c = getComputedStyle(l); return { size: c.fontSize, weight: c.fontWeight, color: c.color, h: Math.round(row.getBoundingClientRect().height - (row.querySelector('.session-model') ? row.querySelector('.session-model').getBoundingClientRect().height : 0)), n: rows.length }; })()`);
        const lists = {
            'Inbox': { go: `document.getElementById('nav-tab-hub-inbox').click()`, row: '.view-list-item', label: '.view-list-name', rest: 'e => e.getAttribute("aria-current") !== "true"', cur: 'e => e.getAttribute("aria-current") === "true"' },
            'Agents': { go: `document.getElementById('nav-tab-agents').click()`, row: '#live-sessions-list li.session-group-item', label: '.session-label', rest: 'e => !e.classList.contains("active") && !e.classList.contains("sleeping") && !e.classList.contains("needs-attention")', cur: null },
            'Analytics': { go: `document.getElementById('nav-tab-tokens').click()`, row: '#cost-nav-list .row-btn', label: null, rest: 'e => e.getAttribute("aria-current") !== "true"', cur: 'e => e.getAttribute("aria-current") === "true"' },
        };
        for (const theme of ['dark', 'light']) {
            await ev(`document.documentElement.setAttribute('data-theme', '${theme}'); true`);
            const secondary = await tok('--text-secondary'), primary = await tok('--text-primary');
            for (const [name, l] of Object.entries(lists)) {
                await ev(`${l.go}; true`);
                // the page behind the tab is drawn: a row at rest, and the current row (Agents: a plain row to mark current)
                const shown = `[...document.querySelectorAll(${JSON.stringify(l.row)})].filter(e => e.getClientRects().length)`;
                await waitFor(name === 'Agents' ? `${shown}.some(${l.rest}) && !!document.querySelector('#live-sessions-list li.session-group-item:not(.sleeping):not(.needs-attention)')`
                    : `${shown}.some(${l.rest}) && ${shown}.some(${l.cur})`, `${theme} ${name}: its rows drawn`, 8000);
                if (name === 'Agents') await ev(`document.querySelector('#live-sessions-list li.session-group-item:not(.sleeping):not(.needs-attention)').classList.add('active', 'list-row-current'); true`); // the current agent, as the list marks it
                const rest = await look(l.row, l.label, l.rest), cur = await look(l.row, l.label, name === 'Agents' ? 'e => e.classList.contains("active")' : l.cur);
                const at = `${theme} ${name}: `;
                const ok = (cond, what) => { if (!cond) failures.push(at + what); };
                const px = name === 'Agents' ? '13px' : '14px'; // #27886: the Teams list's agent rows are 13px and its team names 13.5px (the approved Calm Tree list, #27667)
                if (name === 'Agents') ok(rest && rest.size === px && rest.weight === '500' && rest.color !== primary, 'an agent row at rest is 14px/500, quieter than the primary colour (the Operator 17:13Z, task #22179: the bright names drew too much attention): ' + JSON.stringify(rest) + ' wanted ' + primary);
                else ok(rest && rest.size === '14px' && rest.weight === '400' && rest.color === secondary, 'a row at rest is 14px/400 in the secondary colour: ' + JSON.stringify(rest) + ' wanted ' + secondary);
                ok(cur && cur.size === px && cur.weight === '600' && cur.color === primary, 'the current row is 14px/600 in the primary colour: ' + JSON.stringify(cur) + ' wanted ' + primary);
                const rowH = name === 'Agents' ? 33 : 36; // the agent list's one-line row is the mock's: 6 + a 21 px name + 6 (#22105); an agent row is measured less its model line (Show model is on by default, #14977, and an agent with no model on record shows its provider there, task #22337; mock v2 draws no model line)
                ok(rest && rest.h === rowH && cur && cur.h === rowH, `rows are ${rowH} px: ` + JSON.stringify([rest && rest.h, cur && cur.h]));
                if (name === 'Agents') {
                    const w = await look(l.row, l.label, 'e => e.classList.contains("needs-attention")');
                    ok(w && w.weight === '600' && w.color === primary && w.size === px, 'a row that needs input stands out: 14px/600 in the primary colour, with its amber mark (task #22179): ' + JSON.stringify(w));
                    const head = await ev(`(() => { const e = [...document.querySelectorAll('#live-sessions-list .desktop-team-toggle strong')].find(x => x.getClientRects().length); const c = e && getComputedStyle(e); return c && { size: c.fontSize, weight: c.fontWeight }; })()`);
                    ok(head && head.size === '13.5px' && head.weight === '600', 'the team heading is 13.5px/600: ' + JSON.stringify(head));
                }
                await shot(`sidebar-${name.toLowerCase()}-${theme}`);
            }
            await ev(`(async () => { await window.showSettingsModal(); return true; })()`); await sleep(500); // sleep-ok: the dialog is drawn
            const rest = await look('#settings-tabs [role=tab]', '.settings-tab-name', 'e => e.getAttribute("aria-selected") !== "true"'), cur = await look('#settings-tabs [role=tab]', '.settings-tab-name', 'e => e.getAttribute("aria-selected") === "true"');
            const ok = (cond, what) => { if (!cond) failures.push(`${theme} Settings: ` + what); };
            ok(rest && rest.size === '14px' && rest.weight === '400' && rest.color === secondary, 'a tab at rest is 14px/400 secondary: ' + JSON.stringify(rest));
            ok(cur && cur.size === '14px' && cur.weight === '600' && cur.color === primary, 'the current tab is 14px/600 primary: ' + JSON.stringify(cur));
            await shot(`sidebar-settings-${theme}`);
            await ev(`window.hideSettingsModal(); true`);
        }
        assert.equal(failures.length, 0, '\n' + failures.join('\n'));
        console.log('PASS sidebar rows: one style in the Inbox, agent list, Analytics and Settings, both themes');
    } finally { await client.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
