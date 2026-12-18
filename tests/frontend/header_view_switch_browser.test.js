// Task #26822, the Operator (15:52Z): "put the toggle back here, but just for the switch, don't show both. So put the terminal icon when I'm in chat and chat icon when I'm in terminal."
// One icon button in the agent header's icon row, the rightmost of its icons and the last Tab reaches (task #27296, the Operator: it is the one clicked most; Search, Pop out, Bell, then it): in Chat it shows the terminal icon ("Switch to Terminal"), in Terminal the chat icon ("Switch to Chat"); never both,
// no text, the same size as the row's other icons; a click, Enter or Space switches and the focus stays on the button; hidden on a plain terminal (no chat view) and on a phone (that header is one row).
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const Input = client.Input;
    const frames = framesJs(2);
    const problems = [];
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const B = `document.getElementById('live-view-switch-icon')`;
    const checkShortcuts = async target => {
        const controls = await ev(`[document.querySelector('#chat-status-bar .chat-status-terminal'), ${B}, document.getElementById('live-view-switch-menu')]
            .map(b => [b.title, b.getAttribute('aria-keyshortcuts')])`);
        const description = target === 'Terminal' ? 'Terminal view: what the agent sees, live' : 'Chat view: read and send messages';
        const titles = [description, 'Switch to ' + target, 'Show ' + target.toLowerCase()];
        controls.forEach(([title, keys], i) => {
            if (title !== titles[i] + ' (Ctrl+`)' || keys !== 'Control+`') problems.push(titles[i] + ' shortcut: ' + JSON.stringify({ title, keys }));
        });
    };
    const state = () => ev(`(() => { const b = ${B}; if (!b) return null; const r = b.getBoundingClientRect(), cs = getComputedStyle(b), svgs = [...b.querySelectorAll('svg')].filter(s => s.getClientRects().length).map(s => s.getAttribute('class'));
        const find = document.getElementById('chat-find-btn'), fr = find && find.getClientRects().length ? find.getBoundingClientRect() : null, win = document.getElementById('terminal-open-window-link');
        return { shown: b.getClientRects().length > 0, w: Math.round(r.width), h: Math.round(r.height), color: cs.color, svgs, text: b.textContent.trim(), label: b.getAttribute('aria-label'), title: b.title,
            chat: document.getElementById('capture-wrapper').classList.contains('chat-mode'), focused: document.activeElement === b, findW: fr && Math.round(fr.width), findH: fr && Math.round(fr.height),
            findColor: find && getComputedStyle(find).color, afterWindow: !!win && !!(win.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
            // the other icons of the row that are drawn (not the ⋯ or the More menu's switch): every one ends left of it and comes before it in the page, so Tab meets it last
            others: [...b.parentElement.children].filter(e => e !== b && !e.matches('.agent-bar-more, .agent-header-more, .live-view-switch-menu') && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0).map(e => ({ id: e.id || e.className, right: Math.round(e.getBoundingClientRect().right), before: !!(e.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) })),
            left: Math.round(r.left), top: Math.round(r.top) }; })()`);
    const key = async (k, code, vk, text) => { await Input.dispatchKeyEvent({ type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text }); await Input.dispatchKeyEvent({ type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); };
    const open = async (w, h, mobile, type) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('hs', 'hs', 20, { sleeping: false, agent_type: ${JSON.stringify(type)} }); true`);
        await ev(`window.selectLiveSession('hs', ${JSON.stringify(type)}, 'hs-id', 'local'); true`);
        await waitFor(`!!document.getElementById('capture-wrapper') && !!${B}`, `${w} ${type}: the live view`, 8000); await ev(frames);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });

        // 1280, an agent with a chat view
        await open(1280, 900, false, 'claude');
        await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode') && ${B}.getClientRects().length > 0 && !!document.getElementById('chat-status-bar')`, 'the icon and the status line in the chat view', 8000);
        await checkShortcuts('Terminal');
        let s = await state();
        if (!s.shown) problems.push('chat: the icon is not shown');
        if (s.svgs.join() !== 'lvs-to-terminal') problems.push(`chat: shows ${JSON.stringify(s.svgs)}, not the terminal icon alone`);
        if (s.label !== 'Switch to Terminal' || !/^Switch to Terminal/.test(s.title)) problems.push(`chat: label ${JSON.stringify(s.label)}, title ${JSON.stringify(s.title)}`);
        if (s.text !== '') problems.push(`chat: the icon carries text ${JSON.stringify(s.text)}`);
        if (s.findW && (s.w !== s.findW || s.h !== s.findH)) problems.push(`chat: the icon is ${s.w}x${s.h}, the Find icon beside it ${s.findW}x${s.findH}`);
        if (s.findColor && s.color !== s.findColor) problems.push(`chat: colour ${s.color}, the Find icon ${s.findColor}`);
        if (!s.afterWindow) problems.push('chat: the icon does not come after the pop-out link');
        if (s.others.length < 2 || !s.others.every(o => o.right <= s.left + 1 && o.before)) problems.push(`chat: the icon is not the rightmost and last of the row (task #27296): it starts at ${s.left}, the others ${JSON.stringify(s.others)}`);
        await shot('header-switch-1280-chat');

        // a click goes to the terminal; the icon flips; focus stays on it
        await ev(`${B}.focus(); true`);
        await ev(`${B}.click(); true`);
        await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'a click leaves the chat', 4000); await ev(frames);
        await checkShortcuts('Chat');
        s = await state();
        if (s.svgs.join() !== 'lvs-to-chat') problems.push(`terminal: shows ${JSON.stringify(s.svgs)}, not the chat icon alone`);
        if (s.label !== 'Switch to Chat' || !/^Switch to Chat/.test(s.title)) problems.push(`terminal: label ${JSON.stringify(s.label)}, title ${JSON.stringify(s.title)}`);
        if (!s.shown || s.text !== '') problems.push(`terminal: shown ${s.shown}, text ${JSON.stringify(s.text)}`);
        if (!s.focused) problems.push('terminal: the focus left the icon after a click');
        if ((await ev(`localStorage.getItem('coral-live-view-mode')`)) !== 'terminal') problems.push('click: the choice is not saved as Terminal (task #26854: the v2.1.47 toggle saved it)');
        await shot('header-switch-1280-terminal');

        // Enter leads back to the chat, Space to the terminal again; the focus stays
        await ev(`${B}.focus(); true`);
        await key('Enter', 'Enter', 13, '\r');
        await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'Enter goes back to the chat', 4000); await ev(frames);
        s = await state();
        if (s.svgs.join() !== 'lvs-to-terminal' || !s.focused) problems.push(`Enter: icons ${JSON.stringify(s.svgs)}, focused ${s.focused}`);
        if ((await ev(`localStorage.getItem('coral-live-view-mode')`)) !== 'chat') problems.push('Enter: the choice is not saved as Chat');
        await key(' ', 'Space', 32, ' ');
        await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'Space goes to the terminal', 4000); await ev(frames);
        s = await state();
        if (s.svgs.join() !== 'lvs-to-chat' || !s.focused) problems.push(`Space: icons ${JSON.stringify(s.svgs)}, focused ${s.focused}`);
        if ((await ev(`localStorage.getItem('coral-live-view-mode')`)) !== 'terminal') problems.push('Space: the choice is not saved as Terminal');
        // the status line's switch saves it too, both ways (it was the card's one-off Open terminal before)
        await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
        await waitFor(`document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'the status line switch goes back to the chat', 4000);
        if ((await ev(`localStorage.getItem('coral-live-view-mode')`)) !== 'chat') problems.push('status line Chat: the choice is not saved as Chat');
        await ev(`document.querySelector('#chat-status-bar .chat-status-terminal').click(); true`);
        await waitFor(`!document.getElementById('capture-wrapper').classList.contains('chat-mode')`, 'the status line switch goes to the terminal', 4000);
        if ((await ev(`localStorage.getItem('coral-live-view-mode')`)) !== 'terminal') problems.push('status line Terminal: the choice is not saved as Terminal');
        // the choice survives a reload: the agent opens on the terminal
        await Page.reload(); await Page.loadEventFired(); await install();
        await ev(`window.__m.add('hs', 'hs', 20, { sleeping: false, agent_type: 'claude' }); window.selectLiveSession('hs', 'claude', 'hs-id', 'local'); true`);
        await waitFor(`!!document.getElementById('capture-wrapper') && !!${B}`, 'the live view after a reload', 8000); await ev(frames);
        s = await state();
        if (s.chat || s.svgs.join() !== 'lvs-to-chat') problems.push(`after a reload the agent is not on the terminal it was left on: chat ${s.chat}, icons ${JSON.stringify(s.svgs)}`);

        // a plain terminal has no chat view: no icon
        await open(1280, 900, false, 'terminal');
        s = await state();
        if (s && s.shown) problems.push(`a plain terminal shows the icon: ${JSON.stringify(s.svgs)}`);

        // a phone: the header stays one row, without the icon
        await open(390, 844, true, 'claude');
        s = await state();
        if (s && s.shown) problems.push(`390: the icon is drawn in the phone header at top ${s.top}`);
    } finally { await client.close(); }
    if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
    console.log('PASS header view switch: one icon before the pop-out link, terminal icon in Chat and chat icon in Terminal, labels Switch to Terminal/Chat, no text, the row\'s icon size and colour; click, Enter and Space switch with the focus kept; hidden on a plain terminal and on a phone');
})().catch(e => { console.log(e); process.exit(1); });
