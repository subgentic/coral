// The sidebar agent row's quiet meta line (task #28605, the Operator-approved Option A of task #28592, goal #379):
//  - line 1 is the name and the time only: no outlined AUTO box takes room from a long name;
//  - under the task line, one plain text line says "Needs you" (amber) and "auto" or "auto 45m" (muted), joined by a dot, and only when there is something to say;
//  - a row with neither has no such line (rows stay compact);
//  - the same at the sidebar's width and at a phone's 390 px, in both themes: nothing overflows sideways and the text has contrast.
'use strict';

const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { setTheme, auditRegion } = require('./helpers/contrast');

const results = [];
const check = (label, ok, detail) => { results.push(!!ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };

(async () => {
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
        return r.result.value;
    };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const until = (expr, what, ms = 10000) => waitFor(expr, what, { timeout: ms, soft: true });
    const MOD = `(window.__coralStatic||'/static/')`;
    try {
        await Page.enable();
        await Emulation.setFocusEmulationEnabled({ enabled: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/team_grouping').SOURCE });
        await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', 'true'); localStorage.setItem('coral-show-task', 'true'); localStorage.setItem('coral-group-team', 'true'); localStorage.setItem('coral-group-task', 'false'); } catch (e) {}` }); // the rows as a person who shows the model and the task, grouped by team, sees them
        await Emulation.setDeviceMetricsOverride({ width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
        const loaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/' });
        await loaded;
        await coralReady();

        // Five agents: a long name with a task and auto on 45 minutes, a long name with a task and neither, an agent that needs you, one that needs you with auto (no limit), and a plain one.
        await ev(`(async () => {
            const { state } = await import(${MOD}+'state.js');
            const render = await import(${MOD}+'render.js');
            await (await import(${MOD}+'import_once.js')).importOnce('./status_groups.js');
            const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Wire the agent Go Live button', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, working_directory: '/tmp/a', board_project: 'team-x', auto_accept: false, auto_accept_supported: true }, o);
            state.liveSessions = [
                base({ session_id: 'm-auto', name: 'm-auto', display_name: 'Live UI Engineer', working: true, board_task: { id: 28586, title: 'Wire the agent Go Live button', status: 'in_progress' }, auto_accept: true, auto_accept_until: Math.floor(Date.now() / 1000) + 44 * 60 + 30 }),
                base({ session_id: 'm-none', name: 'm-none', display_name: 'Backend Dev', working: true }),
                base({ session_id: 'm-need', name: 'm-need', display_name: 'QA Reviewer', not_started: true }),
                base({ session_id: 'm-both', name: 'm-both', display_name: 'Orchestrator', not_started: true, auto_accept: true }),
                base({ session_id: 'm-ask', name: 'm-ask', display_name: 'Asker', waiting_for_input: true, waiting_kind: 'permission' }),
                base({ session_id: 'm-askauto', name: 'm-askauto', display_name: 'Asker Two', waiting_for_input: true, waiting_kind: 'question', auto_accept: true }),
                base({ session_id: 'm-plain', name: 'm-plain', display_name: 'Docs', summary: '' }),
            ];
            window.__render = render; render.renderLiveSessions(state.liveSessions);
            return true;
        })()`);
        const row = id => `document.querySelector('.session-group-item[data-session-id="${id}"]')`;
        const text = (id, sel) => ev(`(${row(id)}.querySelector(${JSON.stringify(sel)}) || {}).textContent || null`);
        const meta = id => text(id, '.session-meta-line');
        for (const [name, w, mobile] of [['sidebar', 1400, false], ['phone', 390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await ev(`import(${MOD}+'state.js').then(m => window.__render.renderLiveSessions(m.state.liveSessions)).then(() => true)`);
            await require('./helpers/desktop_teams_fixture').openDesktopTeams(ev); await require('./helpers/phone_teams_fixture').openPhoneTeams(ev);
            await until(`!!${row('m-auto')}`, `${name}: rows drawn`);
            { const ids = await ev(`[...document.querySelectorAll('.session-group-item')].map(e => e.dataset.sessionId)`); const want = ['m-auto', 'm-none', 'm-need', 'm-both', 'm-ask', 'm-askauto', 'm-plain']; const miss = want.filter(w => !ids.includes(w)); if (miss.length) console.log('DIAG missing', name, JSON.stringify(miss), JSON.stringify(ids)); }
            check(`${name}: line 1 has no AUTO box`, await ev(`!${row('m-auto')}.querySelector('.auto-accept-chip') && !/AUTO/.test(${row('m-auto')}.querySelector('.session-name-row').textContent)`));
            check(`${name}: auto on a 45 minute limit reads "auto 45m"`, (await meta('m-auto')) === 'auto 45m', JSON.stringify(await meta('m-auto')));
            check(`${name}: a row that needs you says "Needs you"`, (await meta('m-need')) === 'Needs you', JSON.stringify(await meta('m-need')));
            check(`${name}: a row already saying Needs input does not say Needs you twice`, (await text('m-ask', '.session-status-line')) === 'Needs input · Permission' && (await meta('m-ask')) === null, JSON.stringify([await text('m-ask', '.session-status-line'), await meta('m-ask')]));
            check(`${name}: a Needs input row with auto keeps only "auto"`, (await meta('m-askauto')) === 'auto', JSON.stringify(await meta('m-askauto')));
            check(`${name}: both, joined by a dot`, /^Needs you\s*·\s*auto$/.test(await meta('m-both') || ''), JSON.stringify(await meta('m-both')));
            check(`${name}: a row with neither has no meta line`, await ev(`!${row('m-none')}.querySelector('.session-meta-line') && !${row('m-plain')}.querySelector('.session-meta-line')`));
            check(`${name}: Needs you is amber, auto is muted, the size of the lines above`, await ev(`(() => { const n = ${row('m-need')}.querySelector('.session-meta-need'), a = ${row('m-auto')}.querySelector('.session-meta-auto'), l = ${row('m-auto')}.querySelector('.session-meta-line');
                return getComputedStyle(n).color !== getComputedStyle(a).color && getComputedStyle(l).fontSize === getComputedStyle(l.closest('.session-info').querySelector('.session-model') || l).fontSize && getComputedStyle(l).whiteSpace === 'nowrap'; })()`));
            check(`${name}: the meta line is the last line, after the task line`, await ev(`(() => { const r = ${row('m-auto')}, t = r.querySelector('.session-task-line'), m = r.querySelector('.session-meta-line'); return !!t && !!(t.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) && r.querySelector('.session-info').lastElementChild === m; })()`));
            check(`${name}: the long name keeps its room (not cut by a box)`, await ev(`(() => { const n = ${row('m-auto')}.querySelector('.session-label-name'); return n.scrollWidth <= n.clientWidth + 1; })()`));
            check(`${name}: nothing overflows sideways`, await ev(`(() => { const r = ${row('m-both')}, l = r.querySelector('.session-meta-line'); return l.scrollWidth <= l.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`));
            for (const theme of ['dark', 'light']) {
                await setTheme(ev, theme);
                const r = await auditRegion(ev, ['.session-group-item[data-session-id="m-both"] .session-meta-line', '.session-group-item[data-session-id="m-auto"] .session-meta-line'], {});
                check(`${name}, ${theme}: the meta text has contrast`, r.fails.length === 0 && r.checked >= 2, JSON.stringify(r.fails).slice(0, 300));
                if (process.env.AUTOMETA_SHOTS) { // review evidence only (not a check): the five rows clipped, written to AUTOMETA_SHOTS/<width>-<theme>.png
                    const c = await ev(`(() => { const l = document.querySelector('.session-group-item[data-session-id="m-auto"]').closest('ul, #mobile-session-list, #session-list') || document.body; const b = l.getBoundingClientRect(); return { x: Math.max(0, b.x), y: Math.max(0, b.y), width: Math.min(b.width, innerWidth), height: Math.min(b.height, 700) }; })()`);
                    const d = await Page.captureScreenshot({ format: 'png', clip: { ...c, scale: 1 }, captureBeyondViewport: true });
                    require('node:fs').writeFileSync(`${process.env.AUTOMETA_SHOTS}/${name}-${theme}.png`, Buffer.from(d.data, 'base64'));
                }
            }
            await setTheme(ev, 'dark');
        }
        if (process.env.AUTOMETA_SHOTS && process.env.AUTOMETA_MOCK_B64) { // review evidence only: Option A's column of the approved mock, clipped at the sidebar's and the phone's width, both themes, to AUTOMETA_SHOTS/mock-<width>-<theme>.png
            await Emulation.setDeviceMetricsOverride({ width: 700, height: 900, deviceScaleFactor: 1, mobile: false });
            const mockLoaded = Page.loadEventFired();
            await Page.navigate({ url: 'data:text/html;base64,' + require('node:zlib').gunzipSync(Buffer.from(process.env.AUTOMETA_MOCK_B64, 'base64')).toString('base64') });
            await mockLoaded;
            for (const theme of ['dark', 'light']) {
                await ev(`(() => { document.querySelector('[name=th][value=${theme}]').click(); document.querySelector('.ctl').style.position = 'static'; return true; })()`);
                for (const [id, name] of [['g280', 'sidebar'], ['g390', 'phone']]) {
                    const c = await ev(`(() => { const col = document.querySelector('#${id} > div:nth-child(2)'); const b = col.getBoundingClientRect(); return { x: b.x, y: b.y + scrollY, width: b.width, height: b.height }; })()`);
                    const d = await Page.captureScreenshot({ format: 'png', clip: { ...c, scale: 1 }, captureBeyondViewport: true });
                    require('node:fs').writeFileSync(`${process.env.AUTOMETA_SHOTS}/mock-${name}-${theme}.png`, Buffer.from(d.data, 'base64'));
                }
            }
        }
    } catch (e) {
        check('the suite ran to its end', false, e && e.stack || String(e));
    } finally {
        try { await client.close(); } catch { /* closed */ }
    }
    const ok = results.length > 0 && results.every(Boolean);
    console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
    process.exit(ok ? 0 : 1);
})();
