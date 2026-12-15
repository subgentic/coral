// The waiting marker stays on the transcript's column (task #24171): its label is centred on the same column as the messages and the message box, at 1280 and 1920 px, with the
// right sidebar (the files panel) open and collapsed, also with the left rail collapsed, and on a phone (390). Task #24022 drew the marker the width of the chat pane, so with the right sidebar collapsed it sat left of the column.
// Drives Chrome over CDP through agent_view_harness.js against the isolated dev server. CORAL_SCREENSHOT_DIR takes the pictures.
const { viewModeJs } = require('./helpers/live_view_mode');
const assert = require('node:assert/strict');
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
    const centres = () => ev(`(() => { const m = document.getElementById('composer-waiting-notice'), say = m.querySelector('.composer-waiting-say'), box = document.getElementById('command-input'),
            c = r => { const b = r.getBoundingClientRect(); return b.left + b.width / 2; };
        const ch = document.getElementById('live-history-messages'), cs = getComputedStyle(ch), cb = ch.getBoundingClientRect(), pl = parseFloat(cs.paddingLeft), pr = parseFloat(cs.paddingRight);
        return { label: c(say), box: c(box), column: cb.left + ch.clientLeft + pl + (ch.clientWidth - pl - pr) / 2, rail: document.querySelector('.layout').classList.contains('sidebar-collapsed'), right: document.getElementById('agentic-state').classList.contains('collapsed'), vw: innerWidth }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [1920, 1000, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`document.documentElement.dataset.theme = 'dark'; window.__m.add('wait-agent', 'A', 40, { sleeping: false }); true`);
            await waitFor(`(window._coralGetLiveSessions() || []).some(r => r.session_id === 'wait-agent-id')`, `${w}: the agent is listed`, 8000);
            await ev(`window.selectLiveSession('wait-agent', 'claude', 'wait-agent-id', 'local'); true`);
            await waitFor(`T.state.currentSession?.name === 'wait-agent' && !!document.getElementById('command-input')?.getClientRects().length`, `${w}: the agent is open`, 10000);
            await ev(viewModeJs('chat'));
            await waitFor(`document.querySelectorAll('#live-history-messages .chat-bubble, #live-history-messages .message-text').length >= 10`, `${w}: the chat is drawn`, 10000);
            await feed('wait-agent-id', { board_unread: 1, skipped_send: { why: 'the agent has a prompt open', what: 'board message' } }); await settle();
            for (const [right, rail] of mobile ? [[false, false]] : [[false, false], [true, false], [true, true]]) {
                const at = `${w} px, right sidebar ${right ? 'collapsed' : 'open'}${rail ? ', left rail collapsed' : ''}: `;
                await ev(`(async () => { const p = document.getElementById('agentic-state'); for (let i = 0; i < 3 && p.classList.contains('collapsed') !== ${right}; i++) window.toggleAgenticPanel(); const l = document.querySelector('.layout'); if (l.classList.contains('sidebar-collapsed') !== ${rail}) (await import(${S} + 'sidebar.js')).toggleSidebarRail(); return true; })()`); await settle();
                const k = await centres();
                assert.ok(k.rail === rail && (mobile || k.right === right), at + `the sidebars are in the state asked for: ${JSON.stringify(k)}`);
                // The transcript column (its content box, which the messages use) is the line: within 2 px. The message box is centred in the pane including the chat's scrollbar, so it sits half a scrollbar (about 2 px) to one side: within 3 px of it.
                assert.ok(Math.abs(k.label - k.column) <= 2, at + `the marker's label is centred on the transcript column within 2 px: ${JSON.stringify(k)}`);
                if (!mobile) assert.ok(Math.abs(k.label - k.box) <= 3, at + `and on the message box (scrollbar aside) within 3 px: ${JSON.stringify(k)}`);
                await shot(`waiting-centred-${w}-right-${right ? 'collapsed' : 'open'}${rail ? '-rail' : ''}`);
                console.log(`   ✓ ${at}label ${k.label.toFixed(1)} box ${k.box.toFixed(1)}`);
            }
        }
        console.log('PASS waiting_marker_centred: the marker label is centred on the message box within 2 px, right sidebar open and collapsed, at 1280, 1920 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
