// The phone chat cannot be scrolled past its last message with the page itself (task #26875, the Operator's phone: with the keyboard up the chat area was blank, the page scrolled far below the last message and the
// header gone). The page on a phone is exactly one screen tall and never scrolls; a visual viewport read taller than the layout viewport (a stale or early reading on iOS Safari, where the keyboard shrinks only the visual
// viewport) must not make the page taller, and a page scroll (the caret scrolling the focused box into view) is put back at once. The keyboard is emulated as in phone_keyboard_composer_browser.js (window.visualViewport
// shrunk, its resize event), at 390 px, with touch; the team chat (an agent with a team) and the plain agent chat. Chrome over CDP through agent_view_harness.js, isolated dev server.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const FAKE_VV = `(() => { try { delete Navigator.prototype.virtualKeyboard; } catch (e) {} const t = new EventTarget(); const vv = { height: innerHeight, width: innerWidth, scale: 1, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, addEventListener: (...a) => t.addEventListener(...a), removeEventListener: (...a) => t.removeEventListener(...a), dispatchEvent: e => t.dispatchEvent(e) };
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    window.__kb = (h, top) => { vv.height = h; vv.offsetTop = top || 0; t.dispatchEvent(new Event('resize')); }; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: FAKE_VV });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        const geo = () => ev(`(() => { const q = s => document.querySelector(s), m = q('#live-history-messages'), bs = [...document.querySelectorAll('#live-history-messages .chat-bubble')], last = bs[bs.length - 1], pane = q('#command-pane'), h = q('#phone-team-chat-identity') || q('#terminal-header-identity'); const r = e => e && e.getBoundingClientRect();
            return { inner: innerHeight, scrollY: Math.round(scrollY), docH: document.documentElement.scrollHeight, bodyH: Math.round(r(document.body).height), hdrTop: h && Math.round(r(h).top), lastBottom: last && Math.round(r(last).bottom), paneTop: pane && Math.round(r(pane).top), msgs: m && [Math.round(m.scrollTop), m.scrollHeight, m.clientHeight] }; })()`);
        for (const team of [true, false]) {
            const tag = team ? 'team chat' : 'agent chat';
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`window.__m.add('os-agent', 'A', 30, { sleeping: false, session_id: 'os-id'${team ? ", board_project: 'coral-go-team'" : ''} }); true`);
            await waitFor(`(window.__qaState.liveSessions || []).some(s => s.name === 'os-agent')`, tag + ': the agent', 10000);
            await ev(`window.selectLiveSession('os-agent', 'claude', 'os-id', 'local'); true`);
            await waitFor(`!!document.querySelector('#command-pane') && document.getElementById('command-input')?.getClientRects().length > 0`, tag + ': the composer', 10000);
            await waitFor(`document.querySelector('#live-history-messages .chat-bubble:last-child')?.textContent.includes('A29')`, tag + ': the transcript', 10000);
            // the visual viewport read taller than the screen (stale), as the keyboard goes away or the toolbar changes
            await ev(`window.__kb(1400, 0); true`);
            let g = await geo();
            if (g.docH > g.inner + 1 || g.bodyH > g.inner + 1) problems.push(`${tag}: a visual viewport taller than the screen made the page taller than the screen: ` + JSON.stringify(g));
            // the keyboard up, the caret scrolling the page: the page goes back to the top and the header stays
            await ev(`window.__kb(520, 0); document.getElementById('command-input').focus(); document.scrollingElement.scrollTop = 300; document.body.scrollTop = 300; window.scrollTo(0, 300); true`);
            await waitFor(`Math.round(scrollY) === 0 && document.scrollingElement.scrollTop === 0`, tag + ': the page scroll is put back', 4000).catch(() => {});
            g = await geo();
            if (g.scrollY !== 0) problems.push(`${tag}: the page stayed scrolled ${g.scrollY} px: ` + JSON.stringify(g));
            if (g.hdrTop !== null && g.hdrTop < 0) problems.push(`${tag}: the header is off screen: ` + JSON.stringify(g));
            // the chat's own scroll ends on the last message above the composer
            await ev(`(() => { const m = document.getElementById('live-history-messages'); m.scrollTop = m.scrollHeight; return true; })()`);
            g = await geo();
            if (g.lastBottom > g.paneTop + 1) problems.push(`${tag}: at the end of the chat the last message is under the composer: ` + JSON.stringify(g));
            if (g.lastBottom < g.paneTop - 400) problems.push(`${tag}: the chat scrolls far past the last message: ` + JSON.stringify(g));
            await ev(`document.getElementById('command-input').blur(); window.__kb(844, 0); true`);
            await waitFor(`Math.round(document.body.getBoundingClientRect().height) === 844`, tag + ': the page is one screen again', 4000);
            g = await geo();
            if (g.docH > g.inner + 1 || g.scrollY !== 0) problems.push(`${tag}: after the keyboard closes the page is not one screen at the top: ` + JSON.stringify(g));
        }
        assert.deepEqual(problems, []);
        console.log('PASS the phone chat never scrolls past its last message and the header stays');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
