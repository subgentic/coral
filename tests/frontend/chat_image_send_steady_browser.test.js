// Task #28192 (the Operator: "still seeing screen redraw flashes after posting images"): from Send until the turn settles, a sent picture keeps its box. The message with one picture and
// with two goes out from the message box at 1440 and 390; the "Sending" bubble draws its thumbnails from the first frame they are shown, and when the transcript catches up (the history
// read the poll makes) the sent message takes the bubble's place (the one bubble that goes) without the thumbnails going back to their name chips: no frame shows a sent picture's thumbnail gone once it was drawn,
// the chat moves by no layout shift after the bubble first draws, no earlier bubble of the chat is replaced, and the picture is not fetched again for the sent message.
// The agent is the harness's mock (no live agent): its chat is served from window.__m, the artifact route answers a small PNG made in the page.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select, firstPage } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const failures = [];
    const check = (name, ok, detail = '') => { if (ok) console.log(`  ok  ${name}`); else { failures.push(name); console.log(`  FAIL ${name} ${detail}`); } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) for (const count of [1, 2]) {
            const at = `${w} px, ${count} picture${count > 1 ? 's' : ''}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`window.__m.add('img-a', 'I', 6, { sleeping: false }); localStorage.setItem('coral-live-view-mode', 'chat'); true`);
            await select('img-a'); await firstPage();
            // The artifact route answers a PNG made here (each run its own bytes); the send is recorded so the transcript can say what was typed.
            await ev(`(async () => {
                const inner = window.fetch; window.__art = { gets: 0 }; window.__typed = '';
                const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = '#2a6'; x.fillRect(0, 0, 64, 48); x.fillStyle = '#${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')}'; x.fillRect(8, 8, 30, 20);
                const blob = await new Promise(r => c.toBlob(r, 'image/png')); window.__png = blob;
                window.fetch = (u, o = {}) => { const url = String(u && u.url || u);
                    if (/\\/api\\/artifacts\\/[0-9a-f]{64}/.test(url)) { window.__art.gets++; return Promise.resolve(new Response(blob, { status: 200, headers: { 'content-type': 'image/png' } })); }
                    if (/\\/api\\/sessions\\/live\\/[^/]+\\/send/.test(url)) { try { window.__typed = JSON.parse(o.body).command; } catch { /* not ours */ } }
                    return inner(u, o); };
                return true; })()`);
            // The pictures as an upload leaves them in the message box: a local preview and the artifact the server stored.
            await ev(`(async () => { const { getPendingAttachments } = await import(${S} + 'image_composer.js'); const list = getPendingAttachments(window.T.state.currentSession);
                for (let i = 0; i < ${count}; i++) { const hex = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
                    list.push({ path: '/tmp/uploads/p' + i + '.png', filename: 'p' + i + '.png', previewUrl: URL.createObjectURL(window.__png), isFile: false, artifact: { uri: 'coral://artifacts/' + hex, id: hex, inline: true } }); }
                return true; })()`);
            // From Send: every frame, the newest human bubble's thumbnails (shown or not, and where), the layout shifts, and the chat's bubbles removed.
            await ev(`(() => { const box = document.getElementById('live-history-messages'); const rec = window.__rec = { frames: [], shifts: [], removed: [], on: true };
                const newest = () => [...box.querySelectorAll('.chat-bubble.human')].pop();
                const tick = () => { if (!rec.on) return; const b = newest(); const t = b ? [...b.querySelectorAll('.chat-attachment-thumb')] : [];
                    rec.frames.push({ pending: !!b && b.classList.contains('pending'), shown: t.filter(e => !e.hidden && e.getClientRects().length).length, top: b ? Math.round(b.getBoundingClientRect().top) : null, h: b ? Math.round(b.getBoundingClientRect().height) : null });
                    requestAnimationFrame(tick); }; // raf-ok: per-frame sample of the bubble is the measurement; waitFor below bounds a hidden page
                requestAnimationFrame(tick); // raf-ok: start the per-frame recorder before Send
                new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput && e.sources.some(s => s.node && box.contains(s.node))) rec.shifts.push(Math.round(e.value * 10000) / 10000); }).observe({ type: 'layout-shift' });
                new MutationObserver(rs => { for (const r of rs) for (const n of r.removedNodes) if (n.nodeType === 1 && (n.matches('.chat-bubble, .chat-message, [data-msg-key]') || n.querySelector?.('.chat-bubble'))) rec.removed.push((n.className || n.nodeName) + (n.dataset?.pendingId ? '#pending' : '')); }).observe(box, { childList: true, subtree: true });
                return true; })()`);
            await ev(`document.getElementById('command-input').value = 'look at this'; window.sendCommand(); true`);
            await waitFor(`!!window.__typed`, 'the send', 8000);
            await waitFor(`(() => { const b = document.querySelector('#live-history-messages .chat-bubble.human.pending'); return !!b && b.querySelectorAll('.chat-attachment-thumb:not([hidden])').length === ${count}; })()`, 'the Sending bubble shows its thumbnails', 8000).catch(() => {});
            // The Sending bubble is on screen for a frame before the transcript catches up, as it is for a person (the agent's history comes from the next poll). Without this an idle
            // machine sent, read and drew the sent message inside one frame, and the recorder's first frame was already the sent message (#28256): nothing flashed, but nothing was measured.
            await waitFor(`window.__rec.frames.some(f => f.pending)`, 'a drawn frame of the Sending bubble', 8000).catch(() => {});
            const firstShown = await ev(`window.__rec.frames.findIndex(f => f.pending)`); // the Sending bubble's first frame: from it on the pictures are shown
            const getsBefore = await ev(`window.__art.gets`);
            // The transcript catches up: the message as the agent got it, read by the history poll.
            await ev(`(() => { const a = window.__m.agents['img-a-id']; a.msgs.push({ type: 'user', content: window.__typed, timestamp: new Date().toISOString() }); return true; })()`);
            await ev(`window.T.liveChat.refreshLiveHistory().then(() => true)`);
            await waitFor(`(() => { const b = [...document.querySelectorAll('#live-history-messages .chat-bubble.human')].pop(); return !!b && !b.classList.contains('pending') && b.querySelectorAll('.chat-attachment-thumb:not([hidden])').length === ${count}; })()`, 'the sent message shows its thumbnails', 8000).catch(() => {});
            await ev(`(async () => { await ${framesJs(6)}; window.__rec.on = false; return true; })()`);
            const r = await ev(`({ frames: window.__rec.frames, shifts: window.__rec.shifts, removed: window.__rec.removed, gets: window.__art.gets })`);
            const after = firstShown < 0 ? [] : r.frames.slice(firstShown);
            const gone = after.filter(f => f.shown < count).length;
            const settled = r.frames.at(-1) || {};
            check(`${at}the Sending bubble shows its pictures from its first frame (the local preview, not the name chip)`, firstShown >= 0 && r.frames[firstShown].shown === count, JSON.stringify(r.frames.slice(0, 8)));
            check(`${at}the sent message ends with its thumbnails shown, not pending`, settled.shown === count && !settled.pending, JSON.stringify(settled));
            check(`${at}no frame shows a sent picture's thumbnail gone once it was drawn`, firstShown >= 0 && gone === 0, `${gone} of ${after.length} frames: ` + JSON.stringify(after.filter(f => f.shown < count).slice(0, 4)));
            check(`${at}the bubble keeps its height from its first thumbnail frame`, new Set(after.map(f => f.h)).size <= 1, JSON.stringify([...new Set(after.map(f => f.h))]));
            check(`${at}no layout shift in the chat`, r.shifts.every(v => v < 0.01), JSON.stringify(r.shifts));
            check(`${at}no earlier bubble of the chat is replaced`, r.removed.every(x => /#pending$|^pending-messages /.test(x)), JSON.stringify(r.removed));
            check(`${at}the sent message does not fetch its pictures again`, r.gets === getsBefore, JSON.stringify({ before: getsBefore, after: r.gets }));
        }
    } catch (e) { failures.push(String(e && e.stack || e)); console.log(e); }
    await client.close();
    if (failures.length) { console.log(`chat_image_send_steady: ${failures.length} failed`); process.exit(1); }
    console.log('chat_image_send_steady: all checks passed'); process.exit(0);
})();
