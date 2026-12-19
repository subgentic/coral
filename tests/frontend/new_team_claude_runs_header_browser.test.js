// Task #28049 (Claude beta walk #28040 finding 7, walk #28039 item 9): on a Claude team, after Apply puts Haiku on the Orchestrator and the
// Workers, the Run settings header (#team-runs-values) must say Haiku for both and never "Workers: Claude · Default model" while the body
// says the members run on Haiku. 1280 and 390, isolated throwaway server, stubbed CLI checks and models (never runs a live CLI).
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

            // Claude installed and signed in (Codex not installed), Claude lists Haiku and Sonnet; the folder exists.
            await ev(`(async () => {
                for (const k of Object.keys(localStorage)) if (k.startsWith('coral-models:v1:')) localStorage.removeItem(k);
                const R = window.fetch, LEVELS = ['low', 'medium', 'high'];
                const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
                window.fetch = (u, o = {}) => {
                    const url = new URL(String(u), location.origin);
                    if (url.pathname === '/api/system/cli-check') {
                        const type = url.searchParams.get('type') || 'claude', found = type === 'claude';
                        return Promise.resolve(json({ agent_type: type, found, supported: true, ...(found && url.searchParams.get('signin') === '1' ? { signed_in: true, version: '2.1.0' } : {}) }));
                    }
                    if (url.pathname.startsWith('/api/agents/models')) {
                        const type = url.searchParams.get('type') || 'claude';
                        const models = [{ value: 'haiku', display_name: 'Haiku', efforts: LEVELS }, { value: 'sonnet', display_name: 'Sonnet', efforts: LEVELS }];
                        return Promise.resolve(json({ agent_type: type, fetched_at: '2026-12-19T00:00:00Z', refreshing: false, source: 'account', models, thinking: LEVELS }));
                    }
                    if (url.pathname === '/api/launch/where') { const path = url.searchParams.get('path') || '/work/packing-team'; return Promise.resolve(json({ path, exists: true, is_repo: false, root: path, recent: [] })); }
                    if (url.pathname === '/api/launch/check') return Promise.resolve(json({ checks: [] }));
                    return R(u, o);
                };
                return true;
            })()`);

            await openNewTeam(ev, waitFor);
            await waitFor(`document.querySelectorAll('.team-agent-row').length === 3`, at + 'default 3 members rendered', 5000);
            await t.type('input', N.teamName, `packing-team-${w}`);
            await t.click('button', N.next);
            await t.step(2);
            await waitFor(`[...(document.getElementById('team-set-workers-model')?.options || [])].some(o => o.value === 'haiku')`, at + 'Claude models loaded in Run settings', 8000);

            // As in the walk: remove Reviewer, then Haiku for the Orchestrator and the Workers, Apply.
            await ev(`(() => { const r = [...document.querySelectorAll('#team-agents-list .team-agent-row')].find(x => /Reviewer/i.test(x.querySelector('.team-agent-role-name')?.textContent || '')); r?.querySelector('.team-agent-delete-btn')?.click(); return !!r; })()`);
            await waitFor(`document.querySelectorAll('#team-agents-list .team-agent-row').length === 2`, at + 'Reviewer removed (2 members left)', 5000);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
            check(await set('team-set-orch-model', 'haiku'), at + 'Orchestrator model accepts haiku');
            check(await set('team-set-workers-model', 'haiku'), at + 'Workers model accepts haiku');
            await ev(`(() => { const out = document.getElementById('team-runs-values'); window.__headerSeen = [out.textContent.trim()]; window.__headerObs = new MutationObserver(() => window.__headerSeen.push(out.textContent.trim())); window.__headerObs.observe(out, { childList: true, characterData: true, subtree: true }); return true; })()`);
            await ev(`document.getElementById('team-runs-apply-btn').click(); true`);
            await waitFor(`document.getElementById('team-runs-applied')?.hidden === false`, at + 'Apply changes completed', 6000);
            await settle(400);

            const after = await ev(`(() => { window.__headerObs?.disconnect(); return {
                workersModel: document.getElementById('team-set-workers-model')?.value || '',
                header: (document.getElementById('team-runs-values')?.textContent || '').trim(),
                rows: [...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => r.textContent.replace(/\\s+/g, ' ').trim()),
                seen: window.__headerSeen || [] }; })()`);
            check(after.workersModel === 'haiku', at + 'Workers model keeps haiku after Apply: ' + JSON.stringify(after));
            check(after.rows.every(r => /Haiku/.test(r)), at + 'both member rows run on Haiku: ' + JSON.stringify(after.rows));
            check(/Haiku/.test(after.header) && !/Default model|Loading/i.test(after.header), at + 'Run settings header says Haiku, not Default model: ' + JSON.stringify(after.header));
            check(after.seen.every(x => !/Default model|Loading/i.test(x)), at + 'Run settings header never fell back to Default model or Loading during Apply: ' + JSON.stringify(after.seen));
        }
    } finally {
        await client.close();
    }
    assert.deepEqual(problems, [], 'New team Claude Run settings header after Apply (#28049):\n  ' + problems.join('\n  '));
    console.log('PASS New team #28049: on a Claude team the Run settings header says Haiku after Apply at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
