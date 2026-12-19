// Task #23917 (UI/UX, from the #23884 review): in a 200 px sidebar an agent row with a held message showed no name at all, only its
// "Message held" chip, and at 290 px the name was cut to "Orchestr…". An agent's name keeps at least 8 characters of room (8ch, or all of
// it when shorter) beside any chip or row button: the chip goes under the name first. Checked with the sidebar at 200 and 290 px and at
// its default width in a 1280 window, and on a 700 px touch screen (a phone draws cards, task #24652), at rest and under the mouse (Wake, Restart and Sleep show there), for a held
// message, a long held name, an ended agent and a sleeping one. Drives Chrome over CDP through agent_view_harness.js.
// Task #23949 (UI/UX's SHOULD on #23917): a row whose chip wraps under the name keeps the same gap to the next row as any row (the Ended
// chip hung over the row below), its time stays on the name's line, and a cut name uses all the room the wrapped chip left.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Review diff', model: 'claude-opus-5-5', branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: 'indent-team', board_unread: 0 }, o);
    const ROWS = [
        base({ session_id: 'h1', display_name: 'Orchestrator', board_unread: 2, staleness_seconds: 360, skipped_send: { why: 'a prompt is open', what: 'nudge' } }),
        base({ session_id: 'h2', display_name: 'release-engineering-coordinator-4', board_unread: 1, staleness_seconds: 2400, skipped_send: { why: 'a prompt is open', what: 'nudge' } }),
        base({ session_id: 'e1', display_name: 'Frontend Developer', sleeping: true, sleep_reason: 'agent_exited', staleness_seconds: 2400 }),
        base({ session_id: 's1', display_name: 'QA Reviewer Two', sleeping: true, staleness_seconds: 43200 }),
    ];
    const read = (L, id) => ev(`(() => { const li = document.querySelector('${L} .session-group-item[data-session-id="${id}"]'); if (!li) return null; const l = li.querySelector('.session-label'), cs = getComputedStyle(l), row = li.querySelector('.session-name-row');
        const wide = t => { const probe = document.createElement('span'); probe.textContent = t; probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + cs.font; document.body.append(probe); const w = probe.getBoundingClientRect().width; probe.remove(); return w; }; // the name's whole width, measured apart: a squeezed label reports none
        const seen = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().height > 0;
        const ch8 = wide('00000000'), whole = wide(l.textContent.trim()), lb = l.getBoundingClientRect(), rb = row.getBoundingClientRect(), b = li.getBoundingClientRect();
        const ctl = [...li.querySelectorAll('.session-name-row .chip, .session-name-row > .btn, .session-name-row > .terminal-gone-chip')].filter(seen).map(c => c.textContent.trim());
        const t = row.querySelector(':scope > .session-time'), tb = t && seen(t) ? t.getBoundingClientRect() : null;
        const inner = [...li.querySelectorAll('.session-info *')].filter(e => seen(e) && e.getBoundingClientRect().width > 0 && !e.closest('.session-tooltip, .menu, [role=menu]'));
        const low = Math.max(...inner.map(e => e.getBoundingClientRect().bottom));
        const onLine1 = [...row.children].filter(e => e !== l && e.getClientRects().length && getComputedStyle(e).position !== 'absolute' && Math.abs(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2 - (lb.top + lb.height / 2)) < 6);
        const next = onLine1.filter(e => e.getBoundingClientRect().left >= lb.right - 1).sort((x, y) => x.getBoundingClientRect().left - y.getBoundingClientRect().left)[0], room = next ? next.getBoundingClientRect().left - parseFloat(getComputedStyle(next).marginLeft) - 6 - lb.right : rb.right - lb.right; // the free space after the name on its line: the next item's edge less its margin and the row's 6 px gap
        return { id: '${id}', text: l.textContent.trim(), shown: Math.round(lb.width), need: Math.round(Math.min(ch8, whole)), whole: Math.round(whole), ctl, rowH: Math.round(b.height),
            padBelow: Math.round(b.bottom - low), time: tb ? { text: t.textContent.trim(), line1: Math.abs(tb.top + tb.height / 2 - (lb.top + lb.height / 2)) < 6, insideRight: tb.right <= rb.right + 1 } : null, spare: Math.round(room),
            
            chipBelow: (c => c ? c.getBoundingClientRect().top >= lb.bottom - 1 : null)(li.querySelector('.session-held-chip')) }; })()`);
    const check = (at, r, how, mobile) => {
        const say = ' ' + JSON.stringify(r);
        assert.ok(r.shown >= r.need - 1, at + `${how} "${r.text}" keeps 8 characters of room beside ${JSON.stringify(r.ctl)} (task #23917):` + say);
        assert.ok(r.padBelow >= (how === 'at rest' ? 5 : 2), at + `${how} "${r.text}" keeps its 6 px gap to the next row: nothing of it hangs past its own box (task #23949; under the mouse the ⋯ draws 3 px past the 16 px it takes, #9332):` + say);
        if (r.time) assert.ok(r.time.line1 && r.time.insideRight, at + `${how} "${r.text}"'s time stays on the name's line, at the right (task #23949):` + say);
        if (!mobile && r.shown < r.whole - 1) assert.ok(r.spare <= 2, at + `${how} the cut name "${r.text}" uses the room left on its line (task #23949):` + say);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, L, sw] of [[1280, 800, false, '#live-sessions-list', '200'], [1280, 800, false, '#live-sessions-list', '290'], [1280, 800, false, '#live-sessions-list', ''], [700, 900, true, '#mobile-session-list', '']]) { /* touch rows at 700 px: at 600 px and narrower the phone draws cards (task #24652; phone_agents_cards checks them) */
            const at = mobile ? 'touch 700 px: ' : `sidebar ${sw || 'default'} px at 1280: `, tag = mobile ? '700' : (sw || 'default');
            await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', 'false'); ${sw ? `localStorage.setItem('coral-sidebar-width', '${sw}');` : `localStorage.removeItem('coral-sidebar-width');`} } catch (e) {}` });
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            if (mobile) await ev(`import((window.__coralStatic || '/static/') + 'mobile.js').then(m => { m.syncMobileAgentList(); return true; })`);
            // Desktop Teams (#27886) folds teams and Sleeping rows by default; expand them when present (compatible with isPhoneLayout() at 700px).
            await waitFor(`!!document.querySelector('${L} .desktop-team-fold[data-team="indent-team"]') || document.querySelectorAll('${L} .session-group-item').length >= ${ROWS.length}`, at + 'indent-team or rows', 6000);
            await ev(`(() => { const f = document.querySelector('${L} .desktop-team-fold[data-team="indent-team"][aria-expanded="false"]'); if (f) f.click(); const s = document.querySelector('${L} .sleeping-summary-row > button[aria-expanded="false"]'); if (s) s.click(); document.activeElement?.blur(); return true; })()`);
            await waitFor(`document.querySelectorAll('${L} .session-group-item').length >= ${ROWS.length}`, at + 'the rows', 6000);
            if (sw) { const width = await ev(`Math.round(document.querySelector('${L}').getBoundingClientRect().width)`); assert.ok(Math.abs(width - Number(sw)) <= 24, at + 'the sidebar is that wide: ' + width); }
            const held = await read(L, 'h1');
            if (!mobile) assert.deepEqual(held.ctl, ['Message held'], at + 'the held row shows its chip: ' + JSON.stringify(held)); // a phone says a state in a line under the name, no pill (#10691)
            await shot(`name-room-${tag}`);
            for (const id of ROWS.map(r => r.session_id)) {
                check(at, await read(L, id), 'at rest', mobile); // a phone's row has no chip to wrap (no pills, #10691) and keeps its own spacer
                if (mobile) continue; // a phone has no hover; Wake is in its More menu too
                const p = await ev(`(() => { const b = document.querySelector('${L} .session-group-item[data-session-id="${id}"]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 8 }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await new Promise(res => setTimeout(res, 150)); // sleep-ok: the hover's buttons draw
                check(at, await read(L, id), 'under the mouse');
                if (id === 'h1') {
                    const measured = await read(L, id);
                    const mutant = { ...measured, shown: Math.max(measured.need, measured.whole - 2), spare: 40 };
                    assert.throws(() => check(at, mutant, 'under the mouse'), /cut name.*uses the room left/, 'reject a cut hovered name with 40 px spare');
                    console.log('PASS mutant: hovered cut name with 40 px spare is rejected');
                }
                if (id === 'e1') await shot(`name-room-${tag}-hover-ended`);
            }
            if (!mobile) await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 700 });
            console.log(`ok ${at}`);
        }
        console.log('PASS an agent name keeps 8 characters of room beside its chip or row buttons, and a wrapped chip keeps the row gap, at 200, 290, the default sidebar and a 700 px touch screen');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
