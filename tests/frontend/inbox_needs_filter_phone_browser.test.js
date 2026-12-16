// Task #23496 (Fable's SHOULDs on task #23413): a filtered Needs you on a phone (a) says in its header how many of the items it lists, "1 of 2 · 2 new", not "2 · 2 new" over a one-row list;
// (b) in the empty filtered result the filter chip is right above the card and the Auto mode notice above the chip, never between them. 1280 and 390, dark. Failing first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

const GOAL = 'We are starting a small open-source tool called Tidepool. It reads tide tables from a CSV file, draws the next week as a chart and warns when a low tide falls in daylight, so people can plan rock-pool walks.';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const S = `(window.__coralStatic || '/static/')`;
    const problems = [], check = (ok, what) => { if (!ok) problems.push(what); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) { // 390 as a phone and as a narrow desktop window
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Emulation.setEmulatedMedia({ features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            // a Goal filter kept in this browser from before (how the Operator came to it): the page reads it as it loads
            await ev(`(async () => { const NF = await import(${S} + 'needs_filters.js'); NF.saveFilters({ ...NF.EMPTY, goal: ${JSON.stringify(GOAL)} }); return true; })()`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            // the welcome on (as on a new install), its saves of settings going nowhere (this page must not write the shared server's settings, #19980)
            await ev(`(() => { const f = window.fetch; window.fetch = (u, o) => (/\\/api\\/settings(\\?|$)/.test(String(u && u.url || u)) && o && /^(PUT|PATCH|POST)$/i.test(o.method || '') ? Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })) : f.call(window, u, o)); return true; })()`);
            await ev(`(async () => { const { state } = await import(${S} + 'state.js'); state.settings = { ...state.settings, inbox_welcome: 'on' }; return true; })()`);
            // two agents wait on the person, neither for that goal: the filter hides both (the Operator's header said 2)
            await ev(`(async () => { window.__m.agents = {}; window.__m.add('perm-bot', 'A', 1, { sleeping: false, board_project: 'tide-team' }); window.__m.add('ask-bot', 'B', 1, { sleeping: false, board_project: 'tide-team' }); const ws = await import(${S} + 'websocket.js'); const { state } = await import(${S} + 'state.js'); if (state.coralWs) { state.coralWs.onclose = null; state.coralWs.onmessage = null; try { state.coralWs.close(); } catch {} }
                const sessions = Object.values(window.__m.agents).map(a => ({ ...window.__m.entry(a), waiting_for_input: true, waiting_kind: /perm/.test(a.name) ? 'permission' : 'question', waiting_summary: /perm/.test(a.name) ? 'Wants to use Bash' : 'Wants to know: Pick a color', waiting_since: new Date(Date.now() - 60000).toISOString() }));
                ws.handleCoralMessage({ type: 'coral_update', servers: [], sessions }); return true; })()`);
            // Needs you, opened
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`!!document.querySelector('#group-table-view .empty-state')`, `${w}${mobile ? "" : (w < 600 ? " window" : "")}: the filtered result`, 10000);
            await settle(300);
            // the Auto mode notice, unread: the server says it has not been seen, the page reads it once more
            await ev(`fetch('/api/launch-disclosure/ack', { method: 'DELETE' }).then(r => r.ok)`);
            await ev(`import(${S} + 'launch_disclosure.js').then(m => m.refreshLaunchDisclosure()).then(() => true)`);
            await waitFor(`!!document.getElementById('launch-disclosure-banner')`, `${w}: the Auto mode notice`, 10000);
            await settle(300);
            const e = await ev(`(() => { const r = x => x && x.getBoundingClientRect(), card = r(document.querySelector('#group-table-view .empty-state')), note = r(document.getElementById('launch-disclosure-banner')),
                chipEl = [...document.querySelectorAll('#group-table-view .nl-filter-chip, .inbox-folder-toolbar .list-bar-chip')].find(b => b.getClientRects().length && /Goal/.test(b.textContent)), chip = r(chipEl);
                return { card: card && [Math.round(card.top), Math.round(card.bottom)], note: note && [Math.round(note.top), Math.round(note.bottom)], chip: chip && [Math.round(chip.top), Math.round(chip.bottom)] }; })()`);
            console.log(`${w}: ` + JSON.stringify(e));
            await ev(`document.querySelectorAll('.notification-toast').forEach(t => t.remove()); true`); await settle(100); // the shot has no toasts over the card (Fable's SHOULD c)
            const dir = process.env.CORAL_SCREENSHOT_DIR; if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/needs-filter-empty-${w}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            check(await ev(`!document.querySelector('.notification-toast')`), `${w}: no toast is over the card in the shot`);
            check(e.card && e.chip && e.note, `${w}: the card, the chip and the notice are all drawn: ${JSON.stringify(e)}`);
            if (w < 600 && e.card && e.chip && e.note) {
                check(e.chip[1] <= e.card[0] && e.card[0] - e.chip[1] <= 40, `${w}: the chip is right above the card (${e.card[0] - e.chip[1]} px): ${JSON.stringify(e)}`);
                check(e.note[1] <= e.chip[0] + 1, `${w}: the Auto mode notice is above the chip, not between the chip and the card: ${JSON.stringify(e)}`);
            }
        }
        const ASK = 'What private contact should the code of conduct give for reporting incidents?';

        for (const [w, h, mobile, mode] of [[1280, 800, false, 'goal'], [390, 844, true, 'goal'], [390, 844, true, 'task'], [390, 844, true, 'none']]) { // the grouping is the person's: by goal (the default), by task, or none; a head row is not an item
            const at = `${w} ${mode} Review them: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await ev(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem('coral-inbox-group-mode', ${JSON.stringify(mode)}); true`);
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await ev(`(() => { window.__asks = [{ board: 'tide-team', board_label: 'tide-team', kind: 'ask', id: 51, asker: 'Orchestrator', goal_id: 1, goal_title: ${JSON.stringify(GOAL)}, task_id: 1, task_title: ${JSON.stringify(GOAL)}, text: ${JSON.stringify('@Operator ' + ASK)}, at: new Date(Date.now() - 60000).toISOString() }, { board: 'tide-team', board_label: 'tide-team', kind: 'ask', id: 52, asker: 'Dev', text: '@Operator may I delete the old table?', at: new Date(Date.now() - 120000).toISOString() }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o); return true; })()`);
            await ev(`window.switchNavTab('hub-inbox'); true`); await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            await waitFor(`document.querySelectorAll('#group-table-view .nl-row').length >= 2 && document.getElementById('group-table-view').textContent.includes(${JSON.stringify(ASK)})`, at + 'both questions', 10000);
            await ev(`import(${S} + 'inbox_sidebar.js').then(m => { m.showNeedsForGoal(${JSON.stringify(GOAL)}); return true; })`); // what the goal page's Review them does (goal_view.js showNeeds)
            await settle(400);
            const hdr = await ev(`(() => { const c = document.querySelector('#top-phone-bar .nl-phone-count'); return { count: c && c.getClientRects().length ? c.textContent.trim() : null, listed: [...document.querySelectorAll('#group-table-view .nl-row')].filter(x => x.getClientRects().length).length }; })()`);
            console.log(`${w} ${mode}: ` + JSON.stringify(hdr) ); const heads = await ev(`[...document.querySelectorAll('#group-table-view .nl-group-head')].filter(x => x.getClientRects().length).length`); // task #23556: a goal's head row is drawn but is not an item: the header counts the question rows only
            if (mode === 'goal') check(heads >= 1, `${at}a goal head row is drawn above the listed item (so the count has one to wrongly include): ${heads}`);
            if (mobile) { const m = /^(\d+) of (\d+) \u00b7 (\d+) unread$/.exec(hdr.count || ''); check(m && Number(m[1]) === hdr.listed && Number(m[1]) < Number(m[2]), `${at}the header says how many of the items are listed ('1 of 2 · 2 unread'): ${JSON.stringify(hdr)}`); }
            else check(hdr.count === null, `${at}a computer has no phone header: ${JSON.stringify(hdr)}`);
        }
        assert.deepEqual(problems, [], 'Needs you with a filter:\n  ' + problems.join('\n  '));
        console.log('PASS a filtered Needs you says "1 of 2" in its phone header and keeps its chip right above the card, under the Auto mode notice, at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
