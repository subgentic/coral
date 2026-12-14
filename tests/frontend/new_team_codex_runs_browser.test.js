// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// New team step 2, Run settings for a team of Codex members (task #23401, beta walk 5 SHOULD 7). The walker made Orchestrator, Lead and QA Codex in Edit member, and Run settings still offered Claude's
// run settings: Claude's six modes (Don't ask, which Codex has not) with Claude's words, and no Thinking. Now each row (Orchestrators run as, Workers run as) offers what its members' CLI takes, as New agent
// does for one Codex agent: Codex's modes with Codex's own words, and a Thinking choice with Codex's levels. A level picked on a row and applied (Apply changes, task #23238) reaches its members in the launch request. 1280 and 390, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, M, openNewTeam, stubModels } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor), mem = M(ev, waitFor);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const pick = (id, v) => ev(`(() => { const m = document.getElementById(${JSON.stringify(id)}); if (!m || ![...m.options].some(o => o.value === ${JSON.stringify(v)})) return false; m.value = ${JSON.stringify(v)}; m.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    // Codex's Auto is full access since task #26030 (was its workspace sandbox)
    // what a row's select offers, as a person sees it: its field shown or not, and each option's value, words and tip
    const offer = id => ev(`(() => { const s = document.getElementById(${JSON.stringify(id)}); if (!s) return null; const f = s.closest('.team-ra-field'); return { shown: !!f && !f.hidden && s.getClientRects().length > 0, options: [...s.options].filter(o => !o.hidden && !o.disabled).map(o => ({ value: o.value, text: o.textContent.trim(), title: o.title })) }; })()`);
    const openRow = async role => { await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => window.__na.name(x) === 'Edit ' + ${JSON.stringify(role)}); b.click(); return true; })()`); await waitFor(`!!window.__nt.dlg(${N.member})`, `the Edit member dialog for ${role}`, 5000); };
    const setProvider = async name => {
        // Edit member reveals its settings before the lazy provider cards finish their CLI checks.
        // Wait for the named choice itself, not merely Save member or the empty Provider group.
        await waitFor(`(() => { const d = window.__nt.dlg(${N.member}); if (!d) return false; const s = window.__nt.find(d, 'select', /^Provider$/i); if (s) return [...s.options].some(o => o.textContent.trim() === ${JSON.stringify(name)}); const g = [...d.querySelectorAll('[role=radiogroup]')].find(e => /^Provider$/i.test(window.__na.name(e))); return !!g && window.__na.radios(g).some(r => window.__na.vis(r) && window.__na.radioName(r) === ${JSON.stringify(name)}); })()`, `the ${name} Provider choice in Edit member`, 8000);
        const ok = await ev(`(() => { const d = window.__nt.dlg(${N.member}); const s = window.__nt.find(d, 'select', /^Provider$/i); if (s) { const o = [...s.options].find(o => o.textContent.trim() === ${JSON.stringify(name)}); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; } const g = [...d.querySelectorAll('[role=radiogroup]')].find(e => /^Provider$/i.test(window.__na.name(e))); if (!g) return false; const r = window.__na.radios(g).find(x => window.__na.radioName(x) === ${JSON.stringify(name)}); if (!r) return false; r.click(); return true; })()`);
        assert.ok(ok, `a Provider control with ${name} in Edit member`); await settle(500);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        // each CLI's own levels, as the server's models reply says them (agentmodels/thinking.go): Codex has Minimal and Extra high, Claude has Max
        await ev(`(() => { const R = window.fetch, LV = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['minimal', 'low', 'medium', 'high', 'xhigh'] }; window.__qa = { launch: [] };
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname.startsWith('/api/agents/models')) { const ty = url.searchParams.get('type') || 'claude', lv = LV[ty] || ['low', 'medium', 'high']; return Promise.resolve(new Response(JSON.stringify({ agent_type: ty, fetched_at: '2026-10-25T00:00:00Z', refreshing: false, source: 'account', models: [{ value: ty + '-big', display_name: ty + ' Big', efforts: lv }, { value: ty + '-small', display_name: ty + ' Small', efforts: lv }], thinking: lv }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                if (url.pathname === '/api/sessions/launch-team' && (o.method || 'GET').toUpperCase() === 'POST') { const b = JSON.parse(o.body); window.__qa.launch.push(b); const agents = (b.agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name })); return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: 'qa-board-23401${__boardRun}', agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
        await openNewTeam(ev, waitFor); await settle(300);
        await t.to(2, { template: /Coding/ }); await settle(500);
        const roles = await ev(`JSON.stringify([...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => (r.querySelector('.team-agent-role-name')?.textContent || '').trim()))`).then(JSON.parse);
        const workers = roles.filter(r => r !== 'Orchestrator');
        check(roles[0] === 'Orchestrator' && workers.length >= 2, `a template with an Orchestrator and workers: ${JSON.stringify(roles)}`);

        // Every member made Codex in Edit member, as the walker did
        for (const role of roles) { await openRow(role); await mem.section('Agent'); await setProvider('Codex'); await mem.save(); await settle(300); }
        await waitFor(`(() => { const s = document.getElementById('team-set-workers-thinking'), o = document.getElementById('team-set-orch-thinking'); return !!s && !!o && [...s.options].some(x => x.value === 'minimal') && [...o.options].some(x => x.value === 'minimal'); })()`, 'Codex levels on both rows', 8000).catch(() => {});

        for (const [row, ids] of [['Orchestrators run as', { mode: 'team-set-orch-mode', thinking: 'team-set-orch-thinking', model: 'team-set-orch-model' }], ['Workers run as', { mode: 'team-set-workers-mode', thinking: 'team-set-workers-thinking', model: 'team-set-workers-model' }]]) {
            const mode = await offer(ids.mode), thinking = await offer(ids.thinking), model = await offer(ids.model);
            const modes = (mode?.options || []).map(o => o.value);
            check(!modes.includes('dontAsk'), `${row} > Mode does not offer Don't ask, which Codex has not: ${JSON.stringify(modes)}`);
            for (const m of ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']) check(modes.includes(m), `${row} > Mode offers ${m}, as New agent does for Codex: ${JSON.stringify(modes)}`);
            const auto = (mode?.options || []).find(o => o.value === 'auto');
            check(/Full access: no sandbox and no approvals/i.test(auto?.title || '') && !/safety checks on Claude/i.test(auto?.title || ''), `${row} > Mode says Codex's own words for Auto: ${JSON.stringify(auto)}`);
            check(!!thinking && thinking.shown, `${row} has a Thinking choice: ${JSON.stringify(thinking)}`);
            const levels = (thinking?.options || []).map(o => o.text);
            check(levels.includes('Minimal') && levels.includes('Extra high') && !levels.includes('Max'), `${row} > Thinking offers Codex's levels (Minimal to Extra high, no Max): ${JSON.stringify(levels)}`);
            check((model?.options || []).some(o => o.value === 'codex-big') && !(model?.options || []).some(o => /^claude/.test(o.value)), `${row} > Model lists Codex's models: ${JSON.stringify(model?.options?.map(o => o.value))}`);
        }

        // A level on each row reaches its members; a Mode on a row is still a Codex mode
        check(await pick('team-set-workers-thinking', 'high'), 'Workers run as > Thinking takes High'); await settle(300);
        check(await pick('team-set-orch-thinking', 'xhigh'), 'Orchestrators run as > Thinking takes Extra high'); await settle(300);
        check(await pick('team-set-workers-mode', 'plan'), 'Workers run as > Mode takes Plan'); await settle(300);
        // the picks are staged (task #23238's panel): Apply changes puts them on the members
        check(await ev(`(() => { const b = document.getElementById('team-runs-apply-btn'); if (!b || b.closest('[hidden]')) return false; b.click(); return true; })()`), 'Apply changes shows for the staged picks');
        await waitFor(`document.getElementById('team-runs-apply')?.hidden === true`, 'the picks applied', 8000).catch(() => {}); await settle(300);
        const sum = await ev(`window.__na.text(document.getElementById('team-agents-list'))`);
        check(/High thinking/.test(sum) && /Extra high thinking/.test(sum), `the member rows say their thinking: ${sum.slice(0, 300)}`);

        // 390: the three fields of a row fit the dialog, nothing scrolls sideways
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await settle(400);
        const fit = await ev(`(() => { const d = window.__nt.dlg(${N.team}); const box = d.getBoundingClientRect(); const over = [...d.querySelectorAll('.team-ra-field')].filter(f => !f.hidden && f.getClientRects().length).map(f => f.getBoundingClientRect()).filter(r => r.right > box.right + 1 || r.left < box.left - 1).length; return { over, scroll: document.documentElement.scrollWidth > window.innerWidth + 1 }; })()`);
        check(fit.over === 0 && !fit.scroll, `at 390 the Run settings fields fit: ${JSON.stringify(fit)}`);
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }); await settle(300);

        await t.click('button', N.next); await t.step(3); await fillFirstTask(ev); await t.click('button', N.launch);
        await waitFor(`window.__qa.launch.length === 1`, 'the launch request', 6000);
        const q = await ev(`window.__qa.launch[0]`), by = Object.fromEntries(q.agents.map(a => [a.name, a]));
        check(by.Orchestrator && by.Orchestrator.agent_type === 'codex' && by.Orchestrator.thinking === 'xhigh', `the Orchestrator is Codex with Extra high thinking: ${JSON.stringify(by.Orchestrator)}`);
        for (const w of workers) check(by[w] && by[w].agent_type === 'codex' && by[w].thinking === 'high', `${w} is Codex with High thinking: ${JSON.stringify(by[w])}`);
    } finally { await removeBoards(ev, ["qa-board-23401" + __boardRun]).catch(() => {}); await client.close(); }
    assert.deepEqual(problems, [], 'Run settings for Codex members:\n  ' + problems.join('\n  '));
    console.log("PASS Run settings for a Codex team: each row offers Codex's modes in Codex's words (no Don't ask) and Codex's thinking levels, and the levels picked reach the members in the launch request");
})().catch(e => { console.error(e); process.exit(1); });
