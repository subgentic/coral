// #27324. Switch while Tasks is open, then walk every view, including the
// Overview groups, with the two computers served by the Hub fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const issues = [];
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await coralReady(ev, 'startup', 'liveList', 'settings');
            const keys = await ev(`(async () => {
                window.views = await import((window.__coralStatic || '/static/') + 'analytics_views.js');
                window.seen = [];
                const inner = window.fetch.bind(window);
                window.fetch = (u,o) => {
                    const p = new URL(String(u), location.origin).pathname;
                    seen.push(p);
                    if (window.denySummary && p.endsWith('/token-usage/summary')) return Promise.resolve(Response.json({error:'owner_only'}, {status:403}));
                    if (p.endsWith('/token-usage/summary')) return Promise.resolve(new Response(JSON.stringify({
                        totals: { cost_usd:p.includes('/m2/') ? 92 : 41, num_requests:10 }, by_agent:[], by_provider:[], by_model:[]
                    }),{headers:{'Content-Type':'application/json'}}));
                    return inner(u,o);
                };
                window.switchNavTab('tokens');
                return views.VIEWS.map(v => v.key);
            })()`);
            const select = key => ev(`views.selectView('${key}'); true`);
            const shot = async name => {
                if (process.env.CORAL_SCREENSHOT_DIR) fs.writeFileSync(process.env.CORAL_SCREENSHOT_DIR + '/analytics-' + width + '-' + name + '.png', Buffer.from((await Page.captureScreenshot()).data, 'base64'));
            };
            await waitFor("document.querySelector('#cost-computer-pick .computer-bar-button') && document.querySelector('#cost-team + button')", 'both controls', 12000);
            await select('tasks');
            await waitFor("seen.includes('/api/remote/m1/api/analytics/tasks')", 'first computer tasks');
            await shot('tasks');
            await ev("seen.length=0;document.querySelector('#cost-computer-pick .computer-bar-button').click();document.querySelector('#cost-computer-pick [data-computer=m2]').click();true");
            await waitFor("seen.includes('/api/remote/m2/api/token-usage/summary')", 'second computer summary');
            if (!await ev("seen.includes('/api/remote/m2/api/analytics/tasks')")) issues.push(width + ' Tasks did not follow the pick');
            for (const key of [...keys, 'overview']) {
                await select(key);
                const ok = await ev(`(() => {
                    const btn = document.querySelector('#cost-computer-pick .computer-bar-button');
                    const team = document.querySelector('#cost-team + button').getBoundingClientRect();
                    const box = btn?.getBoundingClientRect();
                    return !!btn?.closest('.cost-header-actions') && box.width>0 && box.left>=0 && box.right<=team.left+1 &&
                        team.width>0 && team.right<=innerWidth && Math.abs(box.top-team.top)<3 &&
                        document.querySelectorAll('#cost-computer-pick').length===1 &&
                        document.querySelector('#cost-computer-pick [aria-selected=true]')?.dataset.computer==='m2';
                })()`);
                if (!ok) issues.push(width + ' ' + key);
            }
            await waitFor("document.querySelector('#cost-total-cost').textContent.includes('92')", 'second computer total after returning');
            await shot('overview');
            // #27414. A grantee loses the picker, then returns to a single computer without reloading.
            const layout = await ev(`(async () => {
                const base = window.__coralStatic || '/static/';
                const { _refreshCostDashboard } = await import(base + 'cost_dashboard.js');
                const { state } = await import(base + 'state.js');
                const snapshot = () => [
                    !!document.getElementById('cost-computer-pick'),
                    !!document.querySelector('.cost-header-actions.has-computer-picker'),
                    document.getElementById('cost-dashboard-view').hidden
                ];
                const before = snapshot();
                window.denySummary = true;
                await _refreshCostDashboard({force:true});
                const denied = snapshot();
                window.denySummary = false;
                state.servers = state.servers.filter(s => s.id === 'm2');
                await _refreshCostDashboard({force:true});
                return [before, denied, snapshot()];
            })()`);
            assert.deepEqual(layout, [[true, true, false], [false, false, true], [false, false, false]],
                width + ' picker and header class clear together on owner-only and stay absent with one computer');
        }
        assert.deepEqual(issues, [], 'Computer directly left of Team and selection follows every tab');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
