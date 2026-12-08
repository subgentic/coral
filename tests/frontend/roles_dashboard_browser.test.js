// Roles slice 6 (task #25150, design #25133 section 6): the dashboard carries a team's roles and what each may use.
// 1. The team page's Workers: a role's capabilities fill the worker dialog's Tool permissions, a save sends them, and the row says what a role that is not on the defaults may use.
//    A role on the defaults is saved with none, as before, so it launches as a role always did.
// 2. Team settings: roles_only (the Orchestrator starts only the team's workers) is a switch in Workflow; Save writes the board setting, a reopened page shows it.
// The isolated dev server and a real board. The workers' routes are a thin layer over fetch (as in team_workers_browser: the Go tests hold the server side); the settings save is the real route.
// Shots go to CORAL_SCREENSHOT_DIR when it is set.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, settle: settleOn } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const TEAM = 'roles-' + Date.now().toString(36);
    const shots = process.env.CORAL_SCREENSHOT_DIR || '';
    const shoot = async name => { if (!shots) return; fs.mkdirSync(shots, { recursive: true }); const { data } = await Page.captureScreenshot({ format: 'png' }); fs.writeFileSync(path.join(shots, name), Buffer.from(data, 'base64')); };
    const settle = (ms, quietMs = 120) => settleOn(ev, ms, quietMs);
    const problems = [], check = (ok, what) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${what}`); if (!ok) problems.push(what); };
    const api = (method, p, body) => ev(`fetch('/api/board/${TEAM}${p}', { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const layer = () => ev(`(() => { if (!window.__realFetch) window.__realFetch = window.fetch; const R = window.__realFetch;
        window.__wk = { workers: [], calls: [] };
        const json = (b, s) => Promise.resolve(new Response(JSON.stringify(b), { status: s || 200, headers: { 'content-type': 'application/json' } }));
        window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin); const m = (o.method || 'GET').toUpperCase();
            const mm = url.pathname.match(/^\\/api\\/board\\/${TEAM}\\/workers(?:\\/([^\\/]+))?$/);
            if (!mm) return R(u, o);
            const name = mm[1] ? decodeURIComponent(mm[1]) : '', body = o.body ? JSON.parse(o.body) : null;
            window.__wk.calls.push({ m, name, body });
            if (m === 'GET' && !name) return json({ workers: window.__wk.workers.map(w => ({ ...w, runs_as: 'Claude' })), launched: {}, brief: '', max: 12 });
            if (m === 'PUT') { const i = window.__wk.workers.findIndex(w => w.name === name); window.__wk.workers[i] = body; return json(body); }
            return json({ error: 'no' }, 404); }; return true; })()`);
    const openAgents = async () => {
        await ev(`document.getElementById('wk-host')?.remove(); (async () => { const a = await import(${S} + 'team_agents_page.js'); const host = document.createElement('main'); host.id = 'wk-host'; host.style.cssText = 'position:fixed;inset:0;z-index:1000;background:var(--bg-primary);overflow:auto'; document.body.append(host); a.showAgents(host, ${JSON.stringify(TEAM)}, {}); })(); true`);
        await waitFor(`document.querySelectorAll('#wk-host .workers-card tbody tr').length === 2`, 'the two workers', 15000);
        await settle(250);
    };
    const subs = () => ev(`Object.fromEntries(Array.from(document.querySelectorAll('#wk-host .workers-card tbody tr')).map(tr => [tr.querySelector('.workers-name')?.textContent, tr.querySelector('.dt-subtitle')?.textContent]))`);
    const edit = async name => {
        await ev(`document.querySelector('#wk-host .workers-card tbody tr[data-key="${name}"] .workers-more-toggle').click(); true`);
        await waitFor(`!!document.querySelector('.workers-menu:not([hidden]) [role=menuitem]')`, 'the row menu', 5000);
        await ev(`Array.from(document.querySelectorAll('.workers-menu:not([hidden]) [role=menuitem]'))[0].click(); true`);
        await waitFor(`/Edit worker/.test(document.getElementById('launch-agent-title-text')?.textContent || '') && document.getElementById('launch-agent-name-input')?.value === ${JSON.stringify(name)}`, `Edit worker ${name}`, 15000);
        await settle(300);
    };
    const chips = () => ev(`(() => { const uid = document.getElementById('launch-agent-acf').dataset.acfUid, on = t => Array.from(document.querySelectorAll('#' + CSS.escape(uid + '-perms-' + t) + ' .perm-chip[aria-pressed="true"]')).map(c => c.dataset.cap); return { allow: on('allow'), deny: on('deny') }; })()`);
    const row = `#team-settings-workspace .sv-row[data-key="roles_only"]`;
    const openSettings = async () => {
        await ev(`import(${S} + 'team_working_mode.js').then(m => { document.getElementById('qa-ts-host')?.remove(); return m.showTeamWorkingMode(${JSON.stringify(TEAM)}, { page: document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;z-index:1000;background:var(--bg-primary);overflow:auto' })) }); }).then(() => true)`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'the team settings', 15000);
        await settle(250);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: require('./helpers/row_preference').COMPACT }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.ok((await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-session' })).status < 300);

        console.log('1. Workers: what a role may use');
        await layer();
        await ev(`window.__wk.workers.push(${JSON.stringify({ name: 'Reviewer', role: 'QA Engineer', purpose: 'reviews', agent_type: 'claude', capabilities: { allow: ['file_read'], deny: ['shell'] } })}, ${JSON.stringify({ name: 'Developer', role: 'Lead Developer', purpose: 'code tasks', agent_type: 'claude' })}); true`);
        await openAgents();
        let s = await subs();
        check(s.Reviewer === 'QA Engineer · reviews · Can use Read Files; never Shell', `a narrowed role says what it may use: ${JSON.stringify(s)}`);
        check(s.Developer === 'Lead Developer · code tasks', `a role on the defaults says nothing more: ${JSON.stringify(s)}`);
        await shoot('workers-1280.png');

        await edit('Reviewer');
        const c = await chips();
        check(JSON.stringify(c) === JSON.stringify({ allow: ['file_read'], deny: ['shell'] }), `Edit fills Tool permissions with the role's capabilities: ${JSON.stringify(c)}`);
        await ev(`document.querySelector('#launch-agent-acf .acf-tools-details')?.setAttribute('open', ''); true`);
        await ev(`import(${S} + 'launch_core.js').then(m => { m.setLaunchStage('agent'); Array.from(document.querySelectorAll('#launch-step-agent [role=tab]')).find(t => t.dataset.section === 'permissions')?.click(); document.getElementById('wk-host').style.visibility = 'hidden'; return true; })`); await settle(200); await shoot('worker-edit-1280.png'); await ev(`document.getElementById('wk-host').style.visibility = ''; true`); // the dialog, not the page the test drew over it
        await ev(`(() => { const uid = document.getElementById('launch-agent-acf').dataset.acfUid; document.querySelector('#' + CSS.escape(uid + '-perms-allow') + ' .perm-chip[data-cap="web_access"]').click(); document.getElementById('launch-agent-go').click(); return true; })()`);
        await waitFor(`window.__wk.calls.some(c => c.m === 'PUT' && c.name === 'Reviewer')`, 'the Reviewer save', 15000);
        const put1 = await ev(`window.__wk.calls.filter(c => c.m === 'PUT' && c.name === 'Reviewer').pop().body`);
        check(JSON.stringify(put1.capabilities) === JSON.stringify({ allow: ['file_read', 'web_access'], deny: ['shell'] }), `Save worker sends the changed capabilities: ${JSON.stringify(put1.capabilities)}`);
        check(put1.role === 'QA Engineer', `an edit keeps the worker's role: ${JSON.stringify(put1.role)}`);
        await waitFor(`/Can use Read Files, Web Access; never Shell/.test(document.querySelector('#wk-host .workers-card tbody tr[data-key="Reviewer"] .dt-subtitle')?.textContent || '')`, 'the row follows the save', 15000);

        await edit('Developer');
        await ev(`document.getElementById('launch-agent-go').click(); true`);
        await waitFor(`window.__wk.calls.some(c => c.m === 'PUT' && c.name === 'Developer')`, 'the Developer save', 15000);
        const put2 = await ev(`window.__wk.calls.filter(c => c.m === 'PUT' && c.name === 'Developer').pop().body`);
        check(put2.role === 'Lead Developer', `an edit keeps the worker's role: ${JSON.stringify(put2.role)}`);
        check(!('capabilities' in put2), `a role left on the defaults is saved with none, as before: ${JSON.stringify(put2)}`);

        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await openAgents();
        const phone = await ev(`(() => { const p = document.querySelector('#wk-host .workers-card'); return { fits: p.getBoundingClientRect().right <= innerWidth + 1, text: p.textContent }; })()`);
        check(phone.fits && /Can use Read Files, Web Access; never Shell/.test(phone.text), `a phone shows what a role may use and fits: ${JSON.stringify({ fits: phone.fits })}`);
        await shoot('workers-390.png');
        await ev(`document.getElementById('wk-host')?.remove(); window.fetch = window.__realFetch; true`);

        console.log('2. Team settings: roles_only');
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await openSettings();
        const first = await ev(`(() => { const r = document.querySelector(${JSON.stringify(row)}); const i = r && r.querySelector('input[type=checkbox]'); return r ? { label: r.querySelector('.sv-label').textContent, help: r.querySelector('.sv-help-text')?.textContent || '', on: i.checked, workflow: !!r.closest('[data-group="workflow"], #team-settings-workspace') } : null; })()`);
        check(!!first && first.label === 'The Orchestrator starts only this team\'s workers' && /coral-board worker launch/.test(first.help) && first.on === false, `a switch, off for a team that never set it: ${JSON.stringify(first)}`);
        await ev(`document.querySelector(${JSON.stringify(row)})?.scrollIntoView({ block: 'center' }); true`);
        await shoot('settings-roles-only-1280.png');
        await ev(`(() => { const i = document.querySelector(${JSON.stringify(row + ' input')}); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('#team-settings-workspace .sv-save').click(); return true; })()`);
        await waitFor(`/^Saved/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'the save', 10000);
        check((await api('GET', '/settings')).body?.roles_only === true, 'Save writes roles_only to the board');
        await openSettings();
        check(await ev(`document.querySelector(${JSON.stringify(row + ' input')}).checked`), 'a reopened page shows it on');
        await ev(`(() => { const i = document.querySelector(${JSON.stringify(row + ' input')}); i.checked = false; i.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('#team-settings-workspace .sv-save').click(); return true; })()`);
        await waitFor(`/^Saved/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'the save', 10000);
        check((await api('GET', '/settings')).body?.roles_only === false, 'off again writes it off');
        await ev(`document.getElementById('qa-ts-host')?.remove(); true`);

        assert.deepEqual(problems, [], 'roles dashboard problems:\n' + problems.join('\n'));
        console.log('PASS roles dashboard: Workers carry their capabilities, Team settings carries roles_only');
    } finally { await removeBoards(ev, [TEAM]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
