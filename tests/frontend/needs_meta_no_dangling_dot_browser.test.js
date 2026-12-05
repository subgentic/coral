// A Needs you row's line under its title joins only the parts it has, and no dot is left at the end of a line (task #22344, beta walk B at 390: a question's line read "Pilot Lead ·" when its 44 px task link dropped
// to the next line, and the Getting started rows read "Coral ·" with no team after the dot). At 390 px, Group by Goal: a question from Pilot Lead about goal #3 and task #3 (the task link wraps under the name), and
// the welcome rows. A dot counts as dangling when it is visible and the next part is missing or starts on a lower line. The question route is stubbed (as in ask_subject_links_browser).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`, T = '#group-table-view';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: `localStorage.setItem('coral-inbox-group-mode', 'goal');` });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 1400, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`(() => { const orig = window.fetch.bind(window), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            const asks = [{ board: 'nova-pilot', board_label: 'nova-pilot', kind: 'ask', id: 51, asker: 'Pilot Lead', goal_id: 3, goal_title: 'Launch the Lantern pilot site', task_id: 3, task_title: 'Check the mobile layout', text: '@Operator Should the signup form ask for a company name too?', at: new Date(Date.now() - 30000).toISOString() }];
            window.fetch = (u, o) => String(u) === '/api/operator-asks' ? json(asks) : orig(u, o); return true; })()`);
        await ev(`import(${S} + 'state.js').then(m => { m.state.settings = { ...m.state.settings, inbox_first_team: 'on' }; return true; })`);
        await ev(`import((window.__coralStatic || '/static/') + 'welcome_items.js').then(m => { m.holdFirstTeam(true); return true; })`); // Coral's one own row (Launch your first team, task #24471), held due whatever this server has
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`[...document.querySelectorAll('${T} .nl-row .nl-meta')].some(m => /Pilot Lead/.test(m.textContent)) && document.querySelector('${T} .nl-row .inbox-kind-icon[data-kind="welcome"]')`, 'the question and the welcome rows', 15000);
        await ev(framesJs(6));
        const res = await ev(`(() => { const vis = n => { const e = n.nodeType === 3 ? n.parentElement : n; return getComputedStyle(e).visibility !== 'hidden'; };
            const out = { dangling: [], wrapped: false, pilot: null, welcome: [] };
            for (const meta of document.querySelectorAll('${T} .nl-row .nl-meta')) {
                const walker = document.createTreeWalker(meta, NodeFilter.SHOW_TEXT);
                for (let t = walker.nextNode(); t; t = walker.nextNode()) { const i = t.textContent.indexOf('·'); if (i < 0 || !vis(t)) continue;
                    if (t.parentElement !== meta && !t.parentElement.classList.contains('nl-sep')) continue; // a dot inside a part's own words (a file's quote) is not a joint
                    const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); const dot = r.getBoundingClientRect();
                    let next = (t.parentElement === meta ? t : t.parentElement).nextSibling; while (next && next.nodeType === 3 && !next.textContent.trim()) next = next.nextSibling;
                    const nr = next && (next.nodeType === 1 ? next.getBoundingClientRect() : (() => { const q = document.createRange(); q.selectNodeContents(next); return q.getBoundingClientRect(); })());
                    if (!next || !next.textContent.trim() || nr.top >= dot.bottom - 1) out.dangling.push(meta.textContent.trim()); }
                if (/Pilot Lead/.test(meta.textContent)) { out.pilot = meta.textContent.trim(); const name = meta.querySelector('.agent-name'), task = [...meta.querySelectorAll('a, button')].find(x => /^task #3/.test(x.textContent.trim())); out.wrapped = !!(name && task && task.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1); }
                if (meta.closest('.nl-row').querySelector('.inbox-kind-icon[data-kind="welcome"]')) out.welcome.push(meta.textContent.trim()); }
            return out; })()`);
        // the shared row keeps no goal or task link in a question's line (one list, the prompt sits under its goal, no 'Goal:' line: task #22474 group C), so the wrapped task link of the shot cannot occur; what stays is that the line is the name alone
        assert.ok(res.pilot === 'Pilot Lead', 'the question\'s line at 390 is the agent\'s name, with no joint left over: ' + JSON.stringify(res));
        assert.ok(res.welcome.length > 0 && res.welcome.every(t => !/·\s*$/.test(t)), 'a welcome row joins only the parts it has: ' + JSON.stringify(res.welcome));
        assert.deepEqual(res.dangling, [], 'no dot is left at the end of a line or before nothing');
        console.log('PASS a Needs you row leaves no dangling dot at 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1; });
