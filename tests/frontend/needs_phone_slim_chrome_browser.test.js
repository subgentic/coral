// Task #26221 (the Operator approved the Gemini phone report, proposal #3, mock c504dec0): Inbox > Needs you on a phone gives the list its space. At 390x844 and 360x780 the title bar keeps
// Needs you, its count, search and a ⋯ menu that holds Select (no Select button in the bar); the Waiting on you / Waiting on agent tabs are 40 px; Group and Tasks are slim 30 px pill chips in a
// 44 px strip with the fold icon at its right; a question's Answer and a file's Review are compact 28 px pills at the right of the row's last line (not their own block), a question laid out as the other rows (task #27128); the bottom nav is 56 px.
// Desktop (>= 640 px) keeps its layout. Real goals and tasks on an isolated dev server, the ask and the file for review stubbed (mock agents only).
const assert = require('node:assert/strict');
const { seedNeedsDefaults } = require('./helpers/needs_defaults');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const sceneShots = require('./helpers/scene_shots');
const team = 'mobile-audit-' + Date.now().toString(36);

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, shot = sceneShots(Page, 'needs-phone-slim');
    const api = async (method, path, body) => ev(`fetch('/api/board/${team}${path}', { method: '${method}', headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => ({})) }))`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.removeItem('coral-inbox-group-mode'); localStorage.removeItem('coral-inbox-needs-filters'); localStorage.removeItem('coral-inbox-needs-show-tasks'); localStorage.setItem('coral-alerts-offered', '1'); true` });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await seedNeedsDefaults(Page); await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        assert.equal((await api('POST', '/subscribe', { subscriber_id: 'Lead Designer', job_title: 'Orchestrator' })).status, 200);
        const g1 = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Phone screens give content the space', outcome: 'Phones show the content', done_when: 'the mocks are built' });
        const gid = g1.json.id || g1.json.goal?.id;
        await api('POST', '/tasks', { subscriber_id: 'Operator', title: 'Compact artifact viewer header from 4 rows to 2', goal_id: gid, created_by: 'Operator', priority: 'medium' });
        const g2 = await api('POST', '/goals', { subscriber_id: 'Operator', title: 'Release v2.1.44 mobile polish batch', outcome: 'Shipped', done_when: 'tagged' });
        const g2id = g2.json.id || g2.json.goal?.id;
        for (const title of ['Tag the batch', 'Write the notes']) await api('POST', '/tasks', { subscriber_id: 'Operator', title, goal_id: g2id, assigned_to: 'Lead Designer', created_by: 'Operator', priority: 'medium' });
        await ev(`(() => {
            const ago = m => new Date(Date.now() - m * 60000).toISOString(), hex = n => n.toString(16).padStart(64, '0');
            const file = { id: hex(7), name: 'phone-layout-spec.md', media_type: 'text/markdown', size: 30, created_at: ago(2), source: 'upload', available: true, tags: ['for review'], uri: 'coral://artifacts/' + hex(7), session_id: 'w-a', produced_by: 'Lead Designer', version: 3, review_question: 'Which of these mobile header changes should we prioritize for v2.1.44?' };
            const R = window.fetch, json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (url, opts = {}) => {
                const u = new URL(String(url), location.href);
                if (u.pathname === '/api/team-artifacts' && window.__reviewFixturePage) { const page = window.__reviewFixturePage(u, location.href, { '~no-team': [{ ...file, board_id: '~no-team' }] }); if (page) return json(page); }
                if (u.pathname === '/api/operator-asks') return json([{ board: '${team}', kind: 'ask', id: 901, asker: 'Lead Designer', text: 'Should we collapse the Version dropdown and File/Changes tabs into one compact row on phones?', at: ago(2), goal_id: ${'${gid}'} }]);
                return R(url, opts);
            };
            return true; })()`.replace('${gid}', String(gid)));
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => true)`);
        await ev(`(async () => { const m = await import(${S} + 'inbox_tab.js'); window.switchNavTab('hub-inbox'); await m.selectInboxTab('needs'); return true; })()`);
        await waitFor(`[...document.querySelectorAll('${T} .nl-row')].some(r => /collapse the Version/.test(r.textContent))`, 'the question row', 20000);
        await ev(framesJs(6));
        const measure = () => ev(`(() => { const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none'; const R = e => { if (!vis(e)) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom), h: Math.round(b.height), w: Math.round(b.width) }; };
            const bar = document.getElementById('top-phone-bar'), q = [...document.querySelectorAll('${T} .nl-row.nl-question')].find(r => /collapse the Version/.test(r.textContent)), f = [...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => /phone-layout-spec/.test(r.textContent)), g = document.querySelector('${T} .ir-row.nl-goal');
            const pill = (row, word) => [...(row?.querySelectorAll('.ir-choices button') || [])].find(b => b.textContent.trim() === word && vis(b));
            const strip = row => R(row?.querySelector(':scope > .ir-side > .ir-status'));
            const words = row => [...(row?.querySelectorAll(':scope > .ir-side > :is(.ir-status, .ir-team)') || [])].map(R).filter(Boolean);
            const clipped = row => [...(row?.querySelectorAll(':scope > .ir-side > .ir-status > .chip') || [])].filter(vis).filter(c => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().width < 24).map(c => c.textContent);
            return { select: R(bar?.querySelector('.nl-phone-select')), more: R(bar?.querySelector('.nl-phone-more-btn')), find: R(bar?.querySelector('.phone-bar-find')),
                toolbar: R(document.querySelector('${T} .needs-ledger-toolbar')), tabs: [...document.querySelectorAll('${T} .inbox-needs-tab')].map(R), chips: [...document.querySelectorAll('${T} .needs-ledger .nl-phone-chips > .nl-phone-chip')].map(e => ({ ...R(e), radius: parseFloat(getComputedStyle(e).borderTopLeftRadius) })),
                strip: R(document.querySelector('${T} .needs-ledger .nl-phone-chips')), fold: R(document.querySelector('${T} .needs-ledger .nl-phone-chips > .inbox-fold-all')), list: R(document.querySelector('${T} .nl-lists')),
                q: R(q), answer: R(pill(q, 'Answer')), qStrip: strip(q), qWords: words(q), f: R(f), review: R(pill(f, 'Review')), fStrip: strip(f), fWords: words(f), clipped: [...clipped(q), ...clipped(f)], qWord: R(q?.querySelector(':scope > .ir-side > .ir-agent > .nl-agent-word')), qWordText: q?.querySelector('.nl-agent-word')?.textContent || '', qText: q?.innerText || '', qDot: R(q?.querySelector('.ir-agent-dot')), qMeta: R(q?.querySelector('.ir-context')), qTeam: R(q?.querySelector(':scope > .ir-side > .ir-team')), news: [q, f].map(r => R(r?.querySelector(':scope > .ir-side .nl-new'))).filter(Boolean), fMore: R(f?.querySelector('.ir-more')), fAgent: R(f?.querySelector(':scope > .ir-side > .ir-agent')), g: R(g), gCount: R(g?.querySelector('.ir-context')), gChevron: R(g?.querySelector('.nl-group-chevron')), gStatus: R(g?.querySelector(':scope > .ir-side > .ir-status')), nav: R(document.querySelector('.phone-nav')), scroll: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
        for (const [w, h] of [[390, 844], [360, 780]]) {
            const at = `${w}x${h}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 2, mobile: true });
            await ev(`window.dispatchEvent(new Event('resize')); true`); await ev(framesJs(4));
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); await ev(framesJs(6));
            await waitFor(`[...document.querySelectorAll('${T} .nl-row.nl-file')].some(r => /phone-layout-spec/.test(r.textContent))`, at + 'the file row drawn at this width', 10000);
            await shot(String(w));
            const m = await measure();
            assert.equal(m.scroll, false, at + 'no sideways scroll');
            assert.equal(m.select, null, at + 'Select is not in the title bar at rest: ' + JSON.stringify(m.select));
            assert.ok(m.more && m.find && m.more.l >= m.find.r - 1 && m.more.h >= 44, at + 'a ⋯ (44 px) sits after search at the bar\'s right: ' + JSON.stringify([m.find, m.more]));
            assert.ok(m.toolbar && m.toolbar.h <= 40 && m.tabs.every(t => t && t.h <= 40), at + 'the Waiting tabs are 40 px: ' + JSON.stringify([m.toolbar, m.tabs]));
            assert.ok(m.strip && m.strip.h <= 44 && m.chips.length === 2 && m.chips.every(c => c.h <= 30 && c.radius >= 14), at + 'Group and Tasks are 30 px pills in a 44 px strip: ' + JSON.stringify([m.strip, m.chips]));
            assert.ok(m.fold && m.list && m.fold.r >= m.list.r - 4, at + 'the fold sits at the strip\'s right: ' + JSON.stringify([m.fold, m.list]));
            assert.ok(m.strip.t - m.toolbar.b <= 2 && m.list.t - m.strip.b <= 10, at + 'tabs, chips and list follow each other: ' + JSON.stringify([m.toolbar, m.strip, m.list]));
            for (const [name, row, btn, st, ws] of [['Answer', m.q, m.answer, m.qStrip, m.qWords], ['Review', m.f, m.review, m.fStrip, m.fWords]]) {
                assert.ok(btn && btn.h <= 28, at + `${name} is a 28 px pill: ` + JSON.stringify(btn));
                assert.ok(st && Math.abs((btn.t + btn.b) / 2 - (st.t + st.b) / 2) <= 4, at + `${name} is on the strip's line, not a block of its own: ` + JSON.stringify([btn, st]));
                assert.ok(btn.r >= row.r - 60 && btn.b <= row.b, at + `${name} is at the row's right: ` + JSON.stringify([btn, row]));
                assert.ok(ws.every(x => x.r <= btn.l + 1), at + `the strip's words end before ${name}: ` + JSON.stringify([ws, btn]));
            }
            assert.deepEqual(m.clipped, [], at + 'the status chips beside a pill are whole');
            // QA4's round-1 MUSTs against the mock c504dec0 put the agent's name in the question's strip; task #27128 (the Operator: a question is the same size as any other row) lays the question out as
            // the other rows: one title line and the asker's line, the Answer pill on the strip. Still no team on the row (the goal head says it), no New chip beside a pill, the file row ends in Review and its ⋯, the goal head is title and status.
            assert.ok(/Lead Designer/.test(m.qText) && !m.qWord, at + 'the question names its agent on its row as the other rows do, not as a word in the strip: ' + JSON.stringify([m.qMeta, m.qText]));
            assert.equal(m.qTeam, null, at + 'no team on the question row');
            assert.deepEqual(m.news, [], at + 'no New chip in a pill row\'s strip (unread is the bold title)');
            assert.ok(m.fMore && m.fAgent, at + 'the file row keeps its sender avatar and its ⋯ after Review (the ⋯ holds Save for later; the Operator\'s waiver is pending, task #26221): ' + JSON.stringify([m.fMore, m.fAgent]));
            assert.ok(m.g && m.gStatus && m.gCount === null && m.gChevron === null, at + 'the goal head is its title and status: no count line, no chevron: ' + JSON.stringify([m.g, m.gStatus, m.gCount, m.gChevron]));
            assert.ok(m.nav && m.nav.h <= 56, at + 'the bottom nav is 56 px: ' + JSON.stringify(m.nav));
        }
        { // under the mock's narrowest phone (320x640): the strip wraps rather than squeeze the team to nothing; the team keeps about 6em, Review stays in the row, no sideways scroll (Orchestrator 12-13, task #26221)
            await Emulation.setDeviceMetricsOverride({ width: 320, height: 640, deviceScaleFactor: 2, mobile: true });
            await ev(`window.dispatchEvent(new Event('resize')); true`); await ev(framesJs(6));
            const n = await ev(`(() => { const f = [...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => /phone-layout-spec/.test(r.textContent)), team = f?.querySelector(':scope > .ir-side > .ir-team'), rv = [...(f?.querySelectorAll('.nl-actions .btn') || [])].find(b => /^Review$/.test(b.textContent.trim()) && b.getClientRects().length), R = e => { if (!e || !e.getClientRects().length) return null; const r = e.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width) }; };
                return { row: R(f), team: R(team), em: team ? parseFloat(getComputedStyle(team).fontSize) : 0, review: R(rv), scroll: document.documentElement.scrollWidth - innerWidth }; })()`);
            const at = '320x640: ';
            assert.ok(n.row && n.team && n.team.l >= n.row.l - 1 && n.team.r <= n.row.r + 1, at + 'the team slot is inside the file row: ' + JSON.stringify(n));
            assert.ok(n.team.w >= Math.min(5.5 * n.em, n.row.r - n.row.l - 140), at + 'the team keeps about 6em rather than shrinking to nothing: ' + JSON.stringify(n));
            assert.ok(n.review && n.review.r <= n.row.r + 1 && n.review.l >= n.row.l, at + 'Review stays inside the row: ' + JSON.stringify(n));
            assert.ok(n.scroll <= 1, at + 'no sideways scroll: ' + n.scroll);
        }
        // the goal still folds without its chevron: a tap on its title closes and opens it
        const QROW = `[...document.querySelectorAll('${T} .nl-row.nl-question')].some(r => /collapse the Version/.test(r.textContent) && r.getClientRects().length)`, GOPEN = `document.querySelector('${T} .ir-row.nl-goal').querySelector('[data-ir-ctl=open]').click(); true`;
        const GEXP = `document.querySelector('${T} .ir-row.nl-goal [data-ir-ctl=open]').getAttribute('aria-expanded')`;
        assert.equal(await ev(GEXP), 'true', 'the goal\'s title says the goal is open (aria-expanded), now it is the fold button');
        await ev(GOPEN); await waitFor(`!(${QROW})`, 'a tap on the goal\'s title folds it', 5000);
        await waitFor(`${GEXP} === 'false'`, 'the folded goal\'s title says so (aria-expanded false)', 5000);
        await ev(GOPEN); await waitFor(QROW, 'a second tap opens it again', 5000);
        await waitFor(`${GEXP} === 'true'`, 'the opened goal\'s title says so again', 5000);
        // Select is in the ⋯: it opens the selection, and the bar says Cancel while it is open
        await ev(`document.querySelector('#top-phone-bar .nl-phone-more-btn').click(); true`);
        await waitFor(`[...document.querySelectorAll('.nl-phone-more-menu .menu-item')].some(b => b.textContent.trim() === 'Select' && b.getClientRects().length)`, 'the ⋯ menu offers Select', 5000);
        await ev(`[...document.querySelectorAll('.nl-phone-more-menu .menu-item')].find(b => b.textContent.trim() === 'Select').click(); true`);
        await waitFor(`document.querySelector('.needs-ledger')?.classList.contains('nl-selection-active') && document.querySelector('#top-phone-bar .nl-phone-select')?.getClientRects().length > 0 && document.querySelector('#top-phone-bar .nl-phone-select').textContent === 'Cancel'`, 'Select from the ⋯ opens the selection, Cancel in the bar', 5000);
        await ev(`document.querySelector('#top-phone-bar .nl-phone-select').click(); true`);
        await waitFor(`!document.querySelector('.needs-ledger')?.classList.contains('nl-selection-active') && !document.querySelector('#top-phone-bar .nl-phone-select')?.getClientRects().length && document.querySelector('#top-phone-bar .nl-phone-more-btn')?.getClientRects().length > 0`, 'Cancel closes it and the ⋯ is back', 5000);
        // a mouse at 1280 keeps its layout: no Review pill, no ⋯ in a title bar
        await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await ev(`window.dispatchEvent(new Event('resize')); true`); await ev(framesJs(4));
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`); await ev(framesJs(6));
        assert.equal(await ev(`[...document.querySelectorAll('${T} .nl-review-inline, .nl-phone-more-btn')].filter(e => e.getClientRects().length).length`), 0, '1280: the phone pills and ⋯ are not on the desktop list');
        console.log('PASS needs_phone_slim_chrome');
    } finally {
        await removeBoards(ev, [team]).catch(() => {});
    }
    process.exit(0);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
