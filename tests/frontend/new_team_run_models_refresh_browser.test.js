// New team step 2, Run settings (task #26075, QA Engineer 4's note on task #26036). While the server refreshes a CLI's model list it answers with a short builtin one
// ("refreshing": true); Run settings asks again for up to ~15 s, and then kept that short answer for the life of the page: Codex showed only "Default model" until a reload.
// A list still refreshing is no longer kept, and opening Run settings again asks the server again. 1280 only (the wait is the loader's own ~15 s), isolated dev server, the reply stubbed.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
const CODEX = ['gpt-5.5-codex', 'gpt-5.5', 'gpt-5.4-mini'];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const problems = [];
    const listed = sel => ev(`[...(${sel})?.options || []].map(o => o.value).filter(v => v && !v.startsWith('__'))`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
        // Codex's list stays "refreshing" (builtin Default only) for 16 s from the first ask, longer than the loader waits; after that the CLI's own list
        await ev(`(() => { const R = window.fetch; window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
            if (url.pathname === '/api/agents/models') { const ty = url.searchParams.get('type') || 'claude'; if (ty === 'codex' && !window.__t0) window.__t0 = Date.now();
                const busy = ty === 'codex' && Date.now() - window.__t0 < 16000;
                const models = ty !== 'codex' ? [{ value: ty + '-big', display_name: ty + ' Big' }] : busy ? [{ value: 'default', display_name: 'Default (recommended)' }] : ${JSON.stringify(CODEX)}.map(v => ({ value: v, display_name: v }));
                return Promise.resolve(new Response(JSON.stringify({ agent_type: ty, fetched_at: '2026-12-12T00:00:00Z', refreshing: busy, source: busy ? 'builtin' : 'account', models, thinking: ['low', 'medium', 'high'] }), { status: 200, headers: { 'content-type': 'application/json' } })); }
            return R(u, o); }; return true; })()`);
        await openNewTeam(ev, waitFor); await settle(300);
        await t.to(2, { template: /Coding/ }); await settle(500);
        const panel = open => ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open !== ${open}) document.getElementById('team-runs-head').click(); return p.open; })()`);
        await panel(true);
        await ev(`(() => { const s = document.getElementById('team-set-workers-provider'); s.value = 'codex'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        // the loader gives up while the server still refreshes: the row shows what it had (Default only)
        await waitFor(`(() => { const s = document.getElementById('team-set-workers-model'); return !!s && !s.disabled && s.getAttribute('aria-busy') !== 'true'; })()`, 'Run settings loaded the still-refreshing list', 25000);
        const first = await listed(`document.getElementById('team-set-workers-model')`);
        if (first.length) problems.push(`the stub was not still refreshing when the loader stopped: ${JSON.stringify(first)}`);
        await waitFor(`Date.now() - window.__t0 > 16500`, 'the server finished refreshing', 10000);
        // the person shuts Run settings and opens it again: Codex's own models now, not the short list kept from before
        await panel(false); await panel(true);
        await waitFor(`[...document.getElementById('team-set-workers-model').options].some(o => o.value === ${JSON.stringify(CODEX[0])})`, 'Codex models after reopening', 12000)
            .catch(async () => problems.push(`reopened Run settings still lists ${JSON.stringify(await listed(`document.getElementById('team-set-workers-model')`))} for Codex, not its models`));
        const after = await ev(`({ provider: document.getElementById('team-set-workers-provider').value, pending: !document.getElementById('team-runs-apply').hidden })`);
        if (after.provider !== 'codex' || !after.pending) problems.push(`reopening kept the staged Codex choice: ${JSON.stringify(after)}`);
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Run settings refresh:\n  ' + problems.join('\n  '));
    console.log("PASS a model list still refreshing is not kept: reopening Run settings lists Codex's own models, the staged choice kept");
})().catch(e => { console.error(e); process.exit(1); });
