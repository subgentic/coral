// Task #27813 (Gemini Beta Tester, v2.1.52 Team view H1 and H3): Escape on a Teams-view ⋯ menu closes it and gives the focus back to the button that opened it. An agent row's menu opened with
// a click left the focus on its button, outside the menu, so the page's Escape (kbd_areas.js, go back) also ran and sent the focus to the top bar's Agents tab; the team ⋯ menu was reported to stay open.
// Both menus, opened with a click and with Enter, at 1280. Isolated dev server, the harness's stand-in agents.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { framesJs } = require('./helpers/wait');
const { openTeams, keys, clicks } = require('./helpers/teams_keyboard_setup');
(async () => {
    const h = await connect(), { client, ev, waitFor } = h;
    const key = keys(client), click = clicks(client, ev);
    try {
        await openTeams(h);
        const menus = [['the team menu', '.desktop-team-row .desktop-team-tools .sidebar-kebab-btn'], ['an agent row menu', '#live-sessions-list .desktop-team-row .session-group-item[data-session-id] .sidebar-kebab-btn']];
        for (const [what, sel] of menus) {
            for (const how of ['click', 'Enter']) {
                const at = `${what}, opened with ${how}: `;
                await ev(`(document.querySelector(${JSON.stringify(sel)}).closest('.desktop-team-row, .session-group-item').querySelector('button, [tabindex]')?.focus(), true)`);
                if (how === 'click') await click(sel);
                else { await ev(`(document.querySelector(${JSON.stringify(sel)}).focus(), true)`); await key('Enter'); }
                await waitFor(`(() => { const m = document.querySelector(${JSON.stringify(sel)}).nextElementSibling; return m.style.display !== 'none' && getComputedStyle(m).visibility !== 'hidden'; })()`, at + 'open', 4000);
                await key('Escape');
                await ev(framesJs(3));
                const after = await ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}), a = document.activeElement; return { open: [...document.querySelectorAll('.sidebar-kebab-menu')].filter(m => m.style.display !== 'none').length, expanded: b.getAttribute('aria-expanded'), onButton: a === b, focus: (a.id ? '#' + a.id + ' ' : '') + (a.getAttribute('aria-label') || a.textContent.trim()).slice(0, 40) }; })()`);
                assert.equal(after.open, 0, at + 'Escape closes it ' + JSON.stringify(after));
                assert.equal(after.expanded, 'false', at + 'its button says closed ' + JSON.stringify(after));
                assert.ok(after.onButton, at + 'the focus is back on its ⋯ button, not the top bar ' + JSON.stringify(after));
            }
        }
    } finally { await client.close(); }
    console.log('PASS Teams view ⋯ menus: Escape closes the team and agent menus and gives the focus back to their button, opened with a click or Enter');
})().catch(e => { console.error(e); process.exit(1); });
