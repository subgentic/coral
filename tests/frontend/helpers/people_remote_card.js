'use strict';
const assert = require('node:assert/strict');
const { safePaused } = require('./paused');
module.exports = async ({ ev, waitFor, Page, Fetch, client, baseURL }) => {
    const paused = async event => {
        try {
            if (event.request.url.endsWith('/auth/session')) return Fetch.fulfillRequest({requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({authenticated:true,email:'tester@example.com',csrf:'test-csrf'})).toString('base64')});
            const result = await Fetch.getResponseBody({requestId:event.requestId});
            const html = (result.base64Encoded ? Buffer.from(result.body,'base64').toString('utf8') : result.body).replace(/(<script[^>]*id=["']coral-boot["'][^>]*>)([\s\S]*?)(<\/script>)/,(_,a,b,c)=>a+JSON.stringify({...JSON.parse(b),mode:'cloud'})+c);
            await Fetch.fulfillRequest({requestId:event.requestId,responseCode:event.responseStatusCode||200,responseHeaders:(event.responseHeaders||[]).filter(h=>!['content-length','content-encoding'].includes(h.name.toLowerCase())),body:Buffer.from(html).toString('base64')});
        } catch { await Fetch.continueRequest({requestId:event.requestId}).catch(()=>{}); }
    };
    await client.Network.enable();
    await client.Network.setBypassServiceWorker({bypass:true});
    await client.Network.setCacheDisabled({cacheDisabled:true});
    await Fetch.enable({patterns:[{urlPattern:baseURL+'/*',resourceType:'Document',requestStage:'Response'},{urlPattern:baseURL+'/auth/session',requestStage:'Request'}]});
    safePaused(client, paused);
    try {
        const loaded=Page.loadEventFired(); await Page.navigate({url:baseURL+'/'}); await loaded;
        await ev(`(async()=>{
            const root=window.__coralStatic||'/static/';
            window.__remoteCardFetch=window.fetch;
            const real=window.fetch;
            window.fetch=(input,init)=>{
                const url=String(typeof input==='string'?input:input.url);
                if(url.includes('/api/remote/remote-card-test/api/people')) {
                    const data=url.includes('/people/me')?{name:'Remote Alex',from:'other-hub',kind:'self-hosted'}:{me:'local',people:[{key:'local',name:'Remote Alex',from:'other-hub',kind:'self-hosted'}]};
                    return Promise.resolve(new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}}));
                }
                return real(input,init);
            };
            const ui=await import(root+'people.js'); const roster=await ui.loadPeople(true,'remote-card-test');
            if(!ui.personOf('local','remote-card-test'))throw new Error('remote roster missing: '+JSON.stringify({cloud:(await import(root+'server_base.js')).isCloud(),boot:document.getElementById('coral-boot')?.textContent,people:roster.list}));
            const host=document.createElement('div');host.id='remote-card-fixture';
            host.innerHTML=ui.bylineHtml(ui.personOf('local','remote-card-test'),{withMark:true});document.body.append(host);
            host.querySelector('.by').click();
        })()`);
        await waitFor(`document.querySelector('.person-card .hh b')?.textContent==='Remote Alex'`, 'remote byline resolves its own computer’s person');
        assert.equal(await ev(`document.querySelector('#remote-card-fixture .by').dataset.server`), 'remote-card-test');
        assert.equal(await ev(`document.querySelector('.person-card .hh b').textContent`), 'Remote Alex', 'the remote key must resolve on its own computer');
        await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));true`);
    } finally {
        await Fetch.disable(); await client.Network.setCacheDisabled({cacheDisabled:false}); await client.Network.setBypassServiceWorker({bypass:false}); client.removeAllListeners('Fetch.requestPaused'); // paused-ok: teardown removes this helper’s guarded interception; it registers only through safePaused.
        await ev(`if(window.__remoteCardFetch)window.fetch=window.__remoteCardFetch;delete window.__remoteCardFetch;document.getElementById('remote-card-fixture')?.remove();true`);
    }
};
