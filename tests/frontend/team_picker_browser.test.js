// Task #26578 (the Operator: "all of our select team views get very hard to use very quickly. We should show the most recent and active as well as have some search feature"): the one shared team picker.
// A search box focused on open; Active, Recent, All sections; asleep teams labelled in All; the current team marked; names, not board ids; type, arrows, Enter, Esc (Esc closes only the picker); a sheet on a phone;
// 44 px targets. The native <select> stays in the page, hidden, as the value holder. At 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');
const BASE = require('./test_base').BASE;
const T = (id, team, extra) => ({ session_id: id, name: id, agent_type: 'claude', working_directory: '/tmp/' + team, board_project: team, display_name: id, sleeping: false, ...extra });
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = require('./helpers/browser_shot')(Page);
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const key = async (k, code, vk) => { await client.Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD + `\nlocalStorage.setItem('coral-team-picks', JSON.stringify(['delta-idle', 'echo-idle']));` });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const now = Date.now(), iso = ms => new Date(now - ms).toISOString();
            await ev(`(async () => {
                window._coralSetLiveSessions(${JSON.stringify([
                    T('z1', 'zeta-awake', { last_message: { role: 'agent', text: 'x', at: iso(60e3) } }),
                    T('a1', 'alpha-awake', { last_message: { role: 'agent', text: 'x', at: iso(3600e3) } }),
                    T('b1', 'bravo-asleep', { sleeping: true, last_message: { role: 'agent', text: 'x', at: iso(9 * 86400e3) } }),
                    T('c1', 'charlie-asleep', { sleeping: true, last_message: { role: 'agent', text: 'x', at: iso(5 * 86400e3) } }),
                ])});
                window.__tpChanges = 0;
                const m = await import((window.__coralStatic || '/static/') + 'team_picker.js');
                const sel = document.createElement('select'); sel.id = 'tp-sel'; sel.setAttribute('aria-label', 'Team');
                for (const [v, l] of [['', 'Any team'], ['alpha-awake', 'alpha-awake'], ['bravo-asleep', 'bravo-asleep'], ['charlie-asleep', 'charlie-asleep'], ['delta-idle', 'delta-idle'], ['echo-idle', 'echo-idle'], ['foxtrot-idle', 'foxtrot-idle'], ['zeta-awake', 'zeta-awake']]) sel.append(new Option(l, v));
                sel.addEventListener('change', () => window.__tpChanges++);
                const holder = document.createElement('div'); holder.id = 'tp-holder'; holder.style.cssText = 'position:fixed;left:24px;top:120px;z-index:50;background:#222;padding:8px'; holder.append(sel); document.body.append(holder);
                m.enhanceTeamSelect(sel); return true;
            })()`);
            await waitFor(`!!document.querySelector('#tp-holder .team-picker-trigger')`, at + 'the button replaces the select', 8000);
            const btn = await ev(`(() => { const b = document.querySelector('#tp-holder .team-picker-trigger'), s = document.getElementById('tp-sel'), r = s.getBoundingClientRect(); return { text: b.textContent.trim(), area: (${TOUCH_AREA})(b), nativeHidden: r.width <= 1 && getComputedStyle(s).opacity === '0', dbg: [r.width, getComputedStyle(s).opacity, getComputedStyle(s).position, [...document.styleSheets].map(x => x.href).filter(h => /picker/.test(h || '')).join()].join('|') }; })()`);
            check(btn.text.startsWith('Any team'), at + 'the button says the chosen option: ' + JSON.stringify(btn));
            check(btn.area.h >= (mobile ? 43.5 : 35.5), at + 'the button is a field-height target (36 px on a desktop, 44 px on a phone): ' + btn.area.h);
            check(btn.nativeHidden, at + 'the native select stays, hidden: ' + btn.dbg);
            await ev(`document.querySelector('#tp-holder .team-picker-trigger').click(); true`);
            await waitFor(`!!document.querySelector('.team-picker')`, at + 'the picker opens', 5000);
            check(await ev(`document.activeElement === document.querySelector('.team-picker-find')`), at + 'the search box is focused when it opens');
            const sections = await ev(`[...document.querySelectorAll('.team-picker-list > *')].map(e => e.classList.contains('team-picker-section') ? '#' + e.textContent : e.querySelector('.team-picker-name').textContent + (e.querySelector('.team-picker-tag') ? ' (' + e.querySelector('.team-picker-tag').textContent + ')' : ''))`);
            const want = ['Any team', '#Active', 'zeta-awake', 'alpha-awake', '#Recent', 'delta-idle', 'echo-idle', '#All', 'bravo-asleep (Asleep)', 'charlie-asleep (Asleep)', 'foxtrot-idle'];
            check(JSON.stringify(sections) === JSON.stringify(want), at + 'Active (newest first), Recent, All A-Z with asleep labelled: ' + JSON.stringify(sections));
            const area = await ev(`(${TOUCH_AREA})(document.querySelector('.team-picker-row'))`);
            check(area.h >= 43.5, at + 'a row is a 44 px target: ' + area.h);
            if (mobile) {
                const sheet = await ev(`(() => { const b = document.querySelector('.team-picker').getBoundingClientRect(), s = document.querySelector('.team-picker-find').getBoundingClientRect(), r = document.querySelector('.team-picker-row').getBoundingClientRect(); return { bottom: Math.round(b.bottom), width: Math.round(b.width), searchTop: s.top, rowTop: r.top, vh: innerHeight }; })()`);
                check(sheet.bottom === sheet.vh && sheet.width === 390 && sheet.searchTop < sheet.rowTop, at + 'a phone gets a bottom sheet with the search on top: ' + JSON.stringify(sheet));
            }
            await shot(`team-picker-open-${w}`);
            // search: words in any order, one flat list
            await ev(`(() => { const i = document.querySelector('.team-picker-find'); i.value = 'asleep bravo'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            check(JSON.stringify(await ev(`[...document.querySelectorAll('.team-picker-row .team-picker-name')].map(e => e.textContent)`)) === JSON.stringify(['bravo-asleep']), at + 'words match in any order');
            await ev(`(() => { const i = document.querySelector('.team-picker-find'); i.value = 'nothing-like-this'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            check(await ev(`document.querySelector('.team-picker-nomatch')?.textContent`) === 'No team matches', at + 'no match says so');
            // type to filter, Enter picks the first
            await ev(`(() => { const i = document.querySelector('.team-picker-find'); i.value = 'char'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await key('Enter', 'Enter', 13);
            await waitFor(`!document.querySelector('.team-picker')`, at + 'Enter closes the picker', 5000);
            check(await ev(`document.getElementById('tp-sel').value === 'charlie-asleep' && window.__tpChanges === 1`), at + 'Enter picked it: the select has it and fired one change');
            check(await ev(`document.querySelector('#tp-holder .team-picker-trigger').textContent.trim().startsWith('charlie-asleep') && document.activeElement === document.querySelector('#tp-holder .team-picker-trigger')`), at + 'the button shows it and has the focus back');
            // arrows move, the current team is marked
            await ev(`document.querySelector('#tp-holder .team-picker-trigger').click(); true`);
            await waitFor(`!!document.querySelector('.team-picker')`, at + 'opens again', 5000);
            check(await ev(`(() => { const c = document.querySelector('.team-picker-row[aria-selected="true"]'); return !!c && c.dataset.key === 'charlie-asleep' && !!c.querySelector('.team-picker-check'); })()`), at + 'the current team is marked');
            await key('ArrowDown', 'ArrowDown', 40);
            check(await ev(`document.activeElement?.classList.contains('team-picker-row')`), at + 'ArrowDown moves from the search to a row');
            await key('ArrowUp', 'ArrowUp', 38);
            check(await ev(`document.activeElement === document.querySelector('.team-picker-find')`), at + 'ArrowUp from the first row goes back to the search');
            // Esc closes only the picker: here the picker is inside an open modal dialog, which stays
            await key('Escape', 'Escape', 27);
            await waitFor(`!document.querySelector('.team-picker')`, at + 'Esc closes the picker', 5000);
            await ev(`import((window.__coralStatic || '/static/') + 'team_picker.js').then(m => { const d = document.getElementById('tp-dlg') || (() => { const d = document.createElement('dialog'); d.id = 'tp-dlg'; d.style.cssText = 'padding:24px'; const s = document.createElement('select'); s.id = 'tp-sel2'; for (const [v, l] of [['', 'Any team'], ['alpha-awake', 'alpha-awake'], ['zeta-awake', 'zeta-awake']]) s.append(new Option(l, v)); d.append(s); document.body.append(d); m.enhanceTeamSelect(s); return d; })(); if (!d.open) d.showModal(); return true; })`);
            await waitFor(`!!document.querySelector('#tp-dlg .team-picker-trigger')`, at + 'a picker button inside a modal dialog', 5000);
            await ev(`document.querySelector('#tp-dlg .team-picker-trigger').click(); true`);
            await waitFor(`!!document.querySelector('#tp-dlg .team-picker')`, at + 'the picker opens inside the dialog (it would be behind it on the body)', 5000);
            await key('Escape', 'Escape', 27);
            await waitFor(`!document.querySelector('.team-picker')`, at + 'Esc closes the picker in the dialog', 5000);
            check(await ev(`document.getElementById('tp-dlg').open`), at + 'Esc closed only the picker: the dialog is still open');
            await ev(`document.getElementById('tp-dlg').close(); document.getElementById('tp-dlg').remove(); document.getElementById('tp-holder').remove(); true`);
        }
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS the shared team picker: search, Active/Recent/All, marked current, keyboard, Esc, sheet, 44 px at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.log(e.message); process.exitCode = 1; });
