// Task #29458 (Hub #379639): people.js record-actors gating on server_collab_people/1 (and G5 empty board omission)
// + people_prompt.js hiding name-saving prompt for unsupported callers where PUT /api/people/me/name is unavailable.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<script id="coral-boot" type="application/json">{"mode":"cloud","sharedComputers":true,"people_self_name":true}</script><main></main>', { url: 'https://hub.example/' });
globalThis.window = dom.window;
globalThis.matchMedia = window.matchMedia = () => ({ matches: false, addEventListener() {} });
for (const key of ['document', 'navigator', 'location', 'localStorage', 'sessionStorage', 'MutationObserver', 'getComputedStyle', 'Element', 'HTMLElement', 'Node', 'CustomEvent', 'history']) {
    Object.defineProperty(globalThis, key, { value: window[key], configurable: true });
}
window.HTMLElement.prototype.showModal = function showModal() { this.open = true; };
window.HTMLElement.prototype.close = function close() { this.open = false; };

const calls = [];
let roster;
let meReply = { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'box-1' };
let actorsReply = { by_ref: { 'c-1': [{ kind: 'artifact_comment', ref: 'c-1', at: '2026-12-25T19:00:00Z', person: 'p-0123456789abcdef' }] } };
globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ method, url: u, body: init.body || null });
    if (u.includes('/api/record-actors')) return Response.json(actorsReply);
    if (u.endsWith('/api/people')) return Response.json(roster);
    if (u.endsWith('/api/people/me')) return Response.json(meReply);
    if (u.endsWith('/api/people/me/name')) return Response.json({ name: 'Alice' });
    return Response.json({});
};

const src = '../../coral-go/pkg/frontend/static/';
const { state } = await import(src + 'state.js');
const { serverHasCapability } = await import(src + 'server_base.js');
const { actorsOf } = await import(src + 'people.js');
const { canSaveMyName, askName, saveMyName } = await import(src + 'people_prompt.js');

const SHARED_CAP = '11111111-1111-4111-8111-111111111111';
const SHARED_OLD = '22222222-2222-4222-8222-222222222222';
const OWNED_VIEW = '33333333-3333-4333-8333-333333333333';
const OWNED_INTERACT = '44444444-4444-4444-8444-444444444444';
const OWNED_OFFLINE = '55555555-5555-4555-8555-555555555555';
const MALFORMED_CAP = '66666666-6666-4666-8666-666666666666';

Object.assign(state, {
    hub: true,
    cloud: true,
    serversKnown: true,
    servers: [
        { id: SHARED_CAP, shared: true, owner: false, online: true, status: 'online', effective_mode: 'launch', capabilities: ['server_collab_areas/1', 'server_collab_people/1'] },
        { id: SHARED_OLD, shared: true, owner: false, online: true, status: 'online', effective_mode: 'launch', capabilities: ['server_collab_areas/1'] },
        { id: OWNED_VIEW, shared: false, owner: true, online: true, status: 'online', effective_mode: 'view', capabilities: ['server_collab_people/1'] },
        { id: OWNED_INTERACT, shared: false, owner: true, online: true, status: 'online', effective_mode: 'interact', capabilities: ['server_collab_people/1'] },
        { id: OWNED_OFFLINE, shared: false, owner: true, online: false, status: 'offline', effective_mode: 'launch', capabilities: ['server_collab_people/1'] },
        { id: MALFORMED_CAP, shared: true, owner: false, online: true, status: 'online', effective_mode: 'launch', capabilities: ['server_collab_people/1', 42] },
    ],
});

// 1. serverHasCapability fail-closed checks.
assert.equal(serverHasCapability(SHARED_CAP, 'server_collab_people/1'), true);
assert.equal(serverHasCapability(SHARED_OLD, 'server_collab_people/1'), false);
assert.equal(serverHasCapability(MALFORMED_CAP, 'server_collab_people/1'), false, 'non-string entry in capabilities fails closed');
assert.equal(serverHasCapability('missing-server', 'server_collab_people/1'), false);
assert.equal(serverHasCapability('local', 'server_collab_people/1'), false);
assert.equal(serverHasCapability({ capabilities: [] }, 'server_collab_people/1'), false);
assert.equal(serverHasCapability({ capabilities: null }, 'server_collab_people/1'), false);

// 2. people.js actorsOf: cloud short-circuit lifted ONLY when server_collab_people/1 is advertised; board omitted when empty or non-board kind.
calls.length = 0;
assert.equal((await actorsOf('artifact_comment', ['c-1'], { server: SHARED_OLD })).size, 0, 'absent capability skips /api/record-actors in cloud mode');
assert.equal((await actorsOf('artifact_comment', ['c-1'], { server: MALFORMED_CAP })).size, 0, 'malformed capability skips /api/record-actors in cloud mode');
assert.equal((await actorsOf('artifact_comment', ['c-1'], { server: 'unknown-srv' })).size, 0, 'unknown computer skips /api/record-actors in cloud mode');
assert.equal((await actorsOf('artifact_comment', ['c-1'], { server: 'local' })).size, 0, 'local server skipped in cloud mode');
assert.equal(calls.length, 0, 'zero /api/record-actors fetches when capability is missing/invalid');

// artifact_comment: omits board even if empty or passed; deduplicates refs.
const gotComment = await actorsOf('artifact_comment', ['c-1', 'c-1', ''], { board: 'ignored-board', server: SHARED_CAP });
assert.equal(gotComment.get('c-1'), 'p-0123456789abcdef');
assert.equal(calls.length, 1);
assert.equal(calls[0].url, `/api/remote/${SHARED_CAP}/api/record-actors?kind=artifact_comment&refs=c-1`, 'artifact_comment omits board and deduplicates refs');

// terminal_input: omits board even if passed.
calls.length = 0;
await actorsOf('terminal_input', ['sess-1'], { board: 'should-omit', server: SHARED_CAP });
assert.equal(calls[0].url, `/api/remote/${SHARED_CAP}/api/record-actors?kind=terminal_input&refs=sess-1`, 'terminal_input omits board');

// artifact_decision / artifact_version: includes board when nonempty, omits board when empty.
calls.length = 0;
await actorsOf('artifact_decision', ['hex-1'], { board: 'team-alpha', server: SHARED_CAP });
assert.equal(calls[0].url, `/api/remote/${SHARED_CAP}/api/record-actors?kind=artifact_decision&board=team-alpha&refs=hex-1`);

calls.length = 0;
await actorsOf('artifact_version', ['hex-2'], { board: '', server: SHARED_CAP });
assert.equal(calls[0].url, `/api/remote/${SHARED_CAP}/api/record-actors?kind=artifact_version&refs=hex-2`, 'empty board is omitted');

// 3. people_prompt.js: hide prompt and block PUT for unsupported callers.
assert.equal(canSaveMyName(SHARED_CAP), false, 'shared computer cannot PUT /api/people/me/name');
assert.equal(canSaveMyName(SHARED_OLD), false, 'shared computer without cap cannot PUT /api/people/me/name');
assert.equal(canSaveMyName(OWNED_VIEW), false, 'view-only owner cannot PUT /api/people/me/name');
assert.equal(canSaveMyName(OWNED_OFFLINE), false, 'offline owner cannot PUT /api/people/me/name');
assert.equal(canSaveMyName('unknown-srv'), false, 'unknown computer in cloud mode fails closed');
assert.equal(canSaveMyName('local'), false, 'local in cloud mode fails closed');
assert.equal(canSaveMyName(OWNED_INTERACT), false, 'no row opt-in');

calls.length = 0;
for (const srv of [SHARED_CAP, SHARED_OLD, OWNED_VIEW, OWNED_OFFLINE, 'unknown-srv', 'local']) {
    assert.equal(await askName(srv), false, `askName hides prompt for unsupported caller ${srv}`);
    const saved = await saveMyName('Alice', srv);
    assert.equal(saved.ok, false, `saveMyName refuses unsupported caller ${srv}`);
}
assert.equal(calls.length, 0, 'zero /api/people/me or PUT calls for unsupported callers');
assert.equal(document.getElementById('people-name-dialog'), null);

// #29617: boot + live row opt-in + effective access. Ownership alone grants nothing.
const { myPerson } = await import(src+'people_prompt.js');
state.currentBoardServer = SHARED_CAP;
const shared = state.servers.find(s => s.id === SHARED_CAP);
shared.people_self_name_hub = true;
assert.equal(canSaveMyName(SHARED_CAP), true);
const headers = Object.fromEntries(['Key','Sig','Ts','Nonce'].map(k => ['Coral-Device-'+k, 'test-'+k]));
let mode = 'unsigned', signed, errorCode = '';
globalThis.HubDeviceSign = {
    prepare: async (...args) => { signed = args; return {mode, headers, reason:'locked'}; },
    LINES: {locked:'Unlock this device.'}, failureOf: () => '',
};
calls.length = 0;
for (mode of ['blocked','unsigned']) assert.equal((await saveMyName('Test',SHARED_CAP)).ok, false);
assert.equal(calls.length, 0);
mode = 'signed';
const oldFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
    if (opts.method === 'PUT') {
        assert.equal(opts.headers['Coral-Device-Sig'], headers['Coral-Device-Sig']);
        assert.deepEqual([...opts.body], [...signed[5]]);
        calls.push({method:'PUT'});
        return errorCode ? Response.json({code:errorCode,error:'UNTRUSTED'}, {status:403}) : Response.json({});
    }
    return oldFetch(url, opts);
};
meReply = { name:'Normalized' };
assert.deepEqual(await saveMyName('Zoë',SHARED_CAP), {ok:true,name:'Normalized'});
assert.deepEqual(signed.slice(2,5), ['person-self-name','PUT','/api/people/me/name']);
assert.equal(new TextDecoder().decode(signed[5]), JSON.stringify({name:'Zoë'}));
assert.deepEqual(calls.map(c=>c.method), ['PUT','GET']);
const errors = new Set();
for (errorCode of ['bad_name','name_set_here','name_taken','too_many','device_required']) {
    const result = await saveMyName('Test',SHARED_CAP);
    assert.equal(result.ok,false);
    assert.ok(result.why && !result.why.includes('UNTRUSTED'));
    errors.add(result.why);
}
assert.equal(errors.size,5);
globalThis.fetch = oldFetch;
calls.length = 0;
state.currentBoardServer = OWNED_VIEW;
assert.equal(await myPerson(OWNED_VIEW), null);
assert.equal(calls.length,0);
// A switch away and back invalidates a pending response even when the final row is eligible.
const select = id => {
    state.currentBoardServer = id;
    document.dispatchEvent(new CustomEvent('coral:board-server'));
};
select(SHARED_CAP);
let resolveRead;
globalThis.fetch = () => new Promise(resolve => { resolveRead = resolve; });
const pendingRead = myPerson(SHARED_CAP);
select(OWNED_VIEW);
select(SHARED_CAP);
resolveRead(Response.json({name:'Stale'}));
assert.equal(await pendingRead,null);
let started;
const preparing = new Promise(resolve => { started = resolve; });
let finish;
globalThis.HubDeviceSign.prepare = () => new Promise(resolve => { finish = resolve; started(); });
globalThis.fetch = oldFetch;
const pendingSave = saveMyName('Test',SHARED_CAP);
await preparing;
select(OWNED_VIEW);
finish({mode:'signed',headers});
assert.equal((await pendingSave).ok,false);
assert.equal(calls.length,0);
delete shared.people_self_name_hub;

const { loadPeople, onlyMe } = await import(src + 'people.js');
const hub = { kind: 'coral-hub', from: 'pro' };
roster = { me:'one', people: [
    { ...hub, key:'one', n:1, display_name:'  Sky Blue ', email:'other@example.invalid' },
    { ...hub, key:'two', n:2, display_name:' ', email:' river.green@example.invalid ' },
    { ...hub, key:'three', n:3, name:'Local Override', display_name:'Other' },
    { ...hub, key:'four', n:4, display_name:'Sky Blue' },
    { kind:'local', key:'local', name:'Local', display_name:'Ignored' },
    { kind:'self-hosted', key:'self', name:'Self', email:'ignored@example.invalid' },
] };
const names = async () => (await loadPeople(true, SHARED_CAP)).list.map(p => [p.name, p.initials]);
assert.deepEqual(await names(), [['Sky Blue','SB'], ['river.green@example.invalid','RG'], ['Local Override','LO'], ['Sky Blue','SB'], ['Local','Lo'], ['Self','Se']]);
assert.equal(onlyMe(['one','four'], SHARED_CAP), false, 'matching display names do not merge different Hub keys');
roster.people = [{ ...hub, key:'one', n:1 }, { ...hub, key:'two', n:2 }];
assert.deepEqual(await names(), [['Operator 1','O1'], ['Operator 2','O2']]);
roster.people.pop();
assert.deepEqual(await names(), [['Operator','Op']]);

// #29608: a missing viewer key must not suppress the other writers.
for (const viewer of [{}, { me: '' }]) {
    roster = { ...viewer, people: [
        { ...hub, key:'one', n:1, name:'Local Override' },
        { ...hub, key:'two', n:2 },
        { ...hub, key:'three', n:3 },
    ] };
    const result = await loadPeople(true, SHARED_CAP);
    assert.deepEqual(result.list.map(p => [p.name, p.initials, p.via, p.you]), [
        ['Local Override', 'LO', 'pro', false],
        ['Operator 2', 'O2', 'pro', false],
        ['Operator 3', 'O3', 'pro', false],
    ]);
    assert.equal(onlyMe(['two','three'], SHARED_CAP), false);
    roster.people.pop();
    assert.deepEqual(await names(), [['Local Override','LO'], ['Operator','Op']]);
    assert.equal(onlyMe(['one','two'], SHARED_CAP), false);
    assert.equal(onlyMe(['two'], SHARED_CAP), true);
}


const { inlinePerson, bylineNode } = await import(src+'people.js');
for (const type of ['user','human_input']) {
    for (const [kind,source] of [['local','this computer'],['coral-hub','Coral Hub'],['self-hosted','self-hosted']]) {
        for (const from of ['alice@example.com','Operator']) {
            const row = {type,person:'p-safe',person_kind:kind,person_from:from,person_n:2,person_name:'Sky Blue'};
            const p = inlinePerson(row,SHARED_CAP);
            assert.deepEqual([p.name,p.initials,p.via],['Sky Blue','SB',source]);
            assert.match(bylineNode(p).textContent,/Unverified name/);
            for (const name of ['',null,{},'a'.repeat(41),'x\u200by','a\nb','<b>','a@b','https://bad','bad.example']) {
                const fallback = inlinePerson({...row,person_name:name},SHARED_CAP);
                assert.deepEqual([fallback.name,fallback.initials],['Operator 2','O2']);
            }
        }
    }
}
// Cloud chat must ignore the directory loaded above, even for a matching key.
calls.length = 0;
const { decorateBubble } = await import(src+'chat_people.js');
const bubble = document.createElement('div');
bubble.className = 'chat-bubble human';
const label = document.createElement('div');
label.className = 'role-label';
bubble.append(label);
document.body.append(bubble);
await decorateBubble(bubble, {person:'one',person_kind:'coral-hub',person_name:'Inline Only'}, SHARED_CAP, 'chat');
document.dispatchEvent(new CustomEvent('coral:people'));
assert.equal(label.querySelector('b').textContent, 'Inline Only');
await decorateBubble(bubble, {person:'one'}, SHARED_OLD, 'old');
assert.equal(label.querySelector('b').textContent, 'Operator');
assert.equal(calls.filter(c=>c.url.endsWith('/api/people')).length,0);
console.log('people_collab_gating: ok');
