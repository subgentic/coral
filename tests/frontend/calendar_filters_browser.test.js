// Task #26023 (Operator on v2.1.40: "the calendar doesn't seem to be filtering correctly or showing the total number"): the Calendar's dots and the list's count follow every search and filter the list has.
// Inbox > Chats > All chats, 1280: (1) a search typed in the sidebar's box reads the month again with it, so a day's dots are that day's matching chats; (2) a search that matches more than one page (50) shows
// the server's total at once, not a blank count until every page is in; (3) a date on reads "N of M", M the chats under the same search without the date (the mock v2's "7 of 212"), not the folder's whole count.
// Inbox > Activity (the Done folder's record), 1280: the month and the "of M" count are read with the folder's own filters (shown=1, the Important view, the search typed in the sidebar; a search's "of M" is the month shown, task #26037), so a day's number is
// the rows the folder draws for it; before, the server was asked by team and action alone. Today is Thursday 10 December 2026 in Europe/Paris; GET /api/sessions/history (it filters by q, from and to, and
// pages by 50) and GET /api/activity (it filters by q, from and to) are stood in.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const N = 130;
const ROWS = Array.from({ length: N }, (_, i) => ({ session_id: `s-${i}`, source_type: 'claude', agent_name: i % 2 ? 'QA Engineer' : 'Lead Developer', display_name: i % 2 ? 'QA Engineer' : 'Lead Developer', board_name: 'billing-team', summary: 'Chat ' + i, title: 'Chat ' + i,
    last_timestamp: `2026-12-${String(1 + (i % 10)).padStart(2, '0')}T10:${String(i % 60).padStart(2, '0')}:00+01:00`, duration_sec: 60, starred: false, archived: false, active: false, tags: [] }));
const COUNTS = { all: N, group: 0, notes: 0, starred: 0, active: 0, archived: 0, by_agent_type: { claude: N }, tags: [] };
const dayOf = s => s.last_timestamp.slice(0, 10);
const hits = q => ROWS.filter(s => s.title.includes(q));
const onDay = (q, d) => hits(q).filter(s => dayOf(s) === d).length;
let aid = 0;
const ACT = Array.from({ length: 24 }, (_, i) => ({ id: ++aid, at: `2026-12-${String(1 + (i % 8)).padStart(2, '0')}T${String(8 + (i % 10)).padStart(2, '0')}:05:00+01:00`, team: 'billing-team', action: 'answer', item_kind: 'question', item_id: String(100 + i),
    title: i % 3 ? 'Ship the export?' : 'Approve the refund fix?', asker: 'Lead Developer', note: '', source: 'dashboard' })).sort((a, b) => b.at.localeCompare(a.at));
const actHits = q => ACT.filter(r => !q || r.title.toLowerCase().includes(q));
const CLOCK = `(() => { const R = Date, off = new R(2026, 11, 10, 12, 0, 0).getTime() - R.now(); class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + off); } static now() { return R.now() + off; } } window.Date = D; })();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const failures = [];
    const check = (label, ok, detail) => { if (!ok) failures.push(label); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined && !ok ? ' - ' + detail : ''}`); };
    const count = () => ev(`[...document.querySelectorAll('#group-table-view .session-group-count')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).join('|')`);
    const dayLabel = d => ev(`document.querySelector('.cal-panel [data-day="${d}"]')?.getAttribute('aria-label') || ''`);
    const calReads = () => ev(`(window.__hist || []).filter(p => p.calendar)`);
    const search = (sel, text) => ev(`(() => { const i = ${sel}; i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
    const BAR = `document.querySelector('.inbox-folder-toolbar input.list-bar-search')`, SIDE = `document.getElementById('inbox-search')`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: CLOCK }); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setTimezoneOverride({ timezoneId: 'Europe/Paris' });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings');
        await ev(`try { for (const k of Object.keys(localStorage)) if (/^coral-(inbox-chats-filters|calendar-open)/.test(k)) localStorage.removeItem(k); } catch {} true`);
        await ev(`(() => { const R = window.fetch, rows = ${JSON.stringify(ROWS)}; window.__hist = [];
            window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (url.pathname === '/api/sessions/history/counts') return json(${JSON.stringify(COUNTS)});
                if (url.pathname === '/api/sessions/history') { const p = Object.fromEntries(url.searchParams); window.__hist.push(p);
                    const list = rows.filter(s => (!p.from || s.last_timestamp.slice(0, 10) >= p.from) && (!p.to || s.last_timestamp.slice(0, 10) <= p.to) && (!p.q || s.title.includes(p.q)));
                    if (p.calendar) { const days = {}; for (const s of list) days[s.last_timestamp.slice(0, 10)] = (days[s.last_timestamp.slice(0, 10)] || 0) + 1; return json({ calendar: p.calendar, tz: p.tz, days }); }
                    const pg = Number(p.page || 1), ps = Number(p.page_size || 50);
                    return json({ sessions: list.slice((pg - 1) * ps, pg * ps), total: list.length, page: pg, page_size: ps }); }
                return R(u, o); }; return true; })()`);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await waitFor(`document.querySelectorAll('.view-list-item').length > 3`, 'the folders', 10000);
        await ev(`document.querySelector('.view-list-item[data-key="chats"]').click(); true`);
        await waitFor(`document.querySelectorAll('#group-table-view button.dt-primary').length >= 5 && !!${BAR}`, 'All chats with its bar', 10000); await settle(300);
        await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-calendar').click(); true`);
        await waitFor(`/13 chats$/.test(document.querySelector('.cal-panel:not([hidden]) [data-day="2026-12-02"]')?.getAttribute('aria-label') || '')`, 'the month with its counts', 8000); await settle(200);

        // (1) the bar's search, then the sidebar's: the month is read again with each
        await search(BAR, 'Chat 1'); await waitFor(`document.querySelector('.cal-panel [data-day="2026-12-02"]')?.getAttribute('aria-label') === 'Wednesday 2 December, ${onDay('Chat 1', '2026-12-02')} chats'`, 'the dots under the bar\'s search', 8000).catch(() => {});
        check('the bar\'s search: Wed 2 counts its matching chats', await dayLabel('2026-12-02') === `Wednesday 2 December, ${onDay('Chat 1', '2026-12-02')} chats`, await dayLabel('2026-12-02'));
        await search(SIDE, 'Chat 2'); await settle(1200);
        const last = (await calReads()).slice(-1)[0] || {};
        check('the sidebar\'s search reads the month again with its words (it kept the bar\'s earlier "Chat 1")', last.q === 'Chat 2', JSON.stringify(last));
        const want2 = onDay('Chat 2', '2026-12-03');
        check(`the sidebar's search: Thu 3 counts its ${want2} matching chats`, await dayLabel('2026-12-03') === `Thursday 3 December, ${want2} chat${want2 === 1 ? '' : 's'}`, await dayLabel('2026-12-03'));

        // (2) a search over three pages: the count is the server's total at once
        await search(BAR, 'Chat'); await settle(1500);
        const c2 = await count(), rows2 = await ev(`document.querySelectorAll('#group-table-view .cal-row, #group-table-view button.dt-primary').length`);
        check(`a search matching ${hits('Chat').length} chats (three pages) shows that count while only the first page is drawn`, c2 === String(hits('Chat').length) && rows2 < hits('Chat').length, JSON.stringify({ c2, rows2 }));

        // (3) a date with a search on: "N of M", M the search's chats on every day
        await search(BAR, 'Chat 1'); await settle(1200);
        await ev(`(() => { const b = document.querySelector('.cal-panel [data-day="2026-12-02"]'), r = b.getBoundingClientRect(), o = { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 1 }; b.dispatchEvent(new PointerEvent('pointerdown', o)); document.dispatchEvent(new PointerEvent('pointerup', o)); return true; })()`);
        await settle(1500);
        const c3 = await count(), want3 = `${onDay('Chat 1', '2026-12-02')} of ${hits('Chat 1').length}`;
        check(`a day with the search "Chat 1" on reads "${want3}" (the search's chats, not the folder's ${N})`, c3 === want3, c3);
        await ev(`document.querySelector('.list-bar-calendar-clear')?.click(); true`); await settle(500);

        // ── Activity ──
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady('startup', 'liveList', 'settings');
        await ev(`try { for (const k of Object.keys(localStorage)) if (/^coral-(inbox-activity-filters|calendar-open)/.test(k)) localStorage.removeItem(k); } catch {} true`);
        await ev(`(async () => { const R = window.fetch, rows = ${JSON.stringify(ACT)}; window.__act = [];
            const dayOf = r => new Date(r.at).toLocaleDateString('sv-SE'), pick = p => rows.filter(r => (!p.from || dayOf(r) >= p.from) && (!p.to || dayOf(r) <= p.to) && (!p.q || r.title.toLowerCase().includes(p.q.toLowerCase())));
            window.fetch = (u, o) => { const url = new URL(String(u), location.href), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (url.pathname === '/api/activity') { const p = Object.fromEntries(url.searchParams); window.__act.push(p);
                    if (p.calendar) { const days = {}; for (const r of pick({ q: p.q })) days[dayOf(r)] = (days[dayOf(r)] || 0) + 1; return json({ calendar: p.calendar, tz: p.tz, days }); }
                    if (p.count) return (p.q || p.agent || p.goal_name || p.kind) && !(p.from && p.to) ? Promise.resolve(new Response(JSON.stringify({ error: 'a count with a search needs from and to' }), { status: 400, headers: { 'Content-Type': 'application/json' } })) : json({ count: pick(p).length }); // the server's rule (task #26037)
                    const list = pick({ from: p.from, to: p.to }); return json({ actions: list, check: { intact: true, rows: list.length } }); }
                return R(u, o); };
            window.switchNavTab('hub-inbox');
            await (await import((window.__coralStatic || '/static/') + 'inbox_sidebar.js')).openInboxGroup('activity'); return true; })()`);
        await waitFor(`document.querySelectorAll('#group-table-view .al-row').length > 3 && !!document.querySelector('.inbox-folder-toolbar .list-bar-calendar')`, 'Activity with its Calendar button', 10000); await settle(300);
        await ev(`document.querySelector('.inbox-folder-toolbar .list-bar-calendar').click(); true`);
        await waitFor(`!!document.querySelector('.cal-panel:not([hidden]) [data-day="2026-12-01"] .cal-dot')`, 'the Activity month', 8000); await settle(200);
        const actMonth = async () => (await ev(`(window.__act || []).filter(p => p.calendar)`)).slice(-1)[0] || {};
        const m1 = await actMonth();
        check('Activity\'s month is read as the folder draws it: shown=1 and the Important view it opens on', m1.shown === '1' && m1.important === '1', JSON.stringify(m1));
        await search(SIDE, 'refund'); await settle(1200);
        const m2 = await actMonth();
        check('a search typed in the sidebar reads Activity\'s month again with it', m2.q === 'refund', JSON.stringify(m2));
        const want = actHits('refund').filter(r => r.at.startsWith('2026-12-01')).length;
        check(`Activity's Tue 1 counts its ${want} matching actions`, await dayLabel('2026-12-01') === `Tuesday 1 December, ${want} item${want === 1 ? '' : 's'}`, await dayLabel('2026-12-01'));
        await ev(`(() => { const b = document.querySelector('.cal-panel [data-day="2026-12-01"]'), r = b.getBoundingClientRect(), o = { bubbles: true, button: 0, clientX: r.left + 5, clientY: r.top + 5, pointerId: 1 }; b.dispatchEvent(new PointerEvent('pointerdown', o)); document.dispatchEvent(new PointerEvent('pointerup', o)); return true; })()`);
        await settle(1500);
        const bare = (await ev(`(window.__act || []).filter(p => p.count && p.q && !(p.from && p.to))`));
        check('Activity never asks for a count of a search over the whole record (task #26037)', bare.length === 0, JSON.stringify(bare));
        const want4 = `${actHits('refund').filter(r => r.at.startsWith('2026-12-01')).length} of ${actHits('refund').length} in December`;
        await waitFor(`(${JSON.stringify(want4)}) === [...document.querySelectorAll('#group-table-view .session-group-count')].filter(e => e.getClientRects().length).map(e => e.textContent.trim()).join('|')`, 'the Activity count', 5000).catch(() => {});
        check(`Activity's "of M" with a search is the month the Calendar shows: ${want4}`, await count() === want4, await count());
    } catch (e) { failures.push(String(e && e.stack || e)); console.error(e); }
    finally { await client.close(); }
    if (failures.length) { console.error(`FAIL calendar_filters: ${failures.length}\n  ` + failures.join('\n  ')); process.exit(1); }
    console.log('PASS the Calendar\'s dots and the list\'s count follow the search and filters');
    process.exit(0);
})();
