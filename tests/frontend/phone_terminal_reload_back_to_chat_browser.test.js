// Task #27418 (Mobile Beta Tester #27390 item 5): at 390, an agent left on Terminal and the page reloaded had no way back to the chat: the status line with its Chat
// switch is drawn with the chat, which a Terminal view never draws, and the ⋯ menu's Show chat only clicked that missing switch. After a reload in Terminal the line's
// Chat switch is there and works, and so does the ⋯ menu's Show chat; at 1280 the header's icon still switches. Also (same report): the "did not confirm your message"
// line under the composer stays until the send settles or the draft is cleared; an agent list refresh (the terminal is not gone) no longer takes it away.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    const CHAT = `document.getElementById('capture-wrapper')?.classList.contains('chat-mode')`;
    const open = async (w, mobile) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'terminal'); window.__m.add('tr', 'tr', 20, { sleeping: false, agent_type: 'claude' }); window.selectLiveSession('tr', 'claude', 'tr-id', 'local'); true`);
        await waitFor(`!!document.getElementById('capture-wrapper') && !!document.getElementById('live-view-switch-menu')`, `${w}: the live view`, 8000);
        await ev(framesJs(3));
        if (await ev(CHAT)) problems.push(`${w}: the saved Terminal view did not open on the terminal`);
    };
    const tapped = sel => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b || !b.getClientRects().length) return false; const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!hit || !(hit === b || b.contains(hit))) return false; b.click(); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 390: the status line's Chat switch
        await open(390, true);
        try { await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-terminal:not([hidden])')`, '390: the Chat switch on the status line', 4000); } catch { problems.push('390, reloaded in Terminal: no Chat switch on the status line'); }
        if (!await tapped('#chat-status-bar .chat-status-terminal')) problems.push('390: the Chat switch is not on the screen to tap');
        try { await waitFor(CHAT, '390: the switch goes to the chat', 4000); } catch { problems.push('390: the status line switch did not go back to the chat'); }
        if (await ev(`localStorage.getItem('coral-live-view-mode')`) !== 'chat') problems.push('390: the switch back is not saved as Chat');

        // 390: the ⋯ menu's Show chat
        await open(390, true);
        await ev(`document.getElementById('phone-agent-more-btn')?.click(); true`);
        const item = await ev(`(() => { const b = document.querySelector('.phone-agent-menu [data-agent-action="live-view-switch-menu"]'); return b && !b.hidden ? b.textContent.trim() : null; })()`);
        if (item !== 'Show chat') problems.push(`390: the menu offers ${JSON.stringify(item)}, not Show chat`);
        await ev(`document.querySelector('.phone-agent-menu [data-agent-action="live-view-switch-menu"]')?.click(); true`);
        try { await waitFor(CHAT, '390: Show chat goes to the chat', 4000); } catch { problems.push('390: the menu\'s Show chat did nothing'); }

        // 1280: unchanged, the header's icon switches back
        await open(1280, false);
        await ev(`document.getElementById('live-view-switch-icon')?.click(); true`);
        try { await waitFor(CHAT, '1280: the header icon goes to the chat', 4000); } catch { problems.push('1280: the header icon did not go back to the chat'); }

        // the unconfirmed send's line stays through an agent list refresh, and goes when the draft is cleared
        const tg = `import((window.__coralStatic || '/static/') + 'terminal_gone.js')`;
        await ev(`${tg}.then(m => { document.getElementById('command-input').value = 'draft that may not have arrived'; m.reportSendError(window.__coral?.state?.currentSession || { name: 'tr' }, 'The agent did not confirm the message', 'not_confirmed'); return true; })`);
        const SHOWN = `(() => { const b = document.getElementById('composer-error'); return !!b && !b.hidden && /did not confirm/.test(b.textContent); })()`, shown = () => ev(SHOWN);
        if (!await shown()) problems.push('the not-confirmed line was not shown');
        await ev(`${tg}.then(m => { m.syncTerminalGoneHeader(); return true; })`);
        if (!await shown()) problems.push('an agent list refresh (the terminal is not gone) took the not-confirmed line away while the draft is still there');
        await ev(`(() => { const i = document.getElementById('command-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        try { await waitFor(`!${SHOWN}`, 'the line goes with the draft', 2000); } catch { problems.push('clearing the draft left the not-confirmed line up'); }
    } finally { await client.close(); }
    if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
    console.log('PASS phone terminal reload: at 390 after a reload in Terminal the status line\'s Chat switch and the menu\'s Show chat go back to the chat; 1280\'s header icon unchanged; the not-confirmed line stays until the draft is cleared');
})().catch(e => { console.log(e); process.exit(1); });
