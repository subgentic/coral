// Waiting team messages without a moving chat box (task #24022, the Operator-approved mock C): in the chat the notice is a marker after the latest message, drawn in a 44 px slot the
// transcript keeps free, and Options opens a module across the whole chat that floats below it. The notice appearing, Options opening and closing, and the notice clearing move
// neither the message box nor the transcript (0 px). Close, Escape and a click outside close it; Close and Escape give focus back to Options. Phone targets are 44 px. The terminal
// view keeps the line above the box. At 1280 and 390 px. WAIT_SHOTS_ONLY=1 takes only the pictures (the before shots on a build without the change).
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const SHOTS_ONLY = !!process.env.WAIT_SHOTS_ONLY;
const assert = SHOTS_ONLY ? { ok() {}, equal() {}, match() {} } : require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); await ev(framesJs(3, 400)); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const settle = () => ev(framesJs(3, 400));
    const feed = (id, extra) => ev(`(() => { const rows = window._coralGetLiveSessions().map(r => r.session_id === '${id}' ? { ...r, board_unread: 0, skipped_send: null, ...${JSON.stringify(extra)} } : r); window._coralSetLiveSessions(rows);
        return import(${S} + 'waiting.js').then(m => { return Promise.resolve(m.syncWaitingNotice(rows.find(r => r.session_id === '${id}'))).then(() => true); /* the first notice loads its module (task #24022) */ }); })()`);
    // where things are: the box's top, the chat's scroll and a message's place on the screen
    const where = () => ev(`(() => { const c = document.getElementById('live-history-messages'), box = document.getElementById('command-input'), msgs = c.querySelectorAll('.chat-bubble, .message-text');
        const ref = msgs[Math.max(0, msgs.length - 2)]; return { box: box.getBoundingClientRect().top, scroll: c.scrollTop, ref: ref ? ref.getBoundingClientRect().top : null, height: c.scrollHeight }; })()`);
    const same = (a, b, what) => { for (const k of ['box', 'scroll', 'ref', 'height']) assert.ok(Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 0.5, `${what}: ${k} moved ${JSON.stringify(a)} -> ${JSON.stringify(b)}`); };
    const MSG = 'The release checklist is ready for your review.';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = `${w} px: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`window.__m.add('wait-agent', 'A', 40, { sleeping: false }); window.__m.add('short-agent', 'B', 2, { sleeping: false }); true`);
            await waitFor(`(window._coralGetLiveSessions() || []).some(r => r.session_id === 'short-agent-id')`, at + 'the agents are listed', 8000);
            await ev(`window.__waitCalls = []; window.__realFetch = window.__realFetch || window.fetch; window.fetch = (u, o) => { const s = String(u); if (s.includes('/waiting')) { window.__waitCalls.push(s); return Promise.resolve(new Response(JSON.stringify({ messages: [{ id: 7, sender: 'Reviewer', at: new Date().toISOString(), text: ${JSON.stringify(MSG)} }], skipped: { why: 'the agent has a prompt open' } }), { headers: { 'Content-Type': 'application/json' } })); } return window.__realFetch(u, o); }; true`);

            // 1. A long chat, pinned at the bottom: the notice comes, Options opens and closes, the notice clears; nothing moves.
            if (!SHOTS_ONLY) {
            await ev(`window.selectLiveSession('wait-agent', 'claude', 'wait-agent-id', 'local'); true`);
            await waitFor(`T.state.currentSession?.name === 'wait-agent' && !!document.getElementById('command-input')?.getClientRects().length`, at + 'the agent is open', 10000);
            await ev(`window.setLiveViewMode('chat'); true`);
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble, #live-history-messages .message-text').length >= 10`, at + 'the chat is drawn', 10000);
            await ev(`(() => { const c = document.getElementById('live-history-messages'); c.scrollTop = c.scrollHeight; return true; })()`); await settle();
            await feed('wait-agent-id', {}); await settle();
            const before = await where();
            await feed('wait-agent-id', { board_unread: 1, skipped_send: { why: 'the agent has a prompt open', what: 'board message' } }); await settle();
            const marker = await ev(`(() => { const m = document.getElementById('composer-waiting-notice'), c = document.getElementById('live-history-messages'), r = m.getBoundingClientRect(), cr = c.getBoundingClientRect(), o = document.getElementById('composer-waiting-list').getBoundingClientRect();
                return { text: m.innerText.replace(/\\s+/g, ' ').trim(), last: c.lastElementChild === m, h: r.height, inView: r.top >= cr.top - 0.5 && r.bottom <= cr.bottom + 0.5, optionsH: o.height, colour: getComputedStyle(document.getElementById('composer-waiting-text')).color === getComputedStyle(document.getElementById('composer-waiting-list')).color }; })()`);
            same(before, await where(), at + 'the notice appearing');
            assert.equal(marker.text, '1 team message waiting · Options', at + 'the marker says how many wait, then Options');
            assert.ok(marker.last && marker.inView && Math.abs(marker.h - 44) < 0.5, at + `the marker is the transcript's last element, 44 px, in view when pinned: ${JSON.stringify(marker)}`);
            assert.ok(marker.optionsH >= 43.5 && marker.colour, at + `Options is a 44 px target, in the marker's colour: ${JSON.stringify(marker)}`);
            await shot(`waiting-marker-long-${w}`);
            await ev(`document.getElementById('composer-waiting-list').click(); true`);
            await waitFor(`!document.getElementById('composer-waiting-detail').hidden && document.getElementById('composer-waiting-items').textContent.includes(${JSON.stringify(MSG)})`, at + 'Options opens with the list', 5000);
            await settle();
            same(before, await where(), at + 'Options opening');
            const mod = await ev(`(() => { const d = document.getElementById('composer-waiting-detail'), r = d.getBoundingClientRect(), c = document.getElementById('live-history-messages').getBoundingClientRect(), m = document.getElementById('composer-waiting-notice').getBoundingClientRect(), box = document.querySelector('#command-pane').getBoundingClientRect(), h = s => [...d.querySelectorAll(s)].filter(e => e.getClientRects().length).map(e => Math.round(e.getBoundingClientRect().height));
                return { left: r.left - c.left, width: r.width - c.width, over: r.bottom <= box.top + 0.5, nearMarker: Math.abs(r.top - m.bottom - 6) < 1 || Math.abs(m.top - r.bottom - 6) < 1, max: r.height <= 360.5, title: document.getElementById('composer-waiting-title').textContent, text: d.textContent, hs: h('.composer-waiting-actions > .btn, .composer-waiting-terminal, .composer-waiting-close'), expanded: document.getElementById('composer-waiting-list').getAttribute('aria-expanded'), backdrop: !!document.querySelector('.modal-backdrop:not([hidden])') }; })()`);
            assert.ok(Math.abs(mod.left) < 1 && Math.abs(mod.width) < 1, at + `Options spans the whole chat: ${JSON.stringify(mod)}`);
            assert.ok(mod.over && mod.nearMarker && mod.max, at + `it floats by its marker, at most 360 px, never over the box: ${JSON.stringify(mod)}`);
            assert.equal(mod.title, '1 team message has not reached this agent yet', at + 'the whole sentence heads it');
            assert.ok(/Not typed: the agent has a prompt open\./.test(mod.text) && /Reviewer/.test(mod.text) && /Send now/.test(mod.text) && /Dismiss/.test(mod.text) && /Show terminal/.test(mod.text) && mod.expanded === 'true' && !mod.backdrop, at + `why, the message, Send now, Dismiss and Show terminal, no backdrop: ${JSON.stringify(mod)}`);
            assert.ok(mod.hs.length >= 4 && mod.hs.every(x => x >= 44), at + `Close, Send now, Dismiss and Show terminal are 44 px targets: ${JSON.stringify(mod.hs)}`);
            await shot(`waiting-options-long-${w}`);
            for (const type of ['keyDown', 'keyUp']) await client.Input.dispatchKeyEvent({ type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
            await waitFor(`document.getElementById('composer-waiting-detail').hidden`, at + 'Escape closes Options', 3000);
            assert.ok(await ev(`document.activeElement === document.getElementById('composer-waiting-list') && document.getElementById('composer-waiting-list').getAttribute('aria-expanded') === 'false'`), at + 'Escape gives focus back to Options');
            same(before, await where(), at + 'Options closing');
            await ev(`document.getElementById('composer-waiting-list').click(); true`);
            await waitFor(`!document.getElementById('composer-waiting-detail').hidden`, at + 'Options opens again', 5000);
            await ev(`document.querySelector('.composer-waiting-close').click(); true`);
            await waitFor(`document.getElementById('composer-waiting-detail').hidden`, at + 'Close closes it', 3000);
            assert.ok(await ev(`document.activeElement === document.getElementById('composer-waiting-list')`), at + 'Close gives focus back to Options');
            await ev(`document.getElementById('composer-waiting-list').click(); true`);
            await waitFor(`!document.getElementById('composer-waiting-detail').hidden`, at + 'and again', 5000);
            const out = await ev(`(() => { const r = document.getElementById('command-input').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 10 }; })()`);
            for (const type of ['mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: out.x, y: out.y, button: 'left', clickCount: 1 });
            await waitFor(`document.getElementById('composer-waiting-detail').hidden`, at + 'a click outside closes it', 3000);
            await feed('wait-agent-id', {}); await settle();
            same(before, await where(), at + 'the notice clearing');
            assert.ok(await ev(`document.getElementById('composer-waiting-notice').classList.contains('composer-waiting-empty')`), at + 'nothing waits: no marker');
            }

            // 2. A short chat, as the mock: the pictures, dark and light, nothing waiting and Options open.
            await ev(`window.selectLiveSession('short-agent', 'claude', 'short-agent-id', 'local'); true`);
            await waitFor(`T.state.currentSession?.name === 'short-agent'`, at + 'the short agent is open', 10000);
            await ev(`window.setLiveViewMode('chat'); true`);
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble, #live-history-messages .message-text').length >= 1`, at + 'the short chat is drawn', 10000);
            for (const theme of ['dark', 'light']) {
                await ev(`document.documentElement.dataset.theme = '${theme}'; true`);
                await feed('short-agent-id', {}); await settle();
                const clear = await where();
                await shot(`waiting-clear-${w}-${theme}`);
                await feed('short-agent-id', { board_unread: 1, skipped_send: { why: 'the agent has a prompt open', what: 'board message' } }); await settle();
                same(clear, await where(), `${at}${theme}: the notice appearing on a short chat`);
                await shot(`waiting-marker-${w}-${theme}`);
                await ev(`document.getElementById('composer-waiting-list').click(); true`);
                await waitFor(`!document.getElementById('composer-waiting-detail').hidden && document.getElementById('composer-waiting-items').textContent.includes(${JSON.stringify(MSG)})`, at + 'Options opens', 5000);
                same(clear, await where(), `${at}${theme}: Options opening on a short chat`);
                await shot(`waiting-options-${w}-${theme}`);
                await ev(`(document.querySelector('.composer-waiting-close') || document.getElementById('composer-waiting-list')).click(); true`); // the before build has no Close: Options toggles it
                await waitFor(`document.getElementById('composer-waiting-detail').hidden`, at + 'closed', 3000);
            }
            if (SHOTS_ONLY) continue;
            await ev(`document.documentElement.dataset.theme = 'dark'; true`);

            // 3. The terminal view keeps the line above the box.
            await feed('short-agent-id', { board_unread: 2 });
            await ev(`window.setLiveViewMode('terminal'); true`); await settle();
            const term = await ev(`(() => { const m = document.getElementById('composer-waiting-notice'); return { home: m.previousElementSibling === document.getElementById('composer-waiting-home'), inPane: !!m.closest('#command-pane'), text: document.getElementById('composer-waiting-text').textContent }; })()`);
            assert.ok(term.home && term.inPane && term.text === '2 team messages waiting', at + `in the terminal view the notice is back in its line above the box (shown with the box): ${JSON.stringify(term)}`);
            await ev(`window.setLiveViewMode('chat'); true`); await settle();
            assert.ok(await ev(`document.getElementById('live-history-messages').lastElementChild === document.getElementById('composer-waiting-notice')`), at + 'back in the chat it is the marker again');
            await feed('short-agent-id', {});
            console.log(`   ✓ ${w}`);
        }
        console.log('PASS waiting_options_float: the waiting marker and Options move neither the box nor the transcript; Options floats across the chat and closes on Close, Escape and a click outside');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
