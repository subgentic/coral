// Task #26825, the Operator on the 2.1.48-rc2 app: "switching back to chat from terminal mode, the terminal button stays highlighted".
// Task #27820, the Operator on v2.1.52: "clicking anywhere on this status bar makes the terminal button turn blue".
// The status bar itself must not take focus or style the Terminal button: clicking empty bar background, status text ("Working…"), or the ctx chip
// leaves the Terminal button unfocused and at rest (no border, no fill, quiet text); clicking ctx opens its popover; only clicking/hovering/focusing
// the Terminal button itself lights or activates it. And Chat -> Terminal -> Chat by every route leaves the face at rest once the pointer is away.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const fs = require('node:fs');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR; // the review's before/after: the line as the Mac app leaves it, back in the chat

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const S = `(window.__coralStatic || '/static/')`;
    const C = `document.getElementById('live-history-messages')`;
    const frames = framesJs(2);
    const problems = [];
    const B = `document.querySelector('#chat-status-bar .chat-status-terminal')`;
    const chat = () => ev(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`);
    const look = () => ev(`(() => { const bar = document.getElementById('chat-status-bar'), b = ${B}, f = [...b.children].find(e => e.getClientRects().length), s = f && getComputedStyle(f), bs = getComputedStyle(b), r = b.getBoundingClientRect();
        const clear = c => c === 'rgba(0, 0, 0, 0)' || c === 'transparent';
        return { face: f?.textContent, rest: !!s && clear(s.borderTopColor) && clear(s.backgroundColor) && s.color === bs.color, kb: b.matches(':focus-visible'), pressed: b.getAttribute('aria-pressed'),
            barFocused: document.activeElement === bar, btnFocused: document.activeElement === b, barTabIndex: bar?.getAttribute('tabindex'),
            popOpen: !!bar?.querySelector('.chat-status-pop'), ctxExpanded: bar?.querySelector('.chat-status-ctx')?.getAttribute('aria-expanded'),
            x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const away = async () => { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); await ev(frames); };
    const clickAt = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await Input.dispatchMouseEvent({ type, x, y, button: 'left', clickCount: 1 }); await ev(frames); };
    const mouse = async () => { const p = await look(); await clickAt(p.x, p.y); };
    const key = async () => { const k = { key: '`', code: 'Backquote', windowsVirtualKeyCode: 192, modifiers: 2 }; await Input.dispatchKeyEvent({ type: 'keyDown', ...k }); await Input.dispatchKeyEvent({ type: 'keyUp', ...k }); };
    const routes = {
        mouse,
        // WebKit's click: simulate focus attempt on the bar ancestor, then the button click
        'webkit click': () => ev(`(() => { document.getElementById('chat-status-bar').focus(); ${B}.click(); return true; })()`),
        'ctrl+`': key,
        'More, Switch view': () => ev(`(() => { const m = document.getElementById('live-view-switch-menu'); if (!m) return false; m.click(); return true; })()`),
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('sl', 'sl', 40, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('sl', 'claude', 'sl-id', 'local'); true`);
            await waitFor(`!!document.getElementById('chat-status-bar') && !!${B} && document.getElementById('capture-wrapper').classList.contains('chat-mode')`, `${w}: the chat and its line`, 8000);
            await ev(`document.head.insertAdjacentHTML('beforeend', '<style>.chat-status-face { transition: none !important; }</style>'); true`); // the face's 0.14 s colour change, read at once

            // Task #27820: set working + ctx 13% so empty bar background, status text and ctx chip are all clickable targets
            await ev(`(async () => {
                const st = (await import(${S} + 'state.js')).state, c = ${C};
                c.dataset.turn = String(Date.now());
                st.liveSessions = [{ ...st.currentSession, working: true, done: false, context_pct: 13, context_window: 200000, model: 'claude-sonnet-4', agent_type: 'claude', name: 'sl' }];
                (await import(${S} + 'chat_status_bar.js')).syncStatusBar(c, st.currentSession);
                await ${frames}; return true;
            })()`);
            await waitFor(`document.querySelector('#chat-status-bar .chat-status-label')?.textContent === 'Working…' && !document.querySelector('#chat-status-bar .chat-status-ctx')?.hidden`, `${w}: Working… and ctx 13% shown`, 8000);
            const pts = await ev(`(() => {
                const bar = document.getElementById('chat-status-bar'), br = bar.getBoundingClientRect();
                const lr = bar.querySelector('.chat-status-label').getBoundingClientRect();
                const cr = bar.querySelector('.chat-status-ctx').getBoundingClientRect();
                const fr = bar.querySelector('.chat-status-facts').getBoundingClientRect();
                return {
                    pad: { x: Math.round(br.left + 4), y: Math.round(br.top + br.height / 2) },
                    gap: { x: Math.round((lr.right + fr.left) / 2), y: Math.round(br.top + br.height / 2) },
                    label: { x: Math.round(lr.left + lr.width / 2), y: Math.round(lr.top + lr.height / 2) },
                    ctx: { x: Math.round(cr.left + cr.width / 2), y: Math.round(cr.top + cr.height / 2) },
                };
            })()`);
            const checkQuiet = (label, l, wantPop = false) => {
                if (l.barTabIndex !== null) problems.push(`${w} ${label}: #chat-status-bar has tabindex=${JSON.stringify(l.barTabIndex)} (should not be focusable)`);
                if (!l.rest || l.barFocused || l.btnFocused) problems.push(`${w} ${label}: Terminal lit or focused (rest=${l.rest}, barFocused=${l.barFocused}, btnFocused=${l.btnFocused})`);
                if (l.popOpen !== wantPop) problems.push(`${w} ${label}: popover open=${l.popOpen}, expected ${wantPop}`);
            };
            for (const [label, pt] of [['empty bar padding', pts.pad], ['empty bar gap', pts.gap], ['status text', pts.label]]) {
                await clickAt(pt.x, pt.y);
                if (SHOTS && label === 'empty bar gap') {
                    const r = await ev(`(() => { const r = document.getElementById('chat-status-bar').getBoundingClientRect(); return { x: r.left, y: r.top - 8, width: r.width, height: r.height + 16, scale: 2 }; })()`);
                    fs.mkdirSync(SHOTS, { recursive: true });
                    fs.writeFileSync(`${SHOTS}/chat-status-bar-click-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: r })).data, 'base64'));
                }
                await away();
                if (!(await chat())) problems.push(`${w} ${label}: click left chat view`);
                checkQuiet(label, await look(), false);
            }
            // Clicking ctx opens its popover without lighting Terminal; clicking empty bar closes it without lighting Terminal
            await clickAt(pts.ctx.x, pts.ctx.y);
            await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-pop')`, `${w}: ctx click opens popover`, 4000);
            await away();
            const withPop = await look();
            if (!(await chat())) problems.push(`${w} ctx click: left chat view`);
            if (withPop.ctxExpanded !== 'true') problems.push(`${w} ctx click: aria-expanded=${withPop.ctxExpanded}, expected true`);
            checkQuiet('ctx chip', withPop, true);
            await clickAt(pts.gap.x, pts.gap.y);
            await away();
            checkQuiet('empty bar after ctx popover', await look(), false);

            // Clear working state before the switch route loop
            await ev(`(async () => { delete ${C}.dataset.turn; (await import(${S} + 'chat_status_bar.js')).syncStatusBar(${C}, T.state.currentSession); await ${frames}; return true; })()`);

            // a phone's tap: simulate WebKit focus attempt + click on the switch button
            const all = mobile ? { tap: routes['webkit click'], 'More, Switch view': routes['More, Switch view'] } : routes;
            for (const [name, go] of Object.entries(all)) {
                for (const [want, face, pressed] of [[false, 'Chat', 'true'], [true, 'Terminal', 'false']]) {
                    if (await go() === false) { problems.push(`${w} ${name}: no route`); break; }
                    await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode') === ${want}`, `${w} ${name}: the ${want ? 'chat' : 'terminal'} view`, 4000);
                    await away();
                    const l = await look();
                    if (l.face !== face || l.pressed !== pressed) problems.push(`${w} ${name}, in the ${want ? 'chat' : 'terminal'}: the switch reads ${JSON.stringify(l.face)} with aria-pressed ${l.pressed}, not ${face} / ${pressed}`);
                    if (!l.rest && !l.kb) problems.push(`${w} ${name}, in the ${want ? 'chat' : 'terminal'}: ${face} still looks selected with the pointer away and no keyboard focus on it (the line has the focus: ${l.barFocused})`);
                    if (SHOTS && want && /webkit|tap/.test(name)) { const r = await ev(`(() => { const r = document.getElementById('chat-status-bar').getBoundingClientRect(); return { x: r.left, y: r.top - 8, width: r.width, height: r.height + 16, scale: 2 }; })()`); fs.mkdirSync(SHOTS, { recursive: true });
                        fs.writeFileSync(`${SHOTS}/chat-status-rest-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: r })).data, 'base64')); }
                    if (await chat() !== want) break;
                }
            }
        }
    } finally { await client.close(); }
    if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
    console.log('PASS chat status rest: bar/text/ctx clicks leave Terminal unfocused and unstyled; ctx opens its popover; Chat -> Terminal -> Chat leaves switch at rest at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
