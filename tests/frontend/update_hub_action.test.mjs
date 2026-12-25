// #13258: the Update button of a computer behind the hub: what it does is decided by that computer's own status (its hub_state word), in words of this build; an unknown word, or a status that is not an object, never opens the confirmation.
import assert from 'node:assert/strict';
globalThis.location = new URL('https://hub.test/');
globalThis.document = { getElementById: () => null, querySelector: () => null, addEventListener() {} };
globalThis.window = {};
const A = await import('../../coral-go/pkg/frontend/static/update_api.js');
const st = (o = {}) => A.normalizeStatus({ enabled: true, installed: '1.4.130', state: 'staged', relaunch: { available: true, ack: 'tok', restarts: [] }, ...o });

// the word is read from the closed set only
assert.equal(st({ hub_state: 'staged' }).hubState, 'staged');
assert.equal(st({ hub_state: 'rm -rf /' }).hubState, '', 'a word outside the set is nothing');
assert.equal(st({}).hubState, '', 'a computer that sends none: none');

// staged and verified and the relaunch open: the confirmation
assert.deepEqual(A.hubUpdateAction(st({ hub_state: 'staged', staged: { version: '1.4.131', verified: true } })), { kind: 'dialog' });
// staged but not verified: words, never the confirmation
let a = A.hubUpdateAction(st({ hub_state: 'staged', staged: { version: '1.4.131', verified: false } }));
assert.equal(a.kind, 'hint'); assert.match(a.text, /not verified/);
// staged, verified, but the relaunch is not open (a reason): that reason's words
a = A.hubUpdateAction(st({ hub_state: 'staged', staged: { version: '1.4.131', verified: true }, relaunch: { available: false, reason: 'hub_relaunch_off' } }));
assert.equal(a.kind, 'hint'); assert.match(a.text, /switched off on this computer/);
// the person's switch off: say where to turn it on, never open anything
a = A.hubUpdateAction(st({ hub_state: 'hub_relaunch_off' }));
assert.equal(a.kind, 'hint'); assert.match(a.text, /relaunch to install updates/); assert.match(a.text, /Settings/);
// a check running: wait; nothing checked or nothing new: ask the computer to check; a failed check: words
assert.equal(A.hubUpdateAction(st({ hub_state: 'checking' })).kind, 'wait');
assert.equal(A.hubUpdateAction(st({ hub_state: 'not_checked' })).kind, 'check');
assert.equal(A.hubUpdateAction(st({ hub_state: 'up_to_date' })).kind, 'check');
assert.equal(A.hubUpdateAction(st({ hub_state: 'failed' })).kind, 'hint');
// no status, or an old computer that sends no word: words, nothing opens
assert.equal(A.hubUpdateAction(null).kind, 'hint');
assert.equal(A.hubUpdateAction(st({})).kind, 'hint');
// the words are this build's: nothing the computer sent is in them
a = A.hubUpdateAction(st({ hub_state: 'hub_relaunch_off', error: '<img src=x onerror=alert(1)>' }));
assert.ok(!/img|onerror/.test(a.text));
assert.match(A.reasonText('relink_needed'), /Link it to Coral Hub again/);

// the requests: the status of a computer behind the hub goes through its proxy, the check is a POST with no body
const sent = [];
globalThis.fetch = async (url, o = {}) => { sent.push([String(url), (o.method || 'GET'), o.body]); return Response.json({ hub_state: 'staged', enabled: true, state: 'staged', staged: { version: '1.4.131', verified: true }, relaunch: { available: true } }, { status: o.method === 'POST' ? 202 : 200 }); };
const { status: s } = await A.fetchUpdateStatusChecked('box-2');
assert.equal(s.hubState, 'staged'); assert.equal(sent[0][0], '/api/remote/box-2/api/system/update');
const r = await A.requestHubCheck('box-2');
assert.equal(r.ok, true); assert.deepEqual(sent[1], ['/api/remote/box-2/api/system/update/check-hub', 'POST', undefined], 'one POST, no body, no query');

// Slice B (#29425): closed refusal surfacing on status reads, hub checks, and relaunch (revoked grant, stale ack, mode_too_low, hub_relaunch_off, Windows local approval)
for (const code of ['revoked', 'collab_revoked', 'access_revoked']) {
    assert.match(A.reasonText(code), /revoked or is no longer allowed/i, `${code} gets closed revocation text`);
}
assert.match(A.reasonText('stale_ack'), /expired or your access changed/i);
assert.match(A.reasonText('owner_only'), /owner.*Launch access/i);
assert.match(A.reasonText('local_approval_needed'), /Windows.*approve/i);
globalThis.fetch = async () => Response.json({ error: '<script>pwn</script>' }, { status: 403 });
const statusRevoked = await A.fetchUpdateStatusChecked('box-2');
assert.equal(statusRevoked.status, null);
assert.equal(statusRevoked.code, 'access_revoked', '403 status read without code falls back to closed access_revoked');
assert.ok(!/<script>/.test(A.reasonText(statusRevoked.code)), 'raw server error text never echoed');
const checkRevoked = await A.requestHubCheck('box-2');
assert.equal(checkRevoked.ok, false);
assert.equal(checkRevoked.code, 'access_revoked', '403 check-hub without code falls back to closed access_revoked');
const relaunchRevoked = await A.requestRelaunch('ack-1', { server: 'box-2' });
assert.equal(relaunchRevoked.ok, false);
assert.equal(relaunchRevoked.code, 'access_revoked', '403 relaunch without code falls back to closed access_revoked');
globalThis.fetch = async () => Response.json({ reason: 'mode_too_low' }, { status: 403 });
assert.equal((await A.fetchUpdateStatusChecked('box-2')).code, 'mode_too_low', '403 status read preserves closed reason');
assert.equal((await A.requestHubCheck('box-2')).code, 'mode_too_low', '403 check-hub reads reason field too');
globalThis.fetch = async () => Response.json({}, { status: 404 });
assert.equal((await A.fetchUpdateStatusChecked('box-2')).code, '', '404 status read leaves code empty for generic fallback');
globalThis.fetch = async () => Response.json({ code: 'stale_ack' }, { status: 409 });
assert.equal((await A.requestRelaunch('ack-1', { server: 'box-2' })).code, 'stale_ack');

// Task #29495 (Hub #380193): relaunch.available=true with absent/empty ack preserves readable dialog status, disables relaunch, never POSTs without ack
for (const badAck of [undefined, '', '   ']) {
    const sMissing = st({ hub_state: 'staged', staged: { version: '2.2.8', verified: true }, relaunch: { available: true, ...(badAck !== undefined ? { ack: badAck } : {}), restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } });
    assert.equal(A.hasRelaunchAck(sMissing), false);
    assert.equal(A.relaunchAckMissing(sMissing), true);
    assert.equal(A.canStart(sMissing), false);
    assert.deepEqual(A.hubUpdateAction(sMissing), {
        kind: 'dialog',
        missingAck: true,
        text: 'Update confirmation unavailable. Check status again shortly.',
    });
}
assert.equal(A.reasonText('missing_ack'), 'Update confirmation unavailable. Check status again shortly.');
let postedWithoutAck = 0;
globalThis.fetch = async () => { postedWithoutAck++; return Response.json({ ok: true }, { status: 202 }); };
for (const badAck of [undefined, '', '   ']) {
    const blocked = await A.requestRelaunch(badAck, { server: 'box-2' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'missing_ack');
}
assert.equal(postedWithoutAck, 0, 'requestRelaunch never sends a POST when ack is absent or blank');
const sValid = st({ hub_state: 'staged', staged: { version: '2.2.8', verified: true }, relaunch: { available: true, ack: 'collab-ack-1', restarts: [] } });
assert.equal(A.hasRelaunchAck(sValid), true);
assert.equal(A.relaunchAckMissing(sValid), false);
assert.equal(A.canStart(sValid), true);
assert.deepEqual(A.hubUpdateAction(sValid), { kind: 'dialog' });
const sWinLocal = A.normalizeStatus({ enabled: true, installed: '2.2.7', state: 'staged', local_install: true, staged: { version: '2.2.8', verified: true }, relaunch: { available: false, reason: 'local_approval_needed', restarts: [] } });
assert.equal(A.relaunchAckMissing(sWinLocal), false);
assert.equal(A.canStart(sWinLocal), true, 'Windows local install does not require a relaunch ack');
console.log('update_hub_action: ok');
