// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Task #27947 (beta walks #27941 desktop, #27942 phone): changing Run settings on New team step 2 must not trap Next behind a disabled Apply gate.
// Apply changes and Discard changes remain available inside Run settings, while Next stays enabled and applies any staged Provider, Model, Thinking and Mode
// changes before advancing to step 3 — even when Run settings is folded or Apply is scrolled below the fold on 390 px. A risky Mode still confirms on Next
// (Cancel keeps step 2 with the Mode reverted and focused; Turn on applies and advances). 1280 and 390, isolated throwaway dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installNT, N, T, openNewTeam, stubModels } = require('./helpers/new_team');
const { fillFirstTask } = require('./helpers/first_task');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const t = T(ev, waitFor);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const set = (id, v) => ev(`(() => { const s = document.getElementById(${JSON.stringify(id)}); if (!s || ![...s.options].some(o => o.value === ${JSON.stringify(v)})) return false; s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const stage = () => ev(`document.getElementById('launch-step-team')?.dataset.stage || ''`);
    const modeOf = (a, team) => a.permission_mode || ((String((a.flags || []).join(' ')).match(/--permission-mode[ =](\S+)/) || [])[1]) || ((a.flags || []).includes('--dangerously-skip-permissions') ? 'bypassPermissions' : '') || team;
    const boards = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            const boardId = `qa-board-27947-${w}${__boardRun}`;
            boards.push(boardId);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`(() => { const R = window.fetch; window.__qa = { launch: [] };
                window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                    if (url.pathname === '/api/sessions/launch-team' && (o.method || 'GET').toUpperCase() === 'POST') {
                        const b = JSON.parse(o.body); window.__qa.launch.push(b);
                        const agents = (b.agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name }));
                        return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: ${JSON.stringify(boardId)}, agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } }));
                    }
                    return R(u, o); }; return true; })()`);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await openNewTeam(ev, waitFor); await settle(300);
            await t.to(2, { name: `run-next-${w}`, folder: '/work/payments-app' }); await settle(400);
            await waitFor(`(() => { const m = document.getElementById('team-set-workers-model'), o = document.getElementById('team-set-orch-model'); return !!m && !!o && [...m.options].some(x => x.value === 'claude-big') && [...o.options].some(x => x.value === 'claude-small'); })()`, at + 'model lists loaded', 8000);

            // 1. Open Run settings, change Orchestrator and Workers models, then fold Run settings without clicking Apply
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
            check(await set('team-set-orch-model', 'claude-small'), at + 'Orchestrator model accepts claude-small');
            check(await set('team-set-workers-model', 'claude-big'), at + 'Workers model accepts claude-big');
            await settle(250);
            const staged = await ev(`(() => { const n = document.getElementById('launch-team-next'), r = document.getElementById('team-recap'), a = document.getElementById('team-runs-apply'); return { nextDisabled: !!n?.disabled, nextTitle: n?.title || '', recap: (r?.textContent || '').trim(), applyShown: !!a && !a.hidden }; })()`);
            check(staged.applyShown, at + 'Apply/Discard buttons still show inside Run settings while staged: ' + JSON.stringify(staged));
            check(!staged.nextDisabled && !/Apply or discard/i.test(staged.nextTitle) && !/Apply or discard/i.test(staged.recap), at + 'Next stays enabled with no Apply-first trap: ' + JSON.stringify(staged));

            // Fold Run settings and press Next directly
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return !p.open; })()`);
            await t.click('button', N.next);
            const reachedStart = await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'start'`, at + 'Next applies pending models and advances to step 3', 6000).then(() => true, () => false);
            check(reachedStart, at + 'clicking Next with folded staged models advances to step 3 (got stage=' + (await stage()) + ')');
            if (!reachedStart) continue;

            // Back to step 2: member rows and folded Run settings header both reflect the applied models, and pending bar is cleared
            await ev(`(() => { const b = document.getElementById('launch-team-back'); if (b && b.getClientRects().length) b.click(); else document.querySelector('#launch-step-team .launch-back-btn')?.click(); return true; })()`);
            await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'members'`, at + 'Back to step 2', 5000);
            await settle(400);
            const afterBack = await ev(`(() => ({ applyHidden: !!document.getElementById('team-runs-apply')?.hidden, header: (document.getElementById('team-runs-values')?.textContent || '').trim(), rows: [...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => (r.querySelector('.team-agent-role-name')?.textContent || '') + ' | ' + (r.querySelector('.team-agent-summary')?.textContent || '')) }))()`);
            const rowOf = n => afterBack.rows.find(r => r.startsWith(n)) || '';
            check(afterBack.applyHidden, at + 'pending Apply bar is cleared after Next applied: ' + JSON.stringify(afterBack));
            check(/Small/i.test(rowOf('Orchestrator')) && /Big/i.test(rowOf('Lead')) && /Big/i.test(rowOf('Reviewer')), at + 'member rows took the staged models on Next: ' + JSON.stringify(afterBack.rows));
            check(/Small/i.test(afterBack.header) && /Big/i.test(afterBack.header), at + 'Run settings header reflects applied models (not stale Default): ' + JSON.stringify(afterBack.header));

            // 2. Risky Permission mode staged + folded -> Next pops confirmation; Cancel stays on step 2 and reverts; Turn on applies and advances
            const modeBefore = await ev(`document.getElementById('team-set-workers-mode').value`);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return true; })()`);
            check(await set('team-set-workers-mode', 'bypassPermissions'), at + 'Workers mode accepts bypassPermissions');
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return true; })()`);
            await t.click('button', N.next);
            const askOpen = await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, at + 'Bypass confirmation modal on Next', 5000).then(() => true, () => false);
            check(askOpen && (await stage()) === 'members', at + 'Next with staged Bypass asks for confirmation before leaving step 2');
            if (askOpen) {
                await ev(`document.querySelector('#confirm-modal .modal-actions .btn:not(#confirm-modal-yes)').click(); true`);
                await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display === 'none'`, at + 'confirm modal closes on Cancel', 4000);
                await settle(250);
                const declined = await ev(`({ stage: document.getElementById('launch-step-team')?.dataset.stage, mode: document.getElementById('team-set-workers-mode')?.value, open: !!document.getElementById('team-runs-panel')?.open, focused: document.activeElement?.id || '' })`);
                check(declined.stage === 'members' && declined.mode === modeBefore && declined.open && declined.focused === 'team-set-workers-mode', at + 'declining Bypass stays on step 2, reverts mode, opens Run settings and focuses mode select: ' + JSON.stringify(declined));
            }
            // Now accept Bypass on Next, plus stage Orchestrator Provider -> Codex
            check(await set('team-set-workers-mode', 'bypassPermissions'), at + 'Workers mode accepts bypassPermissions again');
            check(await set('team-set-orch-provider', 'codex'), at + 'Orchestrator provider accepts codex');
            await waitFor(`!document.getElementById('team-set-orch-model').disabled && !document.getElementById('launch-team-next').disabled`, at + 'Codex list loaded before Next', 6000);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return true; })()`);
            await t.click('button', N.next);
            await waitFor(`getComputedStyle(document.getElementById('confirm-modal')).display !== 'none'`, at + 'Bypass confirmation modal on second Next', 5000);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            const advancedAfterConfirm = await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'start'`, at + 'advances to step 3 after confirming Bypass', 6000).then(() => true, () => false);
            check(advancedAfterConfirm, at + 'confirming Bypass on Next applies provider + mode and advances to step 3');
            if (!advancedAfterConfirm) continue;

            // 3. Launch team and verify payload carries all settings applied by Next
            await fillFirstTask(ev);
            await t.click('button', N.launch);
            await waitFor(`window.__qa.launch.length === 1`, at + 'stubbed launch-team request', 6000);
            const q = await ev(`window.__qa.launch[0]`), by = Object.fromEntries(q.agents.map(a => [a.name, a]));
            const teamMode = modeOf({ flags: q.flags });
            check(by.Orchestrator?.agent_type === 'codex', at + 'Orchestrator launches on Codex applied by Next: ' + JSON.stringify(by.Orchestrator));
            check(by.Lead?.model === 'claude-big' && by.Reviewer?.model === 'claude-big', at + 'workers launch with claude-big applied by Next: ' + JSON.stringify([by.Lead, by.Reviewer]));
            check(modeOf(by.Lead, teamMode) === 'bypassPermissions' && modeOf(by.Reviewer, teamMode) === 'bypassPermissions', at + 'workers launch with bypassPermissions confirmed on Next: ' + JSON.stringify([teamMode, by.Lead, by.Reviewer]));
        }
    } finally {
        await removeBoards(ev, boards).catch(() => {});
        await client.close();
    }
    assert.deepEqual(problems, [], 'New team Run settings Next applies pending changes:\n  ' + problems.join('\n  '));
    console.log('PASS New team Run settings: Next stays enabled, applies staged models/provider/mode even when folded, and confirms risky modes at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
