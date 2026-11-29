// The side panel's Board table lists the newest post first, as the Board page's does (tasks #22599, #22544): the newest page opens at the top, scrolling to the end loads the page before and puts it below (the row at the
// end stays put), "Start of the board" is the last line, a new post goes in at the top (the pin follows it; a panel read lower down keeps what is read in place), and Show as chat / table flips the order.
// At the default dock width and a phone. Real board over the API (120 posts: three pages). Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const B = 'panelnew-' + Date.now().toString(36);
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const open = async (w, h, mobile, theme, view, dockPx) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        await ev(`(async () => { const st = window.__coralStatic || '/static/'; const sc = await import(st + 'settings_core.js'); sc.clearCustomThemeVars(); sc.applyTheme(${JSON.stringify(theme)}); try { localStorage.setItem('coral.board.view', ${JSON.stringify(view)}); } catch {}
            const agentView = document.getElementById('live-session-view'); if (agentView) agentView.style.display = '';
            let p = document.getElementById('agentic-panel-board'); if (!p) { p = document.createElement('div'); p.id = 'agentic-panel-board'; document.body.appendChild(p); }
            document.body.appendChild(p); p.classList.add('active'); p.hidden = false; p.style.cssText = 'display:flex;flex-direction:column;position:fixed;top:0;right:0;bottom:0;width:${dockPx}px;z-index:50;background:var(--bg-primary)';
            const m = await import(st + 'render.js'); m.showBoardChatTab(${JSON.stringify(B)}); return true; })()`);
        await waitFor(`document.querySelectorAll('#board-panel-msgs > .mb-message').length >= 20`, 'the dock rows', 20000);
        await settle(400);
    };
    const BOX = `document.getElementById('board-panel-msgs')`;
    const ids = () => ev(`[...${BOX}.querySelectorAll(':scope > .mb-message:not(.mb-thread-reply)')].map(r => Number(r.dataset.messageId))`);
    const counts = () => ev(`window.__coral.boardChatCounts()`);
    const lastY = () => ev(`(() => { const r = [...${BOX}.querySelectorAll(':scope > .mb-message')].pop(); return { id: r.dataset.messageId, y: r.getBoundingClientRect().top }; })()`);
    const menu = label => ev(`(() => { document.querySelector(' .board-chat-search .list-bar-more-btn').click(); [...document.querySelectorAll(' .board-chat-search .list-bar-more-menu .menu-item')].find(x => x.textContent === ${JSON.stringify(label)}).click(); return true; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
        for (const id of ['Orchestrator', 'Backend Dev']) assert.equal((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: id })).status, 200);
        let total = 120, last = await ev(`(async () => { let id = 0; for (let i = 1; i <= 120; i++) { const r = await fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: i % 2 ? 'Orchestrator' : 'Backend Dev', content: 'Post ' + i + ' of the panel board, a line of words to fill the row.' }) }).then(x => x.json()); id = r.id || r.message.id; } return id; })()`);
        for (const [label, w, h, mobile, dock] of [['default dock width', 1280, 800, false, 420], ['phone', 390, 844, true, 390]]) {
            console.log(`${label}: the newest page opens at the top, newest first`);
            await open(w, h, mobile, 'dark', 'table', dock);
            await waitFor(`window.__coral.boardChatCounts().shown === 50`, 'the newest page');
            let a = await ids();
            assert.equal(a[0], last, 'the newest post is the first row');
            assert.ok(a.every((x, i) => i === 0 || x === a[i - 1] - 1), 'newest first, each once: ' + a.slice(0, 6));
            assert.ok(await ev(`${BOX}.scrollTop < 20`), 'the panel is at its newest post, the top');
            assert.equal(await ev(`${BOX}.querySelectorAll('.mb-earlier-line').length`), 0, 'no Start line while earlier posts wait');
            await shot(`panel-newest-${w}`);

            console.log(`${label}: scrolling to the end loads 50 below and keeps the row in place`);
            await ev(`${BOX}.scrollTop = ${BOX}.scrollHeight; true`);
            const y0 = await lastY();
            await waitFor(`window.__coral.boardChatCounts().shown === 100`, 'the page before, from scrolling');
            const y1 = await ev(`(() => { const r = ${BOX}.querySelector('[data-message-id="${y0.id}"]'); return r.getBoundingClientRect().top; })()`);
            assert.ok(Math.abs(y1 - y0.y) < 2, `the row at the end stays where it was (${y0.y} -> ${y1})`);
            for (let g = 0; g < 10 && (await counts()).notLoaded > 0; g++) { await ev(`${BOX}.scrollTop = ${BOX}.scrollHeight; true`); await settle(400); }
            await waitFor(`window.__coral.boardChatCounts().shown === ${total}`, 'every page');
            assert.equal(await ev(`${BOX}.lastElementChild.textContent`), 'Start of the board', 'the Start line is the last line');
            a = await ids();
            assert.deepEqual(a, Array.from({ length: total }, (_, i) => last - i), 'every post once, newest first, across the three pages');

            console.log(`${label}: Show as chat flips the order, Show as table flips it back`);
            await ev(`${BOX}.scrollTop = 0; true`);
            await menu('Show as chat');
            await waitFor(`!${BOX}.classList.contains('mb-table')`, 'the chat view');
            a = await ids();
            assert.deepEqual(a, Array.from({ length: total }, (_, i) => last - total + 1 + i), 'the Chat view lists the oldest first');
            assert.ok(await ev(`${BOX}.scrollHeight - ${BOX}.scrollTop - ${BOX}.clientHeight < 40`), 'at the latest post in chat, the bottom');
            await menu('Show as table');
            await waitFor(`${BOX}.classList.contains('mb-table')`, 'the table view');
            assert.equal((await ids())[0], last, 'back in the table: the newest first');
            assert.ok(await ev(`${BOX}.scrollTop < 20`), 'and at its top');

            console.log(`${label}: a new post goes in at the top and the pin follows; read lower down, what is read stays put`);
            const p1 = await ev(`fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Orchestrator', content: 'A new post at the top ${w}.' }) }).then(r => r.json()).then(j => j.id || j.message.id)`);
            await waitFor(`!!${BOX}.querySelector('[data-message-id="${p1}"]')`, 'the new post', 20000);
            assert.equal((await ids())[0], p1, 'the new post is the first row');
            assert.ok(await ev(`${BOX}.scrollTop < 20`), 'at the top the pin follows it');
            await ev(`${BOX}.scrollTop = Math.round((${BOX}.scrollHeight - ${BOX}.clientHeight) / 2); true`);
            await settle(300);
            const read = await ev(`(() => { const b = ${BOX}.getBoundingClientRect(); const r = [...${BOX}.querySelectorAll(':scope > .mb-message')].find(x => x.getBoundingClientRect().bottom > b.top + 60); return { id: r.dataset.messageId, y: Math.round(r.getBoundingClientRect().top - b.top) }; })()`);
            const p2 = await ev(`fetch('/api/board/${B}/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Orchestrator', content: 'A second new post ${w}.' }) }).then(r => r.json()).then(j => j.id || j.message.id)`);
            await waitFor(`!!${BOX}.querySelector('[data-message-id="${p2}"]')`, 'the second new post', 20000);
            await settle(300);
            const read2 = await ev(`(() => { const b = ${BOX}.getBoundingClientRect(); return Math.round(${BOX}.querySelector('[data-message-id="${read.id}"]').getBoundingClientRect().top - b.top); })()`);
            assert.ok(Math.abs(read2 - read.y) < 2, `reading lower down: the new post goes in above and what is read stays put (${read.y} -> ${read2})`);
            await shot(`panel-after-${w}`);
            last = p2; total += 2; // the next width starts from the board as it is now
        }
        console.log('PASS the side panel lists the newest post first');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
})().catch(err => { console.error(err); process.exit(1); });
