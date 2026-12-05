// An ended agent is not one that needs a person (UI/UX's decision of #8269, built in #8271): the team page's "N need attention" counts only the agents waiting for input (not a queued one: it waits for a slot), the Agents tab names an agent with no
// live terminal "Ended" (row and chip) and counts every non-archived member in All and the tab badge. The board's /status answer is stubbed with a free, a waiting, a queued and two ended agents. 1280 and 390 px.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTP, seed, openTeam, liveWaiting } = require('./helpers/team_page');
const BASE = require('./test_base').BASE;
const { removeBoards } = require('./helpers/board_cleanup');
const { axName } = require('./helpers/ax_tree');
const TEAM = `qa-ended-${Date.now() % 100000}`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const tag = `${w} px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(); await installTP(ev);
            await seed(ev, TEAM); await liveWaiting(ev); // the status below says one agent needs input: a live row agrees (#14437)
            await ev(`(() => { const R = window.fetch.bind(window); window.fetch = (u, o = {}) => { const url = new URL(String(u), location.origin);
                if (url.pathname === '/api/board/${TEAM}/status') { const a = (name, availability, reason) => ({ name, subscriber_id: name, agent_type: 'claude', availability, available: availability === 'available', reason, tasks: [] });
                    const agents = [a('Free One', 'available', 'Idle'), a('Asker', 'needs_input', 'Waiting for user input or approval'), a('Gone One', 'offline', 'No live terminal session'), a('Gone Two', 'offline', 'No live terminal session'), a('Queued One', 'queued', 'Has ready assigned work')];
                    return Promise.resolve(new Response(JSON.stringify({ agents, summary: { total: 5, available: 1, needs_input: 1, offline: 2, queued: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })); }
                return R(u, o); }; return true; })()`);
            await openTeam(ev, waitFor, TEAM); await settle(600);
            await waitFor(`!!(document.getElementById('team-page-status') || {}).textContent && !/^Checking/.test(document.getElementById('team-page-status').textContent)`, 'the attention status has answered', 15000); // the status read is async: a slower disk (Windows CI) answers after the fixed settle
            const head = await ev(`(document.getElementById('team-page-status') || {}).textContent`);
            assert.match(head, /^1 needs attention$/, `${tag}: the two ended agents and the queued one are not counted: ` + head);
            await ev(`(() => { const t = window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents'); t.click(); return true; })()`);
            await waitFor(`[...document.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length).length === 5`, 'the five agents', 8000);
            const r = await ev(`(() => ({ all: [...document.querySelectorAll('#team-panel-agents .team-tb-filter [data-filter=all]')].map(c => c.getAttribute('aria-label')), /* the chips are the State menu (task #24554): a choice is named by its label and count */ tab: window.__tp.tabs().find(x => window.__tp.tabLabel(x) === 'Agents').querySelector('.team-tab-count').textContent, chips: [...document.querySelectorAll('#team-panel-agents .team-tb-filter [role=menuitemcheckbox]')].map(c => (c.getAttribute('aria-label') || c.textContent).replace(/\\s+/g, ' ').trim()).filter(Boolean), gone: [...document.querySelectorAll('.ir-row')].filter(x => /Gone One/.test(x.innerText)).map(x => x.innerText.replace(/\\s+/g, ' '))[0], remind: Object.fromEntries([...document.querySelectorAll('.ir-row')].map(x => [x.innerText.replace(/\\s+/g, ' ').trim().split(' ')[1] || x.innerText.slice(0, 8), !![...x.querySelectorAll('button')].find(b => /Open chat/.test(b.textContent))])) }))()`);
            assert.ok(r.remind && Object.entries(r.remind).filter(([n]) => /Gone/.test(n)).every(([, has]) => !has) , `${tag}: Open chat is not shown for an ended agent: ` + JSON.stringify(r.remind));
            assert.ok(r.all.length > 0 && r.all.every(c => c === 'All 5'), `${tag}: All counts the five non-archived rows: ` + JSON.stringify(r.all));
            assert.equal(r.tab, '5', `${tag}: the Agents tab counts the same five rows`); // a member whose session ended is Archived and not counted (#19674); these two never ran, so they are still rows
            assert.ok(r.chips.some(c => /^Not running\b.*2/.test(c)) && !r.chips.some(c => /Offline|Ended/.test(c)), `${tag}: the filter chip is Not running 2: ` + JSON.stringify(r.chips));
            const chipClass = await ev(`(() => { const c = n => { const row = [...document.querySelectorAll('.ir-row')].find(x => x.innerText.includes(n)); const chip = row && row.querySelector('.ir-status .chip'); return chip ? chip.className : ''; }; return { queued: c('Queued One'), asker: c('Asker'), ended: c('Gone One') }; })()`);
            assert.ok(/ir-tone-amber/.test(chipClass.asker) && !/ir-tone-amber/.test(chipClass.queued) && chipClass.queued === chipClass.ended, `${tag}: amber is for the agent that needs input; Queued is the quiet chip like Ended: ` + JSON.stringify(chipClass));
            if (process.env.SHOT_DIR) require('node:fs').writeFileSync(`${process.env.SHOT_DIR}/ended-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); // a picture for a review, when asked for
            // where the Status column has given way (a phone) the state is the dot by the name: what a screen reader hears for the row's button is read from the accessibility tree, not from the dot's attributes (the one-line row, #9713)
            await ev(`(() => { const row = [...document.querySelectorAll('.ir-row')].find(x => /Gone One/.test(x.innerText)); const b = row && row.querySelector('button'); if (b) b.setAttribute('data-ax-probe', ''); return !!b; })()`);
            const ax = await axName(client, '[data-ax-probe]');
            assert.ok(/Not running/.test(r.gone || '') || (ax && /Not running/.test(ax.name)), `${tag}: a member with no session says Not running (its text, or the name of its button): ` + r.gone + ' / ' + JSON.stringify(ax));
            console.log(`PASS ${tag}: ended agents are not "need attention", are named Ended, and All/tab count the five rows`);
        }
    } finally { await removeBoards(ev, [TEAM]).catch(() => { }); await client.close(); }
})().catch(e => { console.error('FAIL', e); process.exit(1); });
