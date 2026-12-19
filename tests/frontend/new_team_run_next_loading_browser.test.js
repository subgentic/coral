// #26328: deleting a board reserves its name until server restart.
const __boardRun = '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
// Task #27957 (follow-up to #27947, QA Reviewer 2 SHOULD 5): while a staged Provider's Model and Thinking lists are loading
// (selects disabled with aria-busy="true" and "Loading…"), Next must wait (disabled + aria-busy="true") so pressing Next cannot
// rush past step 2 with default model/thinking before the new provider's choices arrive. Once the lists arrive — or if Discard
// changes cancels the staged provider — Next re-enables immediately. 1280 and 390, isolated throwaway dev server.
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
    const boards = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}px: `;
            const boardId = `qa-board-27957-${w}${__boardRun}`;
            boards.push(boardId);
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installNT(ev); await stubModels(ev);
            await ev(`(() => {
                const R = window.fetch;
                window.__qa = { launch: [], held: {}, holdTypes: new Set() };
                window.__holdModelType = t => { window.__qa.holdTypes.add(t); return true; };
                window.__releaseModelType = t => {
                    window.__qa.holdTypes.delete(t);
                    const list = window.__qa.held[t] || [];
                    delete window.__qa.held[t];
                    for (const fn of list) fn();
                    return list.length;
                };
                window.fetch = (u, o = {}) => {
                    const url = new URL(String(u), location.origin);
                    if (url.pathname.startsWith('/api/agents/models')) {
                        const t = url.searchParams.get('type') || 'claude';
                        if (window.__qa.holdTypes.has(t)) {
                            return new Promise(resolve => {
                                (window.__qa.held[t] = window.__qa.held[t] || []).push(() => resolve(R(u, o)));
                            });
                        }
                    }
                    if (url.pathname === '/api/sessions/launch-team' && (o.method || 'GET').toUpperCase() === 'POST') {
                        const b = JSON.parse(o.body); window.__qa.launch.push(b);
                        const agents = (b.agents || []).map(a => ({ name: a.name, session_id: 'qa-' + a.name }));
                        return Promise.resolve(new Response(JSON.stringify({ ok: true, board_id: ${JSON.stringify(boardId)}, agents, launched: agents }), { status: 200, headers: { 'content-type': 'application/json' } }));
                    }
                    return R(u, o);
                };
                return true;
            })()`);
            await ev(`localStorage.setItem('coral-recent-dirs', JSON.stringify(['/work/payments-app'])); true`);
            await openNewTeam(ev, waitFor); await settle(300);
            await t.to(2, { name: `run-load-${w}`, folder: '/work/payments-app' }); await settle(400);
            await waitFor(`(() => { const m = document.getElementById('team-set-workers-model'), o = document.getElementById('team-set-orch-model'); return !!m && !!o && [...m.options].some(x => x.value === 'claude-big') && [...o.options].some(x => x.value === 'claude-small'); })()`, at + 'initial Claude model lists loaded', 8000);

            // 1. Hold Codex model fetches and stage Orchestrator Provider -> codex
            await ev(`window.__holdModelType('codex')`);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
            check(await set('team-set-orch-provider', 'codex'), at + 'Orchestrator provider accepts codex');
            await waitFor(`(window.__qa.held.codex || []).length > 0`, at + 'codex model fetch is in flight', 5000);

            const whileLoading = await ev(`(() => {
                const m = document.getElementById('team-set-orch-model'), tk = document.getElementById('team-set-orch-thinking');
                const n = document.getElementById('launch-team-next'), a = document.getElementById('team-runs-apply');
                return {
                    mBusy: !!m?.disabled && m?.getAttribute('aria-busy') === 'true' && /Loading/.test(m?.textContent || ''),
                    tBusy: !!tk?.disabled && tk?.getAttribute('aria-busy') === 'true' && /Loading/.test(tk?.textContent || ''),
                    applyShown: !!a && !a.hidden,
                    nextDisabled: !!n?.disabled,
                    nextBusy: n?.getAttribute('aria-busy'),
                };
            })()`);
            check(whileLoading.mBusy && whileLoading.tBusy && whileLoading.applyShown, at + 'staged Provider shows Loading/aria-busy on Model+Thinking and Apply bar: ' + JSON.stringify(whileLoading));
            check(whileLoading.nextDisabled && whileLoading.nextBusy === 'true', at + 'Next is disabled with aria-busy="true" while staged model list loads: ' + JSON.stringify(whileLoading));

            // Clicking Next (and gate re-syncs or folding Run settings) while the list is loading must keep us on step 2
            await ev(`document.dispatchEvent(new Event('team-workers-changed')); true`);
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return !p.open; })()`);
            const afterFold = await ev(`(() => { const n = document.getElementById('launch-team-next'); return { disabled: !!n?.disabled, busy: n?.getAttribute('aria-busy') }; })()`);
            check(afterFold.disabled && afterFold.busy === 'true', at + 'Next stays disabled+busy after gate sync and folding Run settings while loading: ' + JSON.stringify(afterFold));
            await t.click('button', N.next);
            await settle(300);
            const stillMembers = (await stage()) === 'members';
            check(stillMembers, at + 'clicking Next while staged model list loads does not leave step 2 (got stage=' + (await stage()) + ')');
            if (!stillMembers) {
                await ev(`window.__releaseModelType('codex')`);
                continue;
            }

            // 2. Release Codex model list -> selects populate, Next re-enables while staged Provider remains pending
            await ev(`window.__releaseModelType('codex')`);
            await waitFor(`(() => { const m = document.getElementById('team-set-orch-model'), tk = document.getElementById('team-set-orch-thinking'); return !!m && !m.disabled && !tk.disabled && [...m.options].some(x => x.value === 'codex-big'); })()`, at + 'Codex model list populated', 6000);
            await settle(150);
            const afterLoaded = await ev(`(() => { const n = document.getElementById('launch-team-next'), a = document.getElementById('team-runs-apply'); return { nextDisabled: !!n?.disabled, nextBusy: n?.getAttribute('aria-busy'), applyShown: !!a && !a.hidden }; })()`);
            check(!afterLoaded.nextDisabled && !afterLoaded.nextBusy && afterLoaded.applyShown, at + 'once staged list arrives Next re-enables without aria-busy while staged Provider stays pending: ' + JSON.stringify(afterLoaded));

            // Pick a specific Codex model + thinking now that choices arrived, fold, and click Next
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
            check(await set('team-set-orch-model', 'codex-big'), at + 'Orchestrator model accepts codex-big');
            check(await set('team-set-orch-thinking', 'high'), at + 'Orchestrator thinking accepts high');
            await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (p.open) document.getElementById('team-runs-head').click(); return !p.open; })()`);
            await t.click('button', N.next);
            const reachedStart = await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'start'`, at + 'Next advances to step 3 after list loaded', 6000).then(() => true, () => false);
            check(reachedStart, at + 'clicking Next after list loaded advances to step 3');
            if (!reachedStart) continue;

            // Go Back to step 2 and verify Discard while another provider is loading immediately re-enables Next and ignores stale response
            await ev(`(() => { const b = document.getElementById('launch-team-back'); if (b && b.getClientRects().length) b.click(); else document.querySelector('#launch-step-team .launch-back-btn')?.click(); return true; })()`);
            await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'members'`, at + 'Back to step 2', 5000);
            await settle(300);
            const altProvider = await ev(`(() => { const p = document.getElementById('team-set-workers-provider'); return [...(p?.options || [])].find(o => o.value && o.value !== 'claude' && o.value !== 'codex')?.value || ''; })()`);
            if (altProvider) {
                await ev(`window.__holdModelType(${JSON.stringify(altProvider)})`);
                await ev(`(() => { const p = document.getElementById('team-runs-panel'); if (!p.open) document.getElementById('team-runs-head').click(); return p.open; })()`);
                check(await set('team-set-workers-provider', altProvider), at + 'Workers provider accepts ' + altProvider);
                await waitFor(`(window.__qa.held[${JSON.stringify(altProvider)}] || []).length > 0`, at + altProvider + ' model fetch in flight', 5000);
                const wBusy = await ev(`(() => { const n = document.getElementById('launch-team-next'); return { disabled: !!n?.disabled, busy: n?.getAttribute('aria-busy') }; })()`);
                check(wBusy.disabled && wBusy.busy === 'true', at + 'Next waits while Workers staged provider loads: ' + JSON.stringify(wBusy));
                await ev(`document.getElementById('team-runs-discard').click(); true`);
                await settle(250);
                const afterDiscard = await ev(`(() => { const n = document.getElementById('launch-team-next'), m = document.getElementById('team-set-workers-model'), p = document.getElementById('team-set-workers-provider'), a = document.getElementById('team-runs-apply'); return { nextDisabled: !!n?.disabled, nextBusy: n?.getAttribute('aria-busy'), prov: p?.value, modelDisabled: !!m?.disabled, hasClaudeBig: [...(m?.options || [])].some(o => o.value === 'claude-big'), applyHidden: !!a?.hidden }; })()`);
                check(!afterDiscard.nextDisabled && !afterDiscard.nextBusy && afterDiscard.prov === 'claude' && !afterDiscard.modelDisabled && afterDiscard.hasClaudeBig && afterDiscard.applyHidden, at + 'Discard while loading immediately re-enables Next and restores Claude list: ' + JSON.stringify(afterDiscard));
                await ev(`window.__releaseModelType(${JSON.stringify(altProvider)})`);
                await settle(250);
                const afterStale = await ev(`(() => { const n = document.getElementById('launch-team-next'), m = document.getElementById('team-set-workers-model'); return { nextDisabled: !!n?.disabled, hasClaudeBig: [...(m?.options || [])].some(o => o.value === 'claude-big') }; })()`);
                check(!afterStale.nextDisabled && afterStale.hasClaudeBig, at + 'late stale model response after Discard does not disable Next or clobber Claude models: ' + JSON.stringify(afterStale));
            }

            // 3. Advance to step 3 and verify launch payload carries codex + codex-big applied via Next
            await t.click('button', N.next);
            await waitFor(`document.getElementById('launch-step-team')?.dataset.stage === 'start'`, at + 'advance to step 3 for launch', 5000);
            await fillFirstTask(ev);
            await t.click('button', N.launch);
            await waitFor(`window.__qa.launch.length === 1`, at + 'stubbed launch-team request', 6000);
            const q = await ev(`window.__qa.launch[0]`), by = Object.fromEntries(q.agents.map(a => [a.name, a]));
            check(by.Orchestrator?.agent_type === 'codex' && by.Orchestrator?.model === 'codex-big', at + 'Orchestrator launches on codex + codex-big after waiting for list load: ' + JSON.stringify(by.Orchestrator));
        }
    } finally {
        await removeBoards(ev, boards).catch(() => {});
        await client.close();
    }
    assert.deepEqual(problems, [], 'New team Next waits while staged model list loads:\n  ' + problems.join('\n  '));
    console.log('PASS New team Run settings: Next waits (disabled + aria-busy) while a staged provider model list loads, re-enables on arrival or Discard, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
