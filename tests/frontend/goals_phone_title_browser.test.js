// Phone goal cards keep a full-width, two-line numbered title and one state/progress line (#15833).
// Team and Inbox at 390 px as touch; the desktop table is checked at 1280.
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'goalstitle-' + Date.now().toString(36), failures = [], check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (m, path, body) => ev(`fetch('/api/board/${B}' + ${JSON.stringify(path)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, json: await r.json().catch(() => null) }))`);
    const TITLE = "A new user's first task is to build a small app with the team and ship it to the hub", OUTCOME = 'The outcome is long on purpose so that it needs more than one line on a phone and more than two lines of words to say it all, and then ends in an ellipsis rather than growing the row without end.';
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await api('POST', '/subscribe', { subscriber_id: 'Boss', job_title: 'Orchestrator', session_name: 'boss-' + B });
        for (const t of [TITLE, 'Short goal', 'Another long goal title that wraps on a phone, which is fine']) check((await api('POST', '/goals', { subscriber_id: 'Operator', title: t, outcome: OUTCOME })).status < 300, 'create ' + t);
        for (const where of ['team', 'inbox']) {
            const at = `${where} 390 px: `, root = where === 'team' ? '#team-panel-goals' : '#group-table-view';
            await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
            await Page.navigate({ url: BASE + (where === 'team' ? '/team/' + B + '/goals' : '/') }); await Page.loadEventFired(); await install(); await coralReady(ev);
            if (where === 'inbox') { await ev(`localStorage.removeItem('coral.inbox.tab'); window.switchNavTab('hub-inbox'); true`); await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('goals')).then(() => true)`); }
            {
                await waitFor(`document.querySelectorAll('${root} .goal-decision-card').length>=3`,at+' ledger titles',15000);
                const q=await ev(`(()=>{const c=[...document.querySelectorAll('${root} .goal-decision-card')].find(c=>c.querySelector('.goal-decision-title').textContent===${JSON.stringify(TITLE)}),t=c.querySelector('.goal-decision-title'),r=t.getBoundingClientRect(),b=c.getBoundingClientRect();return {title:t.textContent,left:r.left,right:r.right,cardLeft:b.left,cardRight:b.right,state:c.querySelector('.goal-decision-state').getAttribute('aria-label'),over:document.documentElement.scrollWidth>innerWidth+1};})()`);
                check(q.title===TITLE&&q.left>=q.cardLeft&&q.right<=q.cardRight+1&&!q.over,at+' approved wrapping ledger title is whole within its card: '+JSON.stringify(q));
                check(q.state==='Active',at+' ledger keeps the state in the heading');continue;
            }

        }
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }); await Emulation.setTouchEmulationEnabled({ enabled: false });
        await Page.navigate({ url: BASE + '/team/' + B + '/goals' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await waitFor(`document.querySelectorAll('#team-panel-goals .goal-decision-head').length >= 3`, '1280 px: the goal rows', 15000);
        check(await ev(`!!document.querySelector('#team-panel-goals .ir-mode-head') && [...document.querySelectorAll('#team-panel-goals .goal-decision-head')].every(r=>r.classList.contains('ir-mode-row')&&r.getBoundingClientRect().height>=72)`), '1280 px: desktop Normal keeps shared two-line rows with the alternate column header');
    } finally { await removeBoards(ev, [B]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('goals_phone_title_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
