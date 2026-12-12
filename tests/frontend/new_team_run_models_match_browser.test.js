// New team step 2, Run settings (task #26036, Codex walk #25966 Medium 3). Switching a row's Provider to Codex offered only "Default model" while Edit member listed nine Codex models: the server's
// first answer for a list it is refreshing is a short builtin one, and Run settings kept it while Edit member asked again. Both now use one loader (model_picker.js modelListFor), so they list the
// same models. And Next waits while a change is staged, but Apply and Discard could be scrolled out of view: the line beside Next now says why, with a button that brings Apply into view.
// 1280 and 390, isolated dev server, the models reply stubbed (refreshing first, then the CLI's own list).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, M, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const CODEX = ['gpt-5.5-codex', 'gpt-5.5', 'gpt-5.4-mini'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor), mem = M(ev, waitFor);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const listed = sel => ev(`[...(${sel})?.options || []].map(o => o.value).filter(v => v && !v.startsWith('__'))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            // Codex's list is being refreshed: the first answer is the builtin "Default" only, the next is the CLI's own list (agent_models.go: "refreshing": true, call again)
            await ev(`(() => { const R = window.fetch, seen = {}; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/agents/models') { const ty = url.searchParams.get('type') || 'claude', n = seen[ty] = (seen[ty] || 0) + 1, lv = ['low', 'medium', 'high'];
                    const models = ty !== 'codex' ? [{ value: ty + '-big', display_name: ty + ' Big' }] : n === 1 ? [{ value: 'default', display_name: 'Default (recommended)' }] : ${JSON.stringify(CODEX)}.map(v => ({ value: v, display_name: v }));
                    return Promise.resolve(new Response(JSON.stringify({ agent_type: ty, fetched_at: '2026-12-12T00:00:00Z', refreshing: ty === 'codex' && n === 1, source: n === 1 ? 'builtin' : 'account', models, thinking: lv }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
            await openNewTeam(ev, waitFor); await settle(300);
            await t.to(2, { template: /Coding/ }); await settle(500);

            // 1. Workers' Provider to Codex: Run settings lists Codex's models, not only Default
            await ev(`(() => { if (!document.getElementById('team-runs-panel').open) document.getElementById('team-runs-head').click(); return true; })()`); // the user opens Run settings
            await ev(`(() => { const s = document.getElementById('team-set-workers-provider'); s.value = 'codex'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            const runs = await waitFor(`(() => { const s = document.getElementById('team-set-workers-model'); return !!s && [...s.options].some(o => o.value === ${JSON.stringify(CODEX[0])}); })()`, `${at}: Codex's models in Run settings`, 12000)
                .then(() => listed(`document.getElementById('team-set-workers-model')`), async () => { const got = await listed(`document.getElementById('team-set-workers-model')`); problems.push(`${at}: Run settings > Workers > Model lists ${JSON.stringify(got)} for Codex, not its models`); return got; });

            // 2. the staged change holds Next, and the line beside Next says why; its button brings Apply into view
            const gate = await ev(`(() => { const n = document.getElementById('launch-team-next'), r = document.getElementById('team-recap'); return { disabled: !!n?.disabled, line: (r?.textContent || '').trim(), shown: !!r && r.getClientRects().length > 0, button: !!r?.querySelector('button.team-runs-show') }; })()`);
            check(gate.disabled, `${at}: Next waits while a run setting is staged: ${JSON.stringify(gate)}`);
            check(gate.shown && /Apply or discard the run-setting changes first/.test(gate.line) && gate.button, `${at}: the line beside Next says why it waits, with Show changes: ${JSON.stringify(gate)}`);
            // scrolled to the bottom, as the walker was: Apply is out of view until Show changes
            await ev(`(() => { let e = document.getElementById('team-runs-apply'); while (e && !(e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; window.__box = e; if (e) e.scrollTop = 0; return true; })()`);
            await ev(`(() => { const e = window.__box; if (e) e.scrollTop = e.scrollHeight; return true; })()`);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return true; })()`); // and shuts it again: Apply is now in a closed panel
            await ev(`document.querySelector('#team-recap button.team-runs-show')?.click(); true`);
            const seen = await ev(`(() => { const a = document.getElementById('team-runs-apply-btn'), r = a.getBoundingClientRect(), b = (window.__box || document.documentElement).getBoundingClientRect(); return { inView: r.top >= Math.max(0, b.top) - 1 && r.bottom <= Math.min(innerHeight, b.bottom) + 1, focused: document.activeElement === a, open: !!document.getElementById('team-runs-panel')?.open }; })()`);
            check(seen.open && seen.inView && seen.focused, `${at}: Show changes opens Run settings and brings Apply changes into view and to the keyboard: ${JSON.stringify(seen)}`);
            await ev(`document.getElementById('team-runs-discard').click(); true`);
            await waitFor(`!document.getElementById('launch-team-next').disabled && !/Apply or discard/.test(document.getElementById('team-recap').textContent)`, `${at}: Discard frees Next and the line`, 5000)
                .catch(async () => problems.push(`${at}: after Discard: ${JSON.stringify(await ev(`({ disabled: document.getElementById('launch-team-next').disabled, line: document.getElementById('team-recap').textContent })`))}`));

            // 3. Edit member on Codex lists the same models as Run settings did
            await ev(`(() => { const b = window.__nt.rows(window.__nt.dlg(${N.team})).find(x => /^Edit /.test(window.__na.name(x))); b.click(); return true; })()`);
            await waitFor(`!!window.__nt.dlg(${N.member})`, `${at}: Edit member`, 5000);
            await mem.section('Agent');
            await waitFor(`(() => { const d = window.__nt.dlg(${N.member}); const s = window.__nt.find(d, 'select', /^Provider$/i); if (s) { const o = [...s.options].find(o => o.textContent.trim() === 'Codex'); if (!o) return false; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; } const g = [...d.querySelectorAll('[role=radiogroup]')].find(e => /^Provider$/i.test(window.__na.name(e))); const r = g && window.__na.radios(g).find(r => window.__na.vis(r) && window.__na.radioName(r) === 'Codex'); if (!r) return false; r.click(); return true; })()`, `${at}: Codex in Edit member`, 8000);
            const member = await waitFor(`(() => { const s = window.__nt.dlg(${N.member})?.querySelector('.acf-model-select'); return !!s && [...s.options].some(o => o.value === ${JSON.stringify(CODEX[0])}); })()`, `${at}: Codex's models in Edit member`, 12000)
                .then(() => listed(`window.__nt.dlg(${N.member}).querySelector('.acf-model-select')`), () => []);
            check(JSON.stringify([...member].sort()) === JSON.stringify([...runs].sort()), `${at}: Edit member and Run settings list the same Codex models: member ${JSON.stringify(member)}, Run settings ${JSON.stringify(runs)}`);
            await ev(`(() => { const d = window.__nt.dlg(${N.member}); const c = [...d.querySelectorAll('button')].find(b => /^Cancel$/i.test(b.textContent.trim())); c?.click(); return true; })()`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Run settings models and Next:\n  ' + problems.join('\n  '));
    console.log("PASS Run settings lists Codex's models as Edit member does, and Next waiting on staged run settings says why beside it, with Show changes bringing Apply into view, at 1280 and 390");
})().catch(e => { console.error(e); process.exit(1); });
