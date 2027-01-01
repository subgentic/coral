// #29944. Real team shell, router and Inbox Activity, with scoped activity responses.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { seed } = require('./helpers/team_page');
const { removeBoards } = require('./helpers/board_cleanup');
const { BASE } = require('./test_base');
const team = 'activity-' + Date.now();
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { coralReady } = require('./helpers/wait').bind(ev);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, mobile: width === 390, deviceScaleFactor: 1 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady();
            await seed(ev, team);
            await ev(`(() => {
                const team = '${team}', real = window.fetch;
                const actions = [
                    { id:5, team:'other', action:'chat_send', note:'Other team' },
                    { id:4, hint:'phone', surface:'chat', source:'local', action:'chat_send', person:'local', item_kind:'agent', item_id:'Backend Dev', note:'Check <b>layout</b>' },
                    { id:3, surface:'inbox', action:'chat_send', person:'p-two', item_kind:'agent', item_id:'Orchestrator', note:'Review it' },
                    { id:2, source:'hub', action:'message', person:'local', item_kind:'message', item_id:'7', note:'Board update' },
                    { id:1, action:'approve', person:'p-two', item_kind:'file', title:'Report.pdf' }
                ].map(r => ({ team, at:'2026-12-28T10:32:00Z', ...r }));
                window.__reads = [];
                window.fetch = (u,o) => {
                    const url = new URL(u, location.href);
                    if (url.pathname === '/api/people') return Promise.resolve(Response.json({me:'local',people:[{key:'local',kind:'local',name:'Chris'},{key:'p-two',from:'Studio Hub',kind:'self-hosted',name:'Joe'},{key:'p-j1',kind:'self-hosted',name:'Joe'},{key:'p-j2',kind:'self-hosted',name:'Joe'}]}));
                    if (url.pathname !== '/api/activity') return real(u,o);
                    window.__reads.push(url.search);
                    if (url.searchParams.get('before') === '1') {
                        const older = ['opaque-a','opaque-b'].map((actor,i) => ({...actions[1], person:i ? 'opaque-person' : null, actor, source:i?'hub':'local', person_name:'private@example.org', person_kind:'owner', person_from:'opaque-person', hint:'private@example.org', surface:actor, id:10+i})).concat(['p-j1','p-j2'].map((person,i) => ({...actions[1], person, id:20+i})));
                        return Promise.resolve(Response.json({actions:older, more:true, next_before:10}));
                    }
                    if (url.searchParams.has('before')) return Promise.resolve(new Response(null,{status:403}));
                    return Promise.resolve(Response.json({actions,more:true,next_before:1}));
                };
                history.pushState({},'', '/team/'+team+'/activity');
                window.dispatchEvent(new PopStateEvent('popstate')); return true;
            })()`);
            const panel = '#team-panel-activity';
            await waitFor(`document.querySelectorAll('${panel} li').length === 3`,width+' team messages');
            assert.equal(await ev(`location.pathname`), '/team/'+team+'/activity');
            assert.ok(await ev(`window.__reads.some(s=>new URLSearchParams(s).get('team')==='${team}'&&!new URLSearchParams(s).has('shown'))`));
            const text = () => ev(`document.querySelector('${panel}').innerText`);
            const words = await text();
            const tips = () => ev(`[...document.querySelectorAll('${panel} .ta-meta strong')].map(n=>n.title)`);
            const [local, hub, board] = await tips();
            assert.match(local, /Chris.*This computer.*You.*Phone.*Chat/s);
            assert.match(hub, /Joe.*Studio Hub.*Self-hosted.*Inbox/s);
            assert.match(board, /Chris.*Coral Hub/s);
            assert.doesNotMatch(board, /Phone|Chat/);
            assert.ok(await ev(`(() => {
                const n=document.querySelector('${panel} .ta-meta strong');
                n.focus();
                return document.activeElement===n && getComputedStyle(n).textDecorationStyle==='dotted' &&
                    n.getAttribute('aria-description').includes('Phone') && getComputedStyle(n,'::after').content!=='none';
            })()`), 'keyboard exposes operator details');

            for (const word of ['Chris','Joe','Check <b>layout</b>','Review it','Board update']) assert.ok(words.includes(word), words);
            assert.ok(!words.includes('Report.pdf') && !words.includes('Other team'));
            assert.equal(await ev(`document.querySelectorAll('${panel} time').length`),3);
            assert.equal(await ev(`document.querySelector('${panel}').scrollWidth <= document.querySelector('${panel}').clientWidth + 1`),true);
            if (width === 390) {
                await ev(`document.querySelector('#team-tab-more').click(); true`);
                await waitFor(`document.querySelector('#team-tabs-more-menu [data-tab="activity"]')?.getClientRects().length`, 'phone menu Activity');
                await ev(`document.querySelector('#team-tabs-more-menu [data-tab="activity"]').click();true`);
            } else assert.ok(await ev(`document.querySelector('#team-tab-activity').getClientRects().length`));
            await waitFor(`document.querySelectorAll('${panel} li').length===3`,'messages');
            await ev(`[...document.querySelectorAll('${panel} button')].find(b=>b.textContent==='All operator activity').click();true`);
            assert.match(await text(), /Report.pdf/);
            for (const label of ['Person','Agent']) {
                await ev(`(()=>{const s=document.querySelector('${panel} select[aria-label="${label}"]');s.selectedIndex=1;s.dispatchEvent(new Event('change'));return true})()`);
                assert.equal(await ev(`document.querySelectorAll('${panel} li').length`), label === 'Person' ? 2 : 1);
                assert.match(await text(), /Check <b>layout<\/b>/);
                await ev(`(()=>{const s=document.querySelector('${panel} select[aria-label="${label}"]');s.selectedIndex=0;s.dispatchEvent(new Event('change'));return true})()`);
            }
            const jump = await ev(`(()=>{window.selectLiveSession=(...args)=>window.__jump=args;[...document.querySelectorAll('${panel} li button')].find(b=>b.textContent==='Backend Dev').click();return window.__jump})()`);
            assert.equal(jump[0],'Backend Dev'); assert.equal(jump[2],'sid-2');
            const actions = await ev(`import((window.__coralStatic||'/static/')+'inbox_activity.js').then(async m=>{m.forget();await m.refresh(()=>{});return m.filtered({}).map(r=>r.action)})`);
            assert.ok(actions.includes('message') && !actions.includes('chat_send'), JSON.stringify(actions));
            const more = () => ev(`[...document.querySelectorAll('${panel} button')].find(b=>b.textContent==='Load more').click();true`);
            await more();
            await waitFor(`document.querySelectorAll('${panel} li').length===8`, 'older rows');
            assert.match(await text(), /Operator 1[\s\S]*Operator 2/);
            // #30579: one label per person, no duplicate or skipped "Operator N"; a shared name is told apart by "(2)"
            assert.deepEqual(await ev(`[...document.querySelectorAll('${panel} select[aria-label="Person"] option')].map(o=>o.textContent)`), ['All people','Chris','Joe','Operator 1 · This computer','Operator 2 · Coral Hub','Joe (2)','Joe (3)']);
            const older = await tips();
            assert.match(older[4], /Operator 1.*Unnamed.*This computer/s);
            assert.match(older[5], /Operator 2.*Unnamed.*Coral Hub/s);
            assert.doesNotMatch(await ev(`document.querySelector('${panel}').outerHTML`), /opaque-|private@|p-two|p-j[12]/);
            await more();
            await waitFor(`document.querySelector('${panel}').innerText.includes('have access')`, 'denied access');
            assert.ok(!(await text()).includes('Chris'));
        }
        console.log('PASS Team Activity desktop and phone, filters, chat jump and Inbox exclusion');
    } finally { await removeBoards(ev,[team]); await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
