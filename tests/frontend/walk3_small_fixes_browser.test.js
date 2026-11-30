// Walk 3 small fixes: the member step count is not nested, and the short artifact name is not cut (the bulk provider checks left with Everyone runs as, task #22822).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { install: installNT, T, openNewTeam, stubModels } = require('./helpers/new_team');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installNT(ev); await stubModels(ev);
            await openNewTeam(ev, waitFor); await T(ev, waitFor).to(2, { template: /Coding/ });
            await ev(`(async () => { await window.showTeamAgentModal(document.querySelector('#team-agents-list .team-agent-row')); return true; })()`);
            const nested = await ev(`/Step [12] of 2/.test(document.getElementById('launch-modal').innerText)`);
            if (nested) failures.push(`${width}: nested member step count`);
            await ev(`window.hideLaunchModal(); true`);
            // The shared artifact table already gives Name the free width. Guard the
            // reported short README name, including its icon and review badge.
            await ev(`(async () => { const { artifactTable } = await import(${S} + 'artifact_table.js');
                const host = document.createElement('main'); host.id = 'walk-artifacts'; host.style.cssText = 'width:100%;max-width:100%;';
                document.body.replaceChildren(host);
                host.append(artifactTable({ label: 'Walk artifacts', rows: [{ id: 'a'.repeat(64), name: 'README.md', size: 100, created_at: '2026-11-01T00:00:00Z' }], nameBadge: () => { const n = document.createElement('span'); n.className = 'team-artifact-badge'; n.textContent = 'For review'; return n; } }).el); return true; })()`);
            await ev(framesJs(8));
            const name = await ev(`(() => { const b = document.querySelector('#walk-artifacts .dt-primary'); return { text: b.textContent, width: b.clientWidth, full: b.scrollWidth }; })()`);
            if (name.text !== 'README.md' || name.full > name.width + 1) failures.push(`${width}: artifact name cut: ${JSON.stringify(name)}`);
        }
        assert.deepEqual(failures, []);
        console.log('walk3_small_fixes_browser: ok');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
