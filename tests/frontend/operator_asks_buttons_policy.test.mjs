// Task #29396 (Hub #29389 Slice A): an artifacts-only 403 owner_only answer on a computer must NOT hide ask buttons
// when asks themselves are permitted; only an actual button-claim owner_only refusal (noteButtonsOwnerOnly) or decisionNeedsPerson hides them.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'cloud', sharedComputers: true });

const { state } = await importUi('state');
const { readInboxArtifacts, ownerOnlyAt } = await importUi('inbox_servers');
const { buttonsOffered, noteButtonsOwnerOnly } = await importUi('operator_asks');

const SHARED_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHARED_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

state.hub = true;
state.servers = [
    { id: SHARED_A, label: 'Shared A', shared: true, owner: false, status: 'online', effective_mode: 'interact' },
    { id: SHARED_B, label: 'Shared B', shared: true, owner: false, status: 'online', effective_mode: 'launch' },
];

globalThis.fetch = window.fetch = async url => {
    const p = new URL(String(url), location.origin).pathname;
    if (p === `/api/remote/${SHARED_A}/api/team-artifacts`) {
        return new Response(JSON.stringify({ error: 'owner_only', code: 'owner_only' }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ artifacts: [], teams: [], all: 0, total: 0, has_more: false }), { status: 200, headers: { 'content-type': 'application/json' } });
};

await readInboxArtifacts(new URLSearchParams({ limit: '10' }), {});
assert.equal(ownerOnlyAt(SHARED_A), true, 'artifacts read recorded owner_only for SHARED_A');
assert.equal(ownerOnlyAt(SHARED_B), false, 'SHARED_B artifacts succeeded');

const askA = {
    kind: 'ask',
    id: 101,
    board: 'team-a',
    server: SHARED_A,
    buttons: [
        { id: 1, label: 'Approve', action: 'reply', state: 'pending' },
        { id: 2, label: 'Deny', action: 'reply', state: 'pending' },
    ],
};
const askB = { ...askA, id: 102, server: SHARED_B };

assert.equal(buttonsOffered(askA).length, 2, 'artifacts-only owner_only refusal on SHARED_A does not hide permitted ask buttons');
assert.equal(buttonsOffered(askB).length, 2, 'SHARED_B ask buttons are offered');

noteButtonsOwnerOnly(SHARED_A);
assert.deepEqual(buttonsOffered(askA), [], 'explicit button-claim owner_only refusal hides buttons on SHARED_A');
assert.equal(buttonsOffered(askB).length, 2, 'refusal on SHARED_A does not affect SHARED_B');

console.log('PASS operator_asks_buttons_policy: artifacts owner_only does not hide ask buttons; button-claim refusal is scoped per computer');
process.exit(0);
