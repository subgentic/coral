// Task #27884 (the Operator on 2.1.53-rc1, the team page's tabs: "This number is bouncing around"). The team page's tab counts hold one number across live updates and change only on a real change:
// - Needs you: a refresh in flight (its read held open here), then a live update, drew '…' or 'N+' until the read came back; the last known number now holds.
// - Goals: the page's poll read one page of 200 goals of every state, oldest first, and counted the open ones among them, while the Goals list reads every page: on a team of 210 finished goals and 30 open
//   ones the tab went 30, 0, 30. The poll now reads the open goals' total (task #27929: one read of the board's state_counts; every page on a Coral without it).
// - Agents: the poll counted live sessions, the Agents list every member not archived; a member with no terminal made the tab go 1, 0, 1. Both use one rule now.
// 20 live updates (Needs you's own event, a held Needs you read, the page's poll) on the Goals tab and on the Agents tab: every chip shows one value; then a new open goal and a new review file move them once.
// Real isolated board (removed afterwards); the review-file count is the only stubbed answer. 1280 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'steady-' + Date.now().toString(36), failures = [];
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const chip = t => `(document.querySelector('#team-tab-${t} .team-tab-count')?.textContent || '').trim()`;
    const seen = () => ev(`(() => { const o = {}; for (const [k, v] of Object.entries(window.__seen)) o[k] = v.slice(); return o; })()`);
    const one = (what, list) => { const kinds = [...new Set(list)]; if (kinds.length !== 1) failures.push(`${what}: the chip showed ${JSON.stringify(list)}`); };
    // one live update of each kind: Needs you's own event; a Needs you read held in flight with a live update meanwhile; the page's poll (a kill re-reads the counts)
    const updates = async (n) => {
        for (let i = 0; i < n; i++) {
            await ev(`document.dispatchEvent(new CustomEvent('coral:needs-updated')); true`);
            await ev(`import((window.__coralStatic||'/static/')+'inbox_sidebar.js').then(m => { window.__needsRead = m.refreshTeamNeedsCount(${JSON.stringify(B)}, true); return true; })`);
            await waitFor(`window.__holds.length > 0`, 'the Needs you read is in flight');
            await ev(`document.dispatchEvent(new CustomEvent('coral:needs-updated')); document.dispatchEvent(new CustomEvent('coral:team-needs-count', { detail: { team: ${JSON.stringify(B)} } })); true`);
            await ev(framesJs(2));
            await ev(`window.__holds.splice(0).forEach(r => r()); window.__needsRead.then(() => true)`);
            const polls = await ev(`window.__polls`);
            await ev(`window.dispatchEvent(new Event('kill')); true`);
            await waitFor(`window.__polls > ${polls}`, 'the page reads its counts again');
            await ev(framesJs(3));
        }
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.ok((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'orch', job_title: 'Orchestrator' })).status < 300);
        // a busy board: 210 finished goals, then 30 open ones (the route answers oldest first, 200 a page)
        const made = await ev(`(async () => {
            const post = (p, b) => fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
            for (let i = 0; i < 210; i += 15) await Promise.all(Array.from({ length: Math.min(15, 210 - i) }, (_, k) => post('/api/board/${B}/goals', { subscriber_id: 'Operator', title: 'Finished ' + (i + k), state: 'active' }).then(g => post('/api/board/${B}/goals/' + g.id + '/close', { subscriber_id: 'Operator', reason: 'done' }))));
            for (let i = 0; i < 30; i++) await post('/api/board/${B}/goals', { subscriber_id: 'Operator', title: 'Open ' + i, state: 'active' });
            const r = await fetch('/api/board/${B}/goals?state=proposed,active,blocked&limit=200').then(r => r.json()); return (r.goals || r).length; })()`);
        assert.equal(made, 30, 'the board has 30 open goals');
        // the stub is in place before the team page's first read, so every Needs you read is the stub's (no race with a real read)
        await Page.addScriptToEvaluateOnNewDocument({ source: `(() => { if (!location.pathname.startsWith('/team/')) return;
                window.__reviews = 2; window.__holds = []; window.__polls = 0;
                const original = window.fetch, json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
                window.fetch = (url, opts) => {
                    const u = new URL(String(url), location.href);
                    if (u.pathname === '/api/team-artifacts' && u.searchParams.get('waiting') === '1' && u.searchParams.get('limit') === '1') // the review-file count: held until the test lets it go
                        return new Promise(r => window.__holds.push(r)).then(() => json({ artifacts: [{ id: 'a'.repeat(64), name: 'Plan.md' }], total: window.__reviews, limit: 1, offset: 0, has_more: window.__reviews > 1 }));
                    const p = original(url, opts);
                    if (((/\\/api\\/board\\/[^/]+\\/goals$/.test(u.pathname) && u.searchParams.get('state')) || (u.pathname === '/api/goals' && u.searchParams.get('board'))) && !u.searchParams.get('cursor')) p.then(() => { window.__polls++; }, () => { window.__polls++; });
                    return p;
                }; })()` });
        const open = async (tab, goals) => {
            await Page.navigate({ url: `${BASE}/team/${B}/${tab}` }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            const known = t => `!document.querySelector('#team-tab-${t} .team-tab-count')?.hasAttribute('data-pending')`;
            await waitFor(`(window.__holds.splice(0).forEach(r => r()), true) && ${chip('goals')} === '${goals}' && /^\\d+$/.test(${chip('needs')}) && ${known('agents')}`, `the ${tab} tab's counts are known`, 20000).catch(async e => {
                const now = await ev(`JSON.stringify(['goals', 'needs', 'agents'].map(t => { const c = document.querySelector('#team-tab-' + t + ' .team-tab-count'); return [t, c?.textContent, c?.hasAttribute('data-pending')]; }))`);
                throw new Error(e.message + ' (chips: ' + now + ')');
            });
            // every value each chip shows from here on
            await ev(`(() => { window.__seen = {}; for (const t of ['goals', 'needs', 'agents']) { const c = document.querySelector('#team-tab-' + t + ' .team-tab-count'); window.__seen[t] = [c.textContent.trim()]; new MutationObserver(() => { const v = c.textContent.trim(); if (window.__seen[t].at(-1) !== v) window.__seen[t].push(v); }).observe(c, { childList: true, characterData: true, subtree: true }); } return true; })()`);
        };
        // the Goals tab (the Operator's shot): Goals, Needs you and Agents hold across 20 live updates
        await open('goals', 30);
        const firstNeeds = await ev(chip('needs')), firstAgents = await ev(chip('agents'));
        await updates(20);
        let s = await seen();
        one('Goals tab: Goals', s.goals); one('Goals tab: Needs you', s.needs); one('Goals tab: Agents', s.agents);
        // a real change moves each once
        await api('POST', `/api/board/${B}/goals`, { subscriber_id: 'Operator', title: 'One more', state: 'active' });
        await ev(`window.__reviews = 3; true`);
        await updates(2);
        s = await seen();
        assert.deepEqual(s.goals, ['30', '31'], 'a new open goal moves Goals once: ' + JSON.stringify(s.goals));
        assert.deepEqual(s.needs, [firstNeeds, String(Number(firstNeeds) + 1)], 'a new review file moves Needs you once: ' + JSON.stringify(s.needs));
        // the Agents tab: its list and the page's poll give the tab one number
        await open('agents', 31);
        await waitFor(`${chip('agents')} === ${JSON.stringify(firstAgents)}`, 'the Agents tab says what the Goals tab said');
        await updates(20);
        s = await seen();
        one('Agents tab: Agents', s.agents); one('Agents tab: Goals', s.goals); one('Agents tab: Needs you', s.needs);
        console.log('PASS team counts steady: goals 31, needs ' + (Number(firstNeeds) + 1) + ', agents ' + firstAgents);
        assert.equal(failures.length, 0, failures.join('\n'));
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
