// Task #27056 (MUST from Beta Tester 1's desktop walk, task #27014): Inbox > All chats with the pointer resting on the table while agents work: the table re-sorted by last activity,
// rows shifted 72 to 99 px and another row ended up under the pointer (4 times in 3 runs of 60 s). While a mouse rests on the list, or the list is scrolled, the rows keep the order
// the reader sees and a new chat takes its slot without moving the row being read; with the pointer gone and the list at its top the fresh order is drawn.
// GET /api/sessions/history and its counts are stood in with 40 chats; each post moves an older chat to the top and adds a new one, and the Inbox reads again as it does on its own.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client, MOD = `(window.__coralStatic || '/static/')`, SLACK = 2;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const at = width + ': ';
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await ev(`(() => { const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })), R = window.fetch.bind(window), t0 = Date.now();
                const chat = (id, i) => ({ session_id: id, type: 'agent', title: 'Chat ' + id, summary: 'work ' + id, agent_type: 'claude', source_type: 'claude', display_name: '', agent_name: 'alpha', last_timestamp: new Date(t0 - i * 600000).toISOString(), duration_sec: 60, starred: false, archived: false, active: false, tags: [] });
                window.__chats = Array.from({ length: 40 }, (_, i) => chat('c' + String(i).padStart(2, '0'), i + 1)); window.__posts = 0;
                window.__post = id => { const c = window.__chats.find(x => x.session_id === id), now = Date.now(); c.last_timestamp = new Date(now).toISOString(); const n = chat('new' + (++window.__posts), 0); n.last_timestamp = new Date(now + 1).toISOString(); window.__chats.push(n); return true; }; // an older chat has a new message, and a new chat starts
                const sorted = () => [...window.__chats].sort((a, b) => b.last_timestamp.localeCompare(a.last_timestamp));
                window.fetch = (u, o = {}) => { const url = new URL(String(u && u.url || u), location.origin);
                    if (url.pathname === '/api/sessions/history/counts') return json({ all: window.__chats.length, group: 0, notes: 0, active: 0, starred: 0, archived: 0, by_agent_type: { claude: window.__chats.length }, tags: [] });
                    if (url.pathname === '/api/sessions/history') { window.__reads = (window.__reads || 0) + 1; const n = Number(url.searchParams.get('page_size') || 50), p = Number(url.searchParams.get('page') || 1); return json({ sessions: sorted().slice((p - 1) * n, p * n), total: window.__chats.length, page: p, page_size: n }); }
                    return R(u, o); }; return true; })()`);
            await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`!!document.getElementById('inbox-search')`, at + 'the Inbox', 10000);
            await ev(`import(${MOD} + 'inbox_tab.js').then(m => m.selectInboxTab('chats')).then(() => true)`);
            const ROWS = `[...document.querySelectorAll('#group-table-view tr[data-key], #group-table-view .ir-row[data-row-key]')].filter(r => r.getClientRects().length)`, KEY = r => `(${r}.dataset.key ?? ${r}.dataset.rowKey)`;
            await waitFor(`${ROWS}.length >= 30`, at + 'All chats lists its chats', 15000);
            await ev(framesJs(5));
            const SC = `(() => { let e = ${ROWS}[0]; while (e && e !== document.body && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return !e || e === document.body ? document.scrollingElement : e; })()`;
            const order = () => ev(`${ROWS}.map(r => ${KEY('r')})`);
            const rowAt = (x, y) => ev(`(() => { const r = document.elementFromPoint(${x}, ${y})?.closest('tr[data-key], .ir-row[data-row-key]'); return r ? { key: ${KEY('r')}, top: r.getBoundingClientRect().top } : null; })()`);
            const topOf = key => ev(`(() => { const r = ${ROWS}.find(x => ${KEY('x')} === ${JSON.stringify(key)}); return r ? r.getBoundingClientRect().top : null; })()`);
            // a post, 21 s later (the page's clock moves on): the next draw reads the list again, as a kept list older than 20 s is (mailbox_chats.js STALE_MS), and draws what came
            const post = async (id, w) => { const n = await ev(`window.__chats.length`); await ev(`window.__post(${JSON.stringify(id)})`); await ev(`(() => { if (!window.__clock) { const now = Date.now.bind(Date); window.__clock = 0; Date.now = () => now() + window.__clock; } window.__clock += 21000; return import(${MOD} + 'sidebar_groups.js').then(g => { g.refreshGroupTable('hub-inbox'); return true; }); })()`);
                await waitFor(`${ROWS}.some(r => ${KEY('r')}.endsWith(':new' + window.__posts))`, w + 'the new chat is listed (a redraw waits up to 10 s while the pointer hovers: sidebar_groups.js)', 15000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify(await ev(`({ keys: ${ROWS}.slice(0, 4).map(r => ${KEY('r')}), n: ${ROWS}.length, reads: window.__reads, chats: window.__chats.length, static: window.__coralStatic, count: document.querySelector('#group-table-view')?.innerText.slice(0, 120) })`))); }); await ev(framesJs(6)); return n; };
            const bottomKey = async () => (await order()).filter(k => /:c\d\d$/.test(k)).pop().split(':').pop();
            if (!mobile) {
                // 1. at the top, the pointer resting on a row: three posts (the 2nd to a chat above the pointed row, so the new chat and the moved one are above it), the same row stays
                // under the pointer, where it was; a new chat newer than every shown one goes to the top, not down by the chat it followed in the fresh order
                await ev(`(${SC}).scrollTop = 0; true`); await ev(framesJs(3));
                const box = await ev(`(() => { const r = ${ROWS}[5].getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: box.x, y: box.y });
                const under = await rowAt(box.x, box.y); assert.ok(under, at + 'a row under the pointer');
                const before = await order();
                for (let i = 0; i < 3; i++) {
                    const w = at + `pointer resting at the top, post ${i + 1}: `;
                    const shownNow = await order(), above = shownNow[shownNow.indexOf(under.key) - 2].split(':').pop();
                    await post(i === 1 ? above : await bottomKey(), w);
                    const now = await rowAt(box.x, box.y);
                    assert.ok(now && now.key === under.key && Math.abs(now.top - under.top) <= SLACK, w + 'the same row stays under the pointer, where it was: ' + JSON.stringify({ under, now, st: await ev(`(${SC}).scrollTop`), first: (await order()).slice(0, 7) }));
                    const shown = (await order()).filter(k => before.includes(k));
                    assert.deepEqual(shown, before.filter(k => shown.includes(k)), w + 'the chats keep the order the reader sees');
                    if (i === 1) assert.ok((await order())[0].endsWith(':new2'), w + 'the new chat is at the top of the list: ' + JSON.stringify((await order()).slice(0, 7)));
                }
                // the pointer leaves the list it rested on at the top (within 3 s of the last post): the list goes back to its top, the fresh order drawn, and stays there
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: 2, y: Math.round(height / 2) });
                await waitFor(`${ROWS}[0] && ${KEY(`${ROWS}[0]`)}.endsWith(':new3') && (${SC}).scrollTop <= 1`, at + 'with the pointer gone, the list is at its top with the newest chat first', 10000).catch(async e => { throw new Error(e.message + ' ' + JSON.stringify({ st: await ev(`(${SC}).scrollTop`), first: (await order()).slice(0, 3) })); });
                for (let i = 0; i < 6; i++) await ev(framesJs(6));
                assert.ok(await ev(`(${SC}).scrollTop <= 1`), at + 'nothing pulls the list down from its top after the pointer left: scrollTop ' + await ev(`(${SC}).scrollTop`));
            }
            // 2. scrolled to the middle: a post moves a chat from below to the top; the row being read stays where it was and the rows keep their order
            await ev(`(() => { const s = ${SC}, r = ${ROWS}[15], box = s === document.scrollingElement ? { top: 0 } : s.getBoundingClientRect(); s.scrollTop += r.getBoundingClientRect().top - box.top - 200; return true; })()`);
            await ev(framesJs(5));
            const read = await ev(`(() => { const s = ${SC}, top = (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top) + 200, r = ${ROWS}.find(x => x.getBoundingClientRect().bottom > top); return { key: ${KEY('r')}, top: r.getBoundingClientRect().top }; })()`);
            const before = await order();
            for (let i = 0; i < 2; i++) {
                const w = at + `scrolled, post ${i + 1}: `;
                await post(await bottomKey(), w);
                const now = await topOf(read.key);
                assert.ok(now != null && Math.abs(now - read.top) <= SLACK, w + 'the row being read stays where it was: ' + JSON.stringify({ read, now }));
                const shown = (await order()).filter(k => before.includes(k));
                assert.deepEqual(shown, before.filter(k => shown.includes(k)), w + 'the chats keep the order the reader sees');
            }
            // 3. the chat under the resting pointer leaves (archived elsewhere): the next row stays where it was (task #27214: the pointed row was the only one kept, so with it gone the list kept its old scroll number and shifted)
            if (!mobile) {
                const w = at + 'the pointed chat leaves: ';
                const p = await ev(`(() => { const s = ${SC}, top = (s === document.scrollingElement ? 0 : s.getBoundingClientRect().top) + 250, i = ${ROWS}.findIndex(x => x.getBoundingClientRect().top > top && /:c\\d\\d$/.test(${KEY('x')})), r = ${ROWS}[i], b = r.getBoundingClientRect(); return { key: ${KEY('r')}, next: ${KEY(`${ROWS}[i + 1]`)}, x: Math.round(b.left + 40), y: Math.round(b.top + b.height / 2) }; })()`);
                await Input.dispatchMouseEvent({ type: 'mouseMoved', x: p.x, y: p.y });
                assert.equal((await rowAt(p.x, p.y))?.key, p.key, w + 'the pointer rests on it');
                const was = await topOf(p.next);
                // it leaves and nothing comes in its place (a new chat would take its slot in the order kept under the pointer): the list is read again, as after a post
                await ev(`(() => { window.__chats = window.__chats.filter(c => c.session_id !== ${JSON.stringify(p.key.split(':').pop())}); window.__clock += 21000; return import(${MOD} + 'sidebar_groups.js').then(g => { g.refreshGroupTable('hub-inbox'); return true; }); })()`);
                await waitFor(`!${ROWS}.some(r => ${KEY('r')} === ${JSON.stringify(p.key)})`, w + 'the list is drawn without it', 15000);
                await ev(framesJs(6));
                assert.equal(await topOf(p.key), null, w + 'it is off the list');
                const now = await topOf(p.next);
                assert.ok(now != null && Math.abs(now - was) <= SLACK, w + 'the next chat stays where it was: ' + JSON.stringify({ next: p.next, was, now }));
            }
        }
        console.log('PASS All chats does not re-sort under a resting pointer or a scrolled reader');
    } finally { await client.close(); }
})().catch(e => { console.error(e && e.message || e); process.exit(1); });
