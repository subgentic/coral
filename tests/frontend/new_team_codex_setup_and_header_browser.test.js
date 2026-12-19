// Task #27974 (Codex beta walk #27970, findings 3 and 7):
// (3) Building an all-Codex team (Claude installed but signed out, Codex signed in) with a pre-filled folder on Name & folder must NOT
//     show a Claude sign-in Setup check warning ("Claude is installed but not signed in", "1 to fix"); Setup check checks only the
//     providers the team's members actually use (if a member uses Claude it warns; switching that member back to Codex clears it).
// (7) After removing Reviewer (3 -> 2 members), the pressed Default team card must say "2 members" (not stale "3 members"); and after
//     Apply sets GPT-5.6-Luna on Orchestrator and Workers, the Run settings header (#team-runs-values) must show GPT-5.6-Luna and never
//     stale "Workers: Codex · Default model". 1280 and 390, isolated throwaway server, stubbed CLI checks & models (never runs a live CLI).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const set = (id, v) => ev(`(() => { const s = document.getElementById(${JSON.stringify(id)}); if (!s || ![...s.options].some(o => o.value === ${JSON.stringify(v)})) return false; s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev);

            // Stub CLI checks (Claude installed + signed out; Codex installed + signed in), models (Codex with GPT-5.6-Luna, refreshing: true
            // as on a fresh Codex machine), and /api/launch/where (~/Coral exists as in walk #27970).
            await ev(`(async () => {
                for (const k of Object.keys(localStorage)) if (k.startsWith('coral-models:v1:')) localStorage.removeItem(k);
                await import((window.__coralStatic || '/static/') + 'launch_where.js'); // already loaded on reopen or warm cache, matching real open race
                const R = window.fetch;
                const LEVELS = ['low', 'medium', 'high'];
                window.__whereChecks = [];
                window.fetch = (u, o = {}) => {
                    const url = new URL(String(u), location.origin);
                    if (url.pathname === '/api/system/cli-check') {
                        const type = url.searchParams.get('type') || 'claude';
                        const signin = url.searchParams.get('signin') === '1';
                        const found = type === 'claude' || type === 'codex';
                        const body = { agent_type: type, found, supported: true, ...(found && signin ? { signed_in: type === 'codex', version: type === 'codex' ? '0.42.0' : '2.1.0' } : {}) };
                        // Codex sign-in check takes longer than Claude's, matching a real machine where launch_where's open-time check runs while #team-agent-type is still 'claude'.
                        const ms = type === 'codex' && signin ? 350 : 0;
                        return new Promise(res => setTimeout(() => res(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })), ms));
                    }
                    if (url.pathname.startsWith('/api/agents/models')) {
                        const type = url.searchParams.get('type') || 'claude';
                        const models = type === 'codex'
                            ? [{ value: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', efforts: LEVELS }, { value: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', efforts: LEVELS }]
                            : [{ value: 'claude-big', display_name: 'Claude Big', efforts: LEVELS }];
                        return Promise.resolve(new Response(JSON.stringify({ agent_type: type, fetched_at: '2026-10-25T00:00:00Z', refreshing: false, source: 'account', models, thinking: LEVELS }), { status: 200, headers: { 'content-type': 'application/json' } }));
                    }
                    if (url.pathname === '/api/launch/where') {
                        const path = url.searchParams.get('path') || '/work/payments-app';
                        return Promise.resolve(new Response(JSON.stringify({ path, exists: true, is_repo: false, root: path, recent: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
                    }
                    if (url.pathname === '/api/launch/check') {
                        window.__whereChecks.push(url.searchParams.get('type') || '');
                        return Promise.resolve(new Response(JSON.stringify({ checks: [] }), { status: 200, headers: { 'content-type': 'application/json' } }));
                    }
                    return R(u, o);
                };
                return true;
            })()`);

            // 1. Open New team with existing default folder (~/Coral); do NOT retype the folder — wait for provider resolution & Setup check
            await openNewTeam(ev, waitFor);
            await waitFor(`document.getElementById('team-agent-type')?.value === 'codex'`, at + 'team provider resolves to signed-in Codex', 8000);
            await waitFor(`document.querySelectorAll('.team-agent-row').length === 3`, at + 'default 3 members rendered', 5000);
            await settle(500);

            const step1 = await ev(`(() => {
                const host = document.querySelector('[data-launch-where="team"]');
                const text = (host?.textContent || '').replace(/\\s+/g, ' ').trim();
                return { hidden: !!host?.hidden, blockers: host ? host.querySelectorAll('[data-blocks-launch]').length : 0, text };
            })()`);
            check(step1.blockers === 0 && !/Claude is installed but not signed in|1 to fix/i.test(step1.text), at + 'Setup check on all-Codex team does not nag about Claude sign-in: ' + JSON.stringify(step1));

            // 2. Move to Step 2 (Members), remove Reviewer (3 -> 2), check template card count updates
            await t.type('input', N.teamName, `codex-walk-${w}`);
            await t.click('button', N.next);
            await t.step(2);
            await waitFor(`[...(document.getElementById('team-set-workers-model')?.options || [])].some(o => o.value === 'gpt-5.6-luna')`, at + 'Codex models loaded in Run settings', 8000);

            const beforeRemoveCard = await ev(`document.querySelector('#team-template-tiles .team-card[aria-pressed="true"] .team-card-roles')?.textContent?.trim() || ''`);
            check(/^3 members\b/.test(beforeRemoveCard), at + 'Default team card starts at 3 members: ' + JSON.stringify(beforeRemoveCard));

            // Remove Reviewer
            await ev(`(() => { const r = [...document.querySelectorAll('#team-agents-list .team-agent-row')].find(x => /Reviewer/i.test(x.querySelector('.team-agent-role-name')?.textContent || '')); r?.querySelector('.team-agent-delete-btn')?.click(); return !!r; })()`);
            await waitFor(`document.querySelectorAll('#team-agents-list .team-agent-row').length === 2`, at + 'Reviewer removed (2 members left)', 5000);
            const afterRemoveCard = await ev(`document.querySelector('#team-template-tiles .team-card[aria-pressed="true"] .team-card-roles')?.textContent?.trim() || ''`);
            check(/^2 members\b/.test(afterRemoveCard) && !/Reviewer/i.test(afterRemoveCard), at + 'template card updates to 2 members after removing Reviewer: ' + JSON.stringify(afterRemoveCard));

            // 3. Apply GPT-5.6-Luna to Orchestrator and Workers, verify Run settings header updates cleanly (never flashes Default model / Loading)
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
            check(await set('team-set-orch-model', 'gpt-5.6-luna'), at + 'Orchestrator model accepts gpt-5.6-luna');
            check(await set('team-set-workers-model', 'gpt-5.6-luna'), at + 'Workers model accepts gpt-5.6-luna');
            // Record every header value written during and right after Apply so a mid-apply Default model / Loading stomp is caught.
            await ev(`(() => { const out = document.getElementById('team-runs-values'); window.__headerSeen = [out.textContent.trim()]; window.__headerObs = new MutationObserver(() => window.__headerSeen.push(out.textContent.trim())); window.__headerObs.observe(out, { childList: true, characterData: true, subtree: true }); return true; })()`);
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`);
            await waitFor(`document.getElementById('team-runs-applied')?.hidden === false`, at + 'Apply changes completed', 6000);
            await settle(400);

            const afterApply = await ev(`(() => {
                window.__headerObs?.disconnect();
                return {
                    orchModel: document.getElementById('team-set-orch-model')?.value || '',
                    workersModel: document.getElementById('team-set-workers-model')?.value || '',
                    header: (document.getElementById('team-runs-values')?.textContent || '').trim(),
                    seen: window.__headerSeen || [],
                };
            })()`);
            check(afterApply.orchModel === 'gpt-5.6-luna' && afterApply.workersModel === 'gpt-5.6-luna', at + 'both model selects keep gpt-5.6-luna after Apply: ' + JSON.stringify(afterApply));
            check(/GPT-5\.6-Luna/.test(afterApply.header) && !/Default model|Loading/i.test(afterApply.header), at + 'Run settings header reflects GPT-5.6-Luna with no stale Default model: ' + JSON.stringify(afterApply));
            check(afterApply.seen.every(h => !/Default model|Loading/i.test(h)), at + 'Run settings header never regressed to Default model or Loading during Apply: ' + JSON.stringify(afterApply.seen));

            // 4. Switch Orchestrator alone to Claude -> Back to Step 1 -> Setup check NOW warns about Claude; switch back to Codex -> warning clears
            check(await set('team-set-orch-provider', 'claude'), at + 'Orchestrator provider accepts claude');
            await waitFor(`!document.getElementById('team-set-orch-model').disabled`, at + 'Claude model list loaded', 6000);
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`);
            await waitFor(`document.getElementById('team-runs-applied')?.hidden === false`, at + 'Applied Claude for Orchestrator', 6000);
            await ev(`(() => { const b = document.getElementById('launch-team-back'); if (b && b.getClientRects().length) b.click(); else document.querySelector('#launch-step-team .launch-back-btn')?.click(); return true; })()`);
            await t.step(1);
            const mixedWarn = await waitFor(`/Claude is installed but not signed in/i.test(document.querySelector('[data-launch-where="team"]')?.textContent || '')`, at + 'Setup check warns about Claude when a member uses Claude', 6000).then(() => true, () => false);
            check(mixedWarn, at + 'Setup check warns about Claude when Orchestrator uses Claude');

            // Switch Orchestrator back to Codex -> Back to Step 1 -> Claude warning clears
            await t.click('button', N.next);
            await t.step(2);
            check(await set('team-set-orch-provider', 'codex'), at + 'Orchestrator provider switches back to codex');
            await waitFor(`!document.getElementById('team-set-orch-model').disabled`, at + 'Codex list ready again', 6000);
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`);
            await waitFor(`document.getElementById('team-runs-applied')?.hidden === false`, at + 'Applied Codex back for Orchestrator', 6000);
            await ev(`(() => { const b = document.getElementById('launch-team-back'); if (b && b.getClientRects().length) b.click(); else document.querySelector('#launch-step-team .launch-back-btn')?.click(); return true; })()`);
            await t.step(1);
            const cleared = await waitFor(`!/Claude is installed but not signed in/i.test(document.querySelector('[data-launch-where="team"]')?.textContent || '') && document.querySelectorAll('[data-launch-where="team"] [data-blocks-launch]').length === 0`, at + 'Claude Setup check clears once team is all-Codex again', 6000).then(() => true, () => false);
            check(cleared, at + 'Setup check clears Claude warning once Orchestrator switches back to Codex');

            // 5. Removing the last Worker leaves only Orchestrator on GPT-5.6-Luna: header must not show stale "Workers: ... Default model"
            await t.click('button', N.next);
            await t.step(2);
            await ev(`(() => { const r = [...document.querySelectorAll('#team-agents-list .team-agent-row')].find(x => /Lead/i.test(x.querySelector('.team-agent-role-name')?.textContent || '')); r?.querySelector('.team-agent-delete-btn')?.click(); return !!r; })()`);
            await waitFor(`document.querySelectorAll('#team-agents-list .team-agent-row').length === 1`, at + 'Lead removed (Orchestrator only)', 5000);
            await settle(250);
            const soloHeader = await ev(`(document.getElementById('team-runs-values')?.textContent || '').trim()`);
            check(/Codex/.test(soloHeader) && !/Workers:/i.test(soloHeader), at + 'Run settings header omits Workers when there are no workers: ' + JSON.stringify(soloHeader));
        }
    } finally {
        await client.close();
    }
    assert.deepEqual(problems, [], 'New team Codex setup check & Run settings header / template card (#27974):\n  ' + problems.join('\n  '));
    console.log('PASS New team #27974: Setup check checks only team providers, template card tracks member count, and Run settings header updates after Apply at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
