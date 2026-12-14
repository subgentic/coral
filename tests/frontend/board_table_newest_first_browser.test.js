// The Board's Table lists the newest post first (mock v4, task #22544): the newest page opens at the top; scrolling to the end loads the page before and puts it below, the row at the end stays in place; "Loading earlier messages…" floats while a page is out and "Start of the board" is the last line once the first message is loaded; Jump to first message lands on the last row; a post that arrives goes in at the top (the pin follows it, and a board read lower down keeps what is read in place); Table <-> Chat flips the order and keeps the reader's place.
// Drives Chrome over CDP against the isolated dev server, the board's messages answered by a stand-in (board_window_browser.test.js is the pattern).
'use strict';

const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { safePaused } = require('./helpers/paused');
const { removeBoards } = require('./helpers/board_cleanup');
const { guardSettings } = require('./helpers/settings_guard');

const B = 'newest-first-22544' + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const TOTAL = 130; // three pages: 50 + 50 + 30
// alternating senders: a row that starts a group keeps its name line when the page before is added
const msg = id => ({ id, subscriber_id: id % 2 ? 'worker-a' : 'worker-b', job_title: id % 2 ? 'Worker A' : 'Worker B', content: `message ${id} ` + 'lorem ipsum dolor sit amet '.repeat(6), created_at: new Date(Date.UTC(2026, 9, 1, 0, 0, id)).toISOString() });
const all = Array.from({ length: TOTAL }, (_, i) => msg(i + 1));

function page(q) {
    const limit = Number(q.get('limit')) || 50;
    const rows = q.has('after_id') ? all.filter(m => m.id > Number(q.get('after_id'))).slice(0, limit) : q.has('before_id') ? all.filter(m => m.id < Number(q.get('before_id'))).slice(-limit) : all.slice(-limit);
    return { messages: rows, total: all.length, before_count: rows.length ? all.filter(m => m.id < rows[0].id).length : 0 };
}

(async () => {
    const guard = await guardSettings(); // the launch notice's acknowledgement is set below: put back at the end, whatever happens (--fail-on-leak, #14945)
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Fetch } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
        return r.result.value;
    };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const C = `document.getElementById('mb-messages')`;
    const counts = () => ev(`window.__coral.boardCounts()`);
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        // The message pages are synthetic, but the team must exist: the team page checks
        // /artifacts for board_not_found before showing its panels (#8848).
        const homeLoaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/' });
        await homeLoaded;
        await coralReady();
        // This suite is about the board's scrolling, not the launch notice: the notice is read after first paint and, on a profile that has never held its hint (a cold first run, or a phone after a wide window), arrives above the board and moves
        // it down by its height (53 px on a phone) between two position readings (#14932: 'the message that was at the top stays there (313.95 -> 366.95)'). It is read as seen here, and the notice's own layout has its suites.
        await ev(`(async () => { const d = await fetch('/api/launch-disclosure').then(r => r.ok ? r.json() : null).catch(() => null); if (d && d.seen === false) await fetch('/api/launch-disclosure/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id }) }); try { localStorage.removeItem('coral-launch-notice'); } catch (e) { /* none */ } return true; })()`);
        assert.equal(await ev(`fetch('/api/board/${B}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'scroll-fixture', job_title: 'Scroll fixture' }) }).then(r => r.status)`), 200, 'the isolated board exists before opening its message panel');
        let hold = false, pending = null; // hold: an earlier page's answer waits until released, to see the line while it is out
        safePaused(client, ({ requestId, request }) => {
            const q = new URL(request.url).searchParams;
            const body = Buffer.from(JSON.stringify(page(q))).toString('base64');
            const answer = () => Fetch.fulfillRequest({ requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body }).catch(() => {});
            if (hold && q.has('before_id')) pending = answer; else answer();
        });
        await Fetch.enable({ patterns: [{ urlPattern: `*/api/board/${B}/messages/all*` }] });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            const loaded = Page.loadEventFired();
            await Page.navigate({ url: `${BASE}/board/${B}` });
            await loaded;
            await coralReady();
            await waitFor(`window.__coral && window.__coral.boardCounts && window.__coral.boardCounts().shown === 50`, 'the newest page');
            await waitFor(`(() => { const c = ${C}; return c.scrollHeight > c.clientHeight * 2 && c.scrollTop < 5; })()`, 'a board at its newest post, the top');
            const idsDown = () => ev(`[...${C}.querySelectorAll(':scope > .mb-message')].map(r => Number(r.dataset.messageId))`);
            assert.equal((await idsDown())[0], TOTAL, 'the newest post is the first row');
            assert.ok((await idsDown()).every((x, i, a) => i === 0 || x === a[i - 1] - 1), 'newest first, each once');
            console.log(`${tag}: nothing on load`);
            let n = await counts();
            assert.equal(await ev(`${C}.querySelectorAll('.mb-load-earlier, .mb-message-count, .mb-earlier-line').length`), 0, 'no button, no count line, no line at all on load');
            assert.ok(!(await ev(`${C}.textContent`)).match(/Load \d+ earlier|Showing \d+ of/), 'no such words on the page');
            assert.deepEqual([n.shown, n.total, n.notLoaded], [50, TOTAL, TOTAL - 50]);

            console.log(`${tag}: scrolling to the end loads 50 below and keeps the row in place`);
            const top = await ev(`(() => { const c = ${C}; c.scrollTop = c.scrollHeight; const r = [...c.querySelectorAll(':scope > .mb-message')].pop(); return { id: r.dataset.messageId, y: r.getBoundingClientRect().top }; })()`);
            await waitFor(`window.__coral.boardCounts().shown === 100`, 'the page before, from scrolling');
            const kept = await ev(`(() => { const r = ${C}.querySelector('[data-message-id="${top.id}"]'); return { y: r.getBoundingClientRect().top, st: ${C}.scrollTop }; })()`);
            assert.ok(Math.abs(kept.y - top.y) < 2 && kept.st > 0, `the message that was at the end stays there (${top.y} -> ${kept.y})`);
            assert.equal(await ev(`${C}.querySelectorAll('.mb-load-earlier, .mb-message-count').length`), 0, 'still no button or count');
            assert.equal(await ev(`document.getElementById('mb-earlier-status').textContent`), '50 earlier messages loaded.', 'a screen reader is told');

            console.log(`${tag}: Loading... is there only while a page is out, and Start of the board when none is left`);
            hold = true;
            const y0 = await ev(`(() => { ${C}.scrollTop = ${C}.scrollHeight; return [...${C}.querySelectorAll(':scope > .mb-message')].pop().getBoundingClientRect().top; })()`);
            await waitFor(`!document.getElementById('mb-earlier-loading').hidden`, 'the loading line');
            assert.equal(await ev(`document.getElementById('mb-earlier-loading').textContent`), 'Loading earlier messages\u2026');
            assert.equal(await ev(`document.getElementById('mb-earlier-status').textContent`), 'Loading earlier messages\u2026', 'a screen reader hears that it is loading');
            assert.equal(await ev(`getComputedStyle(document.getElementById('mb-earlier-loading')).position`), 'absolute', 'it floats: it takes no room');
            assert.equal(await ev(`[...${C}.querySelectorAll(':scope > .mb-message')].pop().getBoundingClientRect().top`), y0, 'nothing moves while it is there');
            hold = false;
            if (pending) { await pending(); pending = null; }
            await waitFor(`window.__coral.boardCounts().shown === ${TOTAL}`, 'the first page');
            assert.equal(await ev(`document.getElementById('mb-earlier-loading').hidden`), true, 'the loading line is gone once the page is in');
            await waitFor(`!!${C}.querySelector('.mb-earlier-line')`, 'the end line');
            assert.equal(await ev(`${C}.querySelector('.mb-earlier-line').textContent`), 'Start of the board');
            assert.equal(await ev(`${C}.lastElementChild.classList.contains('mb-earlier-line')`), true, 'it is the last line of the list: the first post is at the end');
            assert.deepEqual(await idsDown(), Array.from({ length: TOTAL }, (_, i) => TOTAL - i), 'every post once, newest first, across the three pages');
            assert.match(await ev(`document.getElementById('mb-earlier-status').textContent`), /30 earlier messages loaded\. This is the start of the board\./);
            assert.equal(await ev(`getComputedStyle(${C}.querySelector('.mb-earlier-line')).fontWeight`), '400', 'quiet: regular weight');

            console.log(`${tag}: Table <-> Chat flips the order and keeps the place; a new post goes in at the top`);
            const view = async v => { await ev(`document.querySelector('#mb-tools .mb-view-btn[data-view="${v}"]').click(); true`); await waitFor(`${C}.classList.contains('mb-table') === ${v === 'table'}`, `the ${v} view`); };
            const midRow = () => ev(`(() => { const c = ${C}, b = c.getBoundingClientRect(); const r = [...c.querySelectorAll(':scope > .mb-message')].find(x => x.getBoundingClientRect().bottom > b.top + b.height / 2); return { id: r.dataset.messageId, y: Math.round(r.getBoundingClientRect().top - b.top) }; })()`);
            await ev(`(() => { ${C}.scrollTop = Math.round((${C}.scrollHeight - ${C}.clientHeight) / 2); return true; })()`);
            await waitFor(`${C}.scrollTop > 100`, 'a board read lower down');
            const read = await midRow();
            await view('chat');
            assert.deepEqual(await idsDown(), Array.from({ length: TOTAL }, (_, i) => i + 1), 'the Chat view lists the oldest first');
            assert.ok(Math.abs((await midRow()).y - read.y) < 400 && await ev(`!!${C}.querySelector('[data-message-id="${read.id}"]')`), 'the post being read is still drawn');
            await view('table');
            assert.equal((await idsDown())[0], TOTAL, 'back in the Table: the newest first again');
            await ev(`(() => { ${C}.scrollTop = 0; return true; })()`);
            all.push(msg(TOTAL + 1));
            await ev(`window.__coral.pollBoardNow()`);
            await waitFor(`!!${C}.querySelector('[data-message-id="${TOTAL + 1}"]')`, 'the new post');
            assert.equal((await idsDown())[0], TOTAL + 1, 'a new post is the first row');
            assert.ok(await ev(`${C}.scrollTop < 5`), 'at the top the pin follows the new post');
            await ev(`(() => { ${C}.scrollTop = Math.round((${C}.scrollHeight - ${C}.clientHeight) / 2); return true; })()`);
            await waitFor(`${C}.scrollTop > 100`, 'a board read lower down again');
            const read2 = await midRow();
            all.push(msg(TOTAL + 2));
            await ev(`window.__coral.pollBoardNow()`);
            await waitFor(`!!${C}.querySelector('[data-message-id="${TOTAL + 2}"]')`, 'the second new post');
            await ev(require('./helpers/wait').framesJs(2));
            const read3 = await ev(`(() => { const c = ${C}, r = c.querySelector('[data-message-id="${read2.id}"]'); return Math.round(r.getBoundingClientRect().top - c.getBoundingClientRect().top); })()`);
            assert.ok(Math.abs(read3 - read2.y) < 2, `reading lower down: the new post goes in above and what is read stays put (${read2.y} -> ${read3})`);
            all.length = TOTAL; // the reload below starts from the 130 again

            console.log(`${tag}: the keyboard's Jump to first message gets to the start`);
            await ev(`window.location.reload(); true`);
            await coralReady();
            await waitFor(`window.__coral && window.__coral.boardCounts && window.__coral.boardCounts().shown === 50`, 'the newest page again'); // __coral is set a moment after the reload settles: the guard the first wait has too (without it a slow page threw here)
            // Jump to first message is in the board toolbar's More menu: open it and press it, as the keyboard does
            await ev(`(() => { const more = [...document.querySelectorAll('#mb-tools button')].find(b => /^More\\b/.test((b.getAttribute('aria-label') || b.textContent).trim())); more.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('[role="menuitem"], .list-bar-menu button')].some(b => /Jump to first message/.test(b.textContent))`, 'the More menu');
            await ev(`[...document.querySelectorAll('[role="menuitem"], .list-bar-menu button')].find(b => /Jump to first message/.test(b.textContent)).click(); true`);
            await waitFor(`window.__coral.boardCounts().shown === ${TOTAL} && ${C}.scrollHeight - ${C}.scrollTop - ${C}.clientHeight < 5`, 'the first message, the last row');
            assert.equal(await ev(`document.activeElement && document.activeElement.dataset.messageId`), '1', 'focus is on the first message');
        }
        console.log(`\nAll newest-first checks passed`);
    } finally { try { await Fetch.disable(); await removeBoards(ev, [B]); } catch { /* the cleanup report names a leak */ } await guard.restore().catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
