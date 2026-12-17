'use strict';
// Task #27442: the status line's "Open Info →" (its shells list and its context breakdown) opens Agent Info, also on a phone, where the side panel is a closed sheet.
// It used to switch the panel's tab only, so at 390 the list closed on plain chat. 390: Info shows, and the sheet's close goes back to the chat; 1280: Info shows with the side panel shut first.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, C = `document.getElementById('live-history-messages')`, frames = framesJs(2);
    const problems = [];
    // what shows: the side panel open (a phone's sheet, a desktop's dock), its Info panel active and on screen, the chat under it
    const seen = () => ev(`(() => { const d = document.getElementById('agentic-state'), p = document.getElementById('agentic-panel-info'), r = p && p.getBoundingClientRect(), phone = innerWidth < 640;
        const open = !!d && (phone ? d.classList.contains('mobile-panel-overlay') : !d.classList.contains('collapsed'));
        const onScreen = !!r && r.width > 0 && r.height > 0 && r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0;
        const hit = onScreen ? document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(Math.max(r.top, 0) + Math.min(r.height, innerHeight - Math.max(r.top, 0)) / 2)) : null;
        return { open, info: !!p && p.classList.contains('active'), onTop: !!hit && !!p && p.contains(hit), pop: !!document.querySelector('#chat-status-bar .chat-status-pop') }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[390, 844, true], [1280, 900, false]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
            // one running background shell, as the route answers it
            await ev(`(() => { const jobs = [{ id: 1, command: 'go test ./...', status: 'running', started_at: new Date(Date.now() - 60000).toISOString() }];
                const prev = window.fetch.bind(window); window.fetch = (u, o) => /\\/background-jobs\\?/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ jobs, quality: 'full' }), { headers: { 'content-type': 'application/json' } })) : prev(u, o); return true; })()`);
            await ev(`localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('oi', 'oi', 40, { sleeping: false }); true`);
            await ev(`window.selectLiveSession('oi', 'claude', 'oi-id', 'local'); true`);
            await waitFor(`!!document.getElementById('chat-status-bar')`, at + 'the chat and its status line', 8000);
            await ev(`(async () => { const st = (await import(${S} + 'state.js')).state; Object.assign(st.currentSession, { context_pct: 40, context_window: 200000, model: 'claude-sonnet-4', agent_type: 'claude', name: 'oi' }); (await import(${S} + 'chat_status_bar.js')).syncStatusBar(${C}, st.currentSession); await ${frames}; return true; })()`);
            if (!mobile) await ev(`window.toggleAgenticPanel(false); true`); // the dock shut: Open Info must open it, not only pick its tab
            const before = await seen();
            if (before.open) problems.push(`${at}the side panel is open before Open Info: ${JSON.stringify(before)}`);
            // the shells list, then its Open Info
            await waitFor(`(() => { const s = document.querySelector('#chat-status-bar .chat-status-shells'); return !!s && !s.hidden; })()`, at + 'the shells fact', 8000);
            await ev(`document.querySelector('#chat-status-bar .chat-status-shells').click(); true`);
            await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-pop .chat-status-pop-link')`, at + 'the shells list with Open Info', 5000);
            await ev(`document.querySelector('#chat-status-bar .chat-status-pop .chat-status-pop-link').click(); true`);
            await ev(frames);
            const after = await seen();
            if (!after.open || !after.info || !after.onTop || after.pop) problems.push(`${at}Open Info in the shells list shows: ${JSON.stringify(after)} (want the side panel open on Info, on top, the list closed)`);
            if (mobile) {
                // back: the sheet's close returns to the chat, and Open Info from the context breakdown works too
                await ev(`document.getElementById('agentic-mobile-close-btn').click(); true`);
                await ev(frames);
                const back = await seen();
                const chat = await ev(`(() => { const c = ${C}, r = c.getBoundingClientRect(), hit = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)); return !!hit && c.contains(hit); })()`);
                if (back.open || !chat) problems.push(`${at}the sheet's close: ${JSON.stringify({ ...back, chatOnTop: chat })}`);
                await ev(`document.querySelector('#chat-status-bar .chat-status-ctx').click(); true`);
                await waitFor(`!!document.querySelector('#chat-status-bar .chat-status-pop .chat-status-pop-link')`, at + 'the breakdown with Open Info', 5000);
                await ev(`document.querySelector('#chat-status-bar .chat-status-pop .chat-status-pop-link').click(); true`);
                await ev(frames);
                const ctx = await seen();
                if (!ctx.open || !ctx.info || !ctx.onTop) problems.push(`${at}Open Info in the context breakdown shows: ${JSON.stringify(ctx)}`);
                await ev(`window.mobileBack(); true`);
                await ev(frames);
                const back2 = await seen();
                if (back2.open) problems.push(`${at}Back from Info leaves the sheet open: ${JSON.stringify(back2)}`);
            }
        }
        assert.equal(problems.join('\n'), '', 'Open Info:');
        console.log('PASS phone_open_info: Open Info opens Agent Info at 390 and 1280, and back returns to the chat');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
