// Task #26086 (coral-hub QA, pin 852d5a5c): on the Hub with native tasks on, a task's own page had no title. The host drew only the way back and "Open on team page",
// and the native panel hides its own heading on a one-task page because "the host's page has the title" (#7472). The host now draws the title as the local task page does
// (h2.goals-detail-title in the back row). Exactly one visible title, at 1280 and 390, with Hub world stubs (an owned computer, native tasks on).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const problems = [];
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: false, hubPages: true });
        await Page.addScriptToEvaluateOnNewDocument({ source: `(()=>{const real=window.fetch;window.fetch=(u,o)=>new URL(String(u),location.href).pathname==='/api/account'?Promise.resolve(Response.json({tasks_native:true,saved_native:true,inbox_reply:true})):real(u,o)})()` });
        for (const [width, height] of [[1280, 900], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev, 'startup', 'settings');
            await ev(`import((window.__coralStatic||'/static/')+'state.js').then(({state})=>{
                state.servers=[{id:'m1',label:'Owner one',owner:true,status:'online',coral_version:'2.1.41',effective_mode:'interact'}];
                const real=window.fetch;
                window.fetch=(u,o={})=>{const url=new URL(String(u),location.href),m=url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);if(!m)return real(u,o);const path=m[2];
                    if(path==='/api/board/tasks')return Promise.resolve(Response.json({tasks:[{id:1,board_id:'alpha',title:'Ship the title fix',status:'pending',assigned_to:'Operator'}]}));
                    if(path==='/api/board/alpha/tasks/1')return Promise.resolve(Response.json({id:1,title:'Ship the title fix',body:'Task body',status:'pending',assigned_to:'Operator',created_by:'Agent'}));
                    if(path==='/api/board/alpha/messages/all')return Promise.resolve(Response.json([]));
                    return real(u,o);};
                return true;})`);
            const native = await ev(`import((window.__coralStatic||'/static/')+'server_base.js').then(m=>m.nativeTasks())`);
            if (!native) problems.push(`${width}: native tasks are not on in this world`);
            await ev(`import((window.__coralStatic||'/static/')+'nav.js').then(m=>{m.go({view:'inbox-tasks',sub:'tasks',id:'@m1/alpha',item:1});return true})`);
            await waitFor(`!!document.querySelector('.inbox-item-body .inbox-task-mount')&&document.querySelector('.inbox-item-body').textContent.includes('Task body')`, `${width}: the native task page`, 10000)
                .catch(async () => problems.push(`${width}: the native task page did not mount: ${JSON.stringify(await ev(`({path:location.pathname,body:document.querySelector('.inbox-item-body')?.textContent.slice(0,200),page:document.getElementById('inbox-page')?.hidden})`))}`));
            const titles = await ev(`[...document.querySelectorAll('.inbox-item-body h1, .inbox-item-body h2, .inbox-item-body h3, .inbox-item-body .ibx-task-title')].filter(e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&e.closest('[hidden]')===null&&/Ship the title fix/.test(e.textContent)).map(e=>e.tagName+'.'+e.className+': '+e.textContent.trim())`);
            if (titles.length !== 1) problems.push(`${width}: the task page shows ${titles.length} visible titles, not one: ${JSON.stringify(titles)}`);
            else if (!/^H2\.goals-detail-title: #1 Ship the title fix/.test(titles[0])) problems.push(`${width}: the title is not drawn as the local task page draws it: ${titles[0]}`);
        }
    } finally { await client.close(); }
    assert.deepEqual(problems, [], 'Hub native task title:\n  ' + problems.join('\n  '));
    console.log('PASS the Hub native task page shows its title once, as the local task page does, at 1280 and 390');
})().catch(e => { console.error(e); process.exit(1); });
