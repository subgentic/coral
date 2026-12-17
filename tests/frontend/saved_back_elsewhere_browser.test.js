// Task #27100 (QA Reviewer 2's review of task #27058): a saved message open in the Inbox has a history entry of its own. Back pressed on another tab (Agents, a team's Tasks and
// Goals) left the team page right but closed the held saved message; and after Open (to the chat) or a tab round trip the marked entry stayed, so one Back seemed to do nothing.
// Task #27171 (QA2 on #27100): Open on a saved board message, then Back, showed Saved without the message; the next Back changed nothing visible.
// At 1280 and 390, the saved list stubbed in the page.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { OPEN_INBOX_SAVED } = require('./helpers/open_inbox_saved');
const { removeBoards } = require('./helpers/board_cleanup');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    let checked = 0;
    const failures = [], T = '#group-table-view', S = `(window.__coralStatic || '/static/')`, PICK = 'What the agent said in note 14';
    const row = `[...document.querySelectorAll('${T} .sl-row')].find(r => r.querySelector('.ir-name')?.textContent.trim() === ${JSON.stringify(PICK)})`;
    const look = () => ev(`({ tab: document.body.getAttribute('data-nav-tab'), path: location.pathname, held: !!document.querySelector('#inbox-page .wf-item-title'), shown: !!document.querySelector('#inbox-page:not([hidden]) .wf-item-title') && document.body.getAttribute('data-nav-tab') === 'hub-inbox', group: document.getElementById('group-table-view')?.dataset.group, mark: history.state?.coralSavedItem || null, len: history.length })`);
    const back = async () => { await ev(`history.back(); true`); await ev(framesJs(30)); return look(); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            for (const how of ['team', 'roundtrip', 'tapback', 'open', 'openchat']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, now = Date.now(), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
                    const item = (id, i) => ({ id, kind: 'agent', ref: 'sess-' + id, key: String(id).padStart(20, '0'), title: 'Saved note ' + i, snippet: 'What the agent said in note ' + i, agent_type: 'claude', saved_at: new Date(now - i * 60000).toISOString(), said_at: new Date(now - i * 60000 - 5000).toISOString() });
                    const st = window.__sv = { items: Array.from({ length: 40 }, (_, i) => item(1000 + i, i)), next: 1, item };
                    if (${JSON.stringify(how)} === 'open') Object.assign(st.items[14], { kind: 'board', ref: 'back-board', key: '7', server: 'local', title: 'Saved post 14' }); // task #27171: a board message, whose Open goes to the team's board
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname, m = (o.method || 'GET').toUpperCase();
                        if (p === '/api/saved' && m === 'GET') return json({ items: st.items, open: st.items.length, done: 0 });
                        if (/^\\/api\\/saved\\/\\d+\\/message$/.test(p)) return json({ text: 'The whole message.', partial: false, reason: '' });
                        if (p === '/api/board/back-board/messages/all' || p === '/api/sessions/history/sess-1014') return json({ messages: [], total: 0, found: true, index: 0 }); // Open's probe finds the message (task #27171)
                        return original(url, o); };
                    T.state.settings = { ...T.state.settings, inbox_welcome: 'off' }; return import(${S} + 'saved.js').then(m => m.loadSaved()).then(() => true); })()`);
                await ev(OPEN_INBOX_SAVED);
                await waitFor(`document.querySelectorAll('${T} .sl-row').length >= 40 && !!(${row})`, 'the saved list', 15000);
                await ev(OPEN_INBOX_SAVED);
                await waitFor(`document.querySelectorAll('${T} .sl-row').length >= 40 && !!(${row})`, 'the saved list', 15000);
                await ev(`(${row}).querySelector('.ir-name').click(); true`);
                await waitFor(`!!document.querySelector('#inbox-page:not([hidden]) .wf-item-title')`, 'the saved message page', 8000);
                const steps = [['open', await look()]];
                if (how === 'team') {
                    await ev(`window.switchNavTab('agents'); true`); await ev(framesJs(10)); steps.push(['agents', await look()]);
                    await ev(`window.openTeamPage('back-team', { tab: 'tasks' }); true`); await ev(framesJs(20)); steps.push(['tasks', await look()]);
                    await ev(`window.openTeamPage('back-team', { tab: 'goals' }); true`); await ev(framesJs(20)); steps.push(['goals', await look()]);
                } else if (how === 'roundtrip' || how === 'tapback') {
                    await ev(`window.switchNavTab('agents'); true`); await ev(framesJs(10)); steps.push(['agents', await look()]);
                    await ev(`window.switchNavTab('hub-inbox'); true`); await ev(framesJs(20)); steps.push(['inbox', await look()]);
                } else { // task #27171: Open on the message's page, to the team's board (a board message) or to the chat (an agent message)
                    await ev(`document.querySelector('#inbox-page .inbox-saved-actions .btn-primary').click(); true`);
                    await waitFor(`location.pathname !== '/inbox/saved' && !(document.querySelector('#inbox-page:not([hidden]) .wf-item-title') && document.body.getAttribute('data-nav-tab') === 'hub-inbox')`, 'Open leaves Saved (a chat is the Inbox\'s Chats)', 8000); await ev(framesJs(20)); steps.push(['opened', await look()]);
                }
                for (let i = 0; i < (how === 'team' ? 4 : how === 'open' ? 2 : how === 'tapback' ? 1 : 3); i++) steps.push(['back' + (i + 1), await back()]);
                if (how === 'tapback') { // UI Accessibility on 5340c46d42: Back to Agents, then the Inbox tab tapped at once (within the 5 s a Back's listener waited): the held message is still open
                    await ev(`window.__tapErrors = []; window.addEventListener('error', e => window.__tapErrors.push(String(e.message))); window.addEventListener('unhandledrejection', e => window.__tapErrors.push(String(e.reason))); window.switchNavTab('hub-inbox'); true`);
                    await ev(framesJs(30)); steps.push(['tap', { ...(await look()), errors: await ev(`window.__tapErrors`) }]);
                }
                if (process.env.CDP_VERBOSE) console.log(`${w} ${how}:\n  ` + steps.map(([k, v]) => k + ' ' + JSON.stringify(v)).join('\n  '));
                const got = Object.fromEntries(steps), want = (k, ok, what) => { if (!ok) failures.push(`${w} ${how} ${k}: ${what}: ${JSON.stringify(got[k])}`); };
                if (how === 'team') {
                    want('back1', got.back1.tab !== 'hub-inbox' && got.back1.path.endsWith('/tasks') && got.back1.held, 'Back on the team page goes to Tasks and leaves the saved message held');
                    want('back2', got.back2.tab !== 'hub-inbox' && got.back2.held, 'Back to Agents leaves it held');
                    want('back3', got.back3.shown && got.back3.mark, 'Back into the Inbox shows the saved message');
                    want('back4', got.back4.tab === 'hub-inbox' && !got.back4.held && got.back4.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                } else if (how === 'roundtrip') {
                    want('inbox', got.inbox.shown && got.inbox.path === '/inbox/saved' && got.inbox.mark, 'the Inbox tab shows the held message at Saved\'s address (it kept /agents: task #27171)');
                    want('back1', got.back1.tab === 'agents' && got.back1.held, 'after a tab round trip, Back goes to Agents (it showed the same message: task #27171)');
                    want('back2', got.back2.shown && got.back2.mark, 'the next Back shows the saved message again');
                    want('back3', got.back3.tab === 'hub-inbox' && !got.back3.held && got.back3.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                    // task #27176 (UIA): Back to Saved puts the keyboard on the row's own button; a redraw that drops it to the page soon after gives it to that button again, not the row
                    await ev(`(${row}).querySelector('.ir-name').click(); true`);
                    await waitFor(`!!document.querySelector('#inbox-page:not([hidden]) .wf-item-title')`, 'the saved message page again', 8000);
                    await ev(`history.back(); true`); await ev(framesJs(8)); await ev(`document.activeElement?.blur(); true`); await ev(framesJs(16));
                    const f = await ev(`(() => { const a = document.activeElement; return { name: !!a?.matches('.ir-name'), row: !!a?.matches('.sl-row'), body: a === document.body, text: a?.textContent.trim().slice(0, 40) }; })()`);
                    if (!(f.name && f.text === PICK)) failures.push(`${w} ${how} refocus: a redraw that drops the keyboard after Back gives it to the row's own button (.ir-name): ${JSON.stringify(f)}`);
                } else if (how === 'tapback') {
                    want('back1', got.back1.tab === 'agents' && got.back1.held, 'Back goes to Agents and leaves the saved message held');
                    want('tap', got.tap.shown && got.tap.mark && got.tap.path === '/inbox/saved' && !got.tap.errors.length, 'the Inbox tab tapped right after Back shows the held message, with no page error (the Back\'s listener closed it: UI Accessibility on 5340c46d42)');
                } else if (how === 'openchat') { // an agent message's Open draws the Inbox's Chats, then the chat: two entries
                    want('opened', got.opened.path !== '/inbox/saved' && !got.opened.shown, 'Open leaves Saved');
                    want('back1', !got.back1.held && got.back1.group === 'hub-inbox:chats', 'the first Back goes to Chats');
                    want('back2', got.back2.shown && got.back2.mark && got.back2.group === 'hub-inbox:saved', 'the next Back shows the saved message again, over Saved (the folder was marked as Chats)');
                    want('back3', got.back3.tab === 'hub-inbox' && !got.back3.held && got.back3.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                } else {
                    want('opened', got.opened.path !== '/inbox/saved' && !got.opened.shown, 'Open leaves Saved');
                    want('back1', got.back1.shown && got.back1.mark && got.back1.group === 'hub-inbox:saved', 'after Open, Back shows the saved message again, in Saved (it did nothing visible)');
                    want('back2', got.back2.tab === 'hub-inbox' && !got.back2.held && got.back2.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                }
                checked++;
            }
        }
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else if (checked !== 10) { console.error(`FAIL only ${checked} of 10 cases ran`); process.exitCode = 1; } else console.log('PASS saved_back_elsewhere');
    } finally { await removeBoards(ev, ['back-board']).catch(() => {}); await client.close(); } // Open on the board message subscribes the page to it
})().catch(e => { console.error(e); process.exit(1); });
