// Task #22925 (the Operator: "The top bars for each of the needs you, activity, saved for later are all different. Switching between them jumps things around."): every Inbox view draws its top bar in
// the same slots (css/inbox_bar.css, the approved Saved toolbar of task #22754 for all). This census opens Needs you, Activity, Saved, Goals, Files and Chats in turn at 1280 and 390 (dark) and checks that
// what they share sits in the same place within 1 px: at 1280 the title slot (Needs you: its Waiting tabs), the search box (x, y, width, height), the Filters button (its right edge, y, height), the row's
// controls' top, and where the list starts under the bar; at 390 the control row's top and left (the 12 px gutter), Filters' right edge and height, and where the list starts. Needs you's phone row is
// its Group and Tasks chips (its bar is the app bar's, with no Filters there), and Files keeps Filters with Sort and Group in its wrapping bar (#26572), with its list below the bar. Filters' edge is from the pane's inner right (a scrollbar
// is not the bar moving); a phone's row starts at the bar's own left edge (Chats' row is Filters alone). Invented data, TZ=UTC; CORAL_SCREENSHOT_DIR saves each view's top.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady, waitStable: waitStableOn } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;
const TEAM = 'ibar-' + Date.now().toString(36);
const GOALS = [
    { id: 104, board_id: TEAM, title: 'Checkout flow refresh for Q4 launch', outcome: 'Checkout is live', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-25T10:00:00Z', rollup: { done: 3, active: 1, blocked: 0, queued: 1 } },
    { id: 108, board_id: TEAM, title: 'Offline draft sync for mobile app', outcome: 'Offline edits merge', state: 'active', driver: 'Orchestrator', updated_at: '2026-10-24T10:00:00Z', rollup: { done: 2, active: 1, blocked: 0, queued: 1 } },
];
const VIEWS = ['needs', 'activity', 'saved', 'goals', 'artifacts', 'chats'], NAME = { needs: 'Needs you', activity: 'Activity', saved: 'Saved', goals: 'Goals', artifacts: 'Files', chats: 'Chats' };
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const waitStable = (expression, what, quietMs) => waitStableOn(ev, expression, what, quietMs);
    const api = (method, url, body) => ev(`fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
    const out = [], savedIds = [];
    // What every view shares, as numbers: at a computer the title slot, the search and Filters; on a phone the control row (Needs you's: its chips) and Filters; and where the list starts.
    const GOALS_OWN = ['searchX', 'searchY', 'searchW', 'searchH', 'rowTop', 'filtersY', 'listTop'];
    const slots = (o, mobile) => { const g = k => o.ctrls.find(c => c.kind === k), q = g('search'), f = g('filters'), s = {}, right = o.tv.x + o.tvInner;
        const row = mobile && o.v === 'needs' ? o.ctrls.filter(c => c.kind === 'tab') : o.ctrls.filter(c => c.kind !== 'tab'); // a phone's Needs you: its row is its tab strip, kept at rest (mock v3, task #23162); its chips are a second row under it
        if (!mobile) { const t = o.ctrls.filter(c => c.kind === 'tab')[0] || o.title; s.titleX = t && t.x; if (q) { s.searchX = q.x; s.searchY = q.y; s.searchW = q.w; s.searchH = q.h; } }
        if (row.length) { s.rowTop = Math.min(...row.map(c => c.y + (c.h - (mobile ? 44 : 32)) / 2)); if (mobile) s.rowLeft = o.v === 'needs' ? Math.min(...row.map(c => c.x)) : o.bar.x; }
        const last = g('calendar') || f; // the Calendar, where a list has one, sits right after Filters (calendar mock v2, task #25813): on a phone the pair keeps the right edge
        if (f) { if (mobile) s.filtersRight = last.x + last.w - right; /* at a computer Filters follows the search and the view's controls, left-aligned (task #23103) */ s.filtersY = f.y; s.filtersH = f.h; }
        s.listTop = mobile && o.v === 'needs' ? undefined /* a second row (its Group and Tasks chips) under the tab strip: checked below, not against the others' list start (mock v3, task #23162) */ /* at a computer, how far under the bar's own top the list starts: a view the page scrolled (Files) is not read from the window's top (task #23103) */ : o.next ? (!mobile && o.bar ? o.next.y - o.bar.y : o.next.y) : undefined; /* Needs you's phone list starts under its chips row */
        if (mobile && o.v === 'artifacts') { delete s.filtersRight; delete s.listTop; } // #26572: Files keeps Filters in its wrapping Sort/Group bar; its list also has a status line.
        if (mobile && o.v === 'goals') delete s.listTop; // a phone's Goals list starts right under its one-row bar (the compact Goals mock v5's phone bar, task #23923); its row's top and Filters are the others'
        if (!mobile && o.v === 'goals') { for (const k of GOALS_OWN) delete s[k]; } // at a computer Goals' bar is the compact Goals mock v5's one row (task #23923: the count, the state chips, Filters and New goal; its search and View are in Filters): its title slot is the others', the rest is its own
        return s; };

    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `try { localStorage.setItem('coral-alerts-offered', '1'); localStorage.setItem('coral-alerts-reoffered', '1'); } catch (_) { }` }); // no alerts offer over the page: it can come up between two views
        let seeded = false;
        for (const [label, w, h, mobile, theme] of (process.env.CORAL_SCREENSHOT_DIR ? [['1280-dark', 1280, 900, false, 'dark'], ['1280-light', 1280, 900, false, 'light'], ['390-dark', 390, 844, true, 'dark'], ['390-light', 390, 844, true, 'light'], ['1600-dark', 1600, 900, false, 'dark']] : [['1280-dark', 1280, 900, false, 'dark'], ['390-dark', 390, 844, true, 'dark'], ['1600-dark', 1600, 900, false, 'dark']])) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'settings');
            await ev(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}; true`);
            if (!seeded) { seeded = true;
                await api('POST', `/api/board/${TEAM}/subscribe`, { subscriber_id: 'Orchestrator', job_title: 'Orchestrator' });
                for (const [n, from, words] of [[1, 'Orchestrator', 'Ship the checkout refresh behind the flag first.'], [2, 'Orchestrator', 'The offline sync passes on the slow network profile.']]) {
                    const m = await api('POST', `/api/board/${TEAM}/messages`, { subscriber_id: from, content: words });
                    const sv = await api('POST', '/api/saved', { agent_type: 'claude', said_at: `2026-10-2${n}T08:00:00Z`, kind: 'board', ref: TEAM, key: String(m.body && m.body.id), title: TEAM, snippet: words, author: from }); savedIds.push(sv.body && sv.body.id);
                }
            }
            await ev(`(() => { Object.keys(localStorage).filter(k => /^coral-inbox|^coral-goals|^coral-saved/.test(k)).forEach(k => localStorage.removeItem(k));
                const original = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                const hex = n => n.toString(16).padStart(64, '0'), made = n => new Date(Date.parse('2026-10-25T10:00:00Z') - n * 3600000).toISOString();
                const file = (n, name, type, tags) => ({ id: hex(n), name, media_type: type, size: 30, created_at: made(n), source: 'upload', available: true, tags, uri: 'coral://artifacts/' + hex(n), produced_by: 'UI Designer', version: 1 });
                const arts = [file(1, 'checkout-mock-v3.html', 'text/html', ['for review']), file(2, 'empty-cart-copy.md', 'text/markdown', ['for review', 'read'])];
                const goals = ${JSON.stringify(GOALS)};
                const chats = ['Checkout drawer copy', 'Offline sync retry', 'Release notes draft'].map((title, i) => ({ session_id: 'ibar-chat-' + i, type: 'agent', title, summary: 'Invented chat ' + (i + 1), agent_name: 'Frontend Dev', display_name: 'Frontend Dev', last_timestamp: made(i + 1), duration_sec: 600, source_type: 'claude', starred: false, archived: false, active: false, tags: [] }));
                window.fetch = (url, opts = {}) => { const p = new URL(String(url), location.href);
                    if (p.pathname === '/api/team-artifacts') return json(window.__reviewFixturePage ? window.__reviewFixturePage(p, location.href, { '${TEAM}': arts }) : { artifacts: arts, has_more: false });
                    if (p.pathname === '/api/board/${TEAM}/artifacts') return json({ project: '${TEAM}', artifacts: arts, has_more: false });
                    if (p.pathname === '/api/operator-asks') return json([{ board: '${TEAM}', board_label: 'harbor-web', kind: 'ask', id: 61, asker: 'Orchestrator', text: '@Operator Keep guest checkout enabled on the new mobile drawer?', at: new Date(Date.now() - 14 * 60000).toISOString() }]);
                    if (/^\\/api\\/goals$/.test(p.pathname)) return json({ goals });
                    if (p.pathname === '/api/sessions/history/counts') return json({ all: 3, group: 0, notes: 0, active: 0, starred: 0, archived: 0, by_agent_type: { claude: 3 }, tags: [] });
                    if (p.pathname === '/api/sessions/history') return json({ sessions: chats, total: chats.length, page: 1, page_size: 50 });
                    return original(url, opts); };
                return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`);
            const S = `(window.__coralStatic || '/static/')`;
            await ev(`import(${S} + 'mailbox_chats.js').then(m => { m.resetChatLists(); return m.loadChatCounts(); }).then(() => true)`); /* the Chats list and counts read before the stub (the real, empty server) are kept for a while: read them again from the invented chats */
            for (const v of VIEWS) {
                await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab(${JSON.stringify(v)})).then(() => true)`);
                await waitFor(`(() => { const t = document.getElementById('group-table-view'); return !!t && (t.dataset.group || '').startsWith('hub-inbox:${v}') && !!t.querySelector('.inbox-folder-toolbar .list-bar-search-row'); })()`, `${label}: ${NAME[v]} and its bar`, 15000);
                if (v === 'chats') await waitFor(`(() => { const t = document.getElementById('group-table-view'); return ['Checkout drawer copy', 'Offline sync retry', 'Release notes draft'].every(w => [...t.querySelectorAll('tr, [role=row]')].some(r => r.getClientRects().length && r.textContent.includes(w))); })()`, `${label}: Chats lists the three invented chats`, 15000);
                await waitFor(`!document.querySelector('#group-table-view .ir-skeleton, #group-table-view [aria-busy="true"]')`, `${label}: ${NAME[v]} has drawn`, 8000); await waitStable(`document.fonts.status + [...document.querySelectorAll('#group-table-view .inbox-folder-toolbar, #group-table-view .inbox-folder-toolbar ~ *')].map(e => { const r = e.getBoundingClientRect(); return [r.top, r.height, r.width].map(Math.round).join(','); }).join(';')`, `${label}: ${NAME[v]}'s bar and list stop moving (fonts, counts)`, 300);
                const m = await ev(`(() => { const tv = document.getElementById('group-table-view'), bar = tv.querySelector('.inbox-folder-toolbar'), vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
                    const bx = e => { if (!vis(e)) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; };
                    const name = e => { let t = (e.getAttribute('aria-label') || e.innerText || e.placeholder || '').replace(/\\s+/g, ' ').trim(); e.querySelectorAll && e.querySelectorAll('.material-icons').forEach(i => { t = t.replace(i.innerText, '').trim(); }); return t.slice(0, 40); };
                    const head = bar.querySelector('.inbox-folder-head'), h2 = head && head.querySelector('h2'), cnt = head && head.querySelector('.session-group-count');
                    const ctrls = [...bar.querySelectorAll('input[type=search], button, select, .list-bar-chip, [role=tab]')].filter(vis).filter(e => !e.closest('[hidden], .list-bar-menu, .more-menu-list, [role=menu]')).filter((e, i, a) => !a.some(o => o !== e && o.contains(e) && o.matches('button, [role=tab]')))
                        .map(e => ({ kind: e.matches('input') ? 'search' : e.matches('.list-bar-toggle') ? 'filters' : e.matches('.list-bar-calendar') ? 'calendar' : e.matches('.list-bar-chip') ? 'chip' : e.matches('select') ? 'select' : e.matches('[role=tab]') ? 'tab' : 'button', id: e.id || '', cls: String(e.className).split(' ').slice(0, 2).join('.'), name: name(e), ...bx(e) }));
                    const bb = bar.getBoundingClientRect();
                    const rows = [...tv.querySelectorAll('[role=row], .nl-row, .sl-row, .goal-decision, .ir-row, .act-row, .activity-row, .session-row, .chat-row, .at-row, tr')].filter(e => !bar.contains(e) && vis(e) && e.getBoundingClientRect().height >= 16 && e.getBoundingClientRect().top >= bb.bottom - 1);
                    rows.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
                    const pb = document.getElementById('top-phone-bar'), pt = pb && [...pb.querySelectorAll('h1, h2, .top-phone-title, [class*=title]')].find(vis);
                    const chips = [...bar.querySelectorAll('.list-bar-chips, .list-bar-chip-row')].find(vis);
                    return { tv: bx(tv), tvInner: tv.clientLeft + tv.clientWidth, bar: bx(bar), barRows: [...bar.children].filter(vis).map(e => ({ cls: String(e.className).split(' ')[0], ...bx(e) })), title: h2 && vis(h2) ? { text: h2.textContent.trim(), ...bx(h2) } : null, count: cnt && vis(cnt) ? { text: cnt.textContent.trim(), ...bx(cnt) } : null,
                        next: (() => { let e = bar.nextElementSibling; while (e && !(vis(e) && e.getBoundingClientRect().height > 0)) e = e.nextElementSibling; if (!e) return null; let f = e; for (let i = 0; i < 6; i++) { const k = [...f.children].find(c => vis(c) && c.getBoundingClientRect().height > 0); if (!k) break; f = k; } return { cls: String(e.className).split(' ')[0], ...bx(e), leaf: String(f.className).split(' ')[0] + ' ' + f.tagName, leafY: Math.round(f.getBoundingClientRect().top) }; })(),
                        extra: [...tv.querySelectorAll('button, select, input')].filter(e => vis(e) && !bar.contains(e) && rows[0] && e.getBoundingClientRect().top < rows[0].getBoundingClientRect().top).map(e => ({ name: name(e), cls: String(e.className).split(' ').slice(0, 2).join('.'), par: String(e.parentElement.className).split(' ')[0], ...bx(e) })),
                        phoneTitle: pt ? { text: pt.textContent.trim().slice(0, 30), ...bx(pt) } : null, viewText: (() => { const b = bar.querySelector('.goals-view-switch'); return vis(b) ? b.innerText.replace(/\\s+/g, ' ').trim() : null; })(), ctrls, chips: chips ? bx(chips) : null, firstRow: rows[0] ? { cls: String(rows[0].className).split(' ')[0], ...bx(rows[0]) } : null, over: document.documentElement.scrollWidth - innerWidth }; })()`);
                out.push({ label, mobile, v, ...m });
                if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${v}-${label}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png', clip: { x: 0, y: 0, width: w, height: mobile ? 300 : 240, scale: 1 } })).data, 'base64')); }
            }
        }
        // The slots, view by view: each must be where the first view has it, within 1 px.
        const near = (a, b) => a != null && b != null && Math.abs(a - b) <= 1;
        for (const label of [...new Set(out.map(o => o.label))]) {
            const at = out.filter(o => o.label === label), mobile = at[0].mobile, ref = {}, report = at.map(o => ({ view: NAME[o.v], ...slots(o, mobile) }));
            for (const r of report) for (const [k, val] of Object.entries(r)) { if (k === 'view' || val == null) continue; if (!(k in ref)) ref[k] = [r.view, val]; }
            const bad = [];
            for (const r of report) for (const [k, [who, val]] of Object.entries(ref)) { if (!mobile && r.view === 'Goals' && GOALS_OWN.includes(k)) continue; if (r[k] === undefined && !(mobile && (r.view === 'Needs you' || (r.view === 'Files' && k === 'filtersRight')) && /^filters/.test(k)) && !(mobile && (r.view === 'Needs you' || r.view === 'Goals' || r.view === 'Files') && k === 'listTop')) bad.push(`${r.view}: no ${k}`); else if (r[k] !== undefined && !near(r[k], val)) bad.push(`${r.view} ${k} ${r[k]}, ${who} ${val}`); }
            assert.deepEqual(bad, [], `${label}: every Inbox view's top bar has the same slots (within 1 px): ${JSON.stringify(report)}`);
            if (mobile) { const files = at.find(o => o.v === 'artifacts'), f = files.ctrls.find(c => c.kind === 'filters'), controls = files.ctrls.filter(c => /^Sort:|^Group:/.test(c.name));
                assert.ok(f && f.w >= 44 && f.h >= 44 && controls.length===2 && [f,...controls].every(c=>c.x>=files.bar.x-1 && c.x+c.w<=files.bar.x+files.bar.w+1 && c.y>=files.bar.y-1 && c.y+c.h<=files.bar.y+files.bar.h+1) && controls.every(c=>c.x+c.w<=f.x || c.x>=f.x+f.w || c.y>=f.y+f.h || c.y+c.h<=f.y) && files.next && files.next.y>=files.bar.y+files.bar.h, `${label}: Files keeps 44 px Filters, separate Sort/Group targets inside its wrapping bar, then its list (#26572): ${JSON.stringify({f,controls,bar:files.bar,next:files.next})}`); }

            if (mobile) { const n = at.find(o => o.v === 'needs'), tabs = n.ctrls.filter(c => c.kind === 'tab'), chips = n.extra.filter(e => e.par === 'nl-phone-chips'), tabsBottom = Math.max(...tabs.map(c => c.y + c.h)), chipsTop = Math.min(...chips.map(c => c.y)), chipsBottom = Math.max(...chips.map(c => c.y + c.h));
                assert.ok(tabs.length === 2 && chips.length >= 1 && chipsTop >= tabsBottom && chipsTop - tabsBottom <= 64 && n.firstRow && n.firstRow.y >= chipsBottom && n.firstRow.y - chipsBottom <= 48, `${label}: Needs you's chips sit right under its tab strip, and its list right under them: ${JSON.stringify({ tabs, chips, firstRow: n.firstRow })}`); }
            for (const o of at) assert.ok(o.over <= 0, `${label}: ${NAME[o.v]} has no sideways scroll (${o.over} px)`);
            for (const o of at) assert.ok(o.firstRow && o.firstRow.y > (o.next ? o.next.y : 0) - 1, `${label}: ${NAME[o.v]}'s list has rows (invented data, Chats too), under the bar: ${JSON.stringify({ firstRow: o.firstRow, next: o.next })}`);
            if (mobile) for (const o of at) assert.ok(o.firstRow && Math.abs(o.firstRow.x - 12) <= 1, `${label}: ${NAME[o.v]}'s rows sit on the 12 px phone edge (its card at 12, the row 13), as every view's do: ${JSON.stringify(o.firstRow)}`);
            if (!mobile) assert.equal(at.find(o => o.v === 'goals').viewText, null, `${label}: Goals' View is in its Filters panel, not on the row (the compact Goals mock v5, task #23923)`);
        }
        console.log('PASS every Inbox view (Needs you, Activity, Saved, Goals, Files, Chats) draws its top bar in the same slots at 1280 and 390: the title slot, the search, Filters, the control row and the list start');
    } finally { for (const id of savedIds) if (id) await api('DELETE', `/api/saved/${id}`).catch(() => { }); await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
