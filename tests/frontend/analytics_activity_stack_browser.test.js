// Analytics Inbox vs chat (the Operator's "activity screen", task #24651): no stretched boxes, and the tables across the page. On main 84b5a1055b the Inbox share card stretched to the height
// of the tall By kind of action card beside it (a grid row, align-items: stretch), leaving an empty box under its chart, and that card's table was folded into label lines in its narrow column. The
// Operator's review: "perhaps just put them as tables that span the screen". Asserted at 1280 and 1440, light and dark: no card is taller than its content and padding (8 px allowed), the two charts
// share the first row, By kind of action and By team each span the page with their columns (not folded), and each card starts within 24 px of the cards above it, and the table rows are compact (under 48 px; the Normal row size made them 72); at every width a folded table row
// is its name and figure lines, not a 72 px line each (the Normal row size's height is the whole row's); at 390 the cards are one column, each the width of the page. Isolated dev server; the read (GET /api/analytics/inbox-vs-chat) is answered in the page. CORAL_SCREENSHOT_DIR keeps
// the whole view at each width and theme.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { coralReady, framesJs } = require('./helpers/wait');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const TEAM = 'coral-go-team';
const today = new Date().toISOString().slice(0, 10);
const dayAgo = back => new Date(Date.parse(today + 'T00:00:00Z') - back * 86400000).toISOString().slice(0, 10);
const COUNTS = (days, teams = 3) => ({ days: Array.from({ length: days }, (_, i) => ({ day: dayAgo(days - 1 - i), inbox: 20 + i, chat: 40 - i, unknown: i % 3 === 0 ? 4 : 0 })),
    inbox: { chat_send: 300, approve: 140, comment: 62, answer_prompt: 26, file_review: 40, typed: 9 }, chat: { typed: 820, answer_prompt: 131, chat_send: 12 },
    unknown: { answer_prompt: 128 }, apart: { restart: 36, stop: 5, wake: 23 }, teams: [{ team: TEAM, inbox: 460, chat: 840 }, { team: 'research', inbox: 80, chat: 110 }, { team: 'design', inbox: 37, chat: 13 }, ...Array.from({ length: Math.max(0, teams - 3) }, (_, i) => ({ team: `team-${String(i + 4).padStart(2, '0')}`, inbox: 30 - (i % 30), chat: 9 }))].slice(0, teams),
    phone: { phone: 12, other: 30 }, record_since: dayAgo(days - 1), note: 'A record for you, not an audit.' });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    const shot = async (n, w, h, mobile) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true });
        const tall = await ev(`(() => { const v = document.getElementById('cost-dashboard-view'); return Math.min(6000, Math.ceil(v.getBoundingClientRect().top + v.scrollHeight)); })()`);
        await Emulation.setDeviceMetricsOverride({ width: w, height: Math.max(h, tall), deviceScaleFactor: 1, mobile }); await ev(framesJs(2));
        fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await ev(framesJs(2)); };
    // each card: its box, the bottom of what it holds (children with their margins) plus its bottom padding and border, its tallest folded table row, and whether its table is folded
    const look = () => ev(`[...document.querySelectorAll('#cost-inbox-chat .atab-card')].filter(c => c.getClientRects().length).map(c => { const r = c.getBoundingClientRect(), s = getComputedStyle(c);
        const end = Math.max(...[...c.children].filter(k => k.getClientRects().length).map(k => k.getBoundingClientRect().bottom + parseFloat(getComputedStyle(k).marginBottom || 0)));
        return { title: c.querySelector('.atab-h')?.textContent.trim(), left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), h: Math.round(r.height),
            need: Math.round(end - r.top + parseFloat(s.paddingBottom) + parseFloat(s.borderBottomWidth)), foldedRow: Math.max(0, ...[...c.querySelectorAll('.dt-box.dt-folded .dt-row')].filter(r => r.getClientRects().length).map(r => Math.round(r.getBoundingClientRect().height))), folded: !!c.querySelector('.atab-tframe .dt-box.dt-folded'), rowH: Math.max(0, ...[...c.querySelectorAll('.atab-tframe .dt-row')].filter(r => r.getClientRects().length).map(r => Math.round(r.getBoundingClientRect().height))) }; })`);
    const openTab = async (w, h, mobile, theme, teams = 3) => {
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
        await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await setTheme(ev, theme);
        await ev(`(() => { const body = { days_asked: 30, generated_at: new Date().toISOString(), counts: ${JSON.stringify(COUNTS(30, teams))} }; const R = window.fetch.bind(window);
            const ok = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (u, o = {}) => { const p = new URL(String(u), location.origin).pathname;
                if (p === '/api/analytics/inbox-vs-chat') return ok(body);
                if (p === '/api/board/projects') return ok([{ board_id: '${TEAM}', board_label: '${TEAM}' }]);
                return R(u, o); };
            window._coralSetLiveSessions([{ session_id: 'a-1', name: 'a-1', agent_type: 'claude', board_project: '${TEAM}', display_name: 'Backend Dev', working_directory: '/tmp/x' }]); return true; })()`);
        await ev(`window.switchNavTab('tokens'); true`);
        await waitFor(`[...document.querySelectorAll('#cost-nav-list .row-btn')].some(b => /Inbox vs chat/.test(b.textContent))`, 'the list of views', 10000);
        await ev(`[...document.querySelectorAll('#cost-nav-list .row-btn')].find(b => /Inbox vs chat/.test(b.textContent)).click(); true`);
        await waitFor(`document.querySelectorAll('#cost-inbox-chat .atab-card').length >= 4 && !!document.querySelector('#cost-inbox-chat svg path.atab-line')`, 'the tab drawn', 10000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [1440, 900, false], [390, 844, true]]) {
            for (const theme of ['dark', 'light']) {
                await run(`${w} ${theme}: Inbox vs chat: no stretched card, the tables across the page`, async () => {
                    await openTab(w, h, mobile, theme);
                    await ev(framesJs(3));
                    const cards = await look();
                    await shot(`activity-${w}-${theme}`, w, h, mobile);
                    const fat = cards.filter(c => c.h > c.need + 8).map(c => `${c.title} ${c.h} px for ${c.need} px of content`);
                    assert.deepEqual(fat, [], `${w} ${theme}: cards taller than their content: ${fat.join('; ')} (${JSON.stringify(cards)})`);
                    const tall = cards.filter(c => c.foldedRow > 110).map(c => `${c.title} ${c.foldedRow} px`); // a name line and two lines of figures with the row's padding are under 110 px; a 72 px line each made 163
                    assert.deepEqual(tall, [], `${w} ${theme}: folded table rows taller than their lines: ${tall.join('; ')}`);
                    const minLeft = Math.min(...cards.map(c => c.left));
                    if (!mobile) {
                        const by = t => cards.find(c => c.title === t), full = Math.max(...cards.map(c => c.width + c.left)) - minLeft;
                        assert.ok(Math.abs(by('Inbox share').top - by('Actions per day').top) < 4 && by('Actions per day').left > by('Inbox share').left + 100, `${w} ${theme}: the two charts share the first row: ${JSON.stringify(cards)}`);
                        const narrow = ['By kind of action', 'By team'].filter(t => Math.abs(by(t).width - full) >= 4 || by(t).folded).map(t => `${t} ${by(t).width} of ${full} px${by(t).folded ? ', folded' : ''}`);
                        assert.deepEqual(narrow, [], `${w} ${theme}: the tables span the page with their columns: ${narrow.join('; ')}`);
                        const tall = ['By kind of action', 'By team'].filter(t => by(t).rowH >= 48).map(t => `${t} ${by(t).rowH} px`); // the Operator: "This can be compact" (Normal rows were 72 px)
                        assert.deepEqual(tall, [], `${w} ${theme}: the tables' rows are compact: ${tall.join('; ')}`);
                        const gaps = cards.map(c => { const above = cards.filter(o => o.bottom <= c.top + 1 && o.left < c.left + c.width && c.left < o.left + o.width); return above.length ? [c.title, c.top - Math.max(...above.map(o => o.bottom))] : null; }).filter(g => g && g[1] > 24);
                        assert.deepEqual(gaps, [], `${w} ${theme}: each card starts within 24 px of the cards above it: ${JSON.stringify(gaps)}`);
                    } else {
                        const off = cards.filter(c => Math.abs(c.left - minLeft) >= 4 || Math.abs(c.width - cards[0].width) >= 4).map(c => c.title);
                        assert.deepEqual(off, [], `390 ${theme}: one column, every card the same width: ${JSON.stringify(cards)}`);
                    }
                });
            }
        }
        // a long table is limited (the Operator: "The tables can get very long with lots of agents, so make sure to limit them"): a page of 10 rows under the pager Team communication uses (task #24666)
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await run(`${w}: a long By team table shows 10 rows a page, and the pager moves through them`, async () => {
                await openTab(w, h, mobile, 'dark', 48); await ev(framesJs(3));
                const team = `[...document.querySelectorAll('#cost-inbox-chat .atab-card')].find(c => c.querySelector('.atab-h')?.textContent.trim() === 'By team')`;
                const state = () => ev(`(() => { const c = ${team}, rows = [...c.querySelectorAll('.atab-paged .dt-row')].filter(r => r.getClientRects().length);
                    return { rows: rows.length, first: (rows[0]?.querySelector('.dt-cell, td') || rows[0])?.textContent.trim(), say: c.querySelector('.atab-pager .atab-day-say')?.textContent || null, cardH: Math.round(c.getBoundingClientRect().height),
                        next: !!c.querySelector('.atab-pager button[aria-label^="Next page"]:not(:disabled)'), prev: !!c.querySelector('.atab-pager button[aria-label^="Previous page"]:not(:disabled)'),
                        btnH: Math.round(c.querySelector('.atab-pager button')?.getBoundingClientRect().height || 0) }; })()`);
                const s1 = await state();
                assert.ok(s1.rows === 10 && s1.say === '1\u201310 of 48' && s1.next && !s1.prev, 'the first page of 10: ' + JSON.stringify(s1));
                if (mobile) assert.ok(s1.btnH >= 44, 'a phone\'s pager buttons are 44 px: ' + s1.btnH);
                if (!mobile) await shot(`activity-${w}-long-teams`, w, h, mobile);
                await ev(`${team}.querySelector('.atab-pager button[aria-label^="Next page"]').click(); true`); await ev(framesJs(2));
                const s2 = await state();
                assert.ok(s2.rows === 10 && s2.say === '11\u201320 of 48' && s2.prev && s2.first === 'team-11', 'the next page: ' + JSON.stringify(s2));
                assert.ok(Math.abs(s2.cardH - s1.cardH) <= 4, 'a page does not grow the card: ' + JSON.stringify([s1.cardH, s2.cardH]));
                for (let i = 0; i < 3; i++) { await ev(`${team}.querySelector('.atab-pager button[aria-label^="Next page"]').click(); true`); await ev(framesJs(2)); }
                const s3 = await state();
                assert.ok(s3.rows === 8 && s3.say === '41\u201348 of 48' && !s3.next, 'the last page holds the last 8: ' + JSON.stringify(s3));
                if (process.env.CORAL_SCREENSHOT_DIR) { await ev(`${team}.scrollIntoView({ block: 'start' }); true`); await ev(framesJs(2)); fs.writeFileSync(`${process.env.CORAL_SCREENSHOT_DIR}/activity-${w}-long-teams-last.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
                await ev(`${team}.querySelector('.atab-pager button[aria-label^="Previous page"]').click(); true`); // back towards the first page for the next run (the page is kept by the table's name)
                for (let i = 0; i < 4; i++) { await ev(`(() => { const b = ${team}.querySelector('.atab-pager button[aria-label^="Previous page"]:not(:disabled)'); if (b) b.click(); return true; })()`); await ev(framesJs(1)); }
            });
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
