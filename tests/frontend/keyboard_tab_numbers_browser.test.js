// Cmd+1 to 9 open the top tabs (task #23249, a user's ask relayed by the Operator 2026-11-30): in the Coral app (window.__CORAL_APP__, as coral-app sets it) Cmd+N on a Mac, Ctrl+N elsewhere,
// opens the Nth tab of the bar as it shows (Inbox, Agents, Automations, ...): read from the bar, so a hidden tab shifts the numbers. Not while typing in a field or the terminal, except Cmd on a Mac (task #23277).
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

        // Not while typing: a field and the terminal keep the key (Ctrl off a Mac; a Mac's Cmd works there too, task #23277).
        for (const [what, make] of [['the agent search box', `document.getElementById('agent-search-input')`], ['a text box', `(() => { const t = document.createElement('textarea'); t.id = 'tk-box'; document.body.append(t); return t; })()`],
            ['the terminal', `(() => { const x = document.createElement('div'); x.className = 'xterm'; x.id = 'tk-term'; const t = document.createElement('textarea'); t.className = 'xterm-helper-textarea'; x.append(t); document.body.append(x); return t; })()`]]) {
            await ev(`document.activeElement && document.activeElement.blur(); true`); await key(2, MOD); await sleep(400); // sleep-ok: the tab switch draws (back on Agents, where the search box is)
            const focused = await ev(`(() => { const f = ${make}; if (!f) return false; f.focus(); return document.activeElement === f; })()`);
            const before = await at(), want = mac ? tabs[3].arg : before; // a Mac's Cmd works from a field and the terminal too (task #23277); Ctrl elsewhere does not
            await key(4, MOD); await sleep(400); // sleep-ok: a key that does nothing has no event to wait for
            check(focused && await at() === want, `${word}+4 ${mac ? 'opens the 4th tab' : 'does nothing'} while typing in ${what}: ${JSON.stringify({ focused, before, now: await at() })}`);
        }
        await ev(`document.getElementById('tk-box')?.remove(); document.getElementById('tk-term')?.remove(); true`);

        // The shortcut list names them.
        const row = await listRow();
        check(!!row && row.includes('1-9') && /top tabs/i.test(row), `the shortcut list names ${word}+1-9: ${row}`);

        // On a Mac (task #23277) Cmd+N works from a text box and the terminal too: Cmd+digit types nothing, and Mac apps switch tabs with it. The terminal does not send the key to the agent, and a terminal the
        // new tab hides lets go of the focus. On Windows and Linux Ctrl+N still does nothing in a text box: a terminal program may want it. The OS is the user agent's (Emulation), so both run on any test computer.
        const ua = await ev(`navigator.userAgent`);
        const asOS = async (mac) => { await Emulation.setUserAgentOverride({ userAgent: ua, platform: mac ? 'MacIntel' : 'Win32', userAgentMetadata: { brands: [], fullVersion: '', platform: mac ? 'macOS' : 'Windows', platformVersion: '', architecture: 'x86', model: '', mobile: false } }); await load(); };
        await asOS(true);
        check(await ev(`/Mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform)`), 'the Mac user agent took');
        const box = await ev(`(() => { window.switchNavTab('hub-inbox'); const t = document.createElement('textarea'); t.id = 'tk-msg'; t.style.cssText = 'position:fixed;right:0;bottom:0;width:120px;height:30px;z-index:99999'; document.body.append(t); t.focus(); return document.activeElement === t; })()`);
        await sleep(300); // sleep-ok: the tab switch draws
        await key(2, META); await sleep(400); // sleep-ok: the tab switch draws
        check(box && await at() === tabs[1].arg, `on a Mac Cmd+2 from a focused text box opens the 2nd tab (${tabs[1].arg}): ${JSON.stringify({ box, at: await at() })}`);
        check(await ev(`document.getElementById('tk-msg').value`) === '', 'and types nothing into it');
        await ev(`document.getElementById('tk-msg').remove(); true`);
        // The real terminal (xterm on a fake socket, as terminal_toggle_key_browser sets it up), shown on the Automations tab only (a style keyed on the body's tab), so another tab hides it.
        const setup = await ev(`(async () => { try {
            const st = window.__coralStatic || '/static/', x = await import(st + 'xterm_renderer.js'), { state } = await import(st + 'state.js');
            await (await import(st + 'vendor_loader.js')).loadXterm();
            window.__sent = [];
            class FakeWS { constructor(u) { this.url = String(u); this.readyState = 0; setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen && this.onopen({}); } }, 5); }
                send(d) { window.__sent.push(String(d)); } close() { this.readyState = 3; } addEventListener() {} removeEventListener() {} }
            FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3;
            const RealWS = window.WebSocket; window.WebSocket = function (u, p) { return /\\/ws\\/terminal\\//.test(String(u)) ? new FakeWS(u) : (p === undefined ? new RealWS(u) : new RealWS(u, p)); };
            Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }); window.WebSocket.prototype = RealWS.prototype;
            const css = document.createElement('style'); css.textContent = 'body:not([data-nav-tab="automations"]) #tk-term-host { display: none }'; document.head.append(css);
            const host = document.createElement('div'); host.id = 'tk-term-host'; host.style.cssText = 'position:fixed;left:0;top:0;width:700px;height:400px;z-index:99999;background:#000'; document.body.append(host);
            window.switchNavTab('automations');
            state.currentSession = { name: 't1', type: 'live', session_id: 'sess-t1', agent_type: 'claude' };
            window.__term = x.createTerminal(host); x.connectTerminalWs('t1', 'claude', 'sess-t1', 'local');
            return true; } catch (e) { return String(e && e.stack || e); } })()`);
        check(setup === true, `the terminal is set up: ${setup}`);
        await waitFor(`document.body.getAttribute('data-nav-tab') === 'automations' && (document.getElementById('tk-term-host')?.getClientRects().length || 0) > 0 && !!document.querySelector('#tk-term-host .xterm')`, 'the terminal on the Automations tab', 10000).catch(async () => check(false, `the terminal shows on the Automations tab: ${JSON.stringify(await ev(`(() => { const h = document.getElementById('tk-term-host'); return { tab: document.body.getAttribute('data-nav-tab'), host: !!h, rects: h ? h.getClientRects().length : 0, xterm: !!(h && h.querySelector('.xterm')), kids: h ? h.innerHTML.slice(0, 120) : '' }; })()`))}`));
        await sleep(300); // sleep-ok: the fake socket opens after a few ms
        const inTerm = await ev(`(() => { window.__term.focus(); window.__sent.length = 0; const a = document.activeElement; return !!a && !!a.closest('.xterm') && document.body.getAttribute('data-nav-tab') === 'automations' || { active: a && (a.id || a.className || a.tagName), tab: document.body.getAttribute('data-nav-tab') }; })()`);
        await key(2, META); await sleep(400); // sleep-ok: the tab switch draws
        const sent = await ev(`window.__sent.map(m => { try { return JSON.parse(m).data || ''; } catch (e) { return ''; } }).join('')`);
        check(inTerm === true && await at() === tabs[1].arg, `on a Mac Cmd+2 from the focused terminal opens the 2nd tab (${tabs[1].arg}): ${JSON.stringify({ inTerm, at: await at() })}`);
        check(sent === '', `and the terminal does not send it to the agent: ${JSON.stringify(sent)}`);
        check(await ev(`!(document.activeElement && document.activeElement.closest('.xterm'))`), 'and the terminal, hidden by the new tab, lets go of the focus (the next key is not typed out of sight)');
        await asOS(false);
        const winBox = await ev(`(() => { window.switchNavTab('hub-inbox'); const t = document.createElement('textarea'); t.id = 'tk-msg'; document.body.append(t); t.focus(); return document.activeElement === t; })()`);
        await sleep(300); // sleep-ok: the tab switch draws
        await key(2, CTRL); await sleep(400); // sleep-ok: a key that does nothing has no event to wait for
        check(winBox && await at() === 'hub-inbox', `on Windows Ctrl+2 in a text box does nothing: ${JSON.stringify({ winBox, at: await at() })}`);
        await ev(`document.getElementById('tk-msg').remove(); document.activeElement && document.activeElement.blur(); true`);
        await key(2, CTRL); await sleep(400); // sleep-ok: the tab switch draws
        check(await at() === tabs[1].arg, `and from the page it still opens the 2nd tab: at ${await at()}`);
        await Emulation.setUserAgentOverride({ userAgent: ua });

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
