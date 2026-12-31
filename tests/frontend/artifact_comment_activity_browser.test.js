// #30155: real viewer, with a live reply to the oldest thread and two prior versions.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady } = require('./helpers/wait');
const hex = 'd'.repeat(64);
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const click = selector => ev(`document.querySelector('${selector}').click(); true`);
    const ids = () => ev(`[...document.querySelectorAll('.ac-panel .ac-card')].map(n=>Number(n.dataset.id))`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({source: PRELOAD + '\n;window.__coralCommentsPollMs=400;'});
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({width, height: 850, deviceScaleFactor: 1, mobile: width === 390});
            await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await install();
            await coralReady(ev,'startup','liveList','liveListLoaded','settings');
            await ev(`(() => {
                const real=window.fetch;
                window.addRow=(id,age,parent_id=null,from_version=null)=>window.rows.push({
                    id,parent_id,from_version,carried:from_version?'found':'',anchor:{whole:true},
                    body:'Comment '+id,author:{kind:'owner',issuer:'local',subject:'Operator'},
                    created_at:new Date(Date.now()-age*60000).toISOString(),can:{reply:true}
                });
                window.rows=[];addRow(1,90);addRow(2,10);addRow(3,40);addRow(4,70,null,2);addRow(5,60,null,1);
                addRow(6,5,3);addRow(7,2,4,2);
                window.fetch=async (url,o)=>{
                    if(!String(url).includes('/api/artifacts/${hex}'))return real(url,o);
                    if(String(url).includes('/comments'))return Response.json({comments:rows,you:{kind:'owner',can_comment:true}});
                    if(String(url).includes('/versions'))return Response.json([]);
                    return new Response('# Example',{headers:{'Content-Type':'text/markdown'}});
                };return true;
            })()`);
            await ev(`import((window.__coralStatic||'/static/')+'artifact_viewer.js').then(m=>m.openArtifactViewer('${hex}',{filename:'sample.md',mediaType:'text/markdown'})).then(()=>true)`);
            await waitFor(`document.querySelector('.ac-toggle:not([hidden])')!=null`,'comments');
            if (await ev(`document.querySelector('.ac-toggle').getAttribute('aria-expanded')!=='true'`)) await click('.ac-toggle');
            await waitFor(`document.querySelectorAll('.ac-panel .ac-card').length===5`, 'five threads');
            assert.deepEqual(await ids(),[3,2,1,4,5]);
            assert.match(await ev(`document.querySelector('.ac-current').textContent`),/This version/);
            assert.match(await ev(`document.querySelector('.ac-prior summary').textContent`),/Earlier versions \(2\)/);
            assert.match(await ev(`document.querySelector('.ac-prior .ac-from').textContent`),/from v2/);
            assert.match(await ev(`document.querySelector('.ac-prior .ac-latest').textContent`),/Latest reply.*2 min/);
            for (const theme of ['dark','light']) {
                assert.ok(await ev(`(()=>{document.documentElement.dataset.theme='${theme}';const p=document.querySelector('.ac-panel');return p.clientWidth>0&&p.scrollWidth<=p.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1})()`),width+' '+theme);
            }
            await click('.ac-oldest');
            assert.deepEqual(await ids(),[1,2,3,5,4]);
            await click('.ac-newest');
            await click('.ac-prior summary');
            await waitFor(`!document.querySelector('.ac-prior').open`,'closed');
            await ev('window.addRow(8,0,1); true');
            await waitFor(`document.querySelector('.ac-card')?.dataset.id==='1'`,'live reply moves root');
            assert.deepEqual(await ids(),[1,3,2,4,5]);
            assert.equal(await ev(`document.querySelector('.ac-prior').open`),false);
            await click('.ac-latest-jump');
            await waitFor(`document.querySelector('.ac-prior').open && document.querySelector('.ac-prior .ac-card').getClientRects().length>0`,'jump opens earlier replies');
            await click('.ac-prior summary'); await click('.ac-prior summary');
            assert.ok(await ev(`document.querySelector('.ac-prior').open`));
        }
        console.log('PASS comment activity, grouping, live reorder and themes at desktop and phone widths');
    } finally { await client.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
