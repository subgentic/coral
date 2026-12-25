import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'cloud', boot: { sharedComputers: true } });
const { remoteRemoveWaitAllowed: allowed, HUB_REMOVE_WAIT_DEPLOYED, removeWaitRequest } = await importUi('remove_wait_policy');
const owner = { id: 'owned', owner: true, status: 'online', coral_version: '2.0.60' };
const sharedInteract = { id: 'shared-1', owner: false, shared: true, status: 'online', effective_mode: 'interact', coral_version: '2.2.5' };
const sharedLaunch = { id: 'shared-2', owner: false, shared: true, status: 'online', effective_mode: 'launch' };
assert.equal(HUB_REMOVE_WAIT_DEPLOYED, true, "coral-hub's batch-128 is DEPLOYED and read by Security (#14634)");
assert.equal(allowed('owned', [owner], { cloud: true }), true, 'an explicit owner at the protocol floor may remove, with the shipped flag');
assert.equal(allowed('owned', [{ ...owner, owner: undefined }], { cloud: true }), false, 'with the shipped flag, an unmarked row is still not an owner');
assert.equal(allowed('owned', [owner], { cloud: false }), false, 'with the shipped flag, a self-hosted page is still refused');
assert.equal(allowed('owned', [{ ...owner, coral_version: '2.0.59' }], { cloud: true }), false, 'with the shipped flag, a computer below the floor is still refused');
const check = (row, context = {}) => allowed('owned', [row], { cloud: true, deployed: true, ...context });
assert.equal(check(owner), true, 'explicit owner at the protocol floor after deployment');
for (const value of [undefined, null, false, 'true', 1]) assert.equal(check({ ...owner, owner: value }), false, 'unknown/malformed ownership is never inferred');
for (const version of ['', 'garbage', '2.0.59', '2.0.60-rc.1']) assert.equal(check({ ...owner, coral_version: version }), false, 'unknown/older/pre-release protocol refused');
assert.equal(check({ ...owner, coral_version: 'v2.0.61+build' }), true);
assert.equal(check({ ...owner, status: 'offline' }), false);
assert.equal(check(owner, { cloud: false }), false, 'self-hosted remote keys are not the signed-in owner');
assert.equal(check(owner, { deployed: false }), false);
assert.equal(check(owner, { deployed: 'true' }), false);
assert.equal(allowed('missing', [owner], { cloud: true, deployed: true }), false);
assert.equal(allowed('local', [{ ...owner, id: 'local' }], { cloud: true, deployed: true }), false, 'the Hub is not a computer');

// Slice A (#29396): shared collaborators at Interact/Launch may remove dismissed waits (server stays authoritative)
assert.equal(allowed('shared-1', [sharedInteract], { cloud: true }), true, 'shared Interact collaborator at v2.2.5 allowed');
assert.equal(allowed('shared-2', [sharedLaunch], { cloud: true }), true, 'shared Launch collaborator with omitted version allowed (server authoritative)');
assert.equal(allowed('shared-1', [{ ...sharedInteract, effective_mode: 'view' }], { cloud: true }), false, 'shared View collaborator refused');
assert.equal(allowed('shared-1', [{ ...sharedInteract, status: 'offline' }], { cloud: true }), false, 'offline shared computer refused');
assert.equal(allowed('shared-1', [sharedInteract], { cloud: true, sharedOn: false }), false, 'shared collaborator refused when sharedComputers flag is off');
assert.equal(allowed('shared-1', [{ ...sharedInteract, coral_version: '2.1.9' }], { cloud: true }), false, 'shared collaborator below v2.2.0 refused');
assert.equal(allowed('shared-1', [{ ...sharedInteract, coral_version: 'garbage' }], { cloud: true }), false, 'shared collaborator with malformed version refused');
assert.equal(allowed('shared-1', [sharedInteract], { cloud: false }), false, 'shared collaborator refused outside cloud');

const request = removeWaitRequest({ name: 'Same/name', session_id: 'session-2', agent_type: 'claude' }, 'owned');
assert.equal(request.server, 'owned', 'the selected computer is retained');
assert.equal(request.path, '/api/sessions/live/Same%2Fname/dismiss-wait');
assert.deepEqual(JSON.parse(request.options.body), { session_id: 'session-2', agent_type: 'claude', remove: true });
assert.equal(request.options.method, 'POST');
const { canRemoveWait } = await importUi('dismiss_wait');
const { state } = await importUi('state');
state.servers = [owner];
const remote = { name: 'Remote', server: 'owned', session_id: 'remote-1', agent_type: 'claude', waiting_for_input: true, wait_ignored: true, waiting_kind: 'permission', waiting_since: '2026-11-08T00:00:00Z' };
assert.equal(canRemoveWait(remote), true, 'with the shipped flag the real UI check allows an owner computer at the floor (#14634)');
state.servers = [{ ...owner, owner: undefined }];
assert.equal(canRemoveWait(remote), false, 'an unmarked row is not an owner');
state.servers = [{ ...owner, coral_version: '2.0.59' }];
assert.equal(canRemoveWait(remote), false, 'a computer below the floor is refused');
state.servers = [{ ...owner, status: 'offline' }];
assert.equal(canRemoveWait(remote), false, 'an offline computer is refused');

// Zero-owned-computers recipient with only shared computers
state.servers = [sharedInteract, { ...sharedLaunch, id: 'shared-view', effective_mode: 'view' }];
assert.equal(canRemoveWait({ ...remote, server: 'shared-1' }), true, 'zero-owned-computers shared Interact collaborator can remove dismissed wait');
assert.equal(canRemoveWait({ ...remote, server: 'shared-view' }), false, 'shared View collaborator cannot remove dismissed wait');
state.servers = [owner];

console.log('PASS remote removal owner/shared/version/deployment gates and exact wire contract');
process.exit(0);
