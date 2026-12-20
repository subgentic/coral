// The Orchestrator access group of Team settings (#11432), against the real server for the board and its members, with a thin layer over fetch for the grant, its log and its refusals (a fresh server has no live
// session to seat). Checked: the group is there and its seat list is the board's own agents (a terminal and the Operator are not offered); turning it on with no seat is refused in the form and sends nothing;
// Save sends the whole grant and only the fields the server reads (no actor, no claim); the log is text (markup stays text); a refusal of the read removes the group; readable (4.5:1) in both themes.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setTheme, installAudit, auditRegion } = require('./helpers/contrast');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

const SEAT = '0b7c2e4a-5d1f-4c8e-9a36-2f4d8e1b7c90';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const TEAM = 'og-team-' + Date.now().toString(36);
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const settle = (ms, quietMs = 120) => require('./helpers/wait').settle(ev, ms, quietMs);
    // Wait for the state a check asserts (the page draws the group only after its reads come back), then let the check say pass or fail: a slow render is not a fixed pause to guess.
    const got = (expr, what) => waitFor(expr, what).then(() => true, () => false);
    const board = (p, method, body) => ev(`fetch('/api/board/${TEAM}${p}', { method: '${method}', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(r => ({ status: r.status }))`);
    // The layer: grant (the answer to GET orchestrator-grant, or a refusal), log, puts (every PUT body) and the answer to the next PUT.
    const layer = () => ev(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; const R = window.__realFetch; window.__og = { grant: { status: 200, body: { project: '${TEAM}', enabled: false, teams_enabled: false, max_teams: 2, automations_max: 10, automations_min_interval: 5, automations_shell_needs_approval: true, max_per_hour: 10, max_live: 8, idle_minutes: 5 } }, log: [], puts: [], putAnswer: null };
        const json = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const p = new URL(String(u && u.url || u), location.origin).pathname; const m = (o.method || 'GET').toUpperCase();
            if (p === '/api/board/${TEAM}/orchestrator-grant' && m === 'GET') return json(window.__og.grant.body, window.__og.grant.status);
            if (p === '/api/board/${TEAM}/orchestrator-grant' && m === 'PUT') { const b = JSON.parse(o.body); window.__og.puts.push(b); if (window.__og.putAnswer) return json(window.__og.putAnswer.body, window.__og.putAnswer.status); window.__og.grant.body = { ...window.__og.grant.body, enabled: b.enabled, auto_wake_on_assign: b.auto_wake_on_assign, stop_enabled: b.stop_enabled, teams_enabled: b.teams_enabled, max_teams: b.max_teams, resources_enabled: b.resources_enabled, seat_session: b.seat_session, max_per_hour: b.max_per_hour, max_live: b.max_live, idle_minutes: b.idle_minutes }; return json(window.__og.grant.body); }
            if (p === '/api/board/${TEAM}/lifecycle-log' && m === 'GET') return json(window.__og.log);
            return R(u, o); }; return true; })()`);
    const open = async () => {
        await ev(`document.getElementById('team-settings-workspace')?.remove(); import(${S} + 'team_working_mode.js').then(m => m.showTeamWorkingMode(${JSON.stringify(TEAM)}, { page: (document.getElementById('qa-ts-host') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' }))) })); true`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .settings-tab[data-section=messaging]')`, 'the settings page', 15000);
        await settle(200);
    };
    const tab = () => ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=orchestrator]') ? true : false`);
    const show = async () => { await ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=orchestrator]').click(); true`); await settle(150); };
    const P = '#team-settings-orchestrator';
    const q = (sel) => `document.querySelector('${P} ${sel}')`;
    const setNum = async (name, v) => { await ev(`(() => { const i = ${q(`input[name=${name}]`)}; i.value = '${v}'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const theme of ['dark', 'light']) {
            console.log(theme);
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await require('./helpers/wait').coralReady(ev); await installAudit(ev); await setTheme(ev, theme);
            for (const [id, title, session] of [['Boss', 'Orchestrator', `claude-${SEAT}`], ['Dev', 'Developer', 'claude-11111111-2222-4333-8444-555555555555'], ['Shell', 'Terminal', 'terminal-22222222-2222-4333-8444-555555555555']]) {
                const sub = await board('/subscribe', 'POST', { subscriber_id: id, job_title: title, session_name: session });
                assert.ok(sub.status < 300, JSON.stringify(sub));
            }
            await layer();
            await ev(`window.__og.log = [{ id: 1, kind: 'wake', actor: 'Boss', target: 'Dev', status: 'ok', at: '2026-10-31T06:00:00Z' }, { id: 2, kind: 'launch', actor: 'Boss', target: '<img src=x onerror=window.__pwn=1>', status: 'ok', at: '2026-10-31T06:01:00Z' }]; true`);
            await open();
            check(`${theme}: the group is there`, await tab());
            await show();
            await got(`!!${q('select[name=og_seat]')} && ${q('select[name=og_seat]')}.options.length === 3 && document.querySelectorAll('${P} .sv-row[data-key=og_log] li').length === 2`, 'the seat list and the log');
            const opts = await ev(`Array.from(${q('select[name=og_seat]')}.options).map(o => o.textContent)`);
            check(`${theme}: the seat list is the board's own agents (none, Boss, Dev), not the terminal or the Operator`, JSON.stringify(opts) === JSON.stringify(['No one', 'Boss (Orchestrator)', 'Dev (Developer)']), JSON.stringify(opts));
            check(`${theme}: caps and idle are off until the switch is on`, await ev(`${q('input[name=og_max_per_hour]')}.disabled && ${q('select[name=og_seat]')}.disabled`));
            const logText = await ev(`Array.from(document.querySelectorAll('${P} .sv-row[data-key=og_log] li')).map(li => li.textContent)`);
            check(`${theme}: the log reads as sentences, markup stays text and nothing ran`, logText.length === 2 && /Boss woke Dev/.test(logText[0]) && logText[1].includes('<img src=x') && !(await ev(`!!document.querySelector('${P} img') || window.__pwn === 1`)), JSON.stringify(logText));
            const au = await auditRegion(ev, [P], { focus: [`${P} input[name=og_enabled]`] });
            check(`${theme}: readable (4.5:1) with a focus ring (${au.checked} checked)`, au.fails.length === 0, JSON.stringify(au.fails.slice(0, 2)));

            // a team another team's seat started says so (#27315); one the Operator made has no such row
            const byRow = `${q('.sv-row[data-key=og_started_by]')}`;
            check(`${theme}: a team the Operator made has no Started by row`, await ev(`!${byRow} || ${byRow}.hidden`));
            await ev(`window.__og.grant.body.started_by = 'Alpha'; true`); await open(); await show();
            await got(`!!${byRow} && !${byRow}.hidden`, 'the Started by row');
            check(`${theme}: a team a seat started says Started by Alpha`, await ev(`!${byRow}.hidden && /Started by/.test(${byRow}.textContent) && /Alpha/.test(${byRow}.textContent)`));
            await ev(`delete window.__og.grant.body.started_by; true`); await open(); await show();
            await got(`${q('select[name=og_seat]')}.value === '${SEAT}'`, 'the seat to show the Orchestrator');
            // the team's Orchestrator is the seat offered when none was ever saved (#14998); the switch stays off
            check(`${theme}: the seat shows the team's Orchestrator (Boss) with nothing saved, and the switch is off`, (await ev(`${q('select[name=og_seat]')}.value`)) === SEAT && !(await ev(`${q('input[name=og_enabled]')}.checked`)));
            // on, no seat: refused in the form, nothing sent
            await ev(`(() => { const s = ${q('select[name=og_seat]')}; s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await ev(`${q('input[name=og_enabled]')}.click(); true`); await settle(100);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`/Pick the agent/.test(document.querySelector('${P}').textContent)`, 'the form to say pick an agent');
            check(`${theme}: on with no seat is refused in the form and sends nothing`, (await ev(`window.__og.puts.length`)) === 0 && /Pick the agent/.test(await ev(`document.querySelector('${P}').textContent`)));

            // seat and a cap: Save sends the whole grant, only what the server reads
            await ev(`(() => { const s = ${q('select[name=og_seat]')}; s.value = '${SEAT}'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await setNum('og_max_live', 12);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const puts = await ev(`window.__og.puts`);
            check(`${theme}: Save sends the whole grant and nothing else (no actor, no claim)`, puts.length === 1 && JSON.stringify(puts[0]) === JSON.stringify({ enabled: true, auto_wake_on_assign: true, stop_enabled: false, teams_enabled: false, max_teams: 2, automations_enabled: false, automations_max: 10, automations_min_interval: 5, automations_shell_needs_approval: true, resources_enabled: true, seat_session: SEAT, max_per_hour: 10, max_live: 12, idle_minutes: 5 }), JSON.stringify(puts));
            await got(`${q('input[name=og_max_live]')}.value === '12' && document.querySelector('#team-settings-workspace .sv-save').disabled`, 'the form to show what the server kept');
            check(`${theme}: the form shows what the server kept and is clean`, (await ev(`${q('input[name=og_max_live]')}.value`)) === '12' && (await ev(`document.querySelector('#team-settings-workspace .sv-save').disabled`)));

            // auto-wake on assign toggle (#28366): on by default for a grant that does not say, off saves auto_wake_on_assign: false
            await ev(`window.__og.puts.length = 0; true`);
            check(`${theme}: auto-wake on assign shows on when the grant does not say`, await ev(`${q('input[name=og_auto_wake_on_assign]')}.checked`));
            await ev(`${q('input[name=og_auto_wake_on_assign]')}.click(); true`); await settle(100);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const wakePuts = await ev(`window.__og.puts`);
            check(`${theme}: turning auto-wake on assign off saves auto_wake_on_assign: false`, wakePuts.length === 1 && wakePuts[0].auto_wake_on_assign === false && wakePuts[0].enabled === true, JSON.stringify(wakePuts));

            // stop toggle: on (needs main switch), saves stop_enabled: true
            await ev(`window.__og.puts.length = 0; true`);
            await ev(`${q('input[name=og_stop_enabled]')}.click(); true`); await settle(100);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const stopPuts = await ev(`window.__og.puts`);
            check(`${theme}: toggling stop on saves stop_enabled: true`, stopPuts.length === 1 && stopPuts[0].stop_enabled === true && stopPuts[0].enabled === true, JSON.stringify(stopPuts));

            // new teams (#27311): off until turned on, its number is disabled until then, and Save sends both
            check(`${theme}: Start new teams is off and its number is disabled until it is on`, (await ev(`${q('input[name=og_teams_enabled]')}.checked`)) === false && (await ev(`${q('input[name=og_max_teams]')}.disabled`)) === true);
            await ev(`window.__og.puts.length = 0; ${q('input[name=og_teams_enabled]')}.click(); true`); await settle(100);
            await setNum('og_max_teams', 3);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const teamPuts = await ev(`window.__og.puts`);
            check(`${theme}: turning on Start new teams saves teams_enabled: true and the number`, teamPuts.length === 1 && teamPuts[0].teams_enabled === true && teamPuts[0].max_teams === 3, JSON.stringify(teamPuts));

            // automations toggle (#27679): on (needs the main switch), saves automations_enabled: true
            await ev(`window.__og.puts.length = 0; true`);
            await ev(`${q('input[name=og_automations_enabled]')}.click(); true`); await settle(100);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const autoPuts = await ev(`window.__og.puts`);
            check(`${theme}: toggling automations on saves automations_enabled: true`, autoPuts.length === 1 && autoPuts[0].automations_enabled === true && autoPuts[0].enabled === true, JSON.stringify(autoPuts));

            // resources toggle (task #27682): on by default for a grant that does not say, off saves resources_enabled: false
            await ev(`window.__og.puts.length = 0; true`);
            check(`${theme}: the resources setting shows on when the grant does not say`, await ev(`${q('input[name=og_resources_enabled]')}.checked`));
            await ev(`${q('input[name=og_resources_enabled]')}.click(); true`); await settle(100);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`window.__og.puts.length >= 1`, 'the PUT');
            await settle(150);
            const resPuts = await ev(`window.__og.puts`);
            check(`${theme}: turning resources off saves resources_enabled: false`, resPuts.length === 1 && resPuts[0].resources_enabled === false && resPuts[0].enabled === true, JSON.stringify(resPuts));

            // the server's refusal is said, the page stays dirty
            await ev(`window.__og.putAnswer = { status: 400, body: { error: 'seat_session must be a live agent seated on this board' } }; true`);
            await setNum('og_idle_minutes', 9);
            await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`); await got(`/seated on this board/.test(document.querySelector('#team-settings-workspace').textContent)`, 'the refusal');
            check(`${theme}: a refusal is said in the server's words`, /seated on this board/.test(await ev(`document.querySelector('#team-settings-workspace').textContent`)));

            // a refused read (through the Hub, not the owner): no group
            await ev(`window.__og.putAnswer = null; window.__og.grant = { status: 403, body: { error: 'owner_only', code: 'owner_only' } }; true`);
            await open();
            await got(`!document.querySelector('#team-settings-workspace .settings-tab[data-section=orchestrator]')`, 'the group to be removed');
            check(`${theme}: when the grant cannot be read the group is not drawn`, !(await tab()));
            await ev(`document.getElementById('qa-ts-host')?.remove(); true`);
        }
        const failed = results.filter(r => !r).length;
        console.log(`${results.length - failed}/${results.length} checks passed`);
        if (failed) process.exitCode = 1;
    } finally { await removeBoards(ev, [TEAM]); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
