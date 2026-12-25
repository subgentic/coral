import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { loadShares, mergeInventory } from '../../coral-go/pkg/frontend/static/shared_computers.js';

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
const viewId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
serverView.accept([{id:viewId,label:'viewer',shared:true,online:true,access_mode:'view',effective_mode:'view'}]);
serverView.expand(viewId);
assert.equal(host.querySelector('.computer-start-change'),null,'shared View computer omits Change to Interact');
serverView.collapse();
serverView.accept([grant]);
state.servers = (await read([grant],null)).map(x=>x.server);
assert.equal(machineState(),'offline');
assert.deepEqual(inboxSources(),[]);
assert.match(personalInboxNotice('tasks'),/pro is offline/);
const revoked = mergeInventory(first.servers,first.sessions,[]);
assert.deepEqual(revoked,{servers:[],sessions:[]});
state.servers = revoked.servers;
document.dispatchEvent(new CustomEvent('coral:shared-computers'));
assert.match(host.textContent,/No computers connected yet/);
serverView.leave();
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
