// Task #29458 (Hub #379639): people.js record-actors gating on server_collab_people/1 (and G5 empty board omission)
// + people_prompt.js hiding name-saving prompt for unsupported callers where PUT /api/people/me/name is unavailable.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<script id="coral-boot" type="application/json">{"mode":"cloud","sharedComputers":true}</script><main></main>', { url: 'https://hub.example/' });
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
assert.equal(canSaveMyName(OWNED_INTERACT), true, 'online owned interact computer may prompt (subject to kind === self-hosted)');

calls.length = 0;
for (const srv of [SHARED_CAP, SHARED_OLD, OWNED_VIEW, OWNED_OFFLINE, 'unknown-srv', 'local']) {
    assert.equal(await askName(srv), false, `askName hides prompt for unsupported caller ${srv}`);
    const saved = await saveMyName('Alice', srv);
    assert.equal(saved.ok, false, `saveMyName refuses unsupported caller ${srv}`);
}
assert.equal(calls.length, 0, 'zero /api/people/me or PUT calls for unsupported callers');
assert.equal(document.getElementById('people-name-dialog'), null);

// kind === 'coral-hub' stays hidden even on owned online interact computer.
calls.length = 0;
meReply = { name: '', from: 'Coral Hub', kind: 'coral-hub', max: 40, computer: 'box-1' };
assert.equal(await askName(OWNED_INTERACT), false, 'coral-hub managed account does not show name prompt');
assert.equal(document.getElementById('people-name-dialog'), null);

// kind === 'self-hosted' on owned online interact computer with empty name DOES show prompt.
meReply = { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'box-1' };
assert.equal(await askName(OWNED_INTERACT, { again: true }), true, 'self-hosted owned interact caller sees prompt');
assert.ok(document.getElementById('people-name-dialog'), 'prompt dialog rendered');
document.getElementById('people-name-dialog').remove();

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

console.log('people_collab_gating: ok');
