// cdp-timeout: 480
// #27075. Real Operator shares opened from Needs you. REVIEW_OPEN_MEASURE=1 adds five cold/warm pairs for each type.
const { EventEmitter, once } = require('node:events');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { removeBoards } = require('./helpers/board_cleanup');
const { BASE } = require('./test_base');
const measure = process.env.REVIEW_OPEN_MEASURE === '1';
async function api(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, {method, headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(body)});
    return {status:r.status, data:await r.json().catch(() => null)};
}
(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const { Network, Runtime, Log } = client;
    const team = 'reads-' + Date.now().toString(36), root = '/api/board/' + team;
    const memberTeam = team + '-member', memberRoot = '/api/board/' + memberTeam;
    const reads = new EventEmitter();
    let agent, member, sample;
    const samples = [], files = [];
    try {
        await Page.enable(); await Network.enable(); await Log.enable(); await Runtime.enable();
        await Emulation.setDeviceMetricsOverride({width:1280,height:800,deviceScaleFactor:1,mobile:false});
        await Page.navigate({url:BASE+'/'}); await Page.loadEventFired(); await coralReady(ev);
        agent = await launchStandIn(api, {displayName:'Review Writer'});
        assert.ok(agent.sid, agent.diag);
        const sessions = (await api('GET','/api/sessions/live')).data;
        const live = (sessions.sessions || sessions).find(s => s.session_id === agent.sid);
        assert.equal((await api('POST',root+'/subscribe',{subscriber_id:'Review Writer',job_title:'Writer',session_name:live.agent_type+'-'+agent.sid})).status,200);
        for (const ext of ['md','html']) {
            const name = team + '.' + ext, text = ext === 'md' ? '# Harbor plan '+team : '<h1>Harbor plan '+team+'</h1>';
            const file = await ev(`fetch('${root}/operator-artifacts?session_id=${agent.sid}', {method:'POST',headers:{'Content-Type':'application/octet-stream','X-Artifact-Name':'${name}','X-Artifact-Media-Type':'${ext==='md'?'text/markdown':'text/html'}'},body:${JSON.stringify(text)}}).then(r=>r.json())`);
            assert.ok(file.id,JSON.stringify(file));
            const tags = await api('PUT',root+'/artifacts/'+file.id+'/tags',{tags:['for review']});
            assert.equal(tags.status,200,JSON.stringify(tags));
            // A session subscribed after launch may already have acquired a board.
            // Check the actual capability outside the viewer's measured requests.
            const edit = ext === 'md' && await api('GET',root+'/artifacts/'+file.id+'/edit');
            if (edit) assert.ok(edit.status === 404 || edit.data?.can_edit === true, JSON.stringify(edit));
            files.push({hex:file.id,name,ext,editable:!!edit.data?.can_edit});
        }
        // A launch on the board must always allow the first edit.
        const launchOnTeam = (method, path, body) => api(method, path, path === '/api/sessions/launch' ? {...body, board_name:memberTeam} : body);
        member = await launchStandIn(launchOnTeam, {displayName:'Team Writer'});
        assert.ok(member.sid, member.diag);
        assert.equal((await api('POST',memberRoot+'/subscribe',{subscriber_id:'Team Writer',job_title:'Writer',session_name:member.name})).status,200);
        const name = team + '-editable.md';
        const file = await ev(`fetch('${memberRoot}/operator-artifacts?session_id=${member.sid}', {method:'POST',headers:{'Content-Type':'application/octet-stream','X-Artifact-Name':'${name}','X-Artifact-Media-Type':'text/markdown'},body:'# Shared with team ${team}'}).then(r=>r.json())`);
        assert.ok(file.id,JSON.stringify(file));
        assert.equal((await api('PUT',memberRoot+'/artifacts/'+file.id+'/tags',{tags:['for review']})).status,200);
        assert.equal((await api('GET',memberRoot+'/artifacts/'+file.id+'/edit')).data?.can_edit,true);
        files.push({hex:file.id,name,ext:'md',editable:true});
        Network.requestWillBeSent(({request}) => {
            if (!sample) return;
            const u = new URL(request.url), p = u.pathname;
            if (p === '/api/team-artifacts' && u.searchParams.get('digest') === sample.hex) sample.digest++;
            if (p === '/api/artifacts/'+sample.hex+'/meta') { sample.meta++; reads.emit('metadata'); }
            if (p.includes('/'+sample.hex+'/') && /\/(versions|opened|edit|edit\/send)$/.test(p)) sample.probes.push(p.split(sample.hex)[1]);
        });
        Log.entryAdded(({entry}) => { if (sample && entry.level === 'error') sample.errors.push(entry.text); });
        Runtime.consoleAPICalled(({type}) => { if (sample && type === 'error') sample.errors.push(type); });
        Runtime.exceptionThrown(() => { if (sample) sample.errors.push('exception'); });
        if (measure) {
            await Network.emulateNetworkConditions({offline:false,latency:80,downloadThroughput:-1,uploadThroughput:-1});
            await Emulation.setCPUThrottlingRate({rate:4});
        }
        for (const {hex,name,ext,editable=false} of files) {
            for (let i=0;i<(measure?5:1);i++) for (const cold of [true,false]) {
                if (measure && cold) await Network.clearBrowserCache();
                await Page.navigate({url:BASE+'/inbox/needs'}); await Page.loadEventFired(); await coralReady(ev);
                const row = `[...document.querySelectorAll('.nl-file')].find(r=>r.textContent.includes('${name}'))?.querySelector('.nl-file-open')`;
                await waitFor('!!'+row,'review '+name,20000,`document.querySelector('#group-table-view')?.textContent.slice(0,300)`);
                sample = {hex,ext,cold,editable,digest:0,meta:0,probes:[],errors:[]};
                const metadata = once(reads, 'metadata', {signal:AbortSignal.timeout(45000)});
                await ev(`window.__openAt=performance.now(); (${row}).click(); true`);
                await waitFor(`document.querySelector('#artifact-viewer:not([hidden]):not([aria-busy]) .artifact-viewer-body ${ext==='md'?'.artifact-viewer-markdown':'iframe'}') !== null`,'viewer content',20000,`document.querySelector('#artifact-viewer')?.innerText.slice(0,300)`);
                sample.ms = await ev('Math.round(performance.now()-window.__openAt)');
                await metadata;
                await new Promise(resolve=>setTimeout(resolve,800)); // sleep-ok: include the late capability and revision requests after the document paints
                sample.offered = await ev(`['.artifact-viewer-edit','.artifact-viewer-edit-item'].every(sel=>document.querySelector('#artifact-viewer '+sel)?.hidden===false)`);
                samples.push(sample); sample=null;
                await ev("document.querySelector('.artifact-viewer-close').click(); true");
            }
        }
        for (const ext of ['md','html']) for (const cold of [true,false]) {
            const group = samples.filter(s=>s.hex===files.find(f=>f.ext===ext).hex && s.ext===ext && s.cold===cold);
            const median = key => group.map(s=>s[key]).sort((a,b)=>a-b)[Math.floor(group.length/2)];
            console.log('MEASURE',ext,cold?'cold':'warm',group.length,median('ms'),median('digest'),median('meta'),JSON.stringify(group[0].probes),group[0].errors.length);
        }
        for (const s of samples) {
            assert.equal(s.offered,s.editable,JSON.stringify(s));
            assert.deepEqual(s.probes,s.editable?['/edit']:[],JSON.stringify(s)); assert.deepEqual(s.errors,[]);
            assert.equal(s.digest,1,JSON.stringify(s)); assert.equal(s.meta,1,JSON.stringify(s));
        }
    } finally {
        await Emulation.setCPUThrottlingRate({rate:1});
        await Network.emulateNetworkConditions({offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
        if(member?.sid) await api('DELETE',memberRoot+'/subscribe',{subscriber_id:'Team Writer'});
        if(member) await member.stop().catch(()=>{});
        if(agent?.sid) await api('DELETE',root+'/subscribe',{subscriber_id:'Review Writer'});
        if(agent) await agent.stop().catch(()=>{});
        await removeBoards(ev,[team,memberTeam]).catch(()=>{});
        await client.close();
    }
})().catch(e=>{console.error(e);process.exit(1);});
