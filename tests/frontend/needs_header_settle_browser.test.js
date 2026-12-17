// Task #27166 (UI Accessibility's SHOULDs on #27060's fix): when Needs you's counts settle (the review pages arrive after the questions),
// 1. with filters that match nothing, the phone header keeps the ledger's own wording and number ('0 of N · k unread'), not a second wording from another count ('N · k new');
// 2. the keyboard on a control of the header (the select-all box, the bar's buttons, the phone header's ⋯ and count) stays there; it dropped to the page.
// At 1280 and 390. The first review page is held, so the moment the counts settle is the test's, not the machine's.
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const { BASE } = require('./test_base');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], S = `(window.__coralStatic || '/static/')`;
    const stub = filters => `(() => {
        const orig = window.fetch, hold = new Promise(resolve => { window.__releaseReviews = resolve; });
        const questions = Array.from({ length: 30 }, (_, i) => ({ board: 'settle', kind: 'ask', id: i + 1, asker: 'Dev', text: 'Choice ' + i + '?', at: new Date().toISOString() }));
        const files = Array.from({ length: 55 }, (_, i) => ({ id: String(i + 1).padStart(64, '0'), uri: 'coral://artifacts/' + String(i + 1).padStart(64, '0'), name: 'Review ' + i + '.md', produced_by: 'Writer ' + i % 6, session_id: 'writer-' + i % 6, source: 'upload', tags: ['for review'], created_at: new Date().toISOString(), available: true, media_type: 'text/plain', size: 10 }));
        window.fetch = async (u, o) => {
            const url = new URL(String(u), location.href);
            if (url.pathname === '/api/operator-asks') return Response.json(questions);
            const page = window.__reviewFixturePage(url, location.href, { settle: files });
            if (page) { if (url.searchParams.get('tag') === 'for review' && url.searchParams.get('limit') !== '1') { window.__held = true; await hold; } return Response.json(page); }
            return orig(u, o);
        };
        window.__qaState.settings.inbox_welcome = 'off';
        return import(${S} + 'needs_filters.js').then(m => { m.saveFilters({ ...m.EMPTY, ...${JSON.stringify(filters)} }); return true; });
    })()`;
    const open = async (width, filters) => {
        await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 }); await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(stub(filters));
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); // the saved filters are read as the Inbox starts
        await ev(stub(filters));
        await ev(`import(${S} + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)).then(() => { window.switchNavTab('hub-inbox'); return true; })`);
        await waitFor(`window.__held === true`, 'the first review page held', 20000);
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            // 1. filters that match nothing (waiting longer than 4 hours: everything here came in just now): the phone header says what the ledger would, before and after the counts settle
            await open(width, { longer: '240' });
            if (width === 390) {
                const phone = `document.querySelector('#top-phone-bar .nl-phone-count')?.textContent || ''`;
                await waitFor(`/Loading|of/.test(${phone})`, 'the phone count drawn', 10000, phone);
                await ev('window.__releaseReviews(); true');
                await waitFor(`!/Loading/.test(${phone}) && /\\d/.test(${phone})`, 'the phone count settled', 15000, phone);
                await ev(framesJs(10));
                const said = await ev(phone);
                console.log(`${width} filtered, settled phone count: ${JSON.stringify(said)}`);
                if (!/^0 of \d+\+? · \d+ unread$/.test(said)) failures.push(`${width}: the phone header's count with filters matching nothing is ${JSON.stringify(said)}, not the ledger's '0 of N · k unread'`);
            } else await ev('window.__releaseReviews(); true');

            // 2. the keyboard on a control of the header while the counts settle: at 1280 the select-all box, and with one row picked the bar's Clear; at 390 the phone
            // header's ⋯ (it holds Select: task #26221) and its count button. The ledger's own Select toggle is never shown (css/needs_ledger.css)
            const targets = width === 1280
                ? [['select-all', `#group-table-view .nl-summary input.nl-check`, ''], ['Clear', `#group-table-view .nl-summary button.btn-quiet:last-child`, `#group-table-view .nl-row input.nl-check`]]
                : [['⋯ (Select)', `#top-phone-bar .nl-phone-more-btn`, ''], ['count', `#top-phone-bar .nl-phone-count`, '']];
            const tab = `document.querySelector('[data-needs-tab="you"] .inbox-needs-tab-count')?.textContent || ''`;
            for (const [which, sel, pick] of targets) {
                await open(width, {});
                await waitFor(`document.querySelectorAll('#group-table-view .nl-question').length >= 30`, 'the questions drawn', 15000);
                if (pick) await ev(`document.querySelector(${JSON.stringify(pick)}).click(); true`);
                await waitFor(`(e => !!e && e.getClientRects().length > 0)(document.querySelector(${JSON.stringify(sel)}))`, `${width} ${which}: shown`, 5000);
                await ev(`document.querySelector(${JSON.stringify(sel)}).focus(); true`);
                const before = await ev(tab);
                await ev('window.__releaseReviews(); true');
                await waitFor(`!/Loading/.test(${tab}) && (${tab}) !== ${JSON.stringify(before)}`, `${width} ${which}: the counts settled`, 15000, tab);
                await ev(framesJs(10));
                const on = await ev(`(() => { const a = document.activeElement; return { ok: !!a && a.matches(${JSON.stringify(sel)}), cls: a?.className || a?.tagName || null, text: (a?.textContent || '').trim().slice(0, 40) }; })()`);
                console.log(`${width} ${which}: counts ${JSON.stringify(before)} -> ${JSON.stringify(await ev(tab))}; focus ${JSON.stringify(on)}`);
                if (!on.ok) failures.push(`${width} ${which}: focus left the header's ${which} when the counts settled (now on ${JSON.stringify(on)})`);
            }
        }
        // 3. a new user at 390 (no agents, no teams, nothing for review): the list holds Coral's own "Launch your first team" row, and the phone header counts it as the list does, '1 · 0 unread', not '0' (QA Reviewer 2 on c0df4ffc1d)
        {
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`(() => { const orig = window.fetch; window.fetch = async (u, o) => { const url = new URL(String(u), location.href); if (url.pathname === '/api/operator-asks') return Response.json([]); const page = window.__reviewFixturePage(url, location.href, {}); return page ? Response.json(page) : orig(u, o); }; return true; })()`);
            await ev(`import(${S} + 'state.js').then(m => { m.state.settings = { ...m.state.settings, inbox_first_team: 'on' }; m.state.liveSessions = []; return import(${S} + 'welcome_items.js'); }).then(m => { m.holdFirstTeam(true); return import(${S} + 'needs_filters.js'); }).then(m => { m.saveFilters({ ...m.EMPTY }); return import(${S} + 'operator_asks.js'); }).then(m => m.refreshOperatorAsks(true)).then(() => { window.switchNavTab('hub-inbox'); return true; })`);
            const phone = `document.querySelector('#top-phone-bar .nl-phone-count')?.textContent || ''`, first = `[...document.querySelectorAll('#group-table-view .nl-row')].some(r => /welcome:first/.test(r.dataset.needsKey || ''))`;
            await waitFor(first, 'the Launch your first team row listed', 15000, `[...document.querySelectorAll('#group-table-view .nl-row')].map(r => r.dataset.needsKey)`);
            await waitFor(`!/Loading/.test(${phone}) && /\\d/.test(${phone})`, 'the phone count settled', 15000, phone);
            await ev(`import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return true; })`);
            await ev(framesJs(10));
            const said = await ev(phone), rows = await ev(`document.querySelectorAll('#group-table-view .nl-row').length`);
            console.log(`390 first team: ${rows} rows listed, phone count ${JSON.stringify(said)}`);
            if (!(await ev(first))) failures.push('390 first team: the Launch your first team row went away');
            if (!new RegExp(`^${rows} · \\d+ unread$`).test(said)) failures.push(`390 first team: the phone header says ${JSON.stringify(said)} while the list holds ${rows} row(s) (Launch your first team)`);
        }
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else console.log('PASS needs_header_settle');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
