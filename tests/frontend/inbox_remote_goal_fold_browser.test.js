// Inbox > Goals: a goal row the person folded stays folded, and one they opened stays open, while the list reads again (task #25297, the Operator on v2.1.33: "I'm seeing the goals
// expand after a while ... a goal on the self hosted hub from remote team ... The goals in the inbox"). The goal tracker kept each row's fold in a map of 200 that dropped its oldest
// entry: with more goals than that on the list (each computer sends up to 100 open and 100 finished, so a Hub with a remote team's computer passes it) every draw dropped rows that
// were still on screen, and each came back with the default, the top two open. Here two Hub computers send 120 open goals each, every read with new update times (a changed payload).
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: true, hubPages: true, hubFeed: true }); // the real /ws/coral feed: its frames are what wake the Inbox's goals poll
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "try { localStorage.removeItem('coral-goals-flat'); } catch (e) {} globalThis.__coralGoalsMs = 1000;" });
        const shot = async name => { const dir = process.env.CORAL_SCREENSHOT_DIR; if (!dir) return; fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width < 760 });
            await Emulation.setTouchEmulationEnabled({ enabled: width < 760 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady(ev, 'startup', 'settings');
            // each Hub computer's team has 120 open goals; every read moves their update times on by a second, in the same order, and says its number in the titles
            await ev(`(() => { const real = window.fetch; window.__goalReads = 0; window.fetch = (u, o = {}) => { const p = new URL(String(u), location.href), m = p.pathname.match(/^\\/api\\/remote\\/([^/]+)\\/api\\/goals$/);
                if (/^\\/api\\/remote\\/[^/]+\\/api\\/board\\/far-team\\/tasks$/.test(p.pathname)) return Promise.resolve(Response.json({ tasks: [{ id: Number(p.searchParams.get('goal')) * 10, title: 'Ship it', status: 'pending', goal_id: Number(p.searchParams.get('goal')), updated_at: '2026-12-01T00:00:00Z' }] })); // an opened goal shows its task
                if (/^\\/api\\/remote\\/[^/]+\\/api\\/(board\\/far-team\\/artifacts|operator-asks)$/.test(p.pathname)) return Promise.resolve(Response.json({ artifacts: [], asks: [] }));
                if (!m || p.searchParams.get('state')) return real(u, o);
                const server = m[1], n = ++window.__goalReads, base = Date.UTC(2026, 11, 1);
                const goals = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, board_id: 'far-team', board_label: 'Far team ' + server, title: 'Goal ' + (i + 1) + ' on ' + server + ' read ' + n, state: 'active', done_when: 'Shipped', created_at: new Date(base).toISOString(), updated_at: new Date(base + (server === 'm1' ? 2 : 1) * 3600000 + i * 60000 + n * 1000).toISOString(), rollup: { done: 0, active: 0, blocked: 0, queued: 1, total: 1 } }));
                return Promise.resolve(Response.json({ goals })); }; return true; })()`);
            await ev(`import((window.__coralStatic || '/static/') + 'state.js').then(({ state }) => { state.hub = true; state.servers = window.__computers; return true; })`); // the Hub's two computers, as the Hub's live frames say (team_needs_remote)
            await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('goals')).then(() => true)`);
            await waitFor(`document.querySelectorAll('.goal-decision-card').length === 240`, 'both computers’ 240 goals listed', 15000, `({ cards: document.querySelectorAll('.goal-decision-card').length, reads: window.__goalReads, title: document.querySelector('#group-table-view')?.innerText.slice(0, 300), path: location.pathname, remote: [...new Set((window.__remoteRequests || []).map(r => r.server + r.path))].slice(0, 30) })`);
            const heads = `[...document.querySelectorAll('.goal-decision-card')]`;
            const state = () => ev(`${heads}.slice(0, 6).map(c => ({ key: c.dataset.goalKey, open: c.querySelector('.goal-decision-head').getAttribute('aria-expanded') }))`);
            const before = await state();
            assert.equal(before[0].open, 'true', 'the top goal starts open: ' + JSON.stringify(before));
            assert.equal(before[5].open, 'false', 'the sixth starts folded: ' + JSON.stringify(before));
            const top = before[0].key, sixth = before[5].key;
            const head = key => `document.querySelector('.goal-decision-card[data-goal-key=' + ${JSON.stringify(JSON.stringify(key))} + '] .goal-decision-head')`;
            await ev(`${head(top)}.querySelector('.goal-decision-toggle').click(); ${head(sixth)}.querySelector('.goal-decision-toggle').click(); true`);
            assert.deepEqual(await ev(`[${head(top)}.getAttribute('aria-expanded'), ${head(sixth)}.getAttribute('aria-expanded')]`), ['false', 'true'], 'the person folded the top goal and opened the sixth');
            await shot(`inbox-remote-goal-fold-${width}-before`);
            const readOf = `Number((${head(top)}?.textContent.match(/ read (\\d+)/) || [])[1] || 0)`;
            for (let read = 1; read <= 3; read++) { // the Inbox's own poll reads again with a changed payload and draws again: what wakes it is the Inbox tab's update (inbox_tab.js updateInboxTab -> liveGoals), at most once a second here (globalThis.__coralGoalsMs)
                const was = await ev(readOf);
                await waitFor(`(document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: { countsUnchanged: true } })), ${readOf} > ${was})`, `read ${read} drawn`, 15000, `({ reads: window.__goalReads, top: ${head(top)}?.textContent.slice(0, 80) })`);
                const now = await ev(`[${head(top)}?.getAttribute('aria-expanded'), ${head(sixth)}?.getAttribute('aria-expanded')]`);
                assert.deepEqual(now, ['false', 'true'], `after read ${read} at ${width} the folded goal stays folded and the opened one stays open: ${JSON.stringify(now)}`);
            }
            await shot(`inbox-remote-goal-fold-${width}-after`);
        }
        console.log('PASS inbox_remote_goal_fold_browser');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
