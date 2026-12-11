// Task #25813 (the Operator's calendar mock v2 on goal #415): Inbox > Chats > All chats has a Calendar button beside Filters. It opens a month next to the list (above it on a phone): a day has up to three
// dots for its chats and "+N" beyond, today a ring, the picked day filled, empty days quiet. A day, a drag, Shift and arrows, or Today / This week / This month cut the list to those days (from, to and tz on the
// history read, task #25812) and the date is a chip "Date: Tue 8 Dec". Closing the calendar keeps the date (the button has a mark). Keyboard as the mock's section 6. A day with nothing says so in one line with
// Clear the date. The month's code loads on the first open; the open calendar is remembered per list. Today is Thursday 10 December 2026 and the browser is in Europe/Paris; GET /api/sessions/history and its
// counts are stood in (the requests are recorded). 1280 and 390, light and dark. Task #25870: while the Calendar is open or a date is on, the list is the mock's day list (cal_rows.js): a heading per day
// with its count, rows of title, agent, team and the time of day; the date is a line under the bar, the chip and Clear, at every width.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { setTheme } = require('./helpers/contrast');
const { floatProbe, searchClearProbe } = require('./helpers/calendar_layout');

const DAYS = { '2026-12-01': 3, '2026-12-02': 2, '2026-12-03': 2, '2026-12-04': 5, '2026-12-05': 1, '2026-12-07': 3, '2026-12-08': 7, '2026-12-09': 4, '2026-12-10': 2 };
const TITLES = ['Export times out over 500 lines', 'Login page blank in Safari', 'Rewrite the install guide', 'Competitor pricing table', 'Add index on invoice_lines', 'Glossary: first 20 words', 'Refund rounding bug'];
const WHO = ['Lead Developer', 'QA Engineer', 'Docs Writer', 'Researcher'], TEAMS = ['billing-team', 'billing-team', 'docs-team', 'research'];
const ROWS = Object.entries(DAYS).flatMap(([day, n]) => Array.from({ length: n }, (_, i) => ({ session_id: `s-${day}-${i}`, source_type: 'claude', agent_name: WHO[i % 4], display_name: WHO[i % 4], board_name: TEAMS[i % 4], summary: TITLES[i % 7], title: TITLES[i % 7],
    last_timestamp: `${day}T${String(8 + i).padStart(2, '0')}:${String(10 + i * 7).padStart(2, '0')}:00+01:00`, duration_sec: 600, starred: false, archived: false, active: false, tags: [] }))).sort((a, b) => b.last_timestamp.localeCompare(a.last_timestamp));
const COUNTS = { all: ROWS.length, group: 0, notes: 0, starred: 0, active: 0, archived: 0, by_agent_type: { claude: ROWS.length }, tags: [] };
// today is 10 December 2026, noon in the browser's zone: every new Date() and Date.now() of the page is moved there
const CLOCK = `(() => { const R = Date, off = new R(2026, 11, 10, 12, 0, 0).getTime() - R.now();
    class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } }
    window.Date = D; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    const check = (label, ok, detail) => { if (!ok) failures.push(label); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !ok ? ' - ' + detail : ''}`); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const reads = () => ev(`window.__hist || []`);
    const lastList = async () => (await reads()).filter(p => !p.calendar).slice(-1)[0] || null;
    const chipText = () => ev(`[...document.querySelectorAll('.inbox-folder-toolbar :is(.list-bar-chip-text, .list-bar-calendar-chip-text)')].filter(e => e.getClientRects().length).map(e => e.textContent).join('|')`); // the chips shown: the row's at 1280, the date line's at 390
    const btn = `document.querySelector('.inbox-folder-toolbar .list-bar-calendar')`;
    const day = d => `document.querySelector('.cal-panel [data-day="${d}"]')`;
    const cell = d => ev(`(() => { const b = ${day(d)}; if (!b) return null; return { cls: b.className, label: b.getAttribute('aria-label'), dots: b.querySelectorAll('.cal-dot').length, more: b.querySelector('.cal-more')?.textContent || '', sel: b.parentNode.getAttribute('aria-selected'), cur: b.getAttribute('aria-current') }; })()`);
    const focused = () => ev(`document.activeElement?.dataset?.day || document.activeElement?.className || ''`);
    const key = (k, shift = false) => ev(`(() => { const t = document.activeElement; t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, shiftKey: ${shift}, bubbles: true, cancelable: true })); return true; })()`);
    const press = async d => { await ev(`(() => { const b = ${day(d)}, r = b.getBoundingClientRect(), o = { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 1 }; b.dispatchEvent(new PointerEvent('pointerdown', o)); document.dispatchEvent(new PointerEvent('pointerup', o)); return true; })()`); await settle(150); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: CLOCK }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'Europe/Paris' });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 900, true]]) for (const theme of ['dark', 'light']) {
            const label = `${w} ${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings');
            await ev(`try { for (const k of Object.keys(localStorage)) if (/^coral-(inbox-chats-filters|calendar-open)/.test(k)) localStorage.removeItem(k); } catch {} true`);
            await setTheme(ev, theme);
            await ev(`(() => { const R = window.fetch, rows = ${JSON.stringify(ROWS)}, days = ${JSON.stringify(DAYS)}; window.__hist = [];
                const dayOf = s => new Date(s.last_timestamp).toLocaleDateString('sv-SE');
                window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    if (url.pathname === '/api/sessions/history/counts') return json(${JSON.stringify(COUNTS)});
                    if (url.pathname === '/api/sessions/history') { const p = Object.fromEntries(url.searchParams); window.__hist.push(p);
                        if (p.calendar) return json({ calendar: p.calendar, tz: p.tz, days: p.calendar === '2026-12' ? days : {} });
                        const list = rows.filter(s => (!p.from || dayOf(s) >= p.from) && (!p.to || dayOf(s) <= p.to));
                        return json({ sessions: list, total: list.length, page: 1, page_size: 50 }); }
                    return R(u, o); }; return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders', 10000);
            if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'chats'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            else await ev(`document.querySelector('.view-list-item[data-key="chats"]').click(); true`);
            await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length >= 5 && !!${btn}`, 'All chats with its Calendar button', 10000); await settle(300);

            // the button, beside Filters; the month's code is not loaded yet
            const b0 = await ev(`(() => { const b = ${btn}, t = document.querySelector('.inbox-folder-toolbar .list-bar-toggle'); return { name: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), afterFilters: t && t.nextElementSibling === b,
                sameRow: t && Math.abs(t.getBoundingClientRect().top - b.getBoundingClientRect().top) < 4, rightOf: t && b.getBoundingClientRect().left >= t.getBoundingClientRect().right - 1, word: b.querySelector('.list-bar-calendar-text')?.getClientRects().length > 0, mark: !b.querySelector('.list-bar-calendar-mark').hidden,
                lazy: !performance.getEntriesByType('resource').some(e => /calendar_panel\\.js/.test(e.name)), panel: !!document.querySelector('.cal-panel') }; })()`);
            check(`${label}: a Calendar button sits right after Filters (on screen too), in its row, closed, with no mark`, b0.name === 'Calendar' && b0.expanded === 'false' && b0.afterFilters && b0.rightOf && b0.sameRow && !b0.mark, JSON.stringify(b0));
            check(`${label}: the word Calendar is shown at 1280 and left to the icon at 390, as the mock draws it`, b0.word === !mobile, JSON.stringify(b0));
            check(`${label}: the month's code and its panel are not loaded before the first open`, b0.lazy && !b0.panel, JSON.stringify(b0));

            await ev(`${btn}.click(); true`);
            await waitFor(`!!document.querySelector('.cal-panel:not([hidden]) .cal-day .cal-dot')`, 'the month with its dots', 8000); await settle(200);
            const cal = (await reads()).filter(p => p.calendar);
            check(`${label}: the dots are one read of the month: calendar=2026-12 with the browser's zone and the folder's own rule, no day`, cal.length === 1 && cal[0].calendar === '2026-12' && cal[0].tz === 'Europe/Paris' && cal[0].type === 'agent' && !cal[0].from && !cal[0].page, JSON.stringify(cal));
            const m = await ev(`(() => { const p = document.querySelector('.cal-panel'), wk = [...p.querySelectorAll('.cal-weekday')].map(x => [...x.children].find(c => c.getClientRects().length)?.textContent).join(' ');
                return { title: p.querySelector('.cal-title').textContent, days: p.querySelectorAll('.cal-day').length, wk, quick: [...p.querySelectorAll('.cal-quick-btn')].map(x => x.textContent).join('|'), legend: p.querySelector('.cal-legend').textContent.replace(/\\s+/g, ' ').trim(),
                    expanded: ${btn}.getAttribute('aria-expanded'), over: document.documentElement.scrollWidth - innerWidth }; })()`);
            check(`${label}: the month is December 2026, five weeks (as many as it needs) Monday first, Today / This week / This month, and the legend`, m.title === 'December 2026' && m.days === 35 && m.wk === (mobile ? 'M T W T F S S' : 'Mon Tue Wed Thu Fri Sat Sun') && m.quick === 'Today|This week|This month' && /one dot = one chat/.test(m.legend) && /\+4 more than three/.test(m.legend) && m.expanded === 'true', JSON.stringify(m));
            check(`${label}: nothing is wider than the screen`, m.over <= 0, String(m.over));
            const d8 = await cell('2026-12-08'), d6 = await cell('2026-12-06'), d10 = await cell('2026-12-10'), d5 = await cell('2026-12-05'), d30 = await cell('2026-11-30');
            check(`${label}: Tue 8 has three dots and +4, and is heard as "Tuesday 8 December, 7 chats"`, d8.dots === 3 && d8.more === '+4' && d8.label === 'Tuesday 8 December, 7 chats', JSON.stringify(d8));
            check(`${label}: Sat 5 has one dot`, d5.dots === 1 && !d5.more, JSON.stringify(d5));
            check(`${label}: Sun 6 is empty and quiet, 30 November is outside the month`, /is-empty/.test(d6.cls) && d6.dots === 0 && /is-out/.test(d30.cls), JSON.stringify([d6, d30]));
            check(`${label}: today (Thu 10) has the ring and aria-current=date`, /is-today/.test(d10.cls) && d10.cur === 'date', JSON.stringify(d10));
            const lay = await ev(`(() => { const n = document.querySelector('.cal-panel'), p = n.getBoundingClientRect(), l = document.querySelector('#group-table-view .cal-days').getBoundingClientRect(), bar = document.querySelector('.inbox-folder-toolbar').getBoundingClientRect();
                const btn = document.querySelector('.inbox-folder-toolbar .list-bar-calendar').getBoundingClientRect(), line = document.querySelector('.inbox-folder-toolbar .list-bar-calendar-line:not([hidden])')?.getBoundingClientRect();
                return { fixed: getComputedStyle(n).position === 'fixed', over: p.left < l.right && p.right > l.left && p.top < l.bottom, clear: p.right <= l.left + 1, listW: Math.round(l.width), barW: Math.round(bar.width), underBtn: p.top >= btn.bottom, underLine: !line || p.top >= line.bottom, above: p.bottom <= l.top + 1, under: p.top >= bar.bottom - 1, w: Math.round(p.width), inView: p.left >= 0 && p.right <= innerWidth }; })()`);
            // a phone: the month above the rows; a desktop: a panel floating under the button and the date line, over the list, which keeps the bar's full width (the Operator on the side-by-side v2, task #25870)
            check(`${label}: the month is ${mobile ? 'above the list, under the bar' : 'a floating panel beside the list, not over it, and the list as wide as the bar (the Operator on side-by-side v4: it covered too much)'}`, mobile ? lay.above && lay.under : lay.fixed && lay.clear && lay.inView && lay.listW >= lay.barW - 40, JSON.stringify(lay));
            const bsz = await ev(`(() => { const r = document.querySelector('.inbox-folder-toolbar .list-bar-calendar').getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()`);
            if (mobile) check(`${label}: the Calendar button is a square 44 px icon button, not a sliver (the Operator on the side-by-side v2)`, bsz.w >= 44 && Math.abs(bsz.w - bsz.h) <= 2, JSON.stringify(bsz));
            if (!mobile && theme === 'dark') { // the month's spot at 820 wide, and with the sidebar shut (task #25882)
                await Emulation.setDeviceMetricsOverride({ width: 820, height: 820, deviceScaleFactor: 1, mobile: false }); await settle(400);
                const f820 = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar'));
                check(`${label}: at 820 wide the month is over the left sidebar, or under its button when the sidebar is too narrow; all in the window`, f820.ok && f820.inView && f820.cut <= 1, JSON.stringify(f820));
                await shot(`calendar-chats-open-820-${theme}`);
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile: false }); await settle(300);
                await ev(`window.toggleSidebarRail(); true`); await settle(500);
                const shut = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar'));
                check(`${label}: with the sidebar shut, the month opens right under the Calendar button, beside it, all in the window`, shut.spot === 'button' && shut.ok && shut.inView && shut.cut <= 1, JSON.stringify(shut));
                await shot(`calendar-chats-open-railshut-${w}-${theme}`);
                await ev(`window.toggleSidebarRail(); true`); await settle(500);
                const back = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar'));
                check(`${label}: the sidebar open again, the month is back over it`, back.spot === 'sidebar' && back.ok, JSON.stringify(back));
            }
            if (!mobile) { // a click outside the floating month puts it away; the button opens it again
                const shut = await ev(`(() => { const t = document.querySelector('#group-table-view .cal-day-head') || document.body; t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); const b = document.querySelector('.inbox-folder-toolbar .list-bar-calendar'); return { hidden: document.querySelector('.cal-panel').hidden, expanded: b.getAttribute('aria-expanded') }; })()`);
                check(`${label}: a click outside the floating month puts it away`, shut.hidden && shut.expanded === 'false', JSON.stringify(shut));
                await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-calendar').click(); true`); await waitFor(`!document.querySelector('.cal-panel').hidden`, 'the month again', 5000); await settle(300);
            }
            const heads = await ev(`[...document.querySelectorAll('#group-table-view .cal-day-head')].slice(0, 3).map(h => h.querySelector('.cal-day-name').textContent + ' | ' + h.querySelector('.cal-day-count').textContent)`);
            check(`${label}: open with nothing picked, the list is the mock's day list: Today, Yesterday, then "Tuesday, 8 December", each with its count`, JSON.stringify(heads) === JSON.stringify(['Today | 2 chats', 'Yesterday | 4 chats', 'Tuesday, 8 December | 7 chats']), JSON.stringify(heads));
            await shot(`calendar-chats-open-${w}-${theme}`);

            // a day: the list is that day
            await press('2026-12-08');
            await waitFor(`(window.__hist || []).some(p => p.from === '2026-12-08' && p.to === '2026-12-08')`, 'a read of Tue 8', 6000); await settle(300);
            const r8 = await lastList();
            check(`${label}: picking Tue 8 reads from=to=2026-12-08 with tz Europe/Paris and the folder's rule`, r8 && r8.from === '2026-12-08' && r8.to === '2026-12-08' && r8.tz === 'Europe/Paris' && r8.type === 'agent' && !r8.date_from, JSON.stringify(r8));
            check(`${label}: the date is a chip "Date: Tue 8 Dec"`, /Date: Tue 8 Dec/.test(await chipText()), await chipText());
            const p8 = await cell('2026-12-08');
            check(`${label}: Tue 8 is the picked day`, /is-picked/.test(p8.cls) && p8.sel === 'true', JSON.stringify(p8));
            await waitFor(`document.querySelectorAll('#group-table-view .cal-row').length === 7`, 'the seven chats of Tue 8', 6000);
            check(`${label}: the list shows the seven chats of that day`, (await ev(`document.querySelectorAll('#group-table-view .cal-row').length`)) === 7);
            // the count with a date on: the day's chats of the folder's own total, "7 of 35" (the mock's "7 of 212"; review of task #25813)
            await waitFor(`(document.querySelector('#group-table-view .inbox-folder-head .session-group-count')?.textContent || '') === '7 of ${ROWS.length}'`, 'the count "7 of N"', 6000).catch(() => {});
            const countNow = await ev(`document.querySelector('#group-table-view .inbox-folder-head .session-group-count')?.textContent || ''`);
            check(`${label}: with a day on, the count reads "7 of ${ROWS.length}" (the folder's own total)`, countNow === `7 of ${ROWS.length}`, countNow);
            // the day's rows as the mock draws them: "TUESDAY, 8 DECEMBER" and "7 chats", then title, agent, team and the time of day, whole (task #25870)
            const dl = await ev(`(() => { const heads = [...document.querySelectorAll('#group-table-view .cal-day-head')].map(h => [h.querySelector('.cal-day-name').textContent, h.querySelector('.cal-day-count').textContent]);
                const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
                const rows = [...document.querySelectorAll('#group-table-view .cal-row')].map(b => { const q = s => b.querySelector(s); return { title: q('.cal-row-title').textContent, cut: q('.cal-row-title').scrollWidth > q('.cal-row-title').clientWidth + 1,
                    who: shown(q('.cal-row-who')) ? q('.cal-row-who').textContent : '', team: shown(q('.cal-row-note')) ? q('.cal-row-note').textContent : '', sub: shown(q('.cal-row-sub')) ? q('.cal-row-sub').textContent : '', time: q('.cal-row-time').textContent }; });
                return { heads, rows, over: document.documentElement.scrollWidth - innerWidth }; })()`);
            const r0 = dl.rows[0] || {};
            check(`${label}: one heading, "Tuesday, 8 December" with "7 chats"`, JSON.stringify(dl.heads) === JSON.stringify([['Tuesday, 8 December', '7 chats']]), JSON.stringify(dl.heads));
            check(`${label}: rows read the time of day, 24-hour (the newest 14:52 first, the oldest 08:10 last)`, r0.time === '14:52' && dl.rows[6]?.time === '08:10' && dl.rows.every(r => /^\d\d:\d\d$/.test(r.time)), JSON.stringify(dl.rows.map(r => r.time)));
            const facts = r => r.who && r.team ? `${r.who} · ${r.team}` : r.sub; // one line (a wide list: four columns) or two (beside the month, or a phone: "agent · team" under the title)
            check(`${label}: each row shows its agent and its team, and no title is cut`, dl.rows.every(r => / · /.test(facts(r) || '') && !r.cut) && facts(r0) === 'Docs Writer · docs-team', JSON.stringify(dl.rows));
            check(`${label}: nothing is wider than the screen`, dl.over <= 0, String(dl.over));
            const ln = await ev(`(() => { const l = document.querySelector('.list-bar-calendar-line'), c = l?.querySelector('.list-bar-calendar-clear'), bar = document.querySelector('.inbox-folder-toolbar .list-bar-search-row');
                return { line: !!l && !l.hidden && l.getClientRects().length > 0, clear: !!c && c.getClientRects().length > 0 && c.textContent, under: !!l && !!bar && l.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1,
                    rowChip: [...document.querySelectorAll('.inbox-folder-toolbar .list-bar-chip-text')].filter(e => e.getClientRects().length && /^Date:/.test(e.textContent)).length }; })()`);
            check(`${label}: the date is a line of its own under the bar, the chip and the word Clear, and the bar's row has no second Date chip`, ln.line && ln.clear === 'Clear' && ln.under && ln.rowChip === 0, JSON.stringify(ln));
            if (!mobile && !(await ev(`document.querySelector('.cal-panel')?.hidden !== false`))) { const fl = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar')); check(`${label}: with a day picked, the floating month is over the left sidebar, its width, level with the Calendar button, and all in the window (the Operator on side-by-side v4)`, fl.spot === 'sidebar' && fl.ok && fl.inView && fl.cut <= 1, JSON.stringify(fl)); }
            { const sc = await ev(searchClearProbe('.inbox-folder-toolbar .list-bar-calendar', '.inbox-folder-toolbar')); check(`${label}: the Calendar button and the search box do not overlap, and the search is more than a stub (Fable on 07f6aae004)`, sc.apart && sc.wide, JSON.stringify(sc)); }
            await shot(`calendar-chats-day-${w}-${theme}`);

            // the keyboard: one Tab stop; arrows a day or a week; Home today; PageDown the next month; Shift and arrows stretch; Enter picks and goes to the first row; Esc back and closed
            await ev(`${day('2026-12-08')}.focus(); true`);
            check(`${label}: the grid is one Tab stop (only the focused day has tabindex 0)`, (await ev(`document.querySelectorAll('.cal-panel .cal-day[tabindex="0"]').length`)) === 1);
            await key('ArrowRight'); check(`${label}: → moves to Wed 9`, (await focused()) === '2026-12-09', await focused());
            await key('ArrowDown'); check(`${label}: ↓ moves to Wed 16`, (await focused()) === '2026-12-16', await focused());
            await key('Home'); check(`${label}: Home goes to today`, (await focused()) === '2026-12-10', await focused());
            await key('PageDown'); await settle(100);
            check(`${label}: PageDown turns to January 2027 on the same date`, (await focused()) === '2027-01-10' && (await ev(`document.querySelector('.cal-title').textContent`)) === 'January 2027', await focused());
            await key('PageUp'); await settle(100);
            await ev(`${day('2026-12-07')}.focus(); true`);
            for (let i = 0; i < 6; i++) await key('ArrowRight', true);
            await waitFor(`(window.__hist || []).some(p => p.from === '2026-12-07' && p.to === '2026-12-13')`, 'a read of the week Mon 7 to Sun 13', 6000); await settle(300);
            check(`${label}: Shift and → stretch the pick from Mon 7 to Sun 13, sent once the keys rest`, /Date: Mon 7 Dec to Sun 13 Dec/.test(await chipText()) && /in-range/.test((await cell('2026-12-10')).cls), await chipText());
            await ev(`${day('2026-12-08')}.focus(); true`); await key('Enter'); await waitFor(`document.activeElement?.matches('#group-table-view .cal-row')`, 'the first row with the keyboard', 4000).catch(() => {});
            check(`${label}: Enter picks Tue 8 and the first row of the list takes the keyboard`, /Date: Tue 8 Dec/.test(await chipText()) && /cal-row/.test(await ev(`document.activeElement.className`)), await ev(`document.activeElement.className`));
            await key('Escape'); await settle(100);
            check(`${label}: Esc from the list goes back to the day in the grid`, /^2026-12-/.test(await focused()), await focused());
            await key('Escape'); await settle(200);
            const closed = await ev(`({ hidden: document.querySelector('.cal-panel').hidden, focus: document.activeElement === ${btn}, name: ${btn}.getAttribute('aria-label'), mark: !${btn}.querySelector('.list-bar-calendar-mark').hidden, chip: [...document.querySelectorAll('.inbox-folder-toolbar :is(.list-bar-chip-text, .list-bar-calendar-chip-text)')].filter(e => e.getClientRects().length).map(e => e.textContent).join('|') })`);
            check(`${label}: Esc in the grid closes the calendar, the button has the keyboard, the date stays and the button says so with its mark`, closed.hidden && closed.focus && /Date: Tue 8 Dec/.test(closed.chip) && closed.mark && /a date is on/.test(closed.name), JSON.stringify(closed));
            check(`${label}: closed with the date still on, the list stays the day's seven rows (the mock's \"closed, date on\")`, (await ev(`document.querySelectorAll('#group-table-view .cal-row').length`)) === 7);
            await shot(`calendar-chats-closed-${w}-${theme}`);

            // Today / This week / This month
            await ev(`${btn}.click(); true`); await waitFor(`!document.querySelector('.cal-panel').hidden`, 'the month again', 4000); await settle(150);
            const quick = async (n, from, to) => { await ev(`[...document.querySelectorAll('.cal-quick-btn')].find(b => b.textContent === ${JSON.stringify(n)}).click(); true`); await waitFor(`(window.__hist || []).some(p => p.from === '${from}' && p.to === '${to}')`, `${n}'s read`, 6000); };
            await quick('This week', '2026-12-07', '2026-12-13'); check(`${label}: This week is Mon 7 to Sun 13`, /Date: Mon 7 Dec to Sun 13 Dec/.test(await chipText()), await chipText());
            await quick('This month', '2026-12-01', '2026-12-31'); check(`${label}: This month is 1 to 31 December`, /Date: Tue 1 Dec to Thu 31 Dec/.test(await chipText()), await chipText());
            await quick('Today', '2026-12-10', '2026-12-10'); check(`${label}: Today is Thu 10`, /Date: Thu 10 Dec/.test(await chipText()), await chipText());

            // an empty day: one quiet line and Clear the date
            await press('2026-12-06');
            await waitFor(`!!document.querySelector('#group-table-view .cal-empty')`, 'the empty day line', 6000);
            const empty = await ev(`document.querySelector('#group-table-view .cal-empty').textContent`);
            check(`${label}: an empty day says "No chats on this day. Clear the date"`, empty === 'No chats on this day. Clear the date', empty);
            await shot(`calendar-chats-empty-${w}-${theme}`);
            await ev(`document.querySelector('.cal-empty-clear').click(); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .cal-row').length === ${ROWS.length}`, 'the whole list again, by day (the Calendar is still open)', 6000);
            check(`${label}: Clear the date brings the whole list back (the folder's kept rows), no chip, nothing picked`, !/Date:/.test(await chipText()) && !(await ev(`!!document.querySelector('.cal-panel .is-picked')`)), await chipText());

            // closed with no date on: the list's own table again, as the mock's "closed, nothing picked" (only the button is new); then open again for the next visit
            await ev(`${btn}.click(); true`);
            await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length >= 20 && !document.querySelector('#group-table-view .cal-row')`, 'the table again', 6000).catch(() => {});
            check(`${label}: closed with no date on, the list is its own table again (no day list)`, (await ev(`document.querySelectorAll('#group-table-view button.dt-primary').length >= 20 && !document.querySelector('#group-table-view .cal-row')`)));
            await ev(`${btn}.click(); true`); await waitFor(`!!document.querySelector('.cal-panel:not([hidden])')`, 'the month again', 4000);
            // remembered: the calendar left open is open again after a reload
            await Page.reload({}); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`window.switchNavTab('hub-inbox'); true`);
            await waitFor(`document.querySelectorAll('.view-list-item').length > 3 || !!document.querySelector('.view-list select')`, 'the folders again', 10000);
            if (mobile) await ev(`(() => { const s = document.querySelector('.view-list select'); s.value = 'chats'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            else await ev(`document.querySelector('.view-list-item[data-key="chats"]').click(); true`);
            await waitFor(`!!document.querySelector('.cal-panel:not([hidden])')`, 'the calendar open again', 8000).catch(() => {});
            check(`${label}: the calendar left open is open again on the next visit`, !!(await ev(`document.querySelector('.cal-panel:not([hidden])')`)));
        }
    } catch (e) { failures.push(`threw: ${e && e.stack || e}`); console.log(e); }
    console.log(failures.length ? `FAIL ${failures.length}:\n  ${failures.join('\n  ')}` : 'PASS calendar on All chats');
    await client.close(); process.exit(failures.length ? 1 : 0);
})();
