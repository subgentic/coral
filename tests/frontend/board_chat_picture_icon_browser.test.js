// The team board's Chat view adds a picture with the same icon control as its Table view (task #23098; the Operator asked for the picture icon in the board chat, task #22908): no "+ Add image" text button on
// a row of its own. In both views, at 1280 and on a 390 px phone: the control shows the picture glyph only, keeps its name, is a 44 px target, and sits on the text's row between the text and Send.
// CORAL_SCREENSHOT_DIR=<dir> saves each view. A real board over the API on the isolated dev server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'pic-icon-' + Date.now().toString(36);
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(r => r.status)`);
    const shot = require('./helpers/browser_shot')(Page);
    // The picture control of the board page's composer: what it shows, its name, its box, and the text's and Send's boxes.
    const measure = () => ev(`(() => { const form = document.querySelector('.mb-post-form'), add = form.querySelector('.ac-add-image'), ta = document.getElementById('mb-post-input'), send = form.querySelector('.mb-post-send-btn');
        const box = e => { const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };
        const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden';
        const glyph = [...add.children].find(shown);
        return { name: add.getAttribute('aria-label') || add.textContent.trim(), words: [...add.childNodes].filter(n => n.nodeType === 3 ? n.textContent.trim() : shown(n) && n.textContent.trim()).map(n => n.textContent.trim()),
            before: getComputedStyle(add, '::before').content, glyph: glyph ? glyph.outerHTML.replace(/\\s+/g, ' ') : null, add: box(add), ta: box(ta), send: box(send), field: box(form.querySelector('.field-pictures')), picker: box(add.closest('.ac-picker')), card: box(form.querySelector('.mb-post-card')),
            hscroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (w === 1280) {
                assert.equal(await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-s' }), 200);
                assert.equal(await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Boss', content: 'Hello.' }), 200);
            }
            await Page.navigate({ url: `${BASE}/team/${B}/messages` }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const views = {};
            for (const view of ['Table', 'Chat']) {
                // The switch is drawn after the page is ready, and the view is remembered (coral.board.view): the 390 pass opens on the Chat the 1280 pass left. Click only once the button is there, and wait for it to take.
                const btn = `[...document.querySelectorAll('.mb-view-btn')].find(b => b.textContent.trim() === ${JSON.stringify(view)})`;
                await waitFor(`!!${btn}`, `${w} ${view}: the view switch`, 15000);
                await ev(`${btn}.click(); true`);
                await waitFor(`${btn}.getAttribute('aria-pressed') === 'true'`, `${w} ${view}: the view switch takes`, 15000);
                await waitFor(`${view === 'Table' ? '' : '!'}document.querySelector('.mb-board:has(.mb-table)') && !!document.querySelector('.mb-post-form .ac-add-image') && document.querySelector('.mb-post-form .ac-add-image').getClientRects().length > 0 && document.querySelector('.mb-post-send-btn').getAnimations().length === 0`, `${w} ${view}: the composer`, 15000);
                await shot(`board-picture-${w}-${view.toLowerCase()}`);
                const m = views[view] = await measure(); const at = `${w} ${view}`;
                check(m.words.length === 0 && /^(none|normal)$/.test(m.before), `${at}: the picture control shows no words, only the glyph: ${JSON.stringify({ words: m.words, before: m.before })}`);
                check(!!m.glyph && /<svg/.test(m.glyph), `${at}: the picture glyph is shown: ${m.glyph}`);
                check(/image/i.test(m.name), `${at}: the control keeps its name: ${m.name}`);
                check(m.add.w >= 44 && m.add.h >= 44, `${at}: a 44 px target: ${JSON.stringify(m.add)}`);
                const mid = m.add.t + m.add.h / 2;
                check(mid > m.ta.t - 1 && mid < m.ta.b + 1 && m.add.l >= m.ta.r - 1 && m.add.r <= m.send.l + 1, `${at}: on the text's row, between the text and Send (not a row of its own): ${JSON.stringify({ add: m.add, ta: m.ta, send: m.send })}`);
                check(!m.hscroll, `${at}: no horizontal scroll`);
                if (mobile && view === 'Chat') check(Math.abs(m.field.t - m.picker.t) <= 1 && Math.abs(m.field.b - m.picker.b) <= 1 && Math.abs(m.field.r - m.picker.l) <= 1, `${at}: one box, both halves level: ${JSON.stringify({ field: m.field, picker: m.picker })}`);
            }
            // Chat on the phone is one outlined box: the two halves stay level with a draft of several lines, and the box goes back to one row when the placeholder changes under it (task #27135).
            if (mobile) {
                const level = async when => { const m = await measure(); check(Math.abs(m.field.t - m.picker.t) <= 1 && Math.abs(m.field.b - m.picker.b) <= 1, `390 Chat ${when}: one box, both halves level: ${JSON.stringify({ field: m.field, picker: m.picker })}`); return m; };
                const ta = `document.getElementById('mb-post-input')`;
                const frames = () => ev('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'); // the box has been sized and laid out
                await ev(`${ta}.value = 'one\\ntwo\\nthree'; true`); await frames(); await level('with three lines typed');
                await ev(`${ta}.value = ''; ${ta}.placeholder = 'A placeholder long enough to wrap onto a second and a third line in this narrow box'; ${ta}.dispatchEvent(new Event('input')); true`); await frames();
                await ev(`${ta}.placeholder = 'Message team…'; true`); await frames();
                const m = await level('after the placeholder changes'); check(m.field.h <= 46, `390 Chat after the placeholder changes: back to one row, not ${m.field.h} px`);
            }
            check(views.Chat.glyph === views.Table.glyph, `${w}: Chat shows the Table's glyph: ${JSON.stringify([views.Chat.glyph, views.Table.glyph])}`);
            check(views.Chat.add.w === views.Table.add.w && views.Chat.add.h === views.Table.add.h, `${w}: Chat's control is the Table's size: ${JSON.stringify([views.Chat.add, views.Table.add])}`);
        }
        assert.deepEqual(problems, [], 'the board picture control:\n  ' + problems.join('\n  '));
        console.log('PASS the board picture control is the same icon in Chat and Table, on the text row, at 1280 and 390');
    } finally { try { await removeBoards(ev, [B]); } catch (e) {} try { await client.close(); } catch (e) {} }
})().catch(e => { console.error(e); process.exit(1); });
