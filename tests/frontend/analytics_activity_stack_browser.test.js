// Analytics Inbox vs chat (the Operator's "activity screen", task #24651): each column of cards flows on its own. On main 84b5a1055b the Inbox share card stretched to the height of the tall
// By kind of action card beside it (a grid row, align-items: stretch), leaving an empty box under its chart, and Actions per day only began below that. Asserted at 1280 and 1440, light and dark: no
// card is taller than its content and padding (8 px allowed), the second left card starts within 24 px of the first one's bottom, and each folded table row is
// its name and figure lines, not a 72 px line each (the Normal row size's height is the whole row's); at 390 the cards are one column, each the width of the page. Isolated dev server; the read (GET /api/analytics/inbox-vs-chat) is answered in the page. CORAL_SCREENSHOT_DIR keeps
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
const COUNTS = days => ({ days: Array.from({ length: days }, (_, i) => ({ day: dayAgo(days - 1 - i), inbox: 20 + i, chat: 40 - i, unknown: i % 3 === 0 ? 4 : 0 })),
    inbox: { chat_send: 300, approve: 140, comment: 62, answer_prompt: 26, file_review: 40, typed: 9 }, chat: { typed: 820, answer_prompt: 131, chat_send: 12 },
    unknown: { answer_prompt: 128 }, apart: { restart: 36, stop: 5, wake: 23 }, teams: [{ team: TEAM, inbox: 460, chat: 840 }, { team: 'research', inbox: 80, chat: 110 }, { team: 'design', inbox: 37, chat: 13 }],
    phone: { phone: 12, other: 30 }, record_since: dayAgo(days - 1), note: 'A record for you, not an audit.' });

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const run = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + (e && e.message)); process.exitCode = 1; } };
    const shot = async (n, w, h, mobile) => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true });
        const tall = await ev(`(() => { const v = document.getElementById('cost-dashboard-view'); return Math.min(6000, Math.ceil(v.getBoundingClientRect().top + v.scrollHeight)); })()`);
        await Emulation.setDeviceMetricsOverride({ width: w, height: Math.max(h, tall), deviceScaleFactor: 1, mobile }); await ev(framesJs(2));
        fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
        await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await ev(framesJs(2)); };
    // each card: its box, the bottom of what it holds (children with their margins) plus its bottom padding and border, and its tallest folded table row
    const look = () => ev(`[...document.querySelectorAll('#cost-inbox-chat .atab-card')].filter(c => c.getClientRects().length).map(c => { const r = c.getBoundingClientRect(), s = getComputedStyle(c);
        const end = Math.max(...[...c.children].filter(k => k.getClientRects().length).map(k => k.getBoundingClientRect().bottom + parseFloat(getComputedStyle(k).marginBottom || 0)));
        return { title: c.querySelector('.atab-h')?.textContent.trim(), left: Math.round(r.left), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), h: Math.round(r.height),
            need: Math.round(end - r.top + parseFloat(s.paddingBottom) + parseFloat(s.borderBottomWidth)), foldedRow: Math.max(0, ...[...c.querySelectorAll('.dt-box.dt-folded .dt-row')].filter(r => r.getClientRects().length).map(r => Math.round(r.getBoundingClientRect().height))) }; })`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [1440, 900, false], [390, 844, true]]) {
            for (const theme of ['dark', 'light']) {
                await run(`${w} ${theme}: each column of Inbox vs chat cards flows on its own`, async () => {
                    await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile });
                    await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: theme }] });
                    await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await setTheme(ev, theme);
                    await ev(`(() => { const body = { days_asked: 30, generated_at: new Date().toISOString(), counts: ${JSON.stringify(COUNTS(30))} }; const R = window.fetch.bind(window);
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
                    await ev(framesJs(3));
                    const cards = await look();
                    await shot(`activity-${w}-${theme}`, w, h, mobile);
                    const fat = cards.filter(c => c.h > c.need + 8).map(c => `${c.title} ${c.h} px for ${c.need} px of content`);
                    assert.deepEqual(fat, [], `${w} ${theme}: cards taller than their content: ${fat.join('; ')} (${JSON.stringify(cards)})`);
                    const tall = cards.filter(c => c.foldedRow > 110).map(c => `${c.title} ${c.foldedRow} px`); // a name line and two lines of figures with the row's padding are under 110 px; a 72 px line each made 163
                    assert.deepEqual(tall, [], `${w} ${theme}: folded table rows taller than their lines: ${tall.join('; ')}`);
                    const minLeft = Math.min(...cards.map(c => c.left));
                    if (!mobile) {
                        const left = cards.filter(c => Math.abs(c.left - minLeft) < 4).sort((a, b) => a.top - b.top);
                        assert.ok(left.length >= 2 && left[1].top - left[0].bottom <= 24, `${w} ${theme}: the second left card starts within 24 px of the first: ${JSON.stringify(left)}`);
                    } else {
                        const off = cards.filter(c => Math.abs(c.left - minLeft) >= 4 || Math.abs(c.width - cards[0].width) >= 4).map(c => c.title);
                        assert.deepEqual(off, [], `390 ${theme}: one column, every card the same width: ${JSON.stringify(cards)}`);
                    }
                });
            }
        }
    } finally { await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
