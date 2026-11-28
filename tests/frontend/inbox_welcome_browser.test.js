// The Inbox's welcome items for a new install (#11443): with the server's inbox_welcome = on, Needs you holds five items, each a real action that marks itself done when its step is seen (an agent exists, a team
// #22094: welcome items are ledger rows (article.nl-row, title .nl-title, actions .nl-actions) in the folded 'Not tied to a goal' group, opened here; every assertion kept.
// exists, a computer or the Hub is connected), read or dismissed; they are not in the Inbox badge; each is dismissed one at a time like any other item (no Hide all, #14742); an empty Needs you says "You’re all caught up" with a way to Agents; an install
// without the setting never sees them. At 1280 and 390 px, through agent_view_harness.js against the isolated dev server (the settings the page keeps are put in its state; the PUTs are answered here).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { quietLaunchNotice, restoreLaunchNotice } = require('./helpers/launch_notice');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const settingsGuard = await require('./helpers/settings_guard').guardSettings();
    const found = [];
    const check = (ok, msg) => { if (!ok) found.push(msg); };
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const TITLES = ['Read the Coral guide', 'Start your first agent', 'Welcome to Coral', 'Make a team so agents can work together', 'How agents ask you for things']; // the guide is the first item (#18825)
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            const tag = `${w}px`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await quietLaunchNotice(Page, ev, process.env.CORAL_TEST_URL + '/'); /* the unseen first-run notice sits in the phone Inbox pane now (#16460) and shifts what these measure: acked on the test server */ await install();
            await coralReady(ev);
            // the page's own state: a new install (the setting on, nothing done), no agents, no computers; the team list and the settings save are answered here
            await ev(`window.__puts = []; window.__teams = []; window.__realFetch = window.__realFetch || window.fetch; window.fetch = (u, o) => { const s = String(u), json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
                if (s.includes('/api/board/projects')) return json(window.__teams);
                if (s.includes('/api/settings') && o && o.method === 'PUT') { window.__puts.push(JSON.parse(o.body)); return json({ ok: true }); }
                return window.__realFetch(u, o); };
                T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_done: '' }; T.state.liveSessions = []; T.state.servers = []; true`);
            // a button of the list, pressed once it is there: the list is redrawn when the proposals and the settings are read, so a button found a moment ago may be gone
            const press = async (label, sel = '#group-table-view button', nth = 0) => { await ev(`document.querySelectorAll('#group-table-view .nl-group-toggle[aria-expanded=false]').forEach(b => b.click()); true`); await waitFor(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(b => b.textContent === ${JSON.stringify(label)}).length > ${nth}`, `${tag}: the ${label} button`, 8000); await ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(b => b.textContent === ${JSON.stringify(label)})[${nth}].click(); true`); };
            const open = () => ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return m.selectInboxTab('needs'); }).then(() => true)`);
            /* the kind icon is the name's first child since #13144: the title is its first node that is not the icon */ const titles = () => ev(`[...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].map(e => { const t = [...e.childNodes].find(n => !(n.nodeType === 1 && n.classList.contains('inbox-kind-icon'))); return t ? t.textContent : ''; })`);
            await open();
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title').length === 5`, `${tag}: five welcome items`, 8000);
            check(await ev(`[...document.querySelectorAll('button.goals-chip')].filter(b => /(^|\\s)0$/.test(b.textContent.trim()) || /^Permission/.test(b.textContent.trim())).length`) === 0, `${tag}: only Getting started rows are listed, so no kind filter reading All 0 / Permission 0 over them (#20063)`);
            check(JSON.stringify(await titles()) === JSON.stringify(TITLES), `${tag}: the five items in order (guide first; fixed by task #22195): ` + JSON.stringify(await titles()));
            const actByTitle = await ev(`Object.fromEntries([...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"]')].map(r => [r.querySelector('.nl-title').textContent.trim(), [...r.querySelectorAll('.nl-actions button:not(.menu-item):not(.inbox-row-more-toggle)')].map(x => x.textContent.trim())]))`);
            const acts = TITLES.map(t => actByTitle[t] || null);
            const want = [['Open guide','Dismiss'], ['New agent','Dismiss'], ['Got it'], ['New team','Dismiss'], ['Read it','Dismiss']]; // #20203: a sole Dismiss is direct; the non-dismissible Got it action is not repeated.
            check(JSON.stringify(acts) === JSON.stringify(want), `${tag}: each item's action, and Dismiss on all but the welcome (in the menu on a phone): ` + JSON.stringify(acts));
            check(await ev(`!document.querySelector('.inbox-getting-started') && !document.querySelector('button[aria-label="Dismiss Getting started"]')`), `${tag}: no separate block and no Dismiss all: the items are ordinary rows (#18764)`);
            await waitFor(`document.getElementById('nav-tab-hub-inbox-badge').textContent.trim() === '5'`, `${tag}: the five items are counted in the Inbox badge, as on the tab (#20017)`, 8000);
            if (mobile) check(await ev(`[...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-actions button:not(.menu-item)')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().height >= 44)`), `${tag}: every action is a 44 px target: ` + await ev(`JSON.stringify([...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-actions button:not(.menu-item)')].map(b => b.textContent.trim() + ':' + Math.round(b.getBoundingClientRect().height)))`));

            // the actions do what they say
            await press('New agent');
            await waitFor(`(() => { const m = document.getElementById('launch-modal'); return !!m && getComputedStyle(m).display !== 'none'; })()`, `${tag}: New agent opens the launch dialog`, 5000);
            await ev(`window.hideLaunchModal(); true`);
            // an agent appears: its item completes itself and is remembered
            await ev(`T.state.liveSessions = [{ session_id: 'w1', name: 'coral-w1', display_name: 'First', agent_type: 'claude', model: 'claude-opus-5-5', server: 'local', working: false }]; import(${S} + 'inbox_tab.js').then(m => m.updateInboxTab()); true`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title').length === 4`, `${tag}: Start your first agent completes itself`, 6000);
            check(await ev(`window.__puts.some(p => /agent/.test(p.inbox_welcome_done || ''))`), `${tag}: the completed step is remembered in the settings: ` + JSON.stringify(await ev(`window.__puts`)));
            // a team appears (the list is read while the step is open)
            await ev(`window.__teams = [{ name: 'alpha' }]; true`);
            await waitFor(`(import(${S} + 'inbox_tab.js').then(m => m.updateInboxTab()), !/Make a team/.test(document.getElementById('group-table-view').textContent))`, `${tag}: Make a team completes itself`, 15000);
            // Read it, then Got it
            await press('Read it');
            await waitFor(`(() => { const t = document.getElementById('confirm-modal-message'), m = document.getElementById('confirm-modal'); return !!t && !!m && /permission to allow/.test(t.textContent) && getComputedStyle(m).display !== 'none'; })()`, `${tag}: Read it shows how agents ask`, 5000);
            await ev(`document.getElementById('confirm-modal-yes').click(); true`);
            await waitFor(`!/How agents ask you/.test(document.getElementById('group-table-view').textContent)`, `${tag}: reading it clears the item`, 6000);
            // (Dismiss on one row is pinned in welcome_swipe_browser; the welcome is left)
            await waitFor(`/Welcome to Coral/.test(document.getElementById('group-table-view').textContent)`, `${tag}: the welcome is still there`, 6000);
            // the guide row opens getting-started.md in the same viewer as any review file, and stays until explicitly dismissed (#18945); it was not fetched before this
            check(await ev(`!performance.getEntriesByType('resource').some(e => /guide\\/getting-started/.test(e.name))`), `${tag}: the guide is not fetched until its row is opened`);
            await press('Open guide');
            await waitFor(`(() => { const d = document.getElementById('artifact-viewer'); return !!d && !d.hidden && /Getting started with Coral/.test(d.querySelector('.artifact-viewer-title').textContent) && !!d.querySelector('.artifact-viewer-body h1, .artifact-viewer-body .md-h1, .artifact-viewer-body h2'); })()`, `${tag}: the guide opens in the viewer, drawn as a document`, 10000);
            check(await ev(`document.querySelectorAll('#artifact-viewer .artifact-viewer-body img').length > 0 && [...document.querySelectorAll('#artifact-viewer .artifact-viewer-body img')].every(i => i.naturalWidth > 0 || !i.complete)`), `${tag}: the guide's pictures are drawn`);
            check(await ev(`/Your Inbox and .Needs you./.test(document.querySelector('#artifact-viewer .artifact-viewer-body').textContent) && /What to try first/.test(document.querySelector('#artifact-viewer .artifact-viewer-body').textContent)`), `${tag}: it is the approved guide text (v7: Inbox and Needs you ... What to try first)`);
            await shot(`welcome-guide-${w}`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
            await waitFor(`(document.querySelectorAll('#group-table-view .nl-group-toggle[aria-expanded=false]').forEach(b => b.click()), !!document.querySelector('#group-table-view .nl-row[data-needs-key*="welcome:guide"]'))`, `${tag}: closing the guide keeps its row`, 6000);
            await ev(`import(${S} + 'welcome_swipe.js').then(m => m.dismissQuietly('guide'))`); // explicit dismissal is covered through its real desktop button and phone menu in welcome_guide_dismiss_browser
            await waitFor(`!document.querySelector('#group-table-view .nl-row[data-needs-key*="welcome:guide"]')`, `${tag}: explicitly dismissing the guide clears its row`, 6000);
            await press('Got it'); // the last one: the welcome's own button
            await waitFor(`/You’re all caught up(?!r)/.test(document.getElementById('group-table-view').textContent)`, `${tag}: the empty Needs you says You’re all caught up`, 6000);
            check(await ev(`window.__puts.some(p => String(p.inbox_welcome_done || '').split(',').length === 5)`), `${tag}: with every item done or dismissed, all five are remembered in the settings`);
            await press('Go to Agents');
            await waitFor(`(() => { const t = document.querySelector('.top-nav-tab.active'); if (t && t.dataset.arg === 'agents') return true; const m = document.getElementById('mobile-agent-list'); return !!m && getComputedStyle(m).display !== 'none'; })()`, `${tag}: Go to Agents`, 5000);

            // an install whose saved list still names the removed 'connect' item (#18115): no error, no blank row, the other items as before
            await ev(`T.state.settings = { ...T.state.settings, inbox_welcome: 'on', inbox_welcome_done: 'connect,welcome,agent,team,asks' }; T.state.liveSessions = []; window.__teams = []; true`);
            await open();
            await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row[data-needs-key*="welcome:"] .nl-title')].length === 1`, `${tag}: an old 'connect' id is ignored and the rest are as saved`, 6000);
            check(JSON.stringify(await titles()) === JSON.stringify(['Read the Coral guide']), `${tag}: only the guide is left, no blank row: ` + JSON.stringify(await titles()));
            // an install that has run before: no setting, no items
            await ev(`T.state.settings = { ...T.state.settings, inbox_welcome: undefined, inbox_welcome_done: '' }; T.state.liveSessions = []; true`);
            await open();
            await waitFor(`/You’re all caught up(?!r)/.test(document.getElementById('group-table-view').textContent)`, `${tag}: an existing install sees no welcome items`, 6000);
            // an install that chose Hide all before it was removed (inbox_welcome: 'off') keeps them hidden: nothing brings them back
            await ev(`T.state.settings = { ...T.state.settings, inbox_welcome: 'off', inbox_welcome_done: '' }; true`);
            await open();
            await waitFor(`/You’re all caught up(?!r)/.test(document.getElementById('group-table-view').textContent)`, `${tag}: an install that hid them all earlier still sees none`, 6000);
            await ev(`window.fetch = window.__realFetch; true`);
        }
        assert.equal(found.length, 0, '\n' + found.join('\n'));
        console.log('PASS the new-user Inbox: five items that complete themselves');
    } finally { try { await restoreLaunchNotice(ev); } catch (e) {} await settingsGuard.restore(); await client.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
