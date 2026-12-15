// The app Settings dialog has a search box over every section (task #26433; Operator 2026-12-14: 'We also need a search in our
// settings'), the same box as Team settings (settings_search.js, #15058 / #16542): at the header's right on a desktop, under the
// header on a phone. Typing shows the matching rows of every section, each under its section's name; Enter (or a click on a match's
// name) opens that section and puts the focus on the setting; Esc clears; '/' focuses the box. Checked at 1280 and 390, light and
// dark, with 44 px targets on the phone. Drives Chrome over CDP through agent_view_harness.js against an isolated dev server;
// CORAL_SCREENSHOT_DIR keeps a shot of each step.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const key = async (k, code = k, text) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: { Enter: 13, Escape: 27, '/': 191 }[k] || 0, text }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code }); };
    const BOX = `#settings-modal input[type=search][aria-label="Search settings"]`;
    const type = async q => { await ev(`(() => { const i = document.querySelector('${BOX}'); i.focus(); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`); await waitFor(`!document.querySelector('#settings-modal .tsg-search-status').hidden`, `the search answers "${q}" (it loads on the box's first focus)`, 4000); };
    // What the dialog shows: the box and the header, the sections whose rows are on screen with those rows, the status line
    const read = () => ev(`(() => {
        const m = document.getElementById('settings-modal'), i = document.querySelector('${BOX}'), head = m.querySelector('.modal-header'), title = document.getElementById('settings-title');
        const R = e => { if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
        const seen = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
        const sections = [...m.querySelectorAll('.settings-pane')].filter(seen).map(p => ({ id: p.dataset.group, title: seen(p.querySelector('.settings-pane-title')) ? p.querySelector('.settings-pane-title').textContent.trim() : null, rows: [...p.querySelectorAll('.sv-row[data-key], .settings-row')].filter(seen).map(r => (r.querySelector('.sv-label, dt label, dt > span, dt') || r).textContent.trim()) })).filter(s => s.rows.length);
        const status = m.querySelector('.tsg-search-status');
        return { box: R(i), head: R(head), title: R(title), inHead: !!i && head.contains(i), sections, status: seen(status) ? status.textContent.trim() : '', screen: m.dataset.screen || '', over: document.documentElement.scrollWidth - innerWidth, iw: innerWidth, focusRow: document.activeElement?.closest('.sv-row, .settings-row')?.dataset.key || '', focusPane: document.activeElement?.closest('.settings-pane')?.dataset.group || '', focusEl: (document.activeElement?.outerHTML || '').slice(0, 140), open: getComputedStyle(m).display !== 'none' };
    })()`);
    const failures = [];
    const check = (name, ok, detail) => { console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${ok ? '' : ' - ' + detail}`); if (!ok) failures.push(name); };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile, theme] of [[1280, 800, false, 'light'], [1280, 800, false, 'dark'], [390, 844, true, 'light'], [390, 844, true, 'dark']]) {
            const label = `${w}-${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await require('./helpers/wait').bind(ev).coralReady('startup', 'settings');
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            await ev(`(async () => { await window.showSettingsModal(); return true; })()`);
            await waitFor(`getComputedStyle(document.getElementById('settings-modal')).display !== 'none'`, `${label}: Settings`);
            await waitFor(`!!document.querySelector('${BOX}')?.getClientRects().length || !!window.__settingsSearchNone`, `${label}: the search box`, 4000).catch(() => {});
            let s = await read();
            await shot(`settings-search-${label}-open`);
            check(`${label}: Settings has a search box named "Search settings"`, !!s.box, JSON.stringify(s));
            if (!s.box) continue;
            if (!mobile) check(`${label}: the box is at the header's right, on the title's row, as in Team settings (#16542)`, s.inHead && s.box.l > s.title.r && Math.abs((s.box.t + s.box.b) / 2 - (s.title.t + s.title.b) / 2) <= 12 && s.box.w >= 200 && s.box.r <= s.head.r, JSON.stringify(s));
            else check(`${label}: the box is under the 56 px bar (settings_phone_chrome), the list's width, 44 px tall`, !s.inHead && s.head.h <= 57 && s.box.t >= s.head.b - 1 && s.box.h >= 44 && s.box.w >= s.head.w - 48 && s.box.l >= 0 && s.box.r <= s.iw, JSON.stringify(s));
            check(`${label}: nothing is wider than the screen`, s.over <= 0, String(s.over));

            // a word in two sections: both are listed, each under its own name, and nothing else is
            await type('terminal');
            s = await read();
            await shot(`settings-search-${label}-terminal`);
            const all = s.sections.flatMap(x => x.rows);
            check(`${label}: "terminal" lists rows of more than one section`, s.sections.length >= 2, JSON.stringify(s.sections));
            check(`${label}: each section with a match shows its name over its rows`, s.sections.every(x => !!x.title), JSON.stringify(s.sections));
            check(`${label}: Terminal font size is among the matches, and fewer rows than the whole dialog are shown`, all.some(t => /Terminal font size/.test(t)) && all.length < 40, JSON.stringify(s.sections));
            check(`${label}: the status says how many settings match`, /^\d+ settings? match(es)?$/.test(s.status), s.status);
            if (mobile) check(`${label}: on a phone the matches are shown in place of the list of sections`, s.sections.length >= 2 && s.box && s.over <= 0, JSON.stringify(s));

            // a word in one section of another group: Security's telemetry
            await type('telemetry');
            s = await read();
            check(`${label}: "telemetry" finds its row in its own section`, s.sections.length === 1 && s.sections[0].id === 'security', JSON.stringify(s.sections));

            // no match: words, not an empty page
            await type('zzqx nothing');
            s = await read();
            check(`${label}: no match says so`, s.sections.length === 0 && /^No settings match/.test(s.status), JSON.stringify(s));

            // Enter: the first match's section opens and its control has the focus
            await type('scrollback');
            await key('Enter');
            await waitFor(`document.activeElement?.closest('.sv-row')?.dataset.key === 'terminal_scrollback'`, `${label}: Enter puts the focus on Terminal scrollback`, 4000).catch(() => {});
            s = await read();
            await shot(`settings-search-${label}-enter`);
            check(`${label}: Enter opens Appearance with the focus on Terminal scrollback, the search is cleared and the status says where (as in Team settings, #15058)`, s.focusRow === 'terminal_scrollback' && s.focusPane === 'general' && (mobile || /^Opened Appearance: Terminal scrollback$/.test(s.status)) && s.sections.length === 1 && s.sections[0].id === 'general' && (await ev(`document.querySelector('${BOX}').value`)) === '', JSON.stringify(s));

            // a click on a match's name does the same
            if (mobile) await ev(`(() => { const b = document.querySelector('#settings-modal .settings-back'); if (b && b.getClientRects().length) b.click(); return true; })()`);
            await type('telemetry');
            const name = await ev(`(() => { const r = [...document.querySelectorAll('#settings-modal .sv-row[data-key]')].find(r => r.getClientRects().length && /telemetry|usage/i.test(r.textContent)); const l = r && r.querySelector('.sv-label'); if (!l) return null; const b = l.getBoundingClientRect(); return { x: b.left + Math.min(20, b.width / 2), y: b.top + b.height / 2, h: r.getBoundingClientRect().height }; })()`);
            check(`${label}: the match has a name to click`, !!name, 'no label');
            const before = await ev(`document.getElementById('settings-telemetry-enabled')?.checked`);
            if (name) {
                if (mobile) check(`${label}: a match is at least 44 px tall on a phone`, name.h >= 44, String(name.h));
                await Input.dispatchMouseEvent({ type: 'mousePressed', x: name.x, y: name.y, button: 'left', clickCount: 1 });
                await Input.dispatchMouseEvent({ type: 'mouseReleased', x: name.x, y: name.y, button: 'left', clickCount: 1 });
                await waitFor(`document.activeElement?.closest('.settings-pane')?.dataset.group === 'security' && !document.querySelector('${BOX}').value`, `${label}: a click on the name opens Security`, 4000).catch(() => {});
                s = await read();
                check(`${label}: a click on a match's name opens its section with the focus on the setting`, s.focusPane === 'security' && s.focusRow === 'telemetry_enabled' && (mobile || /^Opened Security and privacy: Usage analytics$/.test(s.status)), JSON.stringify(s)); // on a phone the section's screen opens, with its own bar, and the box stays on the list's screen
                check(`${label}: the click on the name did not flip the switch`, (await ev(`document.getElementById('settings-telemetry-enabled')?.checked`)) === before, String(before));
            }

            // Esc clears the box and keeps the dialog open; '/' puts the focus back in the box
            if (mobile) await ev(`(() => { const b = document.querySelector('#settings-modal .settings-back'); if (b && b.getClientRects().length) b.click(); return true; })()`);
            await type('terminal');
            await key('Escape');
            s = await read();
            check(`${label}: Esc clears the search and the dialog stays open`, s.open && !s.status && (await ev(`document.querySelector('${BOX}').value`)) === '', JSON.stringify(s));
            await ev(`(() => { const t = [...document.querySelectorAll('#settings-modal .settings-tab, #settings-modal .settings-back')].find(e => e.getClientRects().length); (t || document.querySelector('#settings-modal .settings-pane:not([hidden])')).focus(); return true; })()`);
            await key('/', 'Slash', '/');
            check(`${label}: '/' puts the focus in the search box`, await ev(`document.activeElement === document.querySelector('${BOX}') && document.querySelector('${BOX}').value === ''`), await ev(`document.activeElement?.outerHTML.slice(0, 120)`));
            await ev(`window.hideSettingsModal?.(true); true`);
        }
        if (failures.length) { console.log(`${failures.length} FAILED`); process.exitCode = 1; } else console.log('PASS settings search');
    } catch (e) { console.error('FAIL', e); process.exitCode = 1; }
    finally { await client.close(); }
})();
