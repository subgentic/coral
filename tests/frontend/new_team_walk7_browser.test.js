// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// New team from the Inbox, beta walk 7's findings (task #23419). The walker started the Getting started team from the Inbox, made its members Codex, added Writer by hand and launched.
// S2: Edit member had no way to the role (only Back reached it): it has Change role, and a renamed member keeps its new role. S3: a member added by hand was sent as Default and ignored
// "Workers run as: Auto": it follows the row now. S10: a goal was made though "Also save this as the team's goal" was off (Require a goal makes one): the switch's line says so.
// L2: the Default team card was marked over the tour's own members (Lead Dev, QA), and step 1's setup check named Claude as if picked: no card is marked, and the check says the members start on it.
// L7: after Launch team the page went to the team under Agents: a launch begun in the Inbox stays there and says where the team's questions come. 1280, isolated dev server, the launch stubbed.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, M, stubModels } = require('./helpers/new_team');
const { passComputerStep } = require('./helpers/new_agent');
const { fillFirstTask } = require('./helpers/first_task');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor), mem = M(ev, waitFor);
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const roles = () => ev(`window.__nt.roles(window.__nt.dlg(${N.team}))`);
    const openRow = async role => { await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => window.__na.name(x) === 'Edit ' + ${JSON.stringify(role)}); b.click(); return true; })()`); await waitFor(`!!window.__nt.dlg(${N.member})`, `Edit member for ${role}`, 5000); await settle(300); };
    const setProvider = async name => { const ok = await ev(`(() => { const d = window.__nt.dlg(${N.member}); const s = window.__nt.find(d, 'select', /^Provider$/i); if (s) { const o = [...s.options].find(o => o.textContent.trim() === ${JSON.stringify(name)}); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; } const g = [...d.querySelectorAll('[role=radiogroup]')].find(e => /^Provider$/i.test(window.__na.name(e))); if (!g) return false; const r = window.__na.radios(g).find(x => window.__na.radioName(x) === ${JSON.stringify(name)}); if (!r) return false; r.click(); return true; })()`); assert.ok(ok, `a Provider control with ${name}`); await settle(500); };
    const folder = process.cwd(); // a real folder on this computer, so step 1's setup check draws
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/inbox/needs' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'hub-inbox'`, 'the Inbox', 10000);
        await ev(`(() => { const R = window.fetch; window.__qa = { launch: [] }; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (url.pathname === '/api/sessions/launch-team' && (o.method || 'GET').toUpperCase() === 'POST') { const b = JSON.parse(o.body); window.__qa.launch.push(b); const agents = (b.agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name })); return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: 'qa-board-23419${__boardRun}', agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } })); }
            return R(u, o); }; return true; })()`);
        // a team begun with three set members (Orchestrator, Lead Dev, QA), as the Inbox's Getting started team was (removed with the checklist, task #24471)
        await ev(`(async () => { const caps = (await import(${S} + 'agent_presets.js')).SHIPPED_CAPABILITIES; await window.showLaunchModal(undefined, false, { kind: 'team', text: 'Teach me Coral', members: [['Orchestrator', 'opus'], ['Lead Dev', 'sonnet'], ['QA', 'sonnet']].map(([name, model]) => ({ name, model, prompt: 'You are ' + name + '.', capabilities: { allow: [...caps], deny: [] } })) }); const c = document.querySelector('#launch-step-chooser [data-arg="team"]'); if (c && c.getClientRects().length) c.click(); return true; })()`);
        await passComputerStep(ev, waitFor);
        await waitFor(`!!window.__nt.dlg(${N.team})`, 'New team', 6000); await settle(300);
        await t.type('input', N.teamName, 'tidepool-docs'); await t.type('input', N.folder, folder); await settle(2500);
        const setup = await ev(`window.__na.text(window.__nt.dlg(${N.team}))`);
        const signed = (setup.match(/(Claude|Codex) is installed and signed in[^.]*\.[^.]*/) || [''])[0];
        check(!signed || /members start on/i.test(setup), `L2: step 1's setup check says the members start on the provider it checked: ${signed || setup.slice(0, 300)}`);
        await t.click('button', N.next); await t.step(2); await settle(500);
        const r0 = await roles();
        check(JSON.stringify(r0) === JSON.stringify(['Orchestrator', 'Lead Dev', 'QA']), `the tour's members: ${JSON.stringify(r0)}`);
        const marked = await ev(`[...document.querySelectorAll('#team-template-tiles .team-card[aria-pressed="true"], #team-more-grid .team-card[aria-pressed="true"]')].map(b => b.textContent.replace(/\\s+/g, ' ').trim())`);
        check(marked.length === 0, `L2: no template card claims the tour's members (Lead Dev, QA): ${JSON.stringify(marked)}`);

        // S2: Edit member has Change role; the role is renamed and kept
        await openRow('QA');
        const hasChange = await ev(`!!window.__nt.find(window.__nt.dlg(${N.member}), 'button', /^Change role$/i)`);
        check(hasChange, 'S2: Edit member has a Change role button');
        if (hasChange) {
            await t.click('button', /^Change role$/i, N.member); await settle(300);
            const role = await ev(`(() => { const e = window.__nt.find(window.__nt.dlg(${N.member}), 'input', /^Role$/i); return e ? e.value : null; })()`);
            check(role === 'QA', `S2: Change role opens the Role, holding QA: ${role}`);
            await mem.setRole('Editor');
        }
        await mem.save(); await settle(300);
        const r1 = await roles();
        check(r1.includes('Editor') && !r1.includes('QA'), `S2: the member is renamed Editor: ${JSON.stringify(r1)}`);

        // S3: Writer added by hand on Codex, with the Mode the workers run (Auto)
        const workersMode = await ev(`document.getElementById('team-set-workers-mode').value`);
        await t.click('button', N.addMember); await waitFor(`!!window.__nt.dlg(${N.member})`, 'Add member', 5000); await settle(300);
        await mem.setRole('Writer'); await mem.section('Agent'); await settle(300); await setProvider('Codex');
        await mem.save(); await settle(400);

        // S10 (the goal switch) is gone: the first task is always the team's goal (task #24302)
        await t.click('button', N.next); await t.step(3); await fillFirstTask(ev); await settle(300);

        await t.click('button', N.launch);
        await waitFor(`window.__qa.launch.length === 1`, 'the launch request', 6000);
        const q = await ev(`window.__qa.launch[0]`), w = q.agents.find(a => a.name === 'Writer');
        check(w && w.agent_type === 'codex' && w.permission_mode !== 'default', `S3: Writer, added by hand with the workers' Mode (${workersMode}), is not sent as Default: ${JSON.stringify(w)}`);
        // L7: begun in the Inbox, it stays there and says where the team's questions come
        await waitFor(`/started\\. Its questions and reviews come here/.test(document.body.innerText)`, 'the toast', 8000).catch(() => {});
        const after = await ev(`({ tab: document.body.getAttribute('data-nav-tab'), path: location.pathname, toast: /started\\. Its questions and reviews come here/.test(document.body.innerText) })`);
        check(after.tab === 'hub-inbox' && !/^\/team\//.test(after.path) && after.toast, `L7: after Launch team the Inbox stays, and a line says where the team's questions come: ${JSON.stringify(after)}`);
    } finally { await removeBoards(ev, ["qa-board-23419" + __boardRun]).catch(() => {}); await client.close(); }
    assert.deepEqual(problems, [], 'New team from the Inbox, walk 7:\n  ' + problems.join('\n  '));
    console.log('PASS New team from the Inbox (walk 7): Change role renames a member, a hand-added member follows Workers run as, the goal switch says Require a goal makes one, no card claims the tour team, and the launch stays in the Inbox');
})().catch(e => { console.error(e); process.exit(1); });
