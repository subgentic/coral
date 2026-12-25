import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadShares, mergeInventory, watchShares, withShares, restrictShares } from '../../coral-go/pkg/frontend/static/shared_computers.js';

const dom = new JSDOM('<script id="coral-boot" type="application/json">{"mode":"cloud","sharedComputers":true}</script><main></main>', {url:'https://hub.example/'});
globalThis.window = dom.window;
globalThis.matchMedia = window.matchMedia = () => ({matches:false,addEventListener(){}});
for (const key of ['document','navigator','location','localStorage','sessionStorage','MutationObserver','getComputedStyle','Element','HTMLElement','Node','CustomEvent','history'])
    Object.defineProperty(globalThis,key,{value:window[key], configurable:true});
globalThis.fetch = async () => Response.json([]);
const src = '../../coral-go/pkg/frontend/static/';
const { state } = await import(src+'state.js');
const { serverBase, serverWsBase, personalInboxAllowed, personalInboxNotice } = await import(src+'server_base.js');
const { machineState } = await import(src+'launch_server.js');
const { machineChoices } = await import(src+'analytics_machine.js');
const { inboxSources } = await import(src+'inbox_servers.js');
const { serverView } = await import(src+'cloud_server_view.js');
const { serverAccess } = await import(src+'server_access.js');
const { COLLAB_UPDATE_CAP, serverHasCapability, sharedCollabUpdateAllowed } = await import(src+'server_status.js');
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const base = '/api/remote/'+id;
const grant = {id,label:'pro',shared:true,online:true,access_mode:'launch',effective_mode:'launch'};
const read = (servers, data) => loadShares(async (path, opts) => {
    assert.equal(opts.redirect,'error');
    if (path === '/api/servers') return Response.json({servers});
    assert.equal(path,base+'/api/sessions/live');
    return Response.json(data);
});
assert.deepEqual(await read([{...grant,id:[id]}]),[]);
assert.deepEqual(await read([grant,grant]),[]);
assert.deepEqual(await read([{...grant,owner:true}]),[]);
const shares = await read([grant], {sessions:[{name:'Operator',server:'local'},{name:'Other',server:'nested'}]});
for (const status of [401,403]) {
    const refused = await loadShares(async path => path === '/api/servers' ? Response.json({servers:[grant]}) : new Response(null,{status}));
    assert.deepEqual(refused, [], 'a refused live read revokes the affected grant');
}
const first = mergeInventory([],[],shares);
assert.deepEqual(first.sessions,[{name:'Operator',server:id}]);
assert.deepEqual(mergeInventory(first.servers,first.sessions,shares),first);
assert.deepEqual(mergeInventory([{id}],[],shares),{servers:[{id}],sessions:[]});
Object.assign(state,{hub:true,cloud:true,serversKnown:true,servers:first.servers,liveSessions:first.sessions});
assert.equal(first.servers[0].owner,false);
assert.equal(machineState(),'ready');
assert.deepEqual(inboxSources(),[id]);
assert.deepEqual(machineChoices(),[id]);
assert.equal(personalInboxAllowed(id,true),true);
assert.equal((await serverAccess(id)).mayLaunch,true);
assert.equal(serverBase(id),base);
assert.equal(serverWsBase(id),'wss://hub.example'+base);
const host = document.querySelector('main');
serverView.mount(host,()=>{});
serverView.accept([{...grant,coral_version:'2.2.0',update:'available',latest_version:'2.2.4'}]);
serverView.render();
assert.match(host.textContent,/pro/);
assert.doesNotMatch(host.textContent,/No computers connected yet/);
assert.match(host.textContent,/Shared/);
serverView.expand(id);
assert.equal(host.querySelector('.cs-rename-btn'),null,'shared page omits Rename');
assert.equal(host.querySelector('.cs-more-btn'),null,'shared page omits More/Revoke');
assert.equal(host.querySelector('select'),null,'shared page omits Hub access picker');
assert.equal(host.querySelector('button.server-update-badge'),null,'shared page omits owner Update button');
serverView.collapse();

// Slice B (#29425): shared Launch collaborator gets active Update ONLY with server_collab_update/1; older/View/Interact/offline/flag-off stay passive.
const capGrant = {...grant, coral_version:'2.2.7', update:'available', latest_coral:'2.2.8', capabilities:[COLLAB_UPDATE_CAP]};
assert.equal(sharedCollabUpdateAllowed(capGrant), true, 'shared Launch online with server_collab_update/1 allowed');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:[]}), false, 'empty capabilities stays passive (fail closed)');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:undefined}), false, 'missing capabilities stays passive (fail closed)');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:['server_collab_areas/1']}), false, 'unrelated capability stays passive');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:COLLAB_UPDATE_CAP}), false, 'non-array capabilities stays passive');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:[COLLAB_UPDATE_CAP, 123]}), false, 'malformed capability entry stays passive');
assert.equal(sharedCollabUpdateAllowed({...capGrant, capabilities:[]}, capGrant), false, 'authoritative empty registry capabilities beats stale live capabilities');
assert.equal(sharedCollabUpdateAllowed({...capGrant, effective_mode:'interact'}), false, 'shared Interact stays passive even with capability');
assert.equal(sharedCollabUpdateAllowed({...capGrant, effective_mode:'view'}), false, 'shared View stays passive even with capability');
assert.equal(sharedCollabUpdateAllowed({...capGrant, online:false}), false, 'offline shared Launch stays passive even with capability');
assert.equal(sharedCollabUpdateAllowed(capGrant, {online:false}), false, 'live-offline shared Launch stays passive');
assert.equal(sharedCollabUpdateAllowed(capGrant, null, {sharedOn:false}), false, 'flag off stays passive');
assert.equal(sharedCollabUpdateAllowed({...capGrant, shared:false, owner:false}), false, 'non-shared owner:false stays passive');
assert.equal(serverHasCapability(capGrant, COLLAB_UPDATE_CAP), true);
state.servers = [{...capGrant, owner:false, status:'online'}];
serverView.accept([capGrant]);
serverView.render();
assert.ok(host.querySelector('#server-row-' + id + ' button.server-update-badge'), 'list row shows active Update button for shared Launch with server_collab_update/1');
serverView.expand(id);
assert.ok(host.querySelector('button.server-update-badge'), 'machine page shows active Update button for shared Launch with server_collab_update/1');
assert.equal(host.querySelector('.cs-rename-btn'), null, 'machine page still omits Rename');
assert.equal(host.querySelector('.cs-more-btn'), null, 'machine page still omits More/Revoke');
serverView.collapse();
serverView.accept([{...capGrant, effective_mode:'interact', access_mode:'interact'}]);
serverView.render();
assert.equal(host.querySelector('#server-row-' + id + ' button.server-update-badge'), null, 'shared Interact row stays passive even with capability');
assert.ok(host.querySelector('#server-row-' + id + ' span.server-update-badge'), 'shared Interact row renders passive mark');
state.servers = first.servers;
const viewId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
serverView.accept([{id:viewId,label:'viewer',shared:true,online:true,access_mode:'view',effective_mode:'view'}]);
serverView.expand(viewId);
assert.equal(host.querySelector('.computer-start-change'),null,'shared View computer omits Change to Interact');
serverView.collapse();
serverView.accept([grant]);
state.servers = (await read([grant],null)).map(x=>x.server);
assert.equal(machineState(),'offline');
assert.deepEqual(inboxSources(),[]);
document.dispatchEvent(new CustomEvent('coral:shared-computers'));
serverView.accept([grant]); // the next Computers poll still reports a connected tunnel
serverView.render();
assert.match(host.querySelector('#server-row-' + id).textContent, /Offline/i, 'a failed remote read stays offline in Computers too');
assert.match(personalInboxNotice('tasks'),/pro is offline/);
const revoked = mergeInventory(first.servers,first.sessions,[]);
assert.deepEqual(revoked,{servers:[],sessions:[]});
state.servers = revoked.servers;
document.dispatchEvent(new CustomEvent('coral:shared-computers'));
assert.match(host.textContent,/No computers connected yet/);
serverView.leave();
// Drive the actual watcher one scheduled read at a time. No owned computers.
Object.defineProperty(document, 'hidden', {value:false, configurable:true});
const originalFetch = globalThis.fetch, originalTimer = globalThis.setTimeout;
let result, run, delay, scheduled;
let inventory = {servers:[],sessions:[]};
globalThis.setTimeout = (fn, ms) => { run = fn; delay = ms; scheduled(); };
globalThis.fetch = async path => {
    if (path !== '/api/servers') return Response.json([{name:'Shared Agent'}]);
    if (result instanceof Error) throw result;
    return result;
};
const tick = async (response, count, interval) => {
    result = response;
    const ready = new Promise(resolve => { scheduled = resolve; });
    if (run) await run();
    else watchShares(() => { inventory = withShares(inventory.servers,inventory.sessions); });
    await ready;
    assert.deepEqual([inventory.servers.length,inventory.sessions.length,delay], [count,count,interval]);
    if (count) assert.equal(inventory.sessions[0].name,'Shared Agent');
};
const granted = () => Response.json({servers:[grant]});
try {
    await tick(granted(),1,15000);
    await tick(new Response(null,{status:503}),1,1000);
    await tick(granted(),1,15000);
    await tick(new TypeError('offline'),1,1000);
    await tick(new DOMException('timeout','TimeoutError'),1,2000);
    for (const ms of [4000,8000,15000,15000]) await tick(new Response(null,{status:500}),1,ms);
    await tick(Response.json({servers:[]}),0,60000);
    // A newer Computers poll revokes the grant while the watcher is still loading.
    result = granted();
    const pending = run();
    restrictShares([]);
    await pending;
    assert.deepEqual(inventory,{servers:[],sessions:[]}, 'late live reads cannot revive a revoked grant');
    for (const status of [401,403]) {
        await tick(granted(),1,15000);
        await tick(new Response(null,{status}),0,60000);
    }
} finally {
    globalThis.setTimeout = originalTimer;
    globalThis.fetch = originalFetch;
}
dom.window.close();

// Only a shared computer in one of the four collaborator areas gets guidance.
const { sharedAreaMessage } = await import(src+'computer_update_error.js');
const computer = { id: 'test-grant', shared: true, owner: false };
state.servers = [computer];
const unavailable = { error: 'unavailable' };
for (const area of ['analytics', 'resources', 'queues', 'automations']) {
    const off = { code: 'collab_area_off', area };
    assert.match(sharedAreaMessage(computer.id, area, 404, unavailable), /If this computer runs Coral earlier than v2\.2\.5, ask its owner to update it/);
    assert.equal(sharedAreaMessage(computer.id, area, 403, off), 'The owner turned off ' + area[0].toUpperCase() + area.slice(1) + ' on this computer.');
    assert.equal(sharedAreaMessage(computer.id, area, 403, { ...off, area: 'other' }), '');
    assert.equal(sharedAreaMessage(computer.id, area, 404, { error: 'missing' }), '');
    assert.equal(sharedAreaMessage(computer.id, area, 404, { ...unavailable, detail: 'other' }), '');
    assert.equal(sharedAreaMessage(computer.id, area, 503, unavailable), '');
    assert.equal(sharedAreaMessage(computer.id, area, 404, off), '');
}
assert.equal(sharedAreaMessage(computer.id, 'skills', 404, unavailable), '');
for (const row of [{...computer, owner:true}, {...computer, shared:false}, {...computer, shared:'true'}]) {
    state.servers = [row];
    assert.equal(sharedAreaMessage(row.id, 'queues', 404, unavailable), '');
    assert.equal(sharedAreaMessage(row.id, 'queues', 403, {code:'collab_area_off', area:'queues'}), '');
}

const { canGovernSharedTeam } = await import(src+'server_access.js');
const launch = { shared: true, owner: false, effective_mode: 'launch', capabilities: ['server_collab_governance/1'] };
assert.equal(canGovernSharedTeam(launch), true);
assert.equal(canGovernSharedTeam({...launch, owner:null}), true);
for (const override of [{ effective_mode:'view' }, { effective_mode:'interact' }, { owner:true }, { capabilities:[] }, { shared:false }, { capabilities:undefined }, { capabilities:'server_collab_governance/1' }, { capabilities:['server_collab_governance/10'] }]) {
    assert.equal(canGovernSharedTeam({...launch, ...override}), false);
}
assert.equal(canGovernSharedTeam(null), false);
