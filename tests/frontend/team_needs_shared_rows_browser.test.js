// #15324 (walk 21 M3): at 960 px (and 390) the team's Needs you table keeps the page's gutter like the other tabs (was team_needs_gutter_browser, task #27570).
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
        for (const width of [1280, 960, 390]) { // 960: the gutter only (was team_needs_gutter_browser, merged here: the same seed and page, task #27570)
            await Emulation.setDeviceMetricsOverride({ width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev);
            await seed(ev, team);
            await ev(`(()=>{const old=window.fetch;window.__teamWrites=[];localStorage.setItem('coral-inbox-needs-filters',JSON.stringify({agent:'Inbox person'}));window.fetch=(u,o={})=>{const p=new URL(String(u),location.href);if(p.pathname==='/api/sessions/live')return Promise.resolve(Response.json(window.T.state.liveSessions));if(p.pathname.endsWith('/dismiss-wait')&&o.method==='POST'){const body=JSON.parse(o.body);window.__teamWrites.push({path:p.pathname,body});window.T.state.liveSessions.find(row=>row.session_id===body.session_id&&row.server==='local').wait_removed=true;return Promise.resolve(Response.json({removed:true}));}if(p.pathname==='/api/team-artifacts')return Promise.resolve(Response.json(window.__reviewFixturePage(p,location.href,{[${JSON.stringify(team)}]:[{id:'a'.repeat(64),name:'Sent back file.txt',media_type:'text/plain',size:30,created_at:new Date(Date.now()-60000).toISOString(),task_id:0,source:'upload',available:true,session_id:'writer-a',produced_by:'Writer A',tags:['for review','changes requested']}]})));return old(u,o)};const row={name:'team-wait-agent',session_id:'team-wait-id',display_name:'Team waiting agent',agent_type:'claude',server:'local',board_project:${JSON.stringify(team)},sleeping:false,waiting_for_input:true,wait_ignored:true,waiting_kind:'permission',waiting_summary:'Permission still open',waiting_since:new Date().toISOString()};window.T.state.liveSessions=[row,{...row,server:'box-2',session_id:'other-computer-id',display_name:'Other computer agent'}];return true})()`);
            await ev(`window.openTeamPage(${JSON.stringify(team)})`);
            await waitFor(`document.querySelector('#team-tabs [role=tab]')?.getClientRects().length > 0`, 'team tabs visible');
            await waitFor(`document.querySelector('#team-tab-needs .team-tab-count')?.textContent==='1'`,'unfiltered count before tab opens, excluding the same team on another computer');
            await ev(`window.__tp.allTabs().find(t => window.__tp.tabLabel(t) === 'Needs you').click(); true`);
            await waitFor(`document.querySelector('#team-panel-needs:not([hidden])')`, 'needs panel');
            await waitFor(`document.querySelector('#team-panel-needs')?.textContent.includes('Team waiting agent')`, 'row');
            if (width !== 1280) { // the Needs you table keeps the page's gutter (#15324, walk 21 M3; #17243 at 390)
                const gm = await ev(`(() => { const p = document.querySelector('#team-panel-needs'), t = p.querySelector('.ir-list, .ir-table, .dt-box, .dt-table, table'), b = t.getBoundingClientRect(), pr = p.getBoundingClientRect(); const page = p.querySelector('.goals-table-page'); const cs = page && getComputedStyle(page); return { vw: innerWidth, panelL: Math.round(pr.left), panelR: Math.round(pr.right), tblL: Math.round(b.left), tblR: Math.round(b.right), pagePad: cs && cs.paddingLeft + ' ' + cs.paddingRight, cls: t.className, pageCls: page && page.className }; })()`);
                assert.ok(gm.tblL >= (width <= 480 ? 12 : 16) && gm.tblR <= gm.vw - (width <= 480 ? 12 : 16), 'the Needs you table keeps a gutter at ' + width + ' px (#15324, walk 21 M3; #17243, walk 57 F6 at 390): ' + JSON.stringify(gm));
            }
            if (width === 960) continue;
            const dir = process.env.CORAL_SCREENSHOT_DIR; if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/${process.env.CORAL_SHOT_TAG || 'after'}-team-needs-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
            const m = await ev(`(() => { const p = document.querySelector('#team-panel-needs'), rows = [...p.querySelectorAll('.ir-row')].filter(r => r.getClientRects().length); return { rows: rows.length, list: !!p.querySelector('.ir-list'), nl: rows.filter(r => r.classList.contains('nl-row')).length, cards: p.querySelectorAll('.dt-box, .inbox-kind-row, .inbox-review-card, table').length, sideways: document.documentElement.scrollWidth > innerWidth + 1, text: rows.map(r => r.querySelector('.ir-name')?.textContent || '').slice(0, 3) }; })()`);
            let mainHead = null;
            const groupCount = await ev(`[...document.querySelectorAll('#team-panel-needs button')].filter(b => b.getClientRects().length && /^Group by goal$/.test((b.getAttribute('aria-label') || b.textContent).trim())).length`);
            const tabX = h => Number((h.controls.find(c => c.startsWith('Waiting on you')) || '@0,0').split('@')[1].split(',')[0]);
            const head = await ev(`(() => { const t = document.querySelector('#team-panel-needs .inbox-folder-toolbar, #team-panel-needs .team-needs-toolbar'); const box = e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }; const vis = e => e.getClientRects().length > 0; const lab = e => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24); return { search: [...t.querySelectorAll('.list-bar-search-wrap')].filter(vis).map(box), controls: [...t.querySelectorAll('button, select, [role=tab]')].filter(vis).map(e => lab(e) + '@' + box(e).x + ',' + box(e).y), list: (() => { const l = document.querySelector('#team-panel-needs .ir-list, #team-panel-needs .ir-table'); return l ? box(l) : null; })() }; })()`);
            await ev(`[...document.querySelectorAll('#team-panel-needs [role=tab]')].find(t => /Waiting on an agent/.test(t.textContent)).click(); true`);
            await waitFor(`[...document.querySelectorAll('#team-panel-needs .nl-row')].some(r => r.textContent.includes('Sent back file.txt') && r.getClientRects().length)`, 'the sent-back file is on Waiting on an agent');
            const dirA = process.env.CORAL_SCREENSHOT_DIR; if (dirA) fs.writeFileSync(`${dirA}/${process.env.CORAL_SHOT_TAG || 'after'}-team-agent-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            const agentTab = await ev(`(() => { const p = document.querySelector('#team-panel-needs'); return { old: p.querySelectorAll('.dt-box, .dt-table, table, .inbox-kind-row').length, ledger: !!p.querySelector('.needs-ledger'), seeded: [...p.querySelectorAll('.nl-row')].filter(r => r.textContent.includes('Sent back file.txt') && r.classList.contains('ir-row') && r.classList.contains('nl-file') && r.closest('.ir-list, .ir-table')).length, bar: !!p.querySelector('.needs-ledger-toolbar') }; })()`);
            {
                await ev(`window.switchNavTab('hub-inbox'); import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
                await waitFor(`!!document.querySelector('#group-table-view .inbox-folder-toolbar .list-bar-search-row')`, 'the main Needs you header');
                await ev(`[...document.querySelectorAll('#group-table-view button')].find(b => /^Remove filter: Agent/.test(b.getAttribute('aria-label') || ''))?.click(); document.querySelector('[data-needs-tab="agent"]')?.click(); true`);
                await waitFor(`[...document.querySelectorAll('#group-table-view .nl-row')].some(r => r.textContent.includes('Sent back file.txt') && r.getClientRects().length)`, 'the main Needs you shows the same sent-back file on Waiting on an agent');
                await ev(`document.querySelector('#group-table-view .nl-phone-chip')?.click(); true`); // a phone's tools open from its chip; the team page's toolbar is always open
                await waitFor(`document.querySelector('#group-table-view .needs-ledger-toolbar')?.getClientRects().length > 0`, 'the main toolbar is open');
                const main = await ev(`(() => { const t = document.querySelector('#group-table-view .inbox-folder-toolbar'); if (!t) return null; const box = e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; }; const vis = e => e.getClientRects().length > 0; const lab = e => (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24); return { search: [...t.querySelectorAll('.list-bar-search-wrap')].filter(vis).map(box), controls: [...t.querySelectorAll('button, select, [role=tab]')].filter(vis).map(e => lab(e) + '@' + box(e).x + ',' + box(e).y) }; })()`);
                mainHead = main;
                if (dir) fs.writeFileSync(`${dir}/${process.env.CORAL_SHOT_TAG || 'after'}-main-needs-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
            }
            try {
            assert.ok(m.rows >= 1 && m.list, 'the team Needs you rows are shared-library rows (.ir-row in an .ir-list) at ' + width + ' px: ' + JSON.stringify(m));
            assert.ok(m.nl >= 1, 'the item is a Needs ledger row (a goal group header is the other .ir-row), as in the main Needs you at ' + width + ' px: ' + JSON.stringify(m));
            assert.equal(m.cards, 0, 'no boxed card or table markup of its own at ' + width + ' px: ' + JSON.stringify(m));
            assert.equal(m.sideways, false, 'no sideways scroll at ' + width + ' px');
            assert.deepEqual([agentTab.old, agentTab.bar, agentTab.seeded], [0, true, 1], 'Waiting on an agent is the shared ledger too, not the old table, at ' + width + ' px: ' + JSON.stringify(agentTab));
            assert.equal(groupCount, 1, 'one Group control, not the toolbar and a second chip row, at ' + width + ' px: ' + JSON.stringify(head));
            assert.equal(head.search.length <= 1, true, 'one search field at ' + width + ' px: ' + JSON.stringify(head));
            assert.equal(tabX(head), tabX(mainHead), 'the header starts at the same x as the main Needs you at ' + width + ' px (the 12 px phone gutter): team ' + JSON.stringify(head) + ' main ' + JSON.stringify(mainHead));
            } catch (e) { failures.push(e); }
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error(failures[0]); process.exitCode = 1; }
})().catch(error => { console.error(error); process.exitCode = 1; });
