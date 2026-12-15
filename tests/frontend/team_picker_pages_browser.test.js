// Task #26578: every page that picks a team uses the one shared picker over its select, which stays as the hidden value holder: New agent's Message Board, the Move goal dialog (the picker opens inside the modal),
// the Reef, the Inbox Needs you filter, the Analytics cost page's Team, and the Merges filter. At 1280 and 390, 44 px targets. (The shared picker's own behaviour is team_picker_browser.)
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;
const TEAMS = Array.from({ length: 24 }, (_, i) => ({ board_id: 'raw-id-' + String.fromCharCode(97 + i), board_label: 'Team ' + String.fromCharCode(65 + i) }));
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    // what a select's picker looks like: the button right after it, the select hidden
    const probe = (sel, doc = 'document') => `(() => { const s = ${doc}.querySelector(${JSON.stringify(sel)}); if (!s) return null; const b = s.nextElementSibling, r = s.getBoundingClientRect(); return { btn: !!b && b.classList.contains('team-picker-trigger'), hidden: r.width <= 1, text: b && b.textContent.replace('expand_more', '').trim(), h: b && b.getBoundingClientRect().height, shown: !!b && b.getClientRects().length > 0 }; })()`;
    try {
        await Page.enable(); // the team list is stubbed in every frame (the Reef is a page of its own in a frame)
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\n;(() => { const real = window.fetch.bind(window); window.fetch = (u, o) => /\\/api\\/board\\/projects/.test(String(u && u.url || u)) ? Promise.resolve(new Response(JSON.stringify(${JSON.stringify(TEAMS)}), { status: 200, headers: { 'Content-Type': 'application/json' } })) : real(u, o); })();` });
        for (const [w, hgt, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: hgt, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);

            // Move goal: the picker opens inside the modal dialog, lists names (not ids), and picking enables Move
            await ev(`import((window.__coralStatic || '/static/') + 'goal_operator_dialogs.js').then(m => { m.openMoveGoal({ project: 'raw-id-a', goal: { id: 7, title: 'A goal' }, openTasks: 0, onMoved() {}, onClose() {} }); return true; })`);
            await waitFor(`!!document.querySelector('dialog[open] #goal-move-team + .team-picker-trigger') && document.querySelectorAll('#goal-move-team option').length > 5`, at + 'Move goal: the picker over the team select', 8000);
            check((await ev(probe('#goal-move-team'))).hidden, at + 'Move goal: the native select is hidden');
            await ev(`document.querySelector('#goal-move-team + .team-picker-trigger').click(); true`);
            await waitFor(`!!document.querySelector('dialog[open] .team-picker')`, at + 'Move goal: the picker opens inside the dialog', 5000);
            const names = await ev(`[...document.querySelectorAll('dialog[open] .team-picker-row .team-picker-name')].map(e => e.textContent)`);
            check(names.includes('Team B') && !names.some(n => /^raw-id/.test(n)), at + 'Move goal: team names, never board ids: ' + JSON.stringify(names.slice(0, 3)));
            await ev(`document.querySelector('dialog[open] .team-picker-row[data-key="raw-id-c"]').click(); true`);
            await waitFor(`document.getElementById('goal-move-team').value === 'raw-id-c' && !document.querySelector('dialog[open] .team-picker')`, at + 'Move goal: picking sets the select and closes the picker', 5000);
            await ev(`document.querySelector('dialog[open]').close(); document.querySelector('dialog.goals-dialog')?.remove(); true`);

            // New agent: Message Board
            await ev(`window.showLaunchModal(); window._selectLaunchType('agent'); true`);
            await waitFor(`!!document.querySelector('#launch-board-select + .team-picker-trigger')`, at + 'New agent: the picker over Message Board', 8000);
            const lb = await ev(probe('#launch-board-select'));
            check(lb.hidden && lb.text, at + 'New agent: the select is hidden, the button says what is chosen: ' + JSON.stringify(lb));
            await ev(`window.hideLaunchModal(); true`);

            // Analytics cost page
            await ev(`window.switchNavTab('tokens'); true`);
            await waitFor(`!!document.querySelector('#cost-team + .team-picker-trigger')`, at + 'Analytics: the picker over the cost page Team', 10000);
            const ct = await ev(probe('#cost-team'));
            check(ct.hidden && ct.shown && (!mobile || ct.h >= 43.5), at + 'Analytics: hidden select, a shown button (44 px on a phone; the desktop page bar keeps its 36 px controls): ' + JSON.stringify(ct));

            // Inbox Needs you filter
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`!!document.querySelector('#inbox-needs-team')`, at + 'Inbox: the Needs you Team filter', 10000).catch(() => {});
            const nt = await ev(probe('#inbox-needs-team'));
            check(nt && nt.btn && nt.hidden, at + 'Inbox: the Needs you Team filter is the shared picker: ' + JSON.stringify(nt));

            // Reef: its own page in a frame (opened from the command palette, as reef_browser does)
            const D = "(document.querySelector('#reef-view iframe')?.contentDocument)";
            await ev(`import((window.__coralStatic || '/static/') + 'jump_to.js').then(m => m.openJumpTo('commands')); true`);
            await waitFor(`!!document.getElementById('jump-input')`, at + 'palette ready', 5000);
            await ev(`(() => { const i = document.getElementById('jump-input'); i.value = 'reef'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`[...document.querySelectorAll('#jump-list li')].some(e => e.textContent === 'Reef')`, at + 'the Reef palette result', 5000);
            await ev(`[...document.querySelectorAll('#jump-list li')].find(e => e.textContent === 'Reef').click(); true`);
            await waitFor(`!!${D}?.querySelector('#reef-team + .team-picker-trigger')`, at + 'Reef: the picker over the Team select', 10000);
            const rf = await ev(probe('#reef-team', D));
            check(rf.hidden && rf.shown && rf.text, at + 'Reef: the select is hidden, the button names the team: ' + JSON.stringify(rf));
            check(await ev(`getComputedStyle(${D}.querySelector('#reef-team + .team-picker-trigger .team-picker-caret')).fontFamily.includes('Material Icons') && ${D}.fonts.check('16px "Material Icons"')`), at + 'Reef: the caret is drawn with the icon font, not its name as text');
            await ev(`${D}.querySelector('#reef-team + .team-picker-trigger').click(); true`);
            await waitFor(`!!${D}?.querySelector('.team-picker')`, at + 'Reef: the picker opens in its page', 5000);
            const rn = await ev(`[...${D}.querySelectorAll('.team-picker-row .team-picker-name')].map(e => e.textContent)`);
            check(rn.length >= 20 && rn.includes('Team B') && !rn.some(n => /^raw-id/.test(n)), at + 'Reef: 24 teams, by name: ' + JSON.stringify(rn.slice(0, 3)));
            await ev(`${D}.querySelector('.team-picker-find').value = 'team q'; ${D}.querySelector('.team-picker-find').dispatchEvent(new Event('input', { bubbles: true })); true`);
            check(JSON.stringify(await ev(`[...${D}.querySelectorAll('.team-picker-row .team-picker-name')].map(e => e.textContent)`)) === JSON.stringify(['Team Q']), at + 'Reef: the search narrows 24 teams to the one');
        }
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS the pages that pick a team use the shared picker: Move goal, New agent, Analytics, Inbox Needs you, Reef');
    } finally { await client.close(); }
})().catch(e => { console.log(e.message); process.exitCode = 1; });
