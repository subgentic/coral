// Task #23121 (Operator, 2026-11-30): the team page's Needs you draws the shared Inbox row library (.ir-row in an .ir-list, an .ir-table at 1280), the same rows as the main Needs you filtered to this team, and no boxed cards of its own. 1280 and 390, with shots.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { install: installTeam, seed } = require('./helpers/team_page');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'team-needs-' + Date.now().toString(36);
    const failures = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({source:"localStorage.setItem('coral-inbox-needs-filters',JSON.stringify({agent:'Inbox person'}));"});
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev);
            await seed(ev, team);
            await ev(`(()=>{const old=window.fetch;window.__teamWrites=[];localStorage.setItem('coral-inbox-needs-filters',JSON.stringify({agent:'Inbox person'}));window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);if(p.pathname==='/api/sessions/live')return Promise.resolve(Response.json(window.T.state.liveSessions));if(p.pathname.endsWith('/dismiss-wait')&&o.method==='POST'){const body=JSON.parse(o.body);window.__teamWrites.push({path:p.pathname,body});window.T.state.liveSessions.find(row=>row.session_id===body.session_id&&row.server==='local').wait_removed=true;return Promise.resolve(Response.json({removed:true}));}if(p.pathname==='/api/team-artifacts')return Promise.resolve(Response.json({artifacts:[],total:0,has_more:false}));return old(u,o)};const row={name:'team-wait-agent',session_id:'team-wait-id',display_name:'Team waiting agent',agent_type:'claude',server:'local',board_project:${JSON.stringify(team)},sleeping:false,waiting_for_input:true,wait_ignored:true,waiting_kind:'permission',waiting_summary:'Permission still open',waiting_since:new Date().toISOString()};window.T.state.liveSessions=[row,{...row,server:'box-2',session_id:'other-computer-id',display_name:'Other computer agent'}];return true})()`);
            await ev(`window.openTeamPage(${JSON.stringify(team)})`);
            await waitFor(`document.querySelector('#team-tabs [role=tab]')?.getClientRects().length > 0`, 'team tabs visible');
            await waitFor(`document.querySelector('#team-tab-needs .team-tab-count')?.textContent==='1'`,'unfiltered count before tab opens, excluding the same team on another computer');
            await ev(`window.__tp.allTabs().find(t => window.__tp.tabLabel(t) === 'Needs you').click(); true`);
            await waitFor(`document.querySelector('#team-panel-needs:not([hidden])')`, 'needs panel');
            await waitFor(`document.querySelector('#team-panel-needs')?.textContent.includes('Team waiting agent')`, 'row');
            const dir = process.env.CORAL_SCREENSHOT_DIR; if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${process.env.CORAL_SHOT_TAG || 'after'}-team-needs-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            const m = await ev(`(() => { const p = document.querySelector('#team-panel-needs'), rows = [...p.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length); return { rows: rows.length, list: !!p.querySelector('.ir-list'), nl: rows.filter(r => r.classList.contains('nl-row')).length, cards: p.querySelectorAll('.dt-box, .inbox-kind-row, .inbox-review-card, table').length, sideways: document.documentElement.scrollWidth > innerWidth + 1, text: rows.map(r => r.querySelector('.ir-name')?.textContent || '').slice(0, 3) }; })()`);
            try {
            assert.ok(m.rows >= 1 && m.list, 'the team Needs you rows are shared-library rows (.ir-row in an .ir-list) at ' + width + ' px: ' + JSON.stringify(m));
            assert.ok(m.nl >= 1, 'the item is a Needs ledger row (a goal group header is the other .ir-row), as in the main Needs you at ' + width + ' px: ' + JSON.stringify(m));
            assert.equal(m.cards, 0, 'no boxed card or table markup of its own at ' + width + ' px: ' + JSON.stringify(m));
            assert.equal(m.sideways, false, 'no sideways scroll at ' + width + ' px');
            } catch (e) { failures.push(e); }
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures[0]); process.exitCode = 1; }
})().catch(error => { console.error(error); process.exitCode = 1; });
