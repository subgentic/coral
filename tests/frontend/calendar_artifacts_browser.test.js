// Task #25813 (the Operator's calendar mock v2 on goal #415, its "Team Artifacts" frames): a team's Artifacts tab and the Inbox's Artifacts folder have the Calendar button beside Filters. The dots are one
// calendar=YYYY-MM&tz read of the list's route (GET /api/board/{team}/artifacts, GET /api/team-artifacts; task #25812) with the search and filters, one per file (versions=newest). A day cuts the list to it
// (the From and To filter: since and until at the day's edges in the browser's zone) and the chip reads "Date: Tue 8 Dec". An empty day says "No files on this day. Clear the date". Today is Thursday
// 10 December 2026 in Europe/Paris; the routes are stood in (their requests are recorded). 1280 and 390, light and dark. Task #25870: while the Calendar is open or a date is on, the list is the mock's
// day list (cal_rows.js): a heading per day with its count, rows of the file, who uploaded it, its version and the time of day; a team's tab counts "6 of 26" beside the search.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { setTheme } = require('./helpers/contrast');
const { floatProbe, searchClearProbe } = require('./helpers/calendar_layout');

const DAYS = { '2026-12-01': 3, '2026-12-02': 7, '2026-12-03': 3, '2026-12-07': 3, '2026-12-08': 6, '2026-12-09': 2, '2026-12-10': 2 };
const NAMES = ['export-summary.md', 'login-mock.html', 'refund-test-log.txt', 'invoice-table.png', 'release-notes-2.4.md', 'pricing.csv', 'diagram.svg'];
const WHO = ['Lead Developer', 'Frontend Dev', 'QA Engineer', 'Docs Writer'];
let n = 0;
const FILES = Object.entries(DAYS).flatMap(([day, k]) => Array.from({ length: k }, (_, i) => { const id = String(++n).padStart(64, '0'); return { id, name: NAMES[(n + i) % 7], media_type: 'text/markdown', size: 1000 + n,
    created_at: new Date(`${day}T${String(9 + i).padStart(2, '0')}:${String(10 + i * 5).padStart(2, '0')}:00+01:00`).toISOString(), source: 'task', uri: 'coral://artifacts/' + id, available: true, inline: false,
    reference_count: 1, board_id: 'cal-team', team: 'cal-team', uploader: WHO[i % 4], produced_by: WHO[i % 4], version: (i % 3) + 1 }; })).sort((a, b) => b.created_at.localeCompare(a.created_at));
const CLOCK = `(() => { const R = Date, off = new R(2026, 11, 10, 12, 0, 0).getTime() - R.now();
    class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } }
    window.Date = D; })();`;
const PLACES = [
    { name: 'the team page', root: '#team-panel-artifacts', open: `window.openTeamPage('cal-team', { tab: 'artifacts' })` },
    { name: 'the Inbox folder', root: '#group-table-view', open: `(window.switchNavTab('hub-inbox'), import((window.__coralStatic || '/static/') + 'inbox_sidebar.js').then(m => m.openInboxGroup('artifacts')))` },
];

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    const check = (label, ok, detail) => { if (!ok) failures.push(label); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !ok ? ' - ' + detail : ''}`); };
    const shot = async name => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${name}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: CLOCK }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'Europe/Paris' });
        for (const place of PLACES) for (const [w, h, mobile] of [[1280, 820, false], [390, 900, true]]) for (const theme of ['dark', 'light']) {
            const label = `${place.name} ${w} ${theme}`, R = place.root, tag = `${place.root === '#group-table-view' ? 'inbox' : 'team'}-${w}-${theme}`;
            const btn = `document.querySelector('${R} .list-bar-calendar')`, day = d => `document.querySelector('.cal-panel [data-day="${d}"]')`;
            const rowsNow = () => ev(`document.querySelectorAll('${R} :is(.cal-row, .inbox-artifacts-table :is(.ir-row[data-key], tr[data-key]))').length`); // the day list's rows in Calendar mode, the table's otherwise
            const chipText = () => ev(`[...document.querySelectorAll('${R} :is(.list-bar-chip-text, .list-bar-calendar-chip-text), #group-table-view .inbox-folder-toolbar :is(.list-bar-chip-text, .list-bar-calendar-chip-text)')].filter(e => e.getClientRects().length).map(e => e.textContent).filter((t, i, a) => a.indexOf(t) === i).join('|')`);
            const reads = () => ev(`window.__art || []`);
            const press = async d => { await ev(`(() => { const b = ${day(d)}, r = b.getBoundingClientRect(), o = { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 1 }; b.dispatchEvent(new PointerEvent('pointerdown', o)); document.dispatchEvent(new PointerEvent('pointerup', o)); return true; })()`); await settle(400); };
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
            await coralReady('startup', 'liveList', 'settings');
            await ev(`try { for (const k of Object.keys(localStorage)) if (/^coral-(team-artifacts-filters|calendar-open)|^coral\\.inbox\\.tab|^coral-artifact-table-sort/.test(k)) localStorage.removeItem(k); } catch {} true`);
            await setTheme(ev, theme);
            await ev(`(async () => { const real = window.fetch, files = ${JSON.stringify(FILES)}, days = ${JSON.stringify(DAYS)}; window.__art = [];
                const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin), p = url.pathname, q = Object.fromEntries(url.searchParams);
                    const list = p === '/api/team-artifacts' || (p.startsWith('/api/board/') && p.endsWith('/artifacts'));
                    if (list) { window.__art.push({ route: p, ...q });
                        if (q.calendar) return json({ calendar: q.calendar, tz: q.tz, days: q.calendar === '2026-12' ? days : {}, truncated: false });
                        const keep = files.filter(f => (!q.since || f.created_at >= new Date(q.since).toISOString()) && (!q.until || f.created_at < new Date(q.until).toISOString())); if (q.sort === 'oldest') keep.reverse(); // the server's order (files are newest first)
                        return json({ project: 'cal-team', artifacts: keep, limit: 100, offset: 0, has_more: false, truncated: false, total: keep.length, all: files.length, teams: [{ board_id: 'cal-team', team: 'cal-team', all: files.length }] }); }
                    if (p.startsWith('/api/teams/detail/')) return json({ working_dir: '/work/cal-team', name: 'cal-team', board_name: 'cal-team', agents: [] });
                    if (p === '/api/system/artifact-store/kept') return json({ kept: [] });
                    return real(u, o); };
                await ${place.open}; return true; })()`);
            await waitFor(`!!${btn} && document.querySelectorAll('${R} .inbox-artifacts-table :is(.ir-row[data-key], tr[data-key])').length > 5`, `${label}: the list with its Calendar button`, 12000); await settle(300);
            const all = await rowsNow();
            const b0 = await ev(`(() => { const b = ${btn}, t = b.parentNode.querySelector(':scope > .list-bar-toggle'); return { name: b.getAttribute('aria-label'), afterFilters: !t || t.nextElementSibling === b, shown: b.getClientRects().length > 0 }; })()`);
            check(`${label}: a Calendar button, right after Filters, shown`, b0.name === 'Calendar' && b0.afterFilters && b0.shown, JSON.stringify(b0));

            await ev(`${btn}.click(); true`);
            await waitFor(`!!document.querySelector('.cal-panel:not([hidden]) .cal-day .cal-marks > *')`, `${label}: the month with its dots`, 8000); await settle(200);
            const cal = (await reads()).filter(p => p.calendar);
            check(`${label}: the dots are one read of the list's route: calendar=2026-12, the browser's zone, one per file, no since or until`, cal.length === 1 && cal[0].calendar === '2026-12' && cal[0].tz === 'Europe/Paris' && cal[0].versions === 'newest' && !cal[0].since && !cal[0].until && (place.root === '#group-table-view' ? cal[0].route === '/api/team-artifacts' : /\/artifacts$/.test(cal[0].route)), JSON.stringify(cal));
            const c = await ev(`(() => { const q = d => document.querySelector('.cal-panel [data-day="' + d + '"]'), b8 = q('2026-12-08');
                return { eight: b8.querySelectorAll('.cal-dot').length, more: b8.querySelector('.cal-more')?.textContent || '', label: b8.getAttribute('aria-label'), five: q('2026-12-05').classList.contains('is-empty'),
                    legend: document.querySelector('.cal-legend').textContent.replace(/\\s+/g, ' '), over: document.documentElement.scrollWidth - innerWidth }; })()`);
            check(`${label}: Tue 8 has three dots and +3, heard as "Tuesday 8 December, 6 files"; Sat 5 is quiet; the legend says files`, c.eight === 3 && c.more === '+3' && c.label === 'Tuesday 8 December, 6 files' && c.five && /one dot = one file/.test(c.legend), JSON.stringify(c));
            check(`${label}: nothing is wider than the screen`, c.over <= 0, String(c.over));

            await press('2026-12-08');
            await waitFor(`(window.__art || []).some(p => !p.calendar && p.since && p.until)`, `${label}: a read of the day`, 6000); await settle(500);
            const scrolled = await ev(`(() => { let e = document.querySelector('${R} .cal-panel'), out = []; while (e) { if (e.scrollTop) out.push((e.id || e.className) + ':' + e.scrollTop); e = e.parentElement; } return out; })()`);
            check(`${label}: picking a day does not scroll the page under the bar (the title stays)`, scrolled.length === 0, JSON.stringify(scrolled));
            if (place.root === '#group-table-view' && !mobile) { const h = await ev(`(() => { const e = document.querySelector('#group-table-view .inbox-folder-head'); return { sr: e.classList.contains('sr-only'), h: Math.round(e.getBoundingClientRect().height), text: e.textContent }; })()`);
                check(`${label}: with a day picked (the list narrow beside the month) the folder's title "Artifacts" and its count stay on screen`, !h.sr && h.h > 10 && /^Artifacts6 shown of 26/.test(h.text), JSON.stringify(h)); }
            const last = (await reads()).filter(p => !p.calendar && p.since).slice(-1)[0]; // the list's read: a review-count read (/api/team-artifacts, waiting=1) can come after it
            check(`${label}: picking Tue 8 reads the list from that day's local midnight to the next`, new Date(last.since).toISOString() === new Date('2026-12-08T00:00:00+01:00').toISOString() && new Date(last.until).toISOString() === new Date('2026-12-09T00:00:00+01:00').toISOString(), JSON.stringify(last));
            const rowDate = await ev(`[...document.querySelectorAll('${R} .list-bar-chip-text, #group-table-view .inbox-folder-toolbar .list-bar-chip-text')].filter(e => e.getClientRects().length && /^Date:/.test(e.textContent)).length`);
            check(`${label}: the date is only on its line under the bar, not a chip in the bar's row too (task #25870, mock v2)`, rowDate === 0, String(rowDate));
            check(`${label}: the list is that day's 6 files and the chip says "Date: Tue 8 Dec"`, (await rowsNow()) === 6 && (await chipText()).split('|').includes('Date: Tue 8 Dec'), JSON.stringify([await rowsNow(), await chipText()]));
            const pill = () => ev(`(() => { const b = [...document.querySelectorAll('${R} .cal-sort, #group-table-view .inbox-folder-toolbar .cal-sort')].filter(e => e.getClientRects().length); return { n: b.length, text: b[0]?.textContent || '', table: document.querySelectorAll('${R} .artifact-table-controls, #group-table-view .inbox-folder-toolbar .artifact-table-controls').length }; })()`);
            const p0 = await pill();
            check(`${label}: the bar has the mock's "Sort: Newest" (the day list has no column heads) and not the table's own controls`, p0.n === 1 && p0.text === 'Sort: Newest' && p0.table === 0, JSON.stringify(p0));
            await ev(`[...document.querySelectorAll('${R} .cal-sort, #group-table-view .inbox-folder-toolbar .cal-sort')].find(e => e.getClientRects().length).click(); true`);
            await waitFor(`(window.__art || []).some(p => !p.calendar && p.since && p.sort === 'oldest')`, `${label}: a read oldest first`, 6000); await settle(400);
            const p1 = await pill(), firstOld = await ev(`document.querySelector('${R} .cal-row .cal-row-time, #group-table-view .cal-row .cal-row-time')?.textContent || ''`);
            check(`${label}: Sort reads the day oldest first and says so`, p1.text === 'Sort: Oldest' && firstOld === '09:10', JSON.stringify([p1, firstOld]));
            await ev(`[...document.querySelectorAll('${R} .cal-sort, #group-table-view .inbox-folder-toolbar .cal-sort')].find(e => e.getClientRects().length).click(); true`);
            await waitFor(`(window.__art || []).slice(-3).some(p => !p.calendar && p.since && p.sort === 'newest')`, `${label}: newest first again`, 6000); await settle(400);
            check(`${label}: the dots do not follow the date: no new month read`, (await reads()).filter(p => p.calendar).length === 1);
            // the mock's Team Artifacts rows (task #25870): "Tuesday, 8 December" with "6 files", then the file, who uploaded it, its version and the time of day; the names whole
            const dl = await ev(`(() => { const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
                const heads = [...document.querySelectorAll('${R} .cal-day-head')].map(h => [h.querySelector('.cal-day-name').textContent, h.querySelector('.cal-day-count').textContent]);
                const rows = [...document.querySelectorAll('${R} .cal-row')].map(b => { const q = c => b.querySelector(c); return { title: q('.cal-row-title').textContent, cut: q('.cal-row-title').scrollWidth > q('.cal-row-title').clientWidth + 1,
                    who: shown(q('.cal-row-who')) ? q('.cal-row-who').textContent : '', fact: shown(q('.cal-row-note')) ? q('.cal-row-note').textContent : '', sub: shown(q('.cal-row-sub')) ? q('.cal-row-sub').textContent : '', time: q('.cal-row-time').textContent }; });
                const n = document.querySelector('${R} .list-bar-count'); return { heads, rows, count: n && n.getClientRects().length ? n.textContent : '', countWhy: n ? [n.textContent, n.hidden, getComputedStyle(n).display] : 'none' }; })()`);
            const facts = r => r.who && r.fact ? `${r.who} · ${r.fact}` : r.sub;
            check(`${label}: one heading, "Tuesday, 8 December" with "6 files"`, JSON.stringify(dl.heads) === JSON.stringify([['Tuesday, 8 December', '6 files']]), JSON.stringify(dl.heads));
            check(`${label}: each row: the file's name whole, who uploaded it and its version ("Lead Developer · version 1"), and the time of day ("09:10")`, dl.rows.length === 6 && dl.rows.every(r => !r.cut && /^[A-Z][a-zA-Z ]+ · version \d$/.test(facts(r) || '') && /^\d\d:\d\d$/.test(r.time))
                && dl.rows.some(r => facts(r) === 'Lead Developer · version 1' && r.time === '09:10'), JSON.stringify(dl.rows));
            if (place.root !== '#group-table-view' && !mobile) check(`${label}: the team's tab counts "6 of 26" beside the search`, dl.count === '6 of 26', JSON.stringify([dl.count, dl.countWhy]));
            if (!mobile && !(await ev(`document.querySelector('.cal-panel')?.hidden !== false`))) { const fl = await ev(floatProbe(`${R} .list-bar-calendar`)); check(`${label}: with a day picked, the floating month is over the left sidebar, its width, level with the Calendar button, and all in the window (the Operator on side-by-side v4)`, fl.spot === 'sidebar' && fl.ok && fl.inView && fl.cut <= 1, JSON.stringify(fl)); }
            { const sc = await ev(searchClearProbe(`${R} .list-bar-calendar`, R)); check(`${label}: the Calendar button and the search box do not overlap, and the search is more than a stub (Fable on 07f6aae004)`, sc.apart && sc.wide, JSON.stringify(sc)); }
            await shot(`calendar-artifacts-day-${tag}`);

            await press('2026-12-05');
            await waitFor(`!!document.querySelector('${R} .cal-empty')`, `${label}: the empty day`, 6000);
            const e = await ev(`document.querySelector('${R} .cal-empty').textContent.replace(/\\s+/g, ' ').trim()`);
            check(`${label}: an empty day says "No files on this day. Clear the date"`, e === 'No files on this day. Clear the date', e);
            await shot(`calendar-artifacts-empty-${tag}`);
            await ev(`document.querySelector('${R} .cal-empty-clear').click(); true`);
            await waitFor(`!document.querySelector('${R} .cal-empty') && document.querySelectorAll('${R} .cal-row').length > 5`, `${label}: the whole list back, by day (the Calendar is still open)`, 6000); await settle(300);
            check(`${label}: Clear the date brings every file back, no date chip`, (await rowsNow()) === all && !/Date:/.test(await chipText()), JSON.stringify([await rowsNow(), all, await chipText()]));
            await ev(`${btn}.click(); true`); // closed with no date on: the list's own table again
            await waitFor(`!document.querySelector('${R} .cal-row') && document.querySelectorAll('${R} .inbox-artifacts-table :is(.ir-row[data-key], tr[data-key])').length > 5`, `${label}: the table again`, 6000).catch(() => {});
            check(`${label}: closed with no date on, the list is its own table again`, await ev(`!document.querySelector('${R} .cal-row') && document.querySelectorAll('${R} .inbox-artifacts-table :is(.ir-row[data-key], tr[data-key])').length > 5`));
        }
    } catch (e) { failures.push(`threw: ${e && e.stack || e}`); console.log(e); }
    console.log(failures.length ? `FAIL ${failures.length}:\n  ${failures.join('\n  ')}` : 'PASS calendar on Team Artifacts and the Inbox Artifacts');
    await client.close(); process.exit(failures.length ? 1 : 0);
})();
