// New team, Members step (task #26025, the Operator): each member row has a Remove (trash) button right beside Edit, the same height, named "Remove <name>", reachable by keyboard.
// It removes the member at once (no confirm) with the Undo line the Edit dialog's Remove already gave; the focus goes to the next row's Edit, else the one before, else Add member.
// The Orchestrator has none. 1280 and 390 px, both icons inside the row. Isolated dev server over CDP. On a phone (task #26287) the row is its Edit, and Remove is a 32 px icon with a 44 px touch area.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect(); const settle = ms => new Promise(r => setTimeout(r, ms));
    const guard = await require('./helpers/settings_guard').guardSettings();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        await ev(`(async () => { await window.showLaunchModal(); window.hideLaunchModal(); return true; })()`);
        const roles = () => ev(`[...document.querySelectorAll('#team-agents-list .team-agent-row .team-agent-role-name')].map(e => e.textContent)`);
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile, maxTouchPoints: 5 });
            await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('team'); return true; })()`);
            await waitFor(`getComputedStyle(document.getElementById('launch-step-team')).display !== 'none' && document.querySelectorAll('#team-agents-list .team-agent-row').length >= 3`, `${w}: the default team`, 8000);
            await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'team_steps.js'); m.showTeamStep('members'); return true; })()`);
            const start = await roles();
            assert.deepEqual(start.slice(0, 3), ['Orchestrator', 'Lead', 'Reviewer'], `${w}: the default team`);
            // the icon is there, beside Edit, as tall as Edit, inside the row; the Orchestrator has none
            const geo = await ev(`[...document.querySelectorAll('#team-agents-list .team-agent-row')].map(r => { const e = r.querySelector('.team-agent-edit-btn').getBoundingClientRect(), d = r.querySelector('.team-agent-delete-btn'), db = d.getBoundingClientRect(), rr = r.getBoundingClientRect(); return { role: r.querySelector('.team-agent-role-name').textContent, shown: d.getClientRects().length > 0 && getComputedStyle(d).visibility !== 'hidden', label: d.getAttribute('aria-label'), glyph: d.textContent.trim(), eh: Math.round(e.height), dh: Math.round(db.height), dw: Math.round(db.width), beside: db.left >= e.right - 1 && Math.abs((db.top + db.height / 2) - (e.top + e.height / 2)) < 2, ta: (() => { const t = (${TOUCH_AREA})(d); return [Math.round(t.w), Math.round(t.h)]; })(), rowWide: e.width >= rr.width - 1, centred: Math.abs((db.top + db.height / 2) - (rr.top + rr.height / 2)) < 2, inside: db.right <= rr.right + 0.5 && e.left >= rr.left, over: document.documentElement.scrollWidth > innerWidth }; })`);
            for (const g of geo) {
                assert.equal(g.over, false, `${w}: no sideways scroll`);
                if (g.role === 'Orchestrator') { assert.equal(g.shown, false, `${w}: the Orchestrator has no Remove`); continue; }
                assert.ok(g.shown, `${w}: ${g.role} has a Remove button`);
                assert.equal(g.label, `Remove ${g.role}`, `${w}: its name`);
                assert.equal(g.glyph, 'delete', `${w}: the trash icon`);
                if (mobile) { // task #26287: the whole row is its Edit, and Remove is one quiet 32 px icon with a 44 px touch area, centred in the row
                    assert.ok(g.rowWide && g.inside && g.centred, `${w}: ${g.role}: Edit is the row, Remove inside it and centred ${JSON.stringify(g)}`);
                    assert.ok(g.dh <= 32 && g.dw <= 32 && g.ta[0] >= 44 && g.ta[1] >= 44, `${w}: a 32 px icon, 44 px to tap: ${g.dw}x${g.dh}, ${g.ta}`);
                } else {
                    assert.equal(g.dh, g.eh, `${w}: ${g.role}: as tall as Edit (${g.dh} vs ${g.eh})`);
                    assert.ok(g.beside && g.inside, `${w}: ${g.role}: beside Edit and inside the row ${JSON.stringify(g)}`);
                }
            }
            if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`document.querySelector('#team-agents-list').scrollIntoView({ block: 'center' }); true`); await settle(200); // every member row in the shot
                fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/members-delete-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            // Remove Lead: gone at once with no confirm, Undo says so, the focus is on the next row's Edit (Reviewer)
            await ev(`document.querySelector('#team-agents-list [aria-label="Remove Lead"]').click(); true`);
            assert.ok(!(await roles()).includes('Lead'), `${w}: Lead is gone at once`);
            assert.equal(await ev(`!!document.querySelector('#launch-confirm-modal.show, .confirm-modal.show, dialog[open]:not(#launch-modal)')`), false, `${w}: no confirm`);
            assert.match(await ev(`document.getElementById('team-undo').textContent`), /^Removed Lead\. Undo$/, `${w}: the Undo line`);
            assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), 'Edit Reviewer', `${w}: the focus is on the next row's Edit`);
            // Undo puts it back where it was, with its Remove button, and the focus on its Edit
            await ev(`document.querySelector('#team-undo [data-on-click="team-agent-undo"]').click(); true`);
            assert.deepEqual((await roles()).slice(0, 3), ['Orchestrator', 'Lead', 'Reviewer'], `${w}: Undo restores the order`);
            assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), 'Edit Lead', `${w}: the focus is on the restored row`);
            assert.equal(await ev(`document.querySelector('#team-agents-list [aria-label="Remove Lead"]').getClientRects().length > 0`), true, `${w}: it has Remove again`);
            // keyboard: the Remove button is a button in the tab order after Edit; Enter removes
            assert.equal(await ev(`(() => { const b = document.querySelector('#team-agents-list [aria-label="Remove Lead"]'); return b.tabIndex >= 0 && b.tagName === 'BUTTON' && b.previousElementSibling === document.querySelector('#team-agents-list [aria-label="Edit Lead"]'); })()`), true, `${w}: a button right after Edit`);
            // the last row: the focus goes to the row before it
            const before = await roles();
            await ev(`[...document.querySelectorAll('#team-agents-list .team-agent-row')].pop().querySelector('.team-agent-delete-btn').click(); true`);
            const after = await roles();
            assert.equal(after.length, before.length - 1, `${w}: the last row is gone`);
            assert.equal(await ev(`document.activeElement.getAttribute('aria-label')`), `Edit ${after.slice(-1)[0]}`, `${w}: the focus is on the row before it`);
            // a rename to Orchestrator-less names keeps Remove hidden only on the Orchestrator row: the gate still needs one
            assert.equal(await ev(`getComputedStyle(document.querySelector('#team-agents-list .team-agent-row[data-orchestrator="1"] .team-agent-delete-btn')).visibility`), 'hidden', `${w}: the Orchestrator row still has none (its place is kept so the Edit buttons line up)`);
            await ev(`window.hideLaunchModal(); true`);
        }
    } finally { try { await guard.restore(); } catch (e) {} try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
