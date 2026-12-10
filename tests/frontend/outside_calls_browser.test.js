// The Cost page's External API calls card (task #25490, the design note of task #25454): under the Waste row on the Overview, how often agents called a service outside this computer, by day, service, team and agent.
// The read is stubbed (GET /api/analytics/outside-calls: service, agent, team and day counts only). Pinned: the card's words and figures; the service names read as words; the request asks for the page's range
// as days and the team chosen, and the Team select re-reads it; the card says what it does not count; it belongs to the Overview; a refused and a failed read each say so in a sentence; a name is text; a phone
// does not scroll sideways and shows the rows as "label value" lines. Isolated dev server, at 1280 and 390.
const assert = require('node:assert/strict');
const { coralReady, waitStable } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const fs = require('node:fs');

const BODY = () => ({
    days_asked: 7, team: '', generated_at: new Date().toISOString(), bucket: 'day',
    totals: { tool_calls: 900, outside_calls: 120, unknown_calls: 7, may_reach_out: 40, sessions_read: 5, sessions_unread: 1 },
    by_service: [
        { service: 'github-api', calls: 70 }, { service: 'git-host', calls: 30 }, { service: 'registry:npm', calls: 12 }, { service: 'host:api.example.com', calls: 5 },
        { service: 'mcp:slack', calls: 3 },
    ],
    by_team: [{ team: 'alpha', calls: 100 }, { team: 'beta', calls: 20 }],
    by_agent: [
        { agent: 'Lead Developer', team: 'alpha', calls: 80, top_service: 'github-api' },
        { agent: 'QA Engineer', team: 'alpha', calls: 20, top_service: 'git-host' },
        { agent: 'Codex Helper', team: 'beta', calls: 19, top_service: 'registry:npm' },
        { agent: '<img src=x onerror=window.__pwned=1>', team: 'beta', calls: 1, top_service: 'mcp:slack' },
    ],
    series: [{ day: '2026-12-08', calls: 30 }, { day: '2026-12-09', calls: 55 }, { day: '2026-12-10', calls: 35 }],
});

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    const text = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent.replace(/\\s+/g, ' ').trim() || ''`);
    const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; await ev(`document.getElementById('cost-dashboard-view')?.scrollIntoView({ block: 'start' }); true`); await waitStable(ev, `Math.round(document.getElementById('cost-dashboard-view')?.getBoundingClientRect().top ?? -1)`, 'the Outside calls card settled at the top for its picture', 200, { timeout: 5000 }); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const reqs = () => ev(`window.__oc.reqs.slice()`);
    const setRange = v => ev(`(() => { const s = document.getElementById('cost-time-range'); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const setBody = (status, body) => ev(`window.__oc.status = ${status}; window.__oc.body = ${JSON.stringify(body)}; true`);
    const reload = async () => { await setRange('day'); await setRange('week'); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { window.__oc = { reqs: [], status: 200, body: ${JSON.stringify(BODY())} };
            const R = window.fetch.bind(window);
            window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/analytics/outside-calls') { window.__oc.reqs.push(url.search); const answer = window.__oc.status === 200 ? window.__oc.body : { error: 'no' }; return Promise.resolve(new Response(JSON.stringify(answer), { status: window.__oc.status, headers: { 'Content-Type': 'application/json' } })); }
                return R(u, o); };
            return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`!!document.querySelector('#cost-limit-waits-section') && document.getElementById('cost-dashboard-view')?.dataset.view === 'overview'`, 'the Overview', 15000);
        await waitFor(`!!document.querySelector('#cost-waste .lw-card, #cost-waste .empty-state, #cost-waste [role="status"]')`, 'the Waste card, read in the same pass as the cards of the Overview', 15000);
        await run('the Overview and the other tabs do not read or draw the card (task #25552)', async () => {
            assert.deepEqual(await reqs(), [], 'the Overview asked for the external API calls');
            assert.equal(await ev(`!!document.querySelector('#cost-outside .lw-card')`), false);
            assert.equal(await ev(`document.getElementById('cost-outside-section').closest('[data-cview="overview"]')`), null, 'the section is not in the Overview');
            assert.equal(await ev(`document.getElementById('cost-outside-section').getClientRects().length`), 0, 'it is not on screen with the Overview');
        });
        await ev(`document.querySelector('#cost-nav-list [data-view="outside-calls"]').click(); true`);
        await waitFor(`!!document.querySelector('#cost-outside .lw-card')`, 'the External API calls card on its tab', 15000);

        await shot('outside-calls-1280');
        await run('the card has its title, the three figures and the chart', async () => {
            assert.equal(await text('#cost-outside .lw-sec'), 'External API calls');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-outside .lw-kpi')].map(k => [k.querySelector('b').textContent, k.querySelector('span').textContent])`), [['120', 'external API calls'], ['5', 'services'], ['4', 'agents']]);
            assert.ok(await ev(`!!document.querySelector('#cost-outside .oc-chart svg')`), 'calls per day is drawn');
            assert.match(await ev(`document.querySelector('#cost-outside .oc-chart').getAttribute('aria-label')`), /2026-12-09 55/);
            assert.equal(await ev(`document.querySelector('#cost-outside .lw-sec .ainfo-btn[data-info="External API calls"]')?.getAttribute('aria-label')`), 'About External API calls');
            await ev(`document.querySelector('#cost-outside .ainfo-btn[data-info="External API calls"]').click(); true`);
            await waitFor(`!!document.querySelector('.ainfo-modal')`, 'the info modal', 4000);
            assert.match(await text('.ainfo-modal .ainfo-body'), /nothing is sent anywhere and no command, address or argument is kept/);
            await ev(`document.querySelector('.ainfo-modal .ainfo-x').click(); true`);
            await waitFor(`!document.querySelector('.ainfo-modal')`, 'the modal closed', 4000);
        });
        await run('the service names read as words, by service, team and agent', async () => {
            const heads = await ev(`[...document.querySelectorAll('#cost-outside .lw-sub')].map(h => h.textContent)`);
            assert.deepEqual(heads, ['Calls per day', 'By service', 'By team', 'By agent']);
            const services = await ev(`[...document.querySelectorAll('#cost-outside table')[0].querySelectorAll('tbody tr')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`);
            assert.match(services[0], /GitHub\s*70/); assert.match(services[1], /Git remote\s*30/); assert.match(services[2], /npm registry\s*12/);
            assert.match(services[3], /api\.example\.com\s*5/); assert.match(services[4], /MCP: slack\s*3/);
            // task #25531: a name the server cleaned (task #25514) reads 'Other', not 'Other: other'; an SSH host with no name reads 'SSH host'
            assert.deepEqual(await ev(`import((window.__coralStatic || '/static/') + 'analytics_outside_calls.js').then(m => [m.serviceLabel('other'), m.serviceLabel('ssh-host:unknown'), m.serviceLabel('odd-kind')])`), ['Other', 'SSH host', 'Other: odd-kind']);
            const teams = await ev(`[...document.querySelectorAll('#cost-outside table')[1].querySelectorAll('tbody tr')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`);
            assert.match(teams[0], /alpha\s*100/); assert.match(teams[1], /beta\s*20/);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-outside table')[2].querySelectorAll('thead th')].map(t => t.textContent.replace(/[\\u2195\\u2191\\u2193]/g, '').trim())`), ['Agent', 'Team', 'Most called', 'Calls']);
            const agents = await ev(`[...document.querySelectorAll('#cost-outside table')[2].querySelectorAll('tbody tr')].map(r => r.textContent.replace(/\\s+/g, ' ').trim())`);
            assert.match(agents[0], /Lead Developer\s*alpha\s*GitHub\s*80/); assert.match(agents[2], /Codex Helper\s*beta\s*npm registry\s*19/);
            assert.equal(await ev(`!!window.__pwned || !!document.querySelector('#cost-outside img')`), false, 'a name is text');
        });
        await run('the card says what it does not count', async () => {
            const note = await text('#cost-outside .oc-note');
            assert.match(note, /40 more calls \(builds and tests\) may have fetched files inside their own process and are not counted/);
            assert.match(note, /7 commands were not recognised and are not counted/);
            assert.match(note, /1 sessions had no readable transcript/);
            assert.match(note, /calls, not requests/);
        });
        await run('it is the External API calls tab of Analytics and only there', async () => {
            assert.equal(await ev(`document.getElementById('cost-outside-section').dataset.cview`), 'outside-calls');
            assert.equal(await ev(`document.getElementById('cost-dashboard-view').dataset.view`), 'outside-calls');
            assert.equal(await text('#cost-view-title'), 'External API calls');
            assert.ok(await ev(`document.getElementById('cost-outside-section').getClientRects().length > 0`));
            assert.equal(await ev(`document.querySelectorAll('#cost-nav-list [data-view="outside-calls"]').length`), 1);
        });
        await run('the request asks for the page\'s range as days and the team chosen; the Team select re-reads it', async () => {
            await setRange('month'); await waitFor(`window.__oc.reqs.some(q => q.includes('days=30'))`, 'a read for 30 days', 6000);
            await setRange('week');
            await ev(`(() => { const s = document.getElementById('cost-team'); s.append(Object.assign(document.createElement('option'), { value: 'alpha', textContent: 'alpha' })); s.value = 'alpha'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`window.__oc.reqs.some(q => q.includes('team=alpha'))`, 'a read for the team', 6000);
            assert.ok((await reqs()).some(q => /days=7/.test(q) && /team=alpha/.test(q)), JSON.stringify(await reqs()));
            await ev(`(() => { const s = document.getElementById('cost-team'); s.value = ''; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
        });
        await run('an empty range says so in each table', async () => {
            await setBody(200, { ...BODY(), totals: { outside_calls: 0 }, by_service: [], by_team: [], by_agent: [], series: [] });
            await reload();
            await waitFor(`/No agent called an outside service in this range/.test(document.getElementById('cost-outside')?.textContent || '')`, 'the empty line', 6000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('#cost-outside .lw-kpi b')].map(b => b.textContent)`), ['0', '0', '0']);
            assert.ok(!(await ev(`!!document.querySelector('#cost-outside .oc-chart')`)), 'no chart without a day');
            await setBody(200, BODY()); await reload();
        });
        await run('a refused read and a failed read each say so in a sentence', async () => {
            await setBody(403, {}); await reload();
            await waitFor(`/for the person at this computer only/.test(document.getElementById('cost-outside')?.textContent || '')`, 'the refusal sentence', 6000);
            await setBody(500, {}); await reload();
            await waitFor(`/could not be read/.test(document.getElementById('cost-outside')?.textContent || '')`, 'the failure sentence', 6000);
            await setBody(200, BODY()); await reload();
            await waitFor(`!!document.querySelector('#cost-outside .lw-card')`, 'the card again', 6000);
        });
        await run('a phone does not scroll sideways and shows each row as "label value" lines', async () => {
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
            await ev(`window.switchNavTab('tokens'); true`);
            await ev(`(() => { const b = [...document.querySelectorAll('.sidebar-pane[data-pane="tokens"] li .row-btn')].find(x => x.textContent.trim() === 'External API calls'); if (b) b.click(); return true; })()`);
            await waitFor(`document.getElementById('cost-page').getClientRects().length > 0`, 'the External API calls tab as a phone screen', 8000);
            await reload();
            await waitFor(`!!document.querySelector('#cost-outside .lw-card')`, 'the card on a phone', 15000);
            assert.ok(await ev(`document.getElementById('cost-outside-section').getClientRects().length > 0`));
            assert.ok(await ev(`document.documentElement.scrollWidth <= innerWidth`), 'no sideways scroll at 390');
            assert.ok(await ev(`(() => { const c = document.querySelector('#cost-outside .lw-card').getBoundingClientRect(); return c.left >= 0 && c.right <= innerWidth; })()`), 'the card sits inside the screen');
            assert.ok(await ev(`(() => { const s = document.querySelector('#cost-outside .oc-chart svg').getBoundingClientRect(); return s.width > 0 && s.right <= innerWidth; })()`), 'the chart fits');
            const labels = await ev(`[...document.querySelectorAll('#cost-outside table')[2].querySelector('tbody tr').children].filter(td => !td.classList.contains('dt-tone-primary')).map(td => getComputedStyle(td, '::before').content.replace(/"/g, ''))`);
            assert.deepEqual(labels, ['Team', 'Most called', 'Calls'], JSON.stringify(labels));
            await shot('outside-calls-390');
        });
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
