// Cmd+1 to 9 open the top tabs (task #23249, a user's ask relayed by the Operator 2026-11-30): in the Coral app (window.__CORAL_APP__, as coral-app sets it) Cmd+N on a Mac, Ctrl+N elsewhere,
// opens the Nth tab of the bar as it shows (Inbox, Agents, Automations, ...): read from the bar, so a hidden tab shifts the numbers. Not while typing in a field or the terminal.
// Each of the first nine tabs names its key in its tooltip and aria-keyshortcuts, and the shortcut list names Cmd+1-9. In a browser tab (no app) the keys are the browser's own tab keys:
// the page leaves them alone, labels nothing and lists nothing. 1280 px, isolated dev server. (The native menu's own check is the Operator's, in a preview app: never a webview test from here.)
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const sleep = ms => new Promise(r => setTimeout(r, ms)); // sleep-ok: a tab switch draws over frames; a key that must do nothing has no event to wait for
    const CTRL = 2, META = 4;
    const key = (n, modifiers) => Input.dispatchKeyEvent({ type: 'rawKeyDown', key: String(n), code: 'Digit' + n, windowsVirtualKeyCode: 48 + n, modifiers }).then(() => Input.dispatchKeyEvent({ type: 'keyUp', key: String(n), code: 'Digit' + n, windowsVirtualKeyCode: 48 + n, modifiers }));
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const shown = () => ev(`[...document.querySelectorAll('.top-nav-tabs .top-nav-tab')].filter(t => !t.hidden && t.getClientRects().length > 0).map(t => ({ arg: t.dataset.arg, title: t.getAttribute('title'), keys: t.getAttribute('aria-keyshortcuts') }))`);
    const at = () => ev(`document.body.getAttribute('data-nav-tab')`);
    const load = async () => { await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await sleep(500); }; // sleep-ok: the bar settles (badges, a tab shown for this Coral)
    const listRow = async () => { await ev(`import((window.__coralStatic || '/static/') + 'shortcuts.js').then(m => m.showShortcuts()).then(() => true)`);
        await waitFor(`[...document.querySelectorAll('.kbd-row')].length > 5`, 'the shortcut list', 5000);
        const row = await ev(`(() => { const r = [...document.querySelectorAll('.kbd-row')].find(x => /top tabs/i.test(x.textContent)); return r ? r.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`); await sleep(300); // sleep-ok: the dialog closes over frames
        return row; };
    let appScript = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        appScript = (await Page.addScriptToEvaluateOnNewDocument({ source: 'window.__CORAL_APP__ = true;' })).identifier;
        await load();
        const mac = await ev(`/Mac/i.test(navigator.platform)`), MOD = mac ? META : CTRL, word = mac ? 'Cmd' : 'Ctrl', aria = mac ? 'Meta' : 'Control';

        // The app: each key opens its tab, in the bar's order.
        const tabs = await shown();
        check(tabs.length >= 5 && tabs[0].arg === 'hub-inbox' && tabs[1].arg === 'agents', `the bar starts Inbox, Agents: ${JSON.stringify(tabs.map(t => t.arg))}`);
        for (let n = Math.min(9, tabs.length); n >= 1; n--) {
            await ev(`document.activeElement && document.activeElement.blur(); true`);
            await key(n, MOD); await sleep(400); // sleep-ok: the tab switch draws
            check(await at() === tabs[n - 1].arg, `${word}+${n} opens the ${n}th tab (${tabs[n - 1].arg}): at ${await at()}`);
        }
        // Each names its key: tooltip and aria-keyshortcuts.
        await ev(`document.querySelector('.top-nav-tabs .top-nav-tab').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); true`);
        const named = await shown();
        named.slice(0, 9).forEach((t, i) => check(t.keys === `${aria}+${i + 1}` && new RegExp(`\\(${word}\\+${i + 1}\\)$`).test(t.title || ''), `the ${t.arg} tab names ${word}+${i + 1}: ${JSON.stringify(t)}`));
        check(/^(Agents|.*agent)/i.test(named[1].title || ''), `a tab with no tooltip before gets its name with the key: ${named[1].title}`);

        // A hidden tab shifts the numbers: Automations hidden, the key that was its opens the tab after it, and the labels follow once the pointer comes to the bar.
        const autoAt = tabs.findIndex(t => t.arg === 'automations');
        check(autoAt > 0, 'Automations is in the bar');
        if (autoAt > 0) {
            await ev(`document.getElementById('nav-tab-automations').hidden = true; document.querySelector('.top-nav-tabs .top-nav-tab').dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); true`);
            await key(autoAt + 1, MOD); await sleep(400); // sleep-ok: the tab switch draws
            check(await at() === tabs[autoAt + 1].arg, `with Automations hidden, ${word}+${autoAt + 1} opens ${tabs[autoAt + 1].arg}: at ${await at()}`);
            const after = await ev(`(() => { const a = document.getElementById('nav-tab-automations'), b = document.getElementById('nav-tab-${tabs[autoAt + 1].arg}'); return { hidden: a.getAttribute('aria-keyshortcuts'), next: b.getAttribute('aria-keyshortcuts'), nextTitle: b.getAttribute('title') }; })()`);
            check(after.hidden === null && after.next === `${aria}+${autoAt + 1}` && new RegExp(`\\(${word}\\+${autoAt + 1}\\)$`).test(after.nextTitle || ''), `the labels shift with the hidden tab: ${JSON.stringify(after)}`);
            await ev(`document.getElementById('nav-tab-automations').hidden = false; true`);
        }

        // Not while typing: a field and the terminal keep the key.
        await key(2, MOD); await sleep(400); // sleep-ok: the tab switch draws (Agents, where the search box is)
        for (const [what, make] of [['the agent search box', `document.getElementById('agent-search-input')`], ['a text box', `(() => { const t = document.createElement('textarea'); t.id = 'tk-box'; document.body.append(t); return t; })()`],
            ['the terminal', `(() => { const x = document.createElement('div'); x.className = 'xterm'; x.id = 'tk-term'; const t = document.createElement('textarea'); t.className = 'xterm-helper-textarea'; x.append(t); document.body.append(x); return t; })()`]]) {
            const focused = await ev(`(() => { const f = ${make}; if (!f) return false; f.focus(); return document.activeElement === f; })()`);
            const before = await at();
            await key(4, MOD); await sleep(400); // sleep-ok: a key that does nothing has no event to wait for
            check(focused && await at() === before, `${word}+4 does nothing while typing in ${what}: ${JSON.stringify({ focused, before, now: await at() })}`);
        }
        await ev(`document.getElementById('tk-box')?.remove(); document.getElementById('tk-term')?.remove(); true`);

        // The shortcut list names them.
        const row = await listRow();
        check(!!row && row.includes('1-9') && /top tabs/i.test(row), `the shortcut list names ${word}+1-9: ${row}`);

        // A browser tab: the browser's keys, left alone.
        await Page.removeScriptToEvaluateOnNewDocument({ identifier: appScript }); appScript = null;
        await load();
        const plain = await shown();
        check(await ev(`!window.__CORAL_APP__`), 'the browser load has no app flag');
        check(plain.every(t => t.keys === null && !/\((Cmd|Ctrl)\+\d\)$/.test(t.title || '')), `a browser tab names no tab key: ${JSON.stringify(plain.filter(t => t.keys !== null || /\((Cmd|Ctrl)\+\d\)$/.test(t.title || '')))}`);
        await ev(`document.activeElement && document.activeElement.blur(); window.switchNavTab('agents'); true`); await sleep(400); // sleep-ok: the tab switch draws
        await key(4, MOD); await sleep(400); // sleep-ok: a key that does nothing has no event to wait for
        check(await at() === 'agents', `in a browser tab ${word}+4 is the browser's: the page stays on Agents (at ${await at()})`);
        check(await listRow() === null, 'a browser tab lists no tab keys');

        assert.deepEqual(problems, [], 'Cmd+1-9 tab keys:\n  ' + problems.join('\n  '));
        console.log(`PASS ${word}+1-9 open the top tabs in the bar's order in the app (a hidden tab shifts them), not while typing, named on each tab and in the list; a browser tab is left its own keys`);
    } finally {
        try { if (appScript) await Page.removeScriptToEvaluateOnNewDocument({ identifier: appScript }); } catch (e) {}
        try { await client.close(); } catch (e) {}
    }
})().catch(e => { console.error(e); process.exit(1); });
