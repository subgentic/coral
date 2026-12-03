// Task #23917 (UI/UX, from the #23884 review): in a 200 px sidebar an agent row with a held message showed no name at all, only its
// "Message held" chip, and at 290 px the name was cut to "Orchestr…". An agent's name keeps at least 8 characters of room (8ch, or all of
// it when shorter) beside any chip or row button: the chip goes under the name first. Checked with the sidebar at 200 and 290 px and at
// its default width in a 1280 window, at rest and under the mouse (Wake, Restart and Sleep show there), for a held message, a long held
// name, an ended agent and a sleeping one. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const base = o => Object.assign({ name: 'coral-go', display_name: '', agent_type: 'claude', summary: 'Review diff', model: 'claude-opus-5-5', branch: 'main', repo_name: 'coral', working_directory: '/work/coral-project', context_pct: 10, working: false, waiting_for_input: false, not_started: false, stuck: false, sleeping: false, awaiting_user: false, done: false, board_project: 'indent-team', board_unread: 0 }, o);
    const ROWS = [
        base({ session_id: 'h1', display_name: 'Orchestrator', board_unread: 2, skipped_send: { why: 'a prompt is open', what: 'nudge' } }),
        base({ session_id: 'h2', display_name: 'release-engineering-coordinator-4', board_unread: 1, skipped_send: { why: 'a prompt is open', what: 'nudge' } }),
        base({ session_id: 'e1', display_name: 'Frontend Developer', sleeping: true, sleep_reason: 'agent_exited' }),
        base({ session_id: 's1', display_name: 'QA Reviewer Two', sleeping: true }),
    ];
    const read = id => ev(`(() => { const li = document.querySelector('#live-sessions-list .session-group-item[data-session-id="${id}"]'); if (!li) return null; const l = li.querySelector('.session-label'), cs = getComputedStyle(l);
        const wide = t => { const probe = document.createElement('span'); probe.textContent = t; probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:' + cs.font; document.body.append(probe); const w = probe.getBoundingClientRect().width; probe.remove(); return w; }; // the name's whole width, measured apart: a squeezed label reports none
        const ch8 = wide('00000000'), whole = wide(l.textContent.trim()), shown = l.getBoundingClientRect().width, ctl = [...li.querySelectorAll('.session-name-row .chip, .session-name-row > .btn')].filter(c => c.getClientRects().length && getComputedStyle(c).visibility !== 'hidden').map(c => c.textContent.trim());
        return { id: '${id}', text: l.textContent.trim(), shown: Math.round(shown), need: Math.round(Math.min(ch8, whole)), ch8: Math.round(ch8), ctl, rowH: Math.round(li.getBoundingClientRect().height), chipBelow: (c => c ? c.getBoundingClientRect().top >= l.getBoundingClientRect().bottom - 1 : null)(li.querySelector('.session-held-chip')) }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const sw of ['200', '290', '']) {
            const at = `sidebar ${sw || 'default'} px at 1280: `;
            await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-show-model', 'false'); ${sw ? `localStorage.setItem('coral-sidebar-width', '${sw}');` : `localStorage.removeItem('coral-sidebar-width');`} } catch (e) {}` });
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
            await ev(`(async () => { T.state.liveSessions = ${JSON.stringify(ROWS)}; T.render.renderLiveSessions(T.state.liveSessions); return true; })()`);
            await waitFor(`document.querySelectorAll('#live-sessions-list .session-group-item').length >= ${ROWS.length}`, at + 'the rows', 6000);
            const width = await ev(`Math.round(document.querySelector('#live-sessions-list').getBoundingClientRect().width)`);
            if (sw) assert.ok(Math.abs(width - Number(sw)) <= 24, at + 'the sidebar is that wide: ' + width);
            const held = await read('h1');
            assert.deepEqual(held.ctl, ['Message held'], at + 'the held row shows its chip: ' + JSON.stringify(held));
            await shot(`name-room-${sw || 'default'}`);
            for (const id of ROWS.map(r => r.session_id)) {
                const r = await read(id);
                assert.ok(r.shown >= r.need - 1, at + `at rest "${r.text}" keeps 8 characters of room beside ${JSON.stringify(r.ctl)} (task #23917): ` + JSON.stringify(r));
                const p = await ev(`(() => { const b = document.querySelector('#live-sessions-list .session-group-item[data-session-id="${id}"]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 8 }; })()`);
                await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y }); await new Promise(res => setTimeout(res, 150)); // sleep-ok: the hover's buttons draw
                const h = await read(id);
                assert.ok(h.shown >= h.need - 1, at + `under the mouse "${h.text}" keeps 8 characters of room beside ${JSON.stringify(h.ctl)} (task #23917): ` + JSON.stringify(h));
            }
            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 900, y: 700 });
            console.log(`ok ${at}`);
        }
        console.log('PASS an agent name keeps 8 characters of room beside its chip or row buttons at 200, 290 and the default sidebar');
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
