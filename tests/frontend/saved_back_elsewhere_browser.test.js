// Task #27100 (QA Reviewer 2's review of task #27058): a saved message open in the Inbox has a history entry of its own. Back pressed on another tab (Agents, a team's Tasks and
// Goals) left the team page right but closed the held saved message; and after Open (to the chat) or a tab round trip the marked entry stayed, so one Back seemed to do nothing.
// At 1280 and 390, the saved list stubbed in the page.
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { OPEN_INBOX_SAVED } = require('./helpers/open_inbox_saved');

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
            for (const how of ['team', 'roundtrip']) {
                await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
                await ev(`(() => { const original = window.fetch, now = Date.now(), json = b => new Response(JSON.stringify(b), { headers: { 'Content-Type': 'application/json' } });
                    const item = (id, i) => ({ id, kind: 'agent', ref: 'sess-' + id, key: String(id).padStart(20, '0'), title: 'Saved note ' + i, snippet: 'What the agent said in note ' + i, agent_type: 'claude', saved_at: new Date(now - i * 60000).toISOString(), said_at: new Date(now - i * 60000 - 5000).toISOString() });
                    const st = window.__sv = { items: Array.from({ length: 40 }, (_, i) => item(1000 + i, i)), next: 1, item };
                    window.fetch = async (url, o = {}) => { const u = new URL(String(url?.url || url), location.href), p = u.pathname, m = (o.method || 'GET').toUpperCase();
                        if (p === '/api/saved' && m === 'GET') return json({ items: st.items, open: st.items.length, done: 0 });
                        if (/^\\/api\\/saved\\/\\d+\\/message$/.test(p)) return json({ text: 'The whole message.', partial: false, reason: '' });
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
                } else {
                    await ev(`window.switchNavTab('agents'); true`); await ev(framesJs(10)); steps.push(['agents', await look()]);
                    await ev(`window.switchNavTab('hub-inbox'); true`); await ev(framesJs(20)); steps.push(['inbox', await look()]);
                }
                for (let i = 0; i < (how === 'team' ? 4 : 2); i++) steps.push(['back' + (i + 1), await back()]);
                if (process.env.CDP_VERBOSE) console.log(`${w} ${how}:\n  ` + steps.map(([k, v]) => k + ' ' + JSON.stringify(v)).join('\n  '));
                const got = Object.fromEntries(steps), want = (k, ok, what) => { if (!ok) failures.push(`${w} ${how} ${k}: ${what}: ${JSON.stringify(got[k])}`); };
                if (how === 'team') {
                    want('back1', got.back1.tab !== 'hub-inbox' && got.back1.path.endsWith('/tasks') && got.back1.held, 'Back on the team page goes to Tasks and leaves the saved message held');
                    want('back2', got.back2.tab !== 'hub-inbox' && got.back2.held, 'Back to Agents leaves it held');
                    want('back3', got.back3.shown && got.back3.mark, 'Back into the Inbox shows the saved message');
                    want('back4', got.back4.tab === 'hub-inbox' && !got.back4.held && got.back4.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                } else {
                    want('back1', got.back1.shown && got.back1.mark, 'after a tab round trip, Back shows the saved message again (it did nothing visible)');
                    want('back2', got.back2.tab === 'hub-inbox' && !got.back2.held && got.back2.group === 'hub-inbox:saved', 'the next Back closes it to Saved');
                }
                checked++;
            }
        }
        if (failures.length) { console.error('FAIL\n' + failures.join('\n')); process.exitCode = 1; } else if (checked !== 4) { console.error(`FAIL only ${checked} of 4 cases ran`); process.exitCode = 1; } else console.log('PASS saved_back_elsewhere');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
