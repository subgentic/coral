// #20050 (walk #20009 item 1): the team's own Needs you page draws its rows as the Inbox does: the same cards, kind (a pill only for Yes / No, plain text for a question, #20066) in the name line, the same buttons, More last; a button ask's choices are in the question its Answer opens (task #27128). 1280 and 390 px, light and dark shots with CORAL_SCREENSHOT_DIR.
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { install: installTeam, seed } = require('./helpers/team_page');
const { coralReady } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const team = 'team-cards-' + Date.now().toString(36);
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; await new Promise(r => setTimeout(r, 600)); /* sleep-ok: the theme colour transition has ended */ fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            const at = `${w}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev); await installTeam(ev);
            await seed(ev, team);
            await ev(`(() => { const at = n => new Date(Date.now() - n * 60000).toISOString(); window.__asks = [
                { board: ${JSON.stringify(team)}, board_label: 'Team', kind: 'ask', id: 71, asker: 'Designer', text: '@Operator Which colour for the logo?', at: at(3), buttons: [{ id: 1, label: 'Blue', action: 'reply', state: 'pending' }, { id: 2, label: 'Green', action: 'reply', state: 'pending' }, { id: 3, label: 'Red', action: 'reply', state: 'pending' }] },
                { board: ${JSON.stringify(team)}, board_label: 'Team', kind: 'ask', id: 72, asker: 'Dev', text: '@Operator May I delete the old build folder?', at: at(4), buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }] },
                { board: ${JSON.stringify(team)}, board_label: 'Team', kind: 'ask', id: 73, asker: 'QA', text: '@Operator Is the plan fine?', at: at(5) }];
                const orig = window.fetch.bind(window); window.fetch = (u, o) => String(u) === '/api/operator-asks' ? Promise.resolve(new Response(JSON.stringify(window.__asks), { status: 200, headers: { 'Content-Type': 'application/json' } })) : orig(u, o);
                import((window.__coralStatic || '/static/') + 'operator_asks.js').then(m => m.refreshOperatorAsks(true)); return true; })()`);
            await ev(`window.openTeamPage(${JSON.stringify(team)})`);
            await waitFor(`document.querySelector('#team-tabs [role=tab]')?.getClientRects().length > 0`, `${at}team tabs`, 8000);
            await ev(`window.__tp.allTabs().find(t => window.__tp.tabLabel(t) === 'Needs you').click(); true`);
            await waitFor(`location.pathname.endsWith('/needs') && document.querySelector('#team-panel-needs:not([hidden])')`, `${at}team Needs you panel`, 8000);
            await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the asks arrive
            const info = await ev(`[...document.querySelectorAll('#team-panel-needs .nl-row')].map(r => r.className + ' | ' + r.textContent.replace(/\\s+/g, ' ').slice(0, 60))`);
            const rows = await ev(`[...document.querySelectorAll('#team-panel-needs .nl-row')].map(r => ({ shared: r.classList.contains('ir-row'), choices: [...r.querySelectorAll('.ir-choices button, .inbox-answers button')].map(b => b.textContent.trim()).filter(Boolean) }))`);
            check(rows.length === 3, `${at}the team page lists its three asks as shared Needs rows: ` + JSON.stringify(info));
            check(rows.every(r => r.shared), `${at}every ask is a shared-library row (.ir-row): ` + JSON.stringify(rows));
            // a question is one row as tall as any other (task #27128): its buttons are in the question its Answer opens, not on the row
            check(rows.every(r => !r.choices.some(w => ['Blue', 'Green', 'Red'].includes(w))), `${at}a button ask keeps its buttons off its row: ` + JSON.stringify(rows.map(r => r.choices)));
            const DLG = `document.querySelector('dialog.inbox-ask-dialog[open]')`;
            await ev(`(() => { const r = [...document.querySelectorAll('#team-panel-needs .nl-row')].find(x => x.textContent.includes('Which colour')); (r.querySelector('button[aria-label^="Answer the question of"]') || r.querySelector('.nl-answer-only button')).click(); return true; })()`);
            await waitFor(`!!${DLG}?.querySelector('.inbox-ask-offers-list button')`, `${at}Answer opens the button ask`, 6000);
            const offered = await ev(`[...${DLG}.querySelectorAll('.inbox-ask-offers-list button')].map(b => b.textContent.trim())`);
            await ev(`${DLG}.close(); true`); await waitFor(`!${DLG}`, `${at}the question closes`, 4000);
            check(['Blue', 'Green', 'Red'].every(w => offered.includes(w)), `${at}a button ask carries its buttons in the question it opens: ` + JSON.stringify(offered));
            const geo = await ev(`(() => { const tabs = [...document.querySelectorAll('#team-panel-needs .inbox-needs-tab')].map(t => t.getBoundingClientRect()); return { tabs: tabs.length, sameLine: tabs.length === 2 && Math.abs(tabs[0].top - tabs[1].top) < 6 && tabs.every(t => t.height < (innerWidth < 500 ? 50 : 40)), over: document.documentElement.scrollWidth > innerWidth + 1 }; })()`);
            check(geo.tabs === 2 && geo.sameLine, `${at}the two tabs are side by side on one line, as in the Inbox: ` + JSON.stringify(geo));
            check(!geo.over, `${at}no sideways scroll: ` + JSON.stringify(geo));
            for (const th of ['light', 'dark']) { await ev(`document.documentElement.setAttribute('data-theme', '${th}'); true`); await shot(`team-${w}-${th}`); } await ev(`document.documentElement.removeAttribute('data-theme'); true`);
        }
    } finally { await removeBoards(ev, [team]).catch(() => {}); await client.close(); }
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('PASS');
})().catch(e => { console.error(e); process.exit(1); });
