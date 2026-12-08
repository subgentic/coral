// New team > Launch options > Workers (task #25214, mock v2 the Operator approved: "yes, for now empty and off by default"; design #25133 slice 6).
// 1. The tab is under Advanced, after Skills: empty, its help line, Add a worker, and "The Orchestrator starts only these workers" off.
// 2. Add a worker opens the worker dialog (Worker name, What it is for, persona, Tool permissions) as this dialog's agent step; Save worker comes back to the tab with the row; Edit fills the dialog and saves
//    the change; a name used twice is refused in the dialog; Remove takes a row away. The footer line counts the workers, the tab says how many.
// 3. Launch team sends workers (with the team's folder and what each may use) and roles_only only when the switch is on; a reopened dialog is empty and off again.
// 4. 390 px: the tab is in the section picker, rows have one ⋯ menu, nothing spills out. /api/sessions/launch-team is stubbed in the page (the Go tests hold the server side). Shots to CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const problems = [], check = (ok, what) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${what}`); if (!ok) problems.push(what); };
    const WK = /^(Add a worker|Edit worker)$/;
    const tab = async n => { await ev(`(() => { const d = window.__nt.dlg(${N.team}); const x = [...d.querySelectorAll('[role=tab]')].filter(window.__na.vis).find(e => window.__na.name(e).replace(/\\s+\\(?\\d+\\)?$/, '') === ${JSON.stringify(n)}); if (x) { x.click(); return true; } const s = window.__nt.find(d, 'select', ${N.section}); const o = [...s.options].find(o => o.textContent.trim().replace(/\\s+\\(?\\d+\\)?$/, '') === ${JSON.stringify(n)}); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(250); };
    const pane = () => ev(`(() => { const p = document.querySelector('#team-start-host [data-section="workers"].settings-pane, #team-start-host .sv-group[data-section="workers"], #team-start-host [data-section="workers"]:not(.settings-tab)'); const slot = document.querySelector('#team-start-host .tlw-slot'); const sw = document.querySelector('#team-start-host .sv-row[data-key="roles_only"]');
        return { rows: [...(slot?.querySelectorAll('.tlw-row') || [])].map(r => ({ name: r.querySelector('.tlw-name').textContent, sub: r.querySelector('.tlw-sub').textContent, meta: r.querySelector('.tlw-meta').textContent })), add: !!slot?.querySelector('.tlw-add'),
            help: document.querySelector('#team-start-host .sv-row[data-key="workers"] .sv-help-text, #team-start-host .sv-row[data-key="workers"] .sv-help')?.textContent || '', sw: sw ? { label: sw.querySelector('.sv-label')?.textContent, on: sw.querySelector('input').checked } : null,
            recap: document.getElementById('team-recap')?.textContent || '', badge: (document.querySelector('#team-start-host .settings-tab[data-section="workers"] .tlw-count')?.textContent || '').trim(), tab: (() => { const x = document.querySelector('#team-start-host .settings-tab[data-section="workers"]'); return x ? window.__na.name(x) : ''; })() }; })()`);
    const inDialog = (js, what) => ev(`(() => { const d = window.__nt.dlg(${WK}); if (!d) return ${JSON.stringify('no worker dialog: ' + what)}; ${js} })()`);
    const typeIn = (id, v) => ev(`(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return false; e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const toSettings = async () => { await ev(`(() => { const d = window.__nt.dlg(${WK}); const n = window.__nt.find(d, 'button', /^Next$/); if (n) n.click(); return true; })()`); await waitFor(`!!window.__nt.find(window.__nt.dlg(${WK}), 'button', /^Save worker$/)`, 'the worker settings page (Save worker)', 6000); };
    const saveWorker = async () => { await ev(`window.__nt.find(window.__nt.dlg(${WK}), 'button', /^Save worker$/).click(); true`); };
    const addWorker = async ({ name, persona, purpose, caps }) => {
        await ev(`document.querySelector('#team-start-host .tlw-add').click(); true`);
        await waitFor(`!!window.__nt.dlg(/^Add a worker$/) && !!window.__nt.find(window.__nt.dlg(/^Add a worker$/), 'input', /^Worker name/)`, 'the Add a worker dialog with its Worker name', 8000);
        await waitFor(`!!document.getElementById('launch-worker-purpose')`, 'the What it is for line', 6000);
        await typeIn('launch-agent-name-input', name); if (purpose) await typeIn('launch-worker-purpose', purpose);
        if (persona) await ev(`(() => { const s = document.getElementById('launch-persona-select'); s.value = ${JSON.stringify(persona)}; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('launch-agent-name-input').value = ${JSON.stringify(name)}; return true; })()`); // a persona fills the name: the worker's own name again
        await toSettings();
        if (caps) await ev(`import((window.__coralStatic || '/static/') + 'agent_config_form.js').then(m => { m.setAgentConfig('launch-agent-acf', { ...m.getAgentConfig('launch-agent-acf'), capabilities: ${JSON.stringify(caps)} }); return true; })`);
        await saveWorker();
        await waitFor(`!window.__nt.dlg(${WK}) && !!window.__nt.dlg(${N.team}) && [...document.querySelectorAll('#team-start-host .tlw-name')].some(e => e.textContent === ${JSON.stringify(name)})`, `Save worker returns to the tab with ${name}`, 8000);
        await settle(200);
    };
    const stub = () => ev(`(() => { const R = window.__qaRealFetch || (window.__qaRealFetch = window.fetch); window.__qa = { launch: [] };
        window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin); const m = (o.method || 'GET').toUpperCase();
            if (url.pathname === '/api/sessions/launch-team' && m === 'POST') { window.__qa.launch.push(JSON.parse(o.body)); const agents = (JSON.parse(o.body).agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name })); return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: 'qa-board-9', agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } })); }
            if (/^\\/api\\/board\\/qa-board-9\\//.test(url.pathname)) return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
            return R(u, o); }; return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
        await stub();
        await openNewTeam(ev, waitFor); await t.to(3);

        console.log('1. the tab: empty and off');
        const names = await ev(`[...document.querySelectorAll('#team-start-host .settings-tab')].map(x => window.__na.name(x))`);
        check(names[names.length - 1] === 'Workers' && names.indexOf('Workers') === names.indexOf('Reusable instructions') + 1, `Workers is the last tab, after Reusable instructions: ${JSON.stringify(names)}`);
        await tab('Workers');
        await waitFor(`!!document.querySelector('#team-start-host .tlw-add')`, 'the Workers tab drawn', 8000);
        let p = await pane();
        check(p.rows.length === 0 && p.add, `empty, with Add a worker: ${JSON.stringify(p.rows)}`);
        check(/Agents the Orchestrator can start when a task needs one\. Nothing starts at launch\./.test(p.help), `its help line: ${JSON.stringify(p.help)}`);
        check(!!p.sw && p.sw.label === 'The Orchestrator starts only these workers' && p.sw.on === false, `the switch, off: ${JSON.stringify(p.sw)}`);
        check(!/worker/.test(p.recap) && p.tab === 'Workers', `no workers in the footer line or on the tab: ${JSON.stringify([p.recap, p.tab])}`);
        await shot('new-team-workers-empty-1280');

        console.log('2. add, edit, refuse a second name, remove');
        await addWorker({ name: 'Developer', persona: 'Lead Developer', purpose: 'code tasks' });
        await addWorker({ name: 'Docs reviewer', purpose: 'reviews', caps: { allow: ['file_read'], deny: ['shell'] } });
        p = await pane();
        check(JSON.stringify(p.rows.map(r => r.name)) === '["Developer","Docs reviewer"]', `two rows: ${JSON.stringify(p.rows)}`);
        check(p.rows[0].sub === 'Lead Developer · code tasks' && /^Claude · /.test(p.rows[0].meta), `a row says its role, purpose and what it runs as: ${JSON.stringify(p.rows[0])}`);
        check(p.rows[1].sub === 'No persona · reviews · Can use Read Files; never Shell', `a narrowed worker says what it may use: ${JSON.stringify(p.rows[1])}`);
        check(/: \d+ members, 2 workers, \/work\/payments-app/.test(p.recap) && p.badge === '2', `the footer line and the tab count them: ${JSON.stringify([p.recap, p.badge])}`);
        await shot('new-team-workers-1280');

        await ev(`document.querySelector('#team-start-host .tlw-row[data-name="Developer"] .tlw-edit').click(); true`);
        await waitFor(`!!window.__nt.dlg(/^Edit worker$/)`, 'the Edit worker dialog', 8000);
        await waitFor(`document.getElementById('launch-worker-purpose')?.value === 'code tasks'`, 'the purpose filled in', 6000);
        const filled = await ev(`({ name: document.getElementById('launch-agent-name-input').value, persona: document.getElementById('launch-persona-select').value, save: !!window.__nt.find(window.__nt.dlg(/^Edit worker$/), 'button', /^Save worker$/) })`);
        check(filled.name === 'Developer' && filled.persona === 'Lead Developer' && filled.save, `Edit opens on the worker's settings with its name and persona: ${JSON.stringify(filled)}`);
        await ev(`(() => { const d = window.__nt.dlg(/^Edit worker$/); const b = window.__nt.find(d, 'button', /^Back$/); if (b) b.click(); return true; })()`); await settle(250);
        await typeIn('launch-worker-purpose', 'code and small fixes');
        await toSettings(); await saveWorker();
        await waitFor(`!window.__nt.dlg(${WK}) && /code and small fixes/.test(document.querySelector('#team-start-host .tlw-row[data-name="Developer"] .tlw-sub')?.textContent || '')`, 'the edit saved into the row', 8000);
        check(await ev(`document.activeElement?.closest('.tlw-row')?.dataset.name === 'Developer'`), 'focus comes back to the edited row');

        await ev(`document.querySelector('#team-start-host .tlw-add').click(); true`);
        await waitFor(`!!window.__nt.dlg(/^Add a worker$/)`, 'the Add a worker dialog', 8000);
        await typeIn('launch-agent-name-input', 'developer'); await toSettings(); await saveWorker(); await settle(500);
        check(await ev(`!!window.__nt.dlg(/^Add a worker$/)`), 'a name used twice is refused: the dialog stays open');
        await ev(`window.__nt.find(window.__nt.dlg(/^Add a worker$/), 'button', /^Cancel$/).click(); true`);
        await waitFor(`!window.__nt.dlg(${WK}) && !!window.__nt.dlg(${N.team})`, 'Cancel returns to New team', 6000);
        check((await pane()).rows.length === 2, 'Cancel adds nothing');
        const dialogWords = await ev(`({ save: document.getElementById('launch-agent-save')?.textContent, purpose: !!document.getElementById('launch-worker-purpose'), worker: document.getElementById('launch-modal')?.hasAttribute('data-worker') })`);
        check(dialogWords.save === 'Save member' && !dialogWords.purpose && !dialogWords.worker, `leaving gives the member dialog back its own words: ${JSON.stringify(dialogWords)}`);

        await addWorker({ name: 'Temp' });
        await ev(`document.querySelector('#team-start-host .tlw-row[data-name="Temp"] .tlw-remove').click(); true`); await settle(250);
        check(JSON.stringify((await pane()).rows.map(r => r.name)) === '["Developer","Docs reviewer"]', 'Remove takes the row away');

        console.log('3. Launch team sends them');
        await ev(`(() => { const i = document.querySelector('#team-start-host .sv-row[data-key="roles_only"] input'); i.click(); return i.checked; })()`);
        await t.click('button', N.launch);
        await waitFor(`window.__qa.launch.length === 1`, 'the launch request', 8000);
        const q = (await ev(`window.__qa`)).launch[0];
        check(Array.isArray(q.workers) && q.workers.length === 2 && q.workers.every(w => w.working_dir === '/work/payments-app'), `the workers go with the launch, in the team's folder: ${JSON.stringify(q.workers)}`);
        const dev = (q.workers || []).find(w => w.name === 'Developer') || {}, rev = (q.workers || []).find(w => w.name === 'Docs reviewer') || {};
        check(dev.role === 'Lead Developer' && dev.purpose === 'code and small fixes' && !('capabilities' in dev), `a worker on the defaults is sent with none: ${JSON.stringify(dev)}`);
        check(JSON.stringify(rev.capabilities) === JSON.stringify({ allow: ['file_read'], deny: ['shell'] }) && rev.role === '', `a narrowed one with what it may use: ${JSON.stringify(rev)}`);
        check(q.roles_only === true, 'the switch on sends roles_only');

        await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`); await settle(300);
        await openNewTeam(ev, waitFor); await t.to(3); await tab('Workers');
        await waitFor(`!!document.querySelector('#team-start-host .tlw-add')`, 'the Workers tab drawn again', 8000);
        p = await pane();
        check(p.rows.length === 0 && p.sw && p.sw.on === false, `a new team starts empty and off again: ${JSON.stringify(p)}`);
        await addWorker({ name: 'Solo' });
        await ev(`window.__qa.launch = []; true`); await t.click('button', N.launch);
        await waitFor(`window.__qa.launch.length === 1`, 'the second launch request', 8000);
        const q2 = (await ev(`window.__qa`)).launch[0];
        check(q2.workers?.length === 1 && !('roles_only' in q2), `the switch left off sends no roles_only: ${JSON.stringify(Object.keys(q2))}`);
        await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`); await settle(300);

        console.log('4. 390 px');
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev); await stub();
        await openNewTeam(ev, waitFor); await t.to(3); await tab('Workers');
        await waitFor(`!!document.querySelector('#team-start-host .tlw-add')`, 'the Workers section at 390', 8000);
        await addWorker({ name: 'Developer', persona: 'Lead Developer', purpose: 'code tasks' });
        await addWorker({ name: 'Docs reviewer', purpose: 'reviews', caps: { allow: ['file_read'], deny: ['shell'] } });
        await tab('Workers');
        const phone = await ev(`(() => { const slot = document.querySelector('#team-start-host .tlw-slot'); const vis = e => !!e && e.getClientRects().length > 0; const rows = [...slot.querySelectorAll('.tlw-row')];
            return { rows: rows.length, more: rows.every(r => vis(r.querySelector('.tlw-more')) && !vis(r.querySelector('.tlw-edit')) && !vis(r.querySelector('.tlw-remove'))), fits: [...slot.querySelectorAll('*')].every(e => e.getBoundingClientRect().right <= innerWidth + 1), picker0: (window.__nt.find(window.__nt.dlg(${N.team}), 'select', ${N.section})?.selectedOptions[0]?.textContent || '').trim() }; })()`);
        check(phone.picker0 === 'Workers (2)', `the section picker counts them: ${JSON.stringify(phone.picker0)}`);
        check(phone.rows === 2 && phone.more && phone.fits, `rows with one menu each, nothing spills out: ${JSON.stringify(phone)}`);
        await ev(`document.querySelector('#team-start-host .tlw-row[data-name="Docs reviewer"] .tlw-more').click(); true`);
        await waitFor(`!!document.querySelector('.tlw-menu:not([hidden]) [role=menuitem]')`, 'the row menu', 4000);
        const items = await ev(`[...document.querySelectorAll('.tlw-menu:not([hidden]) [role=menuitem]')].map(b => b.textContent)`);
        check(JSON.stringify(items) === '["Edit","Remove"]', `the menu has Edit and Remove: ${JSON.stringify(items)}`);
        await ev(`import((window.__coralStatic || '/static/') + 'menu_button.js').then(m => { m.closeMenus(); return true; })`); await settle(200);
        await shot('new-team-workers-390');
        assert.deepEqual(problems, [], 'every check passed');
        console.log('\nAll New team workers checks passed');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
