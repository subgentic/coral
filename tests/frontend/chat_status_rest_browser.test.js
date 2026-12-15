// Task #26825, the Operator on the 2.1.48-rc2 app: "switching back to chat from terminal mode, the terminal button stays highlighted". In the Mac app (WebKit) a click
// on a button does not focus the button: the focus goes to its nearest focusable ancestor, the status line (tabindex -1, so a tap on a phone shows Terminal), and the
// line's :focus drew the face as a button. Chat -> Terminal -> Chat by every route (a mouse, a WebKit click, a tap at 390, Ctrl+`, More's Switch view): once the view has
// changed and the pointer is away, the face that shows is at rest (no border, no fill) and aria-pressed says the view, unless the keyboard is on the button itself.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const fs = require('node:fs');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR; // the review's before/after: the line as the Mac app leaves it, back in the chat

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const frames = framesJs(2);
    const problems = [];
    const B = `document.querySelector('#chat-status-bar .chat-status-terminal')`;
    const chat = () => ev(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`);
    const look = () => ev(`(() => { const b = ${B}, f = [...b.children].find(e => e.getClientRects().length), s = f && getComputedStyle(f), r = b.getBoundingClientRect();
        const clear = c => c === 'rgba(0, 0, 0, 0)' || c === 'transparent';
        return { face: f?.textContent, rest: !!s && clear(s.borderTopColor) && clear(s.backgroundColor), kb: b.matches(':focus-visible'), pressed: b.getAttribute('aria-pressed'), barFocused: document.activeElement === document.getElementById('chat-status-bar'),
            x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const away = async () => { await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 }); await ev(frames); };
    const mouse = async () => { const p = await look(); for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await Input.dispatchMouseEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 }); };
    const key = async () => { const k = { key: '`', code: 'Backquote', windowsVirtualKeyCode: 192, modifiers: 2 }; await Input.dispatchKeyEvent({ type: 'keyDown', ...k }); await Input.dispatchKeyEvent({ type: 'keyUp', ...k }); };
    const routes = {
        mouse,
        // WebKit's click: the focus goes to the line (its nearest focusable ancestor), then the click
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
            // a phone's tap: the line takes the focus (that shows Terminal), then the button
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
    console.log('PASS chat status rest: after Chat -> Terminal -> Chat by a mouse, a WebKit click, a tap, Ctrl+` and More, the switch is at rest and aria-pressed says the view, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
