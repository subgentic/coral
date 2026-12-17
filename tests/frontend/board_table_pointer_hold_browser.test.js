// The team Board's Table at its top, newest first, with a mouse resting on a post (or a finger down on a phone): posts that arrive go in above, and the post under the pointer must
// stay under it, with a pill counting the new ones (task #27101, Beta Tester 1's walk 3, task #27092: rows moved 350-750 px every ~10 s and a click opened the wrong post). When the
// mouse leaves the list, the new posts show at the top as usual.
// Drives Chrome over CDP against the isolated dev server, the board's messages answered by a stand-in (board_table_newest_first_browser.test.js is the pattern).
'use strict';

const assert = require('node:assert/strict');
const CDP = require('./helpers/cdp');
const BASE = require('./test_base').BASE;
const { safePaused } = require('./helpers/paused');
const { removeBoards } = require('./helpers/board_cleanup');
const { guardSettings } = require('./helpers/settings_guard');

const B = 'pointer-hold-27101' + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const START = 40;
const msg = id => ({ id, subscriber_id: id % 2 ? 'worker-a' : 'worker-b', job_title: id % 2 ? 'Worker A' : 'Worker B', content: `message ${id} ` + 'lorem ipsum dolor sit amet '.repeat(5 + (id % 4) * 3), created_at: new Date(Date.UTC(2026, 9, 1, 0, 0, id)).toISOString() });
const all = Array.from({ length: START }, (_, i) => msg(i + 1));

function page(q) {
    const limit = Number(q.get('limit')) || 50;
    const rows = q.has('after_id') ? all.filter(m => m.id > Number(q.get('after_id'))).slice(0, limit) : q.has('before_id') ? all.filter(m => m.id < Number(q.get('before_id'))).slice(-limit) : all.slice(-limit);
    return { messages: rows, total: all.length, before_count: rows.length ? all.filter(m => m.id < rows[0].id).length : 0 };
}

(async () => {
    const guard = await guardSettings();
    const client = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const { Page, Runtime, Emulation, Fetch, Input } = client;
    const ev = async expression => {
        const r = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
        return r.result.value;
    };
    const { waitFor, coralReady } = require('./helpers/wait').bind(ev);
    const { framesJs } = require('./helpers/wait');
    const C = `document.getElementById('mb-messages')`;
    const firstId = () => ev(`Number(${C}.querySelector(':scope > .mb-message').dataset.messageId)`);
    const rowAt = id => ev(`(() => { const r = ${C}.querySelector('[data-message-id="${id}"]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: r.top, mid: Math.round(r.top + Math.min(r.height / 2, 20)) }; })()`);
    const under = (x, y) => ev(`(() => { const r = document.elementFromPoint(${x}, ${y})?.closest('.mb-message[data-message-id]'); return r ? Number(r.dataset.messageId) : null; })()`);
    const pill = () => ev(`(() => { const b = document.querySelector('#mb-new-pill button'); return b && !b.hidden && b.getClientRects().length ? b.textContent : ''; })()`);
    const arrive = async n => {
        const top = all[all.length - 1].id;
        for (let i = 1; i <= n; i++) all.push(msg(top + i));
        await ev(`window.__coral.pollBoardNow()`);
        await waitFor(`!!${C}.querySelector('[data-message-id="${top + n}"]')`, `${n} new posts drawn`);
        await ev(framesJs(2));
    };
    try {
        await Promise.all([Page.enable(), Runtime.enable()]);
        const homeLoaded = Page.loadEventFired();
        await Page.navigate({ url: BASE + '/' });
        await homeLoaded;
        await coralReady();
        await ev(`(async () => { const d = await fetch('/api/launch-disclosure').then(r => r.ok ? r.json() : null).catch(() => null); if (d && d.seen === false) await fetch('/api/launch-disclosure/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: d.id }) }); return true; })()`);
        assert.equal(await ev(`fetch('/api/board/${B}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'hold-fixture', job_title: 'Hold fixture' }) }).then(r => r.status)`), 200, 'the isolated board exists');
        safePaused(client, ({ requestId, request }) => {
            const body = Buffer.from(JSON.stringify(page(new URL(request.url).searchParams))).toString('base64');
            Fetch.fulfillRequest({ requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body }).catch(() => {});
        });
        await Fetch.enable({ patterns: [{ urlPattern: `*/api/board/${B}/messages/all*` }] });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            all.length = START;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
            await Emulation.setTouchEmulationEnabled(mobile ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
            const loaded = Page.loadEventFired();
            await Page.navigate({ url: `${BASE}/board/${B}` });
            await loaded;
            await coralReady();
            await waitFor(`window.__coral && window.__coral.boardCounts && window.__coral.boardCounts().shown === ${START}`, 'the board');
            if (!(await ev(`${C}.classList.contains('mb-table')`))) {
                await ev(`document.querySelector('#mb-tools .mb-view-btn[data-view="table"]').click(); true`);
                await waitFor(`${C}.classList.contains('mb-table')`, 'the Table view');
            }
            await waitFor(`${C}.scrollTop < 5 && ${C}.scrollHeight > ${C}.clientHeight * 2`, 'the Table at its top');
            assert.equal(await firstId(), START, 'the newest post is the first row');

            // the third post from the top: rows will arrive above it
            const target = START - 2, at = await rowAt(target);
            if (!mobile) {
                console.log(`${tag}: a mouse resting on a post at the top`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: at.x, y: at.mid });
                await ev(framesJs(2));
                assert.equal(await under(at.x, at.mid), target, 'the pointer is on the post');
                await arrive(3);
                const now = await rowAt(target);
                assert.ok(Math.abs(now.y - at.y) <= 1, `${tag}: the post under the pointer stays under it (${Math.round(at.y)} -> ${Math.round(now.y)})`);
                assert.equal(await under(at.x, at.mid), target, `${tag}: no other post slides under the pointer`);
                assert.match(await pill(), /^3 new messages\b/, `${tag}: a pill counts the posts that came in above`);
                await arrive(2);
                assert.ok(Math.abs((await rowAt(target)).y - at.y) <= 1, `${tag}: still held after a second batch`);
                assert.match(await pill(), /^5 new messages\b/, `${tag}: the pill counts both batches`);

                console.log(`${tag}: the mouse leaves the list: the new posts show at the top`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: 2 });
                await waitFor(`${C}.scrollTop < 5`, 'back at the top once the mouse left');
                assert.equal(await firstId(), START + 5, 'the newest post is the first row in view');
                await waitFor(`!document.querySelector('#mb-new-pill button') || document.querySelector('#mb-new-pill button').hidden`, 'the pill goes at the top');
                await arrive(1);
                assert.ok(await ev(`${C}.scrollTop < 5`), `${tag}: with no pointer on it the top follows a new post`);
            } else {
                console.log(`${tag}: a finger down on a post at the top`);
                await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: at.x, y: at.mid }] });
                await arrive(3);
                const now = await rowAt(target);
                assert.ok(Math.abs(now.y - at.y) <= 1, `${tag}: the post under the finger stays under it (${Math.round(at.y)} -> ${Math.round(now.y)})`);
                assert.match(await pill(), /^3 new messages\b/, `${tag}: a pill counts the posts that came in above`);
                await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
                await ev(framesJs(2));
                console.log(`${tag}: the pill goes to the top`);
                await ev(`document.querySelector('#mb-new-pill button').click(); true`);
                await waitFor(`${C}.scrollTop < 5`, 'the top, from the pill');
                assert.equal(await firstId(), START + 3, 'the newest post is the first row');
            }
        }
        console.log('\nAll pointer-hold checks passed');
    } finally { try { await Emulation.setTouchEmulationEnabled({ enabled: false }); await Fetch.disable(); await removeBoards(ev, [B]); } catch { /* the cleanup report names a leak */ } await guard.restore().catch(() => {}); await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
