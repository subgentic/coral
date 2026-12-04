// #12701: a waiting Codex row arrives before its name/summary and chat response.
// At 1280 its ledger body stays readable while answers arrive; Open terminal stays on the same row.
// #22094 retires Item/Actions columns and permission Dismiss. Generic permission status replaces the old missing-details placeholder; mixed-row content and arrival checks remain.
const { connect } = require('./agent_view_harness');
const { INBOX_WORLD } = require('./helpers/inbox_world');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], S = `(window.__coralStatic || '/static/')`, T = '#group-table-view';
    const check = (ok, text) => { if (!ok) failures.push(text); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(INBOX_WORLD);
        await ev(`(() => { const real = window.fetch; window.fetch = (u, o) => {
            if (new URL(String(u), location.origin).pathname.endsWith('/delayed-codex/chat')) return new Promise(resolve => { window.__releaseChat = () => resolve(new Response(JSON.stringify({ messages: [], prompt_options: { options: [] } }), { headers: { 'Content-Type': 'application/json' } })); });
            return real(u, o);
        }; return true; })()`);
        await ev(`(async () => { const { state } = await import(${S} + 'state.js'); window.__waiting = { name: 'delayed-codex', session_id: '00000001-0000-4000-8000-000000000001', agent_type: 'codex', server: 'local', status: 'idle', working_directory: '/repo/coral-go', waiting_for_input: true, waiting_kind: 'permission', waiting_since: new Date().toISOString() }; state.liveSessions = [window.__waiting]; (await import(${S} + 'inbox_tab.js')).updateInboxTab(); window.switchNavTab('hub-inbox'); await (await import(${S} + 'inbox_tab.js')).selectInboxTab('needs'); return true; })()`);
        await waitFor(`!!window.__releaseChat && !!document.querySelector('${T} .nl-permission')`, 'waiting row before chat');
        const inspect = async stage => {
            await ev(framesJs(8));
            const r = await ev(`(() => { const row = document.querySelector('${T} .nl-permission'), item = row.querySelector('.nl-body'), actions = row.querySelector('.nl-actions'), box = row.getBoundingClientRect(), side = row.querySelector('.ir-time').getBoundingClientRect(); /* .ir-side is display: contents, so the time is its left edge */
                return { item: item.innerText, title: row.querySelector('.nl-title').textContent, itemWidth: row.querySelector('.ir-title').getBoundingClientRect().width, actionsInside: !!actions && row.contains(actions), terminal: [...row.querySelectorAll('button')].some(b => /^(Open terminal|Terminal)$/.test(b.textContent)), fits: row.scrollWidth <= row.clientWidth + 1 && box.right <= document.querySelector('${T}').getBoundingClientRect().right + 1 && row.querySelector('.ir-title').getBoundingClientRect().right <= side.left + 1 }; })()`);
            check(r.itemWidth >= 120 && r.actionsInside && r.terminal && r.fits, stage + ': readable item keeps asynchronous answers and terminal in its own row: ' + JSON.stringify(r));
            if (stage === 'before fields') check(/(needs|asked for) permission/.test(r.title) && !/undefined|null/.test(r.item), 'missing details keep an explicit permission status: ' + JSON.stringify(r));

        };
        await inspect('before fields');
        await ev(`window.__releaseChat(); true`);
        await waitFor(`!!document.querySelector('${T} .nl-permission .nl-actions') && !/Loading/.test(document.querySelector('${T} .nl-permission .nl-actions').textContent)`, 'chat fallback actions');
        await inspect('after chat');
        await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.liveSessions = [{ ...window.__waiting, display_name: 'Frontend Dev', waiting_summary: 'Review the component' }]; (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
        await waitFor(`document.querySelector('${T} .nl-permission .nl-title')?.textContent.includes('Frontend Dev')`, 'fields arrive');
        await inspect('after fields');
        // #12740: agent rows also need the placeholder among questions and among proposals.
        await ev(`(() => { const real = window.fetch; window.__mixedAsks = []; window.__mixedProposals = []; window.fetch = (u, o) => { const path = new URL(String(u), location.origin).pathname, json = d => Promise.resolve(new Response(JSON.stringify(d), { headers: { 'Content-Type': 'application/json' } })); if (path === '/api/operator-asks') return json(window.__mixedAsks); if (path === '/api/proposals') return json({ proposals: window.__mixedProposals }); return real(u, o); }; return true; })()`);
        for (const kind of ['question', 'proposal']) {
            await ev(`(async () => { window.__mixedAsks = ${kind === 'question' ? "[{ board: 'team-a', kind: 'ask', id: 41, asker: 'Orchestrator', text: 'Which port should we use?', at: new Date().toISOString() }]" : '[]'}; window.__mixedProposals = ${kind === 'proposal' ? "[{ id: 11, board_id: 'team-a', kind: 'goal', title: 'Ship the beta', proposer: 'Orchestrator', state: 'pending', created_at: new Date().toISOString(), payload: { title: 'Ship the beta', outcome: 'Release is out' } }]" : '[]'}; const { state } = await import(${S} + 'state.js'); state.liveSessions = [window.__waiting]; await (await import(${S} + 'operator_asks.js')).refreshOperatorAsks(true); await (await import(${S} + 'inbox_proposals.js')).refreshProposals(true); (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
            // #24287: wait for this test's own two rows (the waiting row and the one ask/proposal), not for every .nl-row: on the gate's shared server another suite's row made the count 3. The row texts name what was there when it times out.
            const ownText = kind === 'question' ? 'Which port should we use?' : 'Ship the beta';
            await waitFor(`(() => { const rows = [...document.querySelectorAll('${T} .nl-row')]; return !!document.querySelector('${T} [data-needs-key="local:00000001-0000-4000-8000-000000000001"]') && rows.some(r => r.textContent.includes(${JSON.stringify(ownText)})); })()`, 'mixed ' + kind + ' table', 5000, `[...document.querySelectorAll('${T} .nl-row')].map(r => r.textContent.slice(0, 60))`);
            await ev(framesJs(8));
            const mixed = await ev(`(() => { const row = document.querySelector('${T} [data-needs-key="local:00000001-0000-4000-8000-000000000001"]'), title = row?.querySelector('.nl-title'); return { item: row?.textContent, title: title?.textContent, shown: !!title && title.getClientRects().length > 0, rest: [...document.querySelectorAll('${T} .nl-row')].filter(r => r !== row).map(r => r.textContent).join(' ') }; })()`);
            check(mixed.shown && /(needs|asked for) permission/.test(mixed.title) && !/undefined|null/.test(mixed.item), 'missing details retain permission status among mixed ' + kind + ' rows: ' + JSON.stringify(mixed));
            check(kind === 'question' ? mixed.rest.includes('Which port should we use?') : mixed.rest.includes('Ship the beta'), 'mixed item retains its own text: ' + JSON.stringify(mixed));
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.liveSessions = [{ ...window.__waiting, waiting_summary: 'Review the component' }]; (await import(${S} + 'inbox_tab.js')).updateInboxTab(); return true; })()`);
            await waitFor(`document.querySelector('${T} [data-needs-key="local:00000001-0000-4000-8000-000000000001"] .nl-command')?.textContent.includes('Review the component')`, 'arriving summary removes mixed placeholder');
        }

    } finally { await client.close(); }
    if (failures.length) throw new Error(failures.join('\n'));
    console.log('needs_agent_actions_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
