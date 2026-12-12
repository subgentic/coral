// Task #25813 (the Operator's calendar mock v2 on goal #415, its "Inbox > Done" and "Activity" frames): the Inbox's Activity record (the one list both frames draw, GET /api/activity) has the Calendar button
// beside Filters. The month's dots are one calendar=YYYY-MM&tz read with the folder's filters (task #25812; every filter since task #26023, calendar_filters_browser), a number from ten. A day cuts the record to it: from, to and
// tz on the read (the pages are of that day, not the newest 200 hidden in the browser), and the chip reads "Date: Tue 8 Dec". The Filters panel's From and To are the same filter. Enter moves to the first row; a day
// with nothing says so with Clear the date. Today is Thursday 10 December 2026 in Europe/Paris; the record is stood in (its requests are recorded). 1280 and 390, light and dark. Task #25870: while the
// Calendar is open or a date is on, the record is the mock's day list (cal_rows.js): a heading per day with its count, rows of what, who asked, the decision as a word and the time of day.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { setTheme } = require('./helpers/contrast');
const { floatProbe, searchClearProbe } = require('./helpers/calendar_layout');

const DAYS = { '2026-12-01': 3, '2026-12-02': 2, '2026-12-04': 12, '2026-12-07': 1, '2026-12-08': 5, '2026-12-09': 2, '2026-12-10': 2 };
const TITLES = ['Approve the refund fix?', 'Login page mock, version 2', 'Which plan names on the pricing page?', 'May I delete the old exports?', 'Install guide draft'];
const ACTIONS = ['approve', 'changes', 'answer', 'deny', 'approve'], WHO = ['Lead Developer', 'Frontend Dev', 'Researcher', 'QA Engineer', 'Docs Writer'];
let id = 0;
const ROWS = Object.entries(DAYS).flatMap(([day, n]) => Array.from({ length: n }, (_, i) => ({ id: ++id, at: `${day}T${String(8 + (i % 12)).padStart(2, '0')}:${String(5 + i).padStart(2, '0')}:00+01:00`, team: 'billing-team',
    action: ACTIONS[i % 5], item_kind: 'question', item_id: String(100 + id), title: TITLES[i % 5], asker: WHO[i % 5], note: '', source: 'dashboard' }))).sort((a, b) => b.at.localeCompare(a.at));
const CLOCK = `(() => { const R = Date, off = new R(2026, 11, 10, 12, 0, 0).getTime() - R.now();
    class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } }
    window.Date = D; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    const check = (label, ok, detail) => { if (!ok) failures.push(label); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !ok ? ' - ' + detail : ''}`); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const reads = () => ev(`window.__act || []`);
    const lastList = async () => (await reads()).filter(p => !p.calendar && !p.count).slice(-1)[0] || null;
    const chipText = () => ev(`[...document.querySelectorAll('.inbox-folder-toolbar :is(.list-bar-chip-text, .list-bar-calendar-chip-text)')].filter(e => e.getClientRects().length).map(e => e.textContent).join('|')`);
    const btn = `document.querySelector('.inbox-folder-toolbar .list-bar-calendar')`;
    const day = d => `document.querySelector('.cal-panel [data-day="${d}"]')`;
    const rowsNow = () => ev(`document.querySelectorAll('#group-table-view :is(.cal-row, .al-row:not(.al-group-head):not(.al-subgroup-head))').length`); // the day list's rows in Calendar mode, the ledger's otherwise
    const key = k => ev(`(() => { const t = document.activeElement; t.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true })); return true; })()`);
    const press = async d => { await ev(`(() => { const b = ${day(d)}, r = b.getBoundingClientRect(), o = { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 1 }; b.dispatchEvent(new PointerEvent('pointerdown', o)); document.dispatchEvent(new PointerEvent('pointerup', o)); return true; })()`); await settle(400); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: CLOCK }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'Europe/Paris' });
        for (const [w, h, mobile] of [[1280, 820, false], [390, 900, true]]) for (const theme of ['dark', 'light']) {
            const label = `${w} ${theme}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings');
            await ev(`try { for (const k of Object.keys(localStorage)) if (/^coral-(inbox-activity-filters|calendar-open)/.test(k)) localStorage.removeItem(k); } catch {} true`);
            await setTheme(ev, theme);
            await ev(`(async () => { const R = window.fetch, rows = ${JSON.stringify(ROWS)}, days = ${JSON.stringify(DAYS)}; window.__act = [];
                const dayOf = r => new Date(r.at).toLocaleDateString('sv-SE');
                window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                    if (url.pathname === '/api/activity') { const p = Object.fromEntries(url.searchParams); window.__act.push(p);
                        if (p.calendar) return json({ calendar: p.calendar, tz: p.tz, days: p.calendar === '2026-12' ? days : {} });
                        if (p.count) return json({ count: rows.filter(r => (!p.from || dayOf(r) >= p.from) && (!p.to || dayOf(r) <= p.to) && (!p.action || r.action === p.action)).length });
                        const list = rows.filter(r => (!p.from || dayOf(r) >= p.from) && (!p.to || dayOf(r) <= p.to) && (!p.action || r.action === p.action));
                        return json({ actions: list, check: { intact: true, rows: list.length } }); }
                    return R(u, o); };
                window.switchNavTab('hub-inbox');
                await (await import((window.__coralStatic || '/static/') + 'inbox_sidebar.js')).openInboxGroup('activity'); return true; })()`);
            await waitFor(`document.querySelectorAll('#group-table-view .al-row').length > 3 && !!${btn}`, 'Activity with its Calendar button', 10000); await settle(300);
            const all = await rowsNow();

            const b0 = await ev(`(() => { const b = ${btn}, t = document.querySelector('.inbox-folder-toolbar .list-bar-toggle'); return { name: b.getAttribute('aria-label'), expanded: b.getAttribute('aria-expanded'), afterFilters: t && t.nextElementSibling === b,
                sameRow: t && Math.abs(t.getBoundingClientRect().top - b.getBoundingClientRect().top) < 4, rightOf: t && b.getBoundingClientRect().left >= t.getBoundingClientRect().right - 1 }; })()`);
            check(`${label}: a Calendar button sits right after Filters, in its row, closed`, b0.name === 'Calendar' && b0.expanded === 'false' && b0.afterFilters && b0.sameRow && b0.rightOf, JSON.stringify(b0));
            check(`${label}: the record's first read asks for no day`, !(await lastList()).from && !(await lastList()).tz, JSON.stringify(await lastList()));

            await ev(`${btn}.click(); true`);
            await waitFor(`!!document.querySelector('.cal-panel:not([hidden]) .cal-day .cal-marks > *')`, 'the month with its dots', 8000).catch(async e => { console.log('DEBUG', JSON.stringify(await ev(`({ panel: !!document.querySelector('.cal-panel'), hidden: document.querySelector('.cal-panel')?.hidden, exp: ${btn}.getAttribute('aria-expanded'), reads: window.__act, inHost: !!document.querySelector('#group-table-view .cal-panel'), err: window.__calErr || '' })`))); throw e; }); await settle(200);
            const cal = (await reads()).filter(p => p.calendar);
            check(`${label}: the dots are one read: calendar=2026-12 with the browser's zone, no day, no page`, cal.length === 1 && cal[0].calendar === '2026-12' && cal[0].tz === 'Europe/Paris' && !cal[0].from && !cal[0].limit, JSON.stringify(cal));
            const c = await ev(`(() => { const q = d => document.querySelector('.cal-panel [data-day="' + d + '"]'), b4 = q('2026-12-04'), b8 = q('2026-12-08'), b6 = q('2026-12-06');
                return { four: b4.querySelector('.cal-count')?.textContent || '', fourDots: b4.querySelectorAll('.cal-dot').length, eight: b8.querySelectorAll('.cal-dot').length, more8: b8.querySelector('.cal-more')?.textContent || '', label8: b8.getAttribute('aria-label'),
                    six: b6.classList.contains('is-empty'), legend: document.querySelector('.cal-legend').textContent.replace(/\\s+/g, ' '), over: document.documentElement.scrollWidth - innerWidth }; })()`);
            check(`${label}: Fri 4 (12 items) shows the number 12, no dots`, c.four === '12' && c.fourDots === 0, JSON.stringify(c));
            check(`${label}: Tue 8 (5 items) has three dots and +2, heard as "Tuesday 8 December, 5 items"`, c.eight === 3 && c.more8 === '+2' && c.label8 === 'Tuesday 8 December, 5 items', JSON.stringify(c));
            check(`${label}: an empty day is quiet; the legend says items and has the count line`, c.six && /one dot = one item/.test(c.legend) && /ten or more/.test(c.legend), JSON.stringify(c));
            check(`${label}: nothing is wider than the screen`, c.over <= 0, String(c.over));
            if (!mobile) { const fl = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar')); check(`${label}: open, the floating month is over the left sidebar, its width, level with the Calendar button, and all in the window (the Operator on side-by-side v4)`, fl.spot === 'sidebar' && fl.ok && fl.inView && fl.cut <= 1, JSON.stringify(fl)); }
            { const sc = await ev(searchClearProbe('.inbox-folder-toolbar .list-bar-calendar', '.inbox-folder-toolbar')); check(`${label}: the Calendar button and the search box do not overlap, and the search is more than a stub`, sc.apart && sc.wide, JSON.stringify(sc)); }
            await shot(`calendar-activity-open-${w}-${theme}`);

            await press('2026-12-08');
            await waitFor(`(window.__act || []).some(p => p.from === '2026-12-08' && p.to === '2026-12-08' && p.tz === 'Europe/Paris' && !p.calendar)`, 'a read of the day', 6000); await settle(400);
            check(`${label}: picking Tue 8 reads the record for that day (from, to, tz on /api/activity) and shows its 5 rows`, (await rowsNow()) === 5, String(await rowsNow()));
            check(`${label}: the date is one chip, "Date: Tue 8 Dec"`, (await chipText()) === 'Date: Tue 8 Dec', await chipText());
            if (!mobile) { const fl = await ev(floatProbe('.inbox-folder-toolbar .list-bar-calendar')); check(`${label}: with a day picked, the floating month is over the left sidebar, its width, level with the Calendar button, and all in the window (the Operator on side-by-side v4)`, fl.spot === 'sidebar' && fl.ok && fl.inView && fl.cut <= 1, JSON.stringify(fl)); }
            check(`${label}: the dots follow team and action, not the date: no new month read`, (await reads()).filter(p => p.calendar).length === 1);
            // the count with a date on: the day's actions of the record's whole count, "5 of 27" (the mock's "5 of 148"; review of task #25813)
            await waitFor(`(document.querySelector('#group-table-view .inbox-folder-head .session-group-count')?.textContent || '') === '5 of 27'`, 'the count "5 of 27"', 6000).catch(() => {});
            const countNow = await ev(`document.querySelector('#group-table-view .inbox-folder-head .session-group-count')?.textContent || ''`);
            check(`${label}: with a day on, the count reads "5 of 27" (the day's actions of the whole record, one count=1 read with no day)`, countNow === '5 of 27' && (await reads()).some(p => p.count === '1' && !p.from && !p.to), countNow + ' ' + JSON.stringify((await reads()).filter(p => p.count)));
            // the mock's Inbox Done rows (task #25870): "Tuesday, 8 December" with "5 items", then what, who asked, the decision as a word and the time of day, 24-hour; titles whole
            const dl = await ev(`(() => { const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
                const heads = [...document.querySelectorAll('#group-table-view .cal-day-head')].map(h => [h.querySelector('.cal-day-name').textContent, h.querySelector('.cal-day-count').textContent]);
                const rows = [...document.querySelectorAll('#group-table-view .cal-row')].map(b => { const q = c => b.querySelector(c); return { title: q('.cal-row-title').textContent, cut: q('.cal-row-title').scrollWidth > q('.cal-row-title').clientWidth + 1,
                    who: shown(q('.cal-row-who')) ? q('.cal-row-who').textContent : '', fact: shown(q('.cal-row-note')) ? q('.cal-row-note').textContent : '', sub: shown(q('.cal-row-sub')) ? q('.cal-row-sub').textContent : '', time: q('.cal-row-time').textContent }; });
                return { heads, rows }; })()`);
            const facts = r => r.who && r.fact ? `${r.who} · ${r.fact}` : r.sub, byTitle = Object.fromEntries(dl.rows.map(r => [r.title, r]));
            check(`${label}: one heading, "Tuesday, 8 December" with "5 items"`, JSON.stringify(dl.heads) === JSON.stringify([['Tuesday, 8 December', '5 items']]), JSON.stringify(dl.heads));
            check(`${label}: each row: the title whole, who asked and the decision as a word ("Lead Developer · Approved"), and the time of day, 24-hour ("08:05")`, dl.rows.length === 5 && dl.rows.every(r => !r.cut && / · /.test(facts(r) || '') && /^\d\d:\d\d$/.test(r.time))
                && facts(byTitle['Approve the refund fix?'] || {}) === 'Lead Developer · Approved' && byTitle['Approve the refund fix?'].time === '08:05' && facts(byTitle['May I delete the old exports?'] || {}) === 'QA Engineer · Denied', JSON.stringify(dl.rows));
            await shot(`calendar-activity-day-${w}-${theme}`);

            // the Filters panel's From and To are the same filter
            const fields = await ev(`(() => { const f = document.getElementById('inbox-activity-from'), t = document.getElementById('inbox-activity-to'); return [f && f.value, t && t.value]; })()`);
            check(`${label}: the Filters panel's From and To hold the day`, fields[0] === '2026-12-08' && fields[1] === '2026-12-08', JSON.stringify(fields));

            // an action filter: the dots are read again with it
            await ev(`(() => { const s = document.getElementById('inbox-activity-action'); s.value = 'approve'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
            await waitFor(`(window.__act || []).some(p => p.calendar && p.action === 'approve')`, 'a month read with the action', 6000);
            check(`${label}: an Action filter is in the month read too`, true);
            await ev(`(() => { const s = document.getElementById('inbox-activity-action'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`); await settle(400);

            // keyboard: Enter on a day picks it and moves to the first row
            await ev(`${day('2026-12-09')}.focus(); true`); await key('Enter');
            await waitFor(`(window.__act || []).some(p => p.from === '2026-12-09' && !p.calendar)`, 'a read of Wed 9', 6000);
            await waitFor(`!!document.activeElement && !!document.activeElement.closest('#group-table-view .cal-row')`, 'the first row has the keyboard', 4000).catch(() => {});
            check(`${label}: Enter picks Wed 9 and the first row has the keyboard`, await ev(`!!document.activeElement?.closest('#group-table-view .cal-row')`), await ev(`document.activeElement?.className || ''`));

            // an empty day
            await press('2026-12-06');
            await waitFor(`!!document.querySelector('#group-table-view .cal-empty')`, 'the empty day', 6000);
            const e = await ev(`document.querySelector('#group-table-view .cal-empty').textContent.replace(/\\s+/g, ' ').trim()`);
            check(`${label}: a day with nothing says "No items on this day. Clear the date"`, e === 'No items on this day. Clear the date', e);
            await shot(`calendar-activity-empty-${w}-${theme}`);
            await ev(`document.querySelector('#group-table-view .cal-empty-clear').click(); true`);
            await waitFor(`!document.querySelector('#group-table-view .cal-empty') && document.querySelectorAll('#group-table-view .cal-row').length > 3`, 'the whole record back, by day (the Calendar is still open)', 6000); await settle(300);
            check(`${label}: Clear the date brings the whole record back, no chip`, (await rowsNow()) === all && (await chipText()) === '', JSON.stringify([await rowsNow(), all, await chipText()]));
        }
    } catch (e) { failures.push('threw: ' + (e && e.stack || e)); console.log('threw:', e); }
    finally { await client.close(); }
    if (failures.length) { console.log(`\n${failures.length} failed`); process.exit(1); }
    console.log('calendar_activity: all passed');
})();
