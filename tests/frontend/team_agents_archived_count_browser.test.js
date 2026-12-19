// Task #27929 (follow-up to #27884, UI Accessibility and QA Reviewer 2): the Agents tab's number is drawn by two sources, the team page's poll and the Agents list, and both must use one rule,
// with the Archived filter on too. The board's /status answer is stubbed: two free agents, a sleeping one, an offline one whose session did not end, and an archived one (an ended session).
// The tab says 4 (every agent that is not archived) whichever source drew it last, across 20 live updates with the Archived filter on; then a new agent moves it once to 5. 1280 px, real team page.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { pickFilter } = require('./helpers/filter_menu');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'arch-count-' + Date.now().toString(36);
    const chip = `(document.querySelector('#team-tab-agents .team-tab-count')?.textContent || '').trim()`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // in place before the team page's first read, so every /status read is the stub's
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { if (!location.pathname.startsWith('/team/')) return;
            window.__statusReads = 0; window.__extra = 0;
            const original = window.fetch, json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
            const a = (name, availability, more = {}) => ({ name, subscriber_id: name, availability, reason: '', open_tasks: 0, tasks: [], ...more });
            window.fetch = (url, opts) => {
                const u = new URL(String(url), location.href);
                if (u.pathname === '/api/board/${B}/status') {
                    window.__statusReads++;
                    const agents = [a('Free One', 'available', { session_id: 'sid-1' }), a('Free Two', 'available', { session_id: 'sid-2' }), a('Sleeper', 'sleeping', { session_id: 'sid-3' }), a('No Terminal', 'offline'),
                        a('Shelved', 'archived', { ended_session: { session_id: 'sid-5', agent_type: 'claude' } }), ...Array.from({ length: window.__extra }, (_, i) => a('Late ' + i, 'available', { session_id: 'sid-late-' + i }))];
                    return Promise.resolve(json({ agents, summary: { total: agents.length } }));
                }
                return original(url, opts);
            }; })()` });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const sub = await ev(`fetch('/api/board/${B}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'orch', job_title: 'Orchestrator' }) }).then(r => r.status)`);
        assert.ok(sub < 300, 'the board exists: ' + sub);
        await Page.navigate({ url: `${BASE}/team/${B}/agents` }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await waitFor(`${chip} === '4' && [...document.querySelectorAll('#team-panel-agents .ir-row')].filter(r => r.getClientRects().length).length === 4`, 'the Agents tab and its list say 4 (every agent not archived)', 15000);
        await pickFilter(ev, 'archived', '#team-panel-agents');
        await waitFor(`[...document.querySelectorAll('#team-panel-agents .ir-row')].filter(r => r.getClientRects().length).length === 1`, 'the Archived filter shows the archived agent', 8000);
        // every value the tab shows from here on
        await ev(`(() => { const c = document.querySelector('#team-tab-agents .team-tab-count'); window.__seen = [c.textContent.trim()]; new MutationObserver(() => { const v = c.textContent.trim(); if (window.__seen.at(-1) !== v) window.__seen.push(v); }).observe(c, { childList: true, characterData: true, subtree: true }); return true; })()`);
        // a live update: the list reloads and the page reads its counts again, both on a kill
        const updates = async (n) => {
            for (let i = 0; i < n; i++) {
                const reads = await ev('window.__statusReads');
                await ev(`window.dispatchEvent(new Event('kill')); true`);
                await waitFor(`window.__statusReads > ${reads}`, 'a /status read after the update (the list and the page share one in flight)');
                await ev(framesJs(3));
            }
        };
        await updates(20);
        assert.deepEqual(await ev('window.__seen'), ['4'], 'the Agents tab holds one number with the Archived filter on');
        // a real change moves it once
        await ev('window.__extra = 1; true');
        await updates(2);
        assert.deepEqual(await ev('window.__seen'), ['4', '5'], 'a new agent moves the Agents tab once');
        console.log('PASS the Agents tab holds 4 across 20 live updates with the Archived filter on, and moves once to 5');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
