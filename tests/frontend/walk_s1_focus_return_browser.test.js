// Task #26953 S1: Esc closes the coral:// link menu returning focus to the link that opened it (not
// <body>); the preview opened from it stays open on Esc (the Operator's rule on task #27229 item 7: Esc in
// a chat preview closes only its comments) and its tab's Close button returns focus to that link (task
// #27364); closing the Asleep teams fold with Space keeps focus on the fold button.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, nextFrame } = require('./helpers/wait');
const { H3, STUB } = require('./helpers/artifact_versions_stub');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const { Input } = client;
    const pressKey = async (key, code, vk) => {
        await Input.dispatchKeyEvent({ type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk });
        await Input.dispatchKeyEvent({ type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
    };
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({
            source: PRELOAD + `\nlocalStorage.setItem('coral-desktop-agent-view', 'teams'); localStorage.setItem('coral-group-team', 'true'); localStorage.removeItem('coral-teams-show-all');`
        });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 844, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await ev(STUB);

        // Seed awake team + all-asleep team, with both markdown link and bare coral:// link in chat
        await ev(`(() => {
            window.__m.agents = {};
            const a = window.__m.add('focus-agent', 'F', 0, { sleeping: false, board_project: 'alpha', board_is_orchestrator: true, display_name: 'Orchestrator' });
            a.msgs = [{ type: 'assistant', text: '[Plan doc](coral://artifacts/${H3}) and bare coral://artifacts/${H3}' }];
            window.__m.add('bravo-orch', 'B', 1, { sleeping: true, board_project: 'bravo', board_is_orchestrator: true, display_name: 'Orchestrator' });
            T.state.liveSessions = Object.values(window.__m.agents).map(x => ({ ...window.__m.entry(x) }));
            T.render.renderLiveSessions(T.state.liveSessions);
            return true;
        })()`);
        await select('focus-agent');
        await ev(`(async () => { T.liveChat.showChatView(); await T.liveChat.refreshLiveHistory(); return true; })()`);
        await waitFor(`document.querySelectorAll('#live-history-messages .chat-file-ref').length >= 2`, 'chat links rendered', 8000);

        // 1a. Esc closes coral:// link menu (anchor) -> focus returns to that link, not body
        await ev(`document.querySelector('#live-history-messages a.chat-file-ref').click(); true`);
        await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`, 'file menu opens for anchor', 5000);
        await pressKey('Escape', 'Escape', 27);
        await waitFor(`!document.querySelector('.chat-file-menu')`, 'file menu closes on Esc', 4000);
        const afterMenuAnchor = await ev(`(() => {
            const a = document.activeElement;
            const link = document.querySelector('#live-history-messages a.chat-file-ref');
            return { tag: a?.tagName, same: a === link };
        })()`);
        assert.equal(afterMenuAnchor.same, true, 'Esc on coral:// anchor menu must return focus to the anchor: ' + JSON.stringify(afterMenuAnchor));

        // 1b. Esc closes coral:// link menu (bare span) -> focus returns to that bare link, not body
        await ev(`document.querySelector('#live-history-messages span.chat-file-ref').click(); true`);
        await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`, 'file menu opens for bare span', 5000);
        await pressKey('Escape', 'Escape', 27);
        await waitFor(`!document.querySelector('.chat-file-menu')`, 'bare file menu closes on Esc', 4000);
        const afterMenuBare = await ev(`(() => {
            const a = document.activeElement;
            const span = document.querySelector('#live-history-messages span.chat-file-ref');
            return { tag: a?.tagName, same: a === span };
        })()`);
        assert.equal(afterMenuBare.same, true, 'Esc on bare coral:// menu must return focus to the bare ref: ' + JSON.stringify(afterMenuBare));

        // 2. Open preview from coral:// link menu -> Esc leaves it open (the Operator's rule on task #27229
        //    item 7) -> its tab's Close button closes it -> focus returns to the link, not body (task #27364)
        await ev(`document.querySelector('#live-history-messages a.chat-file-ref').click(); true`);
        await waitFor(`!!document.querySelector('.chat-file-menu [data-action="preview"]')`, 'file menu opens before preview', 5000);
        await ev(`document.querySelector('.chat-file-menu [data-action="preview"]').click(); true`);
        await waitFor(`document.querySelector('#preview-body')?.textContent.includes('Release plan')`, 'preview opens', 10000);
        await nextFrame(ev);
        await ev(`document.querySelector('#preview-pane .preview-tab.active .preview-tab-close')?.focus(); true`);
        await pressKey('Escape', 'Escape', 27);
        await nextFrame(ev); await nextFrame(ev);
        const afterEsc = await ev(`(() => {
            const pane = document.getElementById('preview-pane');
            return { open: !!pane.getClientRects().length, tab: !!pane.querySelector('.preview-tab.active'),
                     body: !!document.querySelector('#preview-body')?.textContent.includes('Release plan'),
                     focus: document.activeElement?.className || document.activeElement?.tagName };
        })()`);
        assert.ok(afterEsc.open && afterEsc.tab && afterEsc.body, 'Esc in a chat preview with its comments closed must leave the preview and its tab open: ' + JSON.stringify(afterEsc));
        await ev(`document.querySelector('#preview-pane .preview-tab.active .preview-tab-close').focus(); true`);
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await waitFor(`!document.getElementById('preview-pane').getClientRects().length`, "preview closes from its tab's Close button", 5000);
        const afterPreview = await ev(`(() => {
            const a = document.activeElement;
            const link = document.querySelector('#live-history-messages a.chat-file-ref');
            return { tag: a?.tagName, same: a === link };
        })()`);
        assert.equal(afterPreview.same, true, 'Esc closing preview must return focus to the chat link that opened it: ' + JSON.stringify(afterPreview));

        // 3. Space toggles the Asleep fold open and closed -> focus stays on the fold button, not body
        await waitFor(`!!document.querySelector('#live-sessions-list .teams-asleep-row button')`, 'asleep fold button exists', 5000);
        await ev(`document.querySelector('#live-sessions-list .teams-asleep-row button').focus(); true`);
        await pressKey(' ', 'Space', 32);
        await waitFor(`document.querySelector('#live-sessions-list .teams-asleep-row button')?.getAttribute('aria-expanded') === 'true'`, 'asleep fold expands on Space', 4000);
        const afterExpand = await ev(`(() => {
            const a = document.activeElement;
            const btn = document.querySelector('#live-sessions-list .teams-asleep-row button');
            return { tag: a?.tagName, same: a === btn };
        })()`);
        assert.equal(afterExpand.same, true, 'Space expanding Asleep fold must keep focus on the fold button: ' + JSON.stringify(afterExpand));

        await pressKey(' ', 'Space', 32);
        await waitFor(`document.querySelector('#live-sessions-list .teams-asleep-row button')?.getAttribute('aria-expanded') === 'false'`, 'asleep fold collapses on Space', 4000);
        const afterCollapse = await ev(`(() => {
            const a = document.activeElement;
            const btn = document.querySelector('#live-sessions-list .teams-asleep-row button');
            return { tag: a?.tagName, same: a === btn };
        })()`);
        assert.equal(afterCollapse.same, true, 'Space collapsing Asleep fold must keep focus on the fold button: ' + JSON.stringify(afterCollapse));

        console.log('PASS S1 focus returns to opener on link menu Esc and the preview tab Close (Esc keeps the chat preview), and Asleep fold Space');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
