// Task #26753, the Operator on the chat's status line (task #26640, mock B): it ran the whole pane's width while the message box sits in the centred column ("This looks
// weird"); "We don't need the task assigned idle, but it should show the working…"; "if people click terminal, they won't know how to get back"; "maybe just show it on hover".
// At 1280, 1680 and 390: the line's left and right edges are the message box's; idle it says nothing, working "Working…", the same 44 px both ways. Terminal shows at
// rest as quiet text and becomes a bordered button on hover, on Tab and on a tap of the line, with no shift (revision 5). In the terminal the same button, in the same place, reads Chat, shows at rest, is
// pressed (aria-pressed) and leads back to the chat where the reader was; the line still says Working… there. CORAL_SCREENSHOT_DIR keeps the shots for the review.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const S = `(window.__coralStatic || '/static/')`;
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(2);
    const problems = [];
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const setWorking = on => ev(`(async () => { const m = await import(${S} + 'pending_messages.js'); const sid = T.state.currentSession.session_id; T.state.liveSessions = [{ session_id: sid, name: 'sl', working: ${on}, done: ${!on}, agent_type: 'claude' }];
        const c = ${C}; if (${on}) c.dataset.turn = String(Date.now()); else delete c.dataset.turn; (await import(${S} + 'chat_status_bar.js')).syncStatusBar(c, T.state.currentSession); await ${frames}; return true; })()`);
    const line = () => ev(`(() => { const b = document.getElementById('chat-status-bar'), p = document.getElementById('command-pane'); if (!b || !b.getClientRects().length) return null;
        const r = b.getBoundingClientRect(), pr = p.getBoundingClientRect(), t = b.querySelector('.chat-status-terminal'), tr = t.getBoundingClientRect(); // not the first button: the hidden shells and context counters come before it (task #26754)
        return { left: r.left, right: r.right, h: r.height, boxLeft: pr.left, boxRight: pr.right, text: b.querySelector('.chat-status-text').textContent, label: [...t.children].filter(e => e.getClientRects().length).map(e => e.textContent).join(''),
            shown: getComputedStyle(t).opacity === '1' && [...t.children].some(e => e.getClientRects().length), bordered: (() => { const p = [...t.children].find(e => e.getClientRects().length); const c = p && getComputedStyle(p).borderTopColor; return !!c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; })(), pill: (() => { const p = [...t.children].find(e => e.getClientRects().length), r = p && p.getBoundingClientRect(); return r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)].join() : ''; })(), pressed: t.getAttribute('aria-pressed'), btn: { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2, w: tr.width, h: tr.height }, chat: document.getElementById('capture-wrapper').classList.contains('chat-mode') }; })()`);
    const moveTo = (x, y) => Input.dispatchMouseEvent({ type: 'mouseMoved', x, y });
    const edges = (at, what, l) => { if (!l) { problems.push(`${at}${what}: no status line`); return; } if (l.boxRight - l.boxLeft > 0 && (Math.abs(l.left - l.boxLeft) > 1 || Math.abs(l.right - l.boxRight) > 1)) problems.push(`${at}${what}: the line runs ${Math.round(l.left)}-${Math.round(l.right)}, the message box ${Math.round(l.boxLeft)}-${Math.round(l.boxRight)}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [1680, 1000, false], [390, 844, true]]) {
            for (const theme of w === 1680 ? ['dark'] : ['dark', 'light']) {
                const at = `${w}-${theme}: `, name = `header-terminal-switch-${w}-${theme}`;
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
                await setTheme(ev, theme);
                await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('sl', 'sl', 150, { sleeping: false }); true`);
                await ev(`window.selectLiveSession('sl', 'claude', 'sl-id', 'local'); true`);
                await waitFor(`${C}.scrollHeight > ${C}.clientHeight * 3 && !!document.getElementById('chat-status-bar')`, at + 'the chat and its line', 8000);
                await moveTo(5, 5); await ev(`document.head.insertAdjacentHTML('beforeend', '<style>.chat-status-face { transition: none !important; }</style>'); true`); // the pill's 0.14 s colour change, read at once

                if (await ev(`!!document.querySelector('#live-view-btn-chat, #live-view-btn-terminal, #live-view-switch, .live-view-toggle')`)) problems.push(`${at}the removed header Chat/Terminal toggle is still in the DOM`);

                // idle: nothing said, the box's edges, 44 px, Terminal hidden at rest
                await setWorking(false);
                const idle = await line(); edges(at, 'idle', idle);
                if (idle && idle.text !== '') problems.push(`${at}idle: the line says ${JSON.stringify(idle.text)}`);
                if (idle && Math.abs(idle.h - 44) > 0.5) problems.push(`${at}idle: the line is ${idle.h} px tall`);
                if (idle && (!idle.shown || idle.bordered || idle.label !== 'Terminal')) problems.push(`${at}idle: at rest Terminal is not quiet text without a border (task #26742 rev 5): ${JSON.stringify({ shown: idle.shown, bordered: idle.bordered, label: idle.label })}`);
                await shot(`${name}-idle-rest`);

                // working: Working…, the same height and edges
                await setWorking(true);
                const work = await line(); edges(at, 'working', work);
                if (work && !/^Working…/.test(work.text)) problems.push(`${at}working: the line says ${JSON.stringify(work.text)}, not Working…`);
                if (work && idle && Math.abs(work.h - idle.h) > 0.5) problems.push(`${at}the line is ${idle.h} px idle and ${work.h} px working`);
                await shot(`${name}-working-rest`);

                // Terminal becomes a button on hover (a mouse) or press (a phone), and on Tab focus (task #27820: tapping the bar itself never lights Terminal)
                if (!mobile) { await moveTo(work.btn.x, work.btn.y); await ev(frames); }
                else { await Input.dispatchMouseEvent({ type: 'mousePressed', x: work.btn.x, y: work.btn.y, button: 'left', clickCount: 1 }); await ev(frames); }
                const over = await line();
                if (!over.shown || !over.bordered) problems.push(`${at}Terminal is not a bordered button on ${mobile ? 'a press' : 'hover'}`);
                if (over.pill !== work.pill) problems.push(`${at}Terminal moved when it became a button: ${work.pill} -> ${over.pill}`);
                if (over.label !== 'Terminal') problems.push(`${at}the button reads ${JSON.stringify(over.label)}, not Terminal`);
                if (mobile && (over.btn.w < 44 || over.btn.h < 44)) problems.push(`${at}Terminal is ${Math.round(over.btn.w)}x${Math.round(over.btn.h)}, under 44 px`);
                if (!mobile && Math.abs(over.right - (over.btn.x + over.btn.w / 2) - 12) > 1) problems.push(`${at}Terminal ends ${Math.round(over.right - (over.btn.x + over.btn.w / 2))} px from the line's end, not 12 as mock B`);
                await shot(`${name}-working-${mobile ? 'tap' : 'hover'}`);
                if (mobile) { await moveTo(5, 5); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: 5, y: 5, button: 'left', clickCount: 1 }); await ev(frames); }
                if (!mobile) {
                    await moveTo(5, 5); await ev(`document.activeElement?.blur(); document.getElementById('command-input').focus(); true`); // Shift+Tab from the message box: the button's keyboard focus
                    await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 }); await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
                    await ev(frames);
                    if (!(await ev(`document.activeElement === document.querySelector('#chat-status-bar .chat-status-terminal')`))) problems.push(`${at}Shift+Tab from the message box does not reach Terminal`);
                    const kb = await line(); if (!kb.bordered || kb.pill !== work.pill) problems.push(`${at}on keyboard focus Terminal is not a bordered button in the same place: ${JSON.stringify({ bordered: kb.bordered, pill: kb.pill, rest: work.pill })}`);
                }

                // Terminal -> the terminal, the same button reads Chat, shows at rest, pressed; the line still says Working…; Chat -> back where the reader was
                await ev(`(() => { const c = ${C}; c.scrollTop = Math.round((c.scrollHeight - c.clientHeight) / 2); c.dispatchEvent(new Event('scroll')); return true; })()`); await ev(frames);
                const top0 = await ev(`${C}.scrollTop`);
                const tb = await line();
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: tb.btn.x, y: tb.btn.y }); await Input.dispatchMouseEvent({ type: 'mousePressed', x: tb.btn.x, y: tb.btn.y, button: 'left', clickCount: 1 }); await Input.dispatchMouseEvent({ type: 'mouseReleased', x: tb.btn.x, y: tb.btn.y, button: 'left', clickCount: 1 });
                await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode')`, at + 'the terminal view', 4000);
                await moveTo(5, 5); await ev(`document.activeElement?.blur(); true`); await ev(frames);
                const term = await line();
                if (!term) problems.push(`${at}terminal view: no status line`);
                else {
                    edges(at, 'terminal view', term);
                    if (term.label !== 'Chat' || !term.shown || term.bordered || term.pressed !== 'true') problems.push(`${at}terminal view: the way back is ${JSON.stringify({ label: term.label, shown: term.shown, bordered: term.bordered, pressed: term.pressed })}, not a shown, pressed Chat, quiet at rest as Terminal is (the Operator 09:11Z)`);
                    if (Math.abs((term.right - term.btn.x) - (tb.right - tb.btn.x)) > 24) problems.push(`${at}terminal view: Chat is not where Terminal was on the line (${Math.round(term.right - term.btn.x)} vs ${Math.round(tb.right - tb.btn.x)} px from its right end; the line follows the message box, full width in the terminal)`);
                    if (!/^Working…/.test(term.text)) problems.push(`${at}terminal view: the line says ${JSON.stringify(term.text)}, not Working…`);
                }
                await shot(`${name}-terminal-view`);
                await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
                await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`, at + 'back to the chat', 4000); await ev(frames);
                const top1 = await ev(`${C}.scrollTop`);
                if (Math.abs(top1 - top0) > 1) problems.push(`${at}back in the chat at scrollTop ${top1}, the reader was at ${top0}`);
                await setWorking(false);
                if (!mobile) {
                    for (const chat of [false, true]) {
                        await ev(`document.activeElement?.blur(); document.body.focus(); true`);
                        await Input.dispatchKeyEvent({ type: 'keyDown', key: '`', code: 'Backquote', windowsVirtualKeyCode: 192, modifiers: 2 });
                        await Input.dispatchKeyEvent({ type: 'keyUp', key: '`', code: 'Backquote', windowsVirtualKeyCode: 192 });
                        await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode') === ${chat}`, 'Ctrl+` switches via status control');
                    }
                    if (!(await ev(`document.activeElement.id === 'command-input'`))) problems.push(`${at}Ctrl+backquote returning to Chat did not focus its message box`);
                }
            }
        }
        // On short landscape phones the line is hidden; More keeps both directions available.
        for (const w of [600, 844]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 390, deviceScaleFactor: 1, mobile: true });
            await ev(frames);
            await waitFor(`!document.getElementById('chat-status-bar').getClientRects().length`, 'landscape gives the status line height back');
            for (const mode of ['terminal', 'chat']) {
                await ev(`document.getElementById('phone-agent-more-btn').click(); true`);
                await waitFor(`!!document.querySelector('[data-agent-action="live-view-switch-menu"]')?.getClientRects().length`, 'More exposes Show ' + mode);
                const label = await ev(`document.querySelector('[data-agent-action="live-view-switch-menu"]').textContent`);
                if (label !== 'Show ' + mode) problems.push(`${w} landscape: More says ${label}, expected Show ${mode}`);
                await ev(`document.querySelector('[data-agent-action="live-view-switch-menu"]').click(); true`);
                await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode') === ${mode === 'chat'}`, 'landscape switches to ' + mode);
            }
            await shot(`header-terminal-switch-${w}-landscape`);
        }
        // A terminal without a transcript has no Chat view to switch to (review follow-up; from chat_status_switch_browser, task #27570).
        for (const w of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 844, deviceScaleFactor: 1, mobile: w < 640 });
            await ev(`T.state.liveSessions.push({ session_id: 'plain-terminal', name: 'Plain terminal', agent_type: 'terminal', server: 'local', status: 'idle' }); window.selectLiveSession('Plain terminal', 'terminal', 'plain-terminal', 'local'); true`);
            await waitFor(`T.state.currentSession?.session_id === 'plain-terminal' && !document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'plain terminal selected');
            await ev(frames);
            if (await ev(`!!document.querySelector('#chat-status-bar .chat-status-terminal')?.getClientRects().length`)) problems.push(`${w}: a plain terminal exposes a Chat status switch without a transcript`);
            await shot(`header-terminal-switch-${w}-plain-terminal`);
        }
    } finally { await client.close(); }
    if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
    console.log('PASS chat status line: in the message box column at 1280, 1680 and 390; idle says nothing, working says Working…, 44 px both; Terminal on hover, Tab or a tap; Chat leads back from the terminal where the reader was');
})().catch(e => { console.error(e); process.exit(1); });
