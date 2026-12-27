// sendReply (tasks #29712 & #29725):
// - A typed answer to a board question carries one submission_id per draft.
// - Unchanged retry after an uncertain delivery (5xx, 408, or network failure) keeps the exact submission_id.
// - Editing text OR attachments after an uncertain delivery reconciles against GET /api/operator-asks first:
//   - If already answered/closed, blocks any second POST and auto-posted follow-up, clears uncertain state, refreshes asks, and throws terminal already_answered.
//   - If still open, clears the old attempt and sends the edited draft with a fresh submission_id.
//   - If reconciliation fails, blocks sending and keeps uncertain state intact for the next retry.
import assert from 'node:assert/strict';

globalThis.location = { protocol: 'http:', host: 'x', search: '', hash: '', pathname: '/' };

const calls = [];
let reply = [];
let openAsks = [];
let openAsksFail = false;

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/asks/') || u.includes('/messages')) {
    calls.push({ method: init.method || 'GET', url: u, body: JSON.parse(init.body || '{}') });
    const next = reply.shift() || { status: 200, body: { id: 1 } };
    if (next.throw) throw next.throw;
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
  }
  if (u.includes('/api/operator-asks')) {
    calls.push({ method: init.method || 'GET', url: u });
    if (openAsksFail) return new Response('gateway down', { status: 503 });
    return new Response(JSON.stringify(openAsks), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const L = await import('../../coral-go/pkg/frontend/static/leave_at_once.js');
const ask = { kind: 'ask', id: 7, board: 'team', server: 'local', asker: 'Lead' };
const HEX1 = 'a'.repeat(64);
const HEX2 = 'b'.repeat(64);

// 1. Unchanged retry after 5xx reuses the exact submission_id (no reconcile block) and clears on 200.
calls.length = 0;
openAsks = [ask];
reply = [{ status: 500, body: { error: 'boom' } }, { status: 200, body: { id: 5 } }];
await assert.rejects(L.sendReply(ask, 'Yes'), /Not sent/);
await L.sendReply(ask, 'Yes');
const post1 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post1.length, 2);
assert.match(post1[0].body.submission_id, /^[A-Za-z0-9_-]{1,64}$/, 'a valid id');
assert.equal(post1[1].body.submission_id, post1[0].body.submission_id, 'unchanged retry after 5xx keeps the submission_id');
assert.equal(post1[0].body.expected_round, 0, 'absent ask.round sends expected_round 0');
assert.equal(post1[1].body.expected_round, 0, 'unchanged retry keeps expected_round 0');
const firstId = post1[0].body.submission_id;

// 2. Unchanged retry after network error (fetch throws) also reuses the exact submission_id.
calls.length = 0;
reply = [{ throw: new TypeError('network down') }, { status: 200, body: { id: 6 } }];
await assert.rejects(L.sendReply(ask, 'Yes'), e => e.uncertain === true && /could not reach/i.test(e.message));
await L.sendReply(ask, 'Yes');
const post2 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post2.length, 2);
assert.equal(post2[1].body.submission_id, post2[0].body.submission_id, 'unchanged retry after network throw keeps submission_id');
assert.notEqual(post2[0].body.submission_id, firstId, 'a sent answer clears its draft before a later round');

// 3. Edited text after uncertain failure when server ALREADY answered -> reconciles first, NO duplicate POST, NO auto-post follow-up.
calls.length = 0;
openAsks = []; // server already answered the first attempt
reply = [{ status: 502, body: { error: 'bad gateway' } }];
await assert.rejects(L.sendReply(ask, 'Ship v1'), /Not sent/);
await assert.rejects(
  L.sendReply(ask, 'Ship v1 with extra note'),
  e => e.status === 409 && e.code === 'already_answered' && e.reconciled === true && L.isTerminalAskConflict(e)
);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'no second POST /asks/answer when already answered');
assert.equal(calls.filter(c => c.url.includes('/messages')).length, 0, 'never auto-posts a follow-up to board chat');
assert.ok(calls.some(c => c.url.includes('/api/operator-asks')), 'reconciled against /api/operator-asks before sending');

// 4. Edited text after uncertain failure when ask is STILL OPEN -> reconciles first, then sends edited text with a fresh submission_id.
calls.length = 0;
openAsks = [ask];
reply = [{ status: 500, body: { error: 'boom' } }, { status: 200, body: { id: 8 } }];
await assert.rejects(L.sendReply(ask, 'No'), /Not sent/);
await L.sendReply(ask, 'Other words');
const post4 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post4.length, 2);
assert.notEqual(post4[1].body.submission_id, post4[0].body.submission_id, 'edited draft after confirmed-open reconcile uses a fresh submission_id');
assert.equal(post4[1].body.content, '@Lead Other words');
assert.ok(calls.some(c => c.url.includes('/api/operator-asks')), 'reconciled before minting fresh submission_id');

// 5a. Attachment addition after uncertain failure when server ALREADY answered -> reconciles, blocks duplicate send, zero auto-post.
calls.length = 0;
openAsks = [];
reply = [{ throw: new TypeError('timeout') }];
await assert.rejects(L.sendReply(ask, 'Looks good'), e => e.uncertain === true);
await assert.rejects(
  L.sendReply(ask, `Looks good\n\ncoral://artifacts/${HEX1}`),
  e => e.code === 'already_answered' && e.reconciled === true && L.isTerminalAskConflict(e)
);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'adding an attachment after uncertain failure reconciles before sending');
assert.equal(calls.filter(c => c.url.includes('/messages')).length, 0, 'no auto-post on attachment-edit conflict');

// 5b. Attachment replacement after uncertain failure when ask is STILL OPEN -> reconciles, sends with fresh submission_id.
calls.length = 0;
openAsks = [ask];
reply = [{ status: 503, body: { error: 'unavailable' } }, { status: 200, body: { id: 9 } }];
await assert.rejects(L.sendReply(ask, `See shot\n\ncoral://artifacts/${HEX1}`), /Not sent/);
await L.sendReply(ask, `See shot\n\ncoral://artifacts/${HEX2}`);
const post5b = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post5b.length, 2);
assert.notEqual(post5b[1].body.submission_id, post5b[0].body.submission_id, 'replacing an attachment when still open uses a fresh submission_id');
assert.equal(post5b[1].body.content, `@Lead See shot\n\ncoral://artifacts/${HEX2}`);

// 5c. Attachment removal after uncertain failure when already answered -> reconciles and blocks duplicate send.
calls.length = 0;
openAsks = [];
reply = [{ status: 408, body: { error: 'request timeout' } }];
await assert.rejects(L.sendReply(ask, `See shot\n\ncoral://artifacts/${HEX1}`), /Not sent/);
await assert.rejects(
  L.sendReply(ask, 'See shot'),
  e => e.code === 'already_answered' && e.reconciled === true && L.isTerminalAskConflict(e)
);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'removing an attachment after 408 timeout reconciles before sending');

// 6. Failed reconciliation does NOT blindly send a new submission_id and preserves uncertain state for later retry.
calls.length = 0;
openAsksFail = true;
reply = [{ status: 500, body: { error: 'boom' } }];
await assert.rejects(L.sendReply(ask, 'Draft A'), /Not sent/);
await assert.rejects(L.sendReply(ask, 'Draft B'), e => e.code === 'reconcile_failed' && !L.isTerminalAskConflict(e));
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'failed reconcile never posts edited draft');
// Now reconcile succeeds and shows ask was already answered -> still blocks send!
openAsksFail = false;
openAsks = [];
await assert.rejects(L.sendReply(ask, 'Draft B'), e => e.code === 'already_answered' && e.reconciled === true);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'uncertain state survived failed reconcile and caught already_answered');

// 7. Confirmed 409 already_answered and ask_closed mark terminal conflict and clear state.
for (const [code, msg] of [
  ['already_answered', 'This question was already answered (the first answer stands).'],
  ['ask_closed', 'This question is closed.'],
]) {
  calls.length = 0;
  reply = [{ status: 409, body: { code, error: msg } }];
  await assert.rejects(
    L.sendReply(ask, 'Again'),
    e => e.status === 409 && e.code === code && L.isTerminalAskConflict(e) && e.message.includes(msg)
  );
}

// 8. Pre-write / unsupported-receiver refusals (400, 422, 501, non-terminal 409) do NOT mark uncertain delivery or terminal closed round.
for (const [status, body] of [
  [400, { error: 'bad input' }],
  [422, { code: 'unsupported_receiver', error: 'receiver needs an upgrade before sending' }],
  [501, { code: 'unsupported_receiver', error: 'receiver does not support board_ask_submission/1' }],
  [409, { code: 'unsupported_receiver', error: 'receiver lacks board_ask_submission/1' }],
]) {
  calls.length = 0;
  openAsks = [];
  reply = [{ status, body }, { status: 200, body: { id: 10 } }];
  await assert.rejects(
    L.sendReply(ask, 'Before edit'),
    e => e.status === status && !e.uncertain && !L.isTerminalAskConflict(e)
  );
  await L.sendReply(ask, 'After edit');
  assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 2, `pre-write HTTP ${status} does not trigger uncertain reconcile`);
}

// 9. Remote Hub server routes reconcile to /api/remote/<server>/api/operator-asks.
const remoteAsk = { kind: 'ask', id: 19, board: 'team', server: 'srv-west', asker: 'Lead' };
calls.length = 0;
openAsks = [];
reply = [{ status: 504, body: { error: 'gateway timeout' } }];
await assert.rejects(L.sendReply(remoteAsk, 'First'), /Not sent/);
await assert.rejects(
  L.sendReply(remoteAsk, 'Edited'),
  e => e.code === 'already_answered' && e.reconciled === true
);
assert.ok(
  calls.some(c => c.url.includes('/srv-west/api/operator-asks')),
  `remote ask reconciles against its own computer via server proxy (got: ${calls.map(c => c.url).join(', ')})`
);

// 10. Explicit ask.round is sent as expected_round and retained across unchanged uncertain retries.
const askRound3 = { kind: 'ask', id: 21, board: 'team', server: 'local', asker: 'Lead', round: 3 };
calls.length = 0;
openAsks = [askRound3];
reply = [{ status: 502, body: { error: 'bad gateway' } }, { status: 200, body: { id: 11 } }];
await assert.rejects(L.sendReply(askRound3, 'Round three reply'), /Not sent/);
await L.sendReply(askRound3, 'Round three reply');
const post10 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post10.length, 2);
assert.equal(post10[0].body.expected_round, 3, 'initial send carries ask.round');
assert.equal(post10[1].body.expected_round, 3, 'unchanged retry retains original expected_round');
assert.equal(post10[1].body.submission_id, post10[0].body.submission_id, 'unchanged retry reuses submission_id');

// 11. 409 stale_round on pruned unchanged retry after reopen is a terminal conflict.
const askStale = { kind: 'ask', id: 22, board: 'team', server: 'local', asker: 'Lead' };
calls.length = 0;
reply = [
  { status: 502, body: { error: 'bad gateway' } },
  { status: 409, body: { code: 'stale_round', error: 'This question was reopened after your earlier reply.' } },
];
await assert.rejects(L.sendReply(askStale, 'Earlier reply'), /Not sent/);
await assert.rejects(
  L.sendReply(askStale, 'Earlier reply'),
  e => e.status === 409 && e.code === 'stale_round' && L.isTerminalAskConflict(e)
);
const post11 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post11.length, 2);
assert.equal(post11[0].body.expected_round, 0);
assert.equal(post11[1].body.expected_round, 0);
assert.equal(post11[1].body.submission_id, post11[0].body.submission_id);

// 12. Hub #384314: edited draft (text or attachment) reconciling to an open NEWER round (liveAsk.round > originalRound)
// retains original round, sends ZERO automatic POST into the newer round, and requires explicit confirmAskNewRound before sending.
const askNewer = { kind: 'ask', id: 23, board: 'team', server: 'local', asker: 'Lead', round: 1 };
calls.length = 0;
openAsks = [{ ...askNewer, round: 2 }];
reply = [{ status: 502, body: { error: 'bad gateway' } }, { status: 200, body: { id: 12 } }];
await assert.rejects(L.sendReply(askNewer, 'Draft v1'), /Not sent/);
await assert.rejects(
  L.sendReply(askNewer, `Draft v2\n\ncoral://artifacts/${HEX1}`),
  e => e.status === 409 && e.code === 'newer_round_open' && e.requiresConfirmation === true && e.originalRound === 1 && e.liveRound === 2 && !L.isTerminalAskConflict(e)
);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'zero automatic POST into newer round');
assert.equal(calls.filter(c => c.url.includes('/messages')).length, 0, 'zero auto-post to board chat');
assert.equal(askNewer.round, 1, 'original round retained before explicit confirmation');
// Unconfirmed follow-up edit STILL refuses without writing into the newer round.
await assert.rejects(
  L.sendReply(askNewer, 'Draft v3 unconfirmed'),
  e => e.code === 'newer_round_open' && e.originalRound === 1 && e.liveRound === 2
);
assert.equal(calls.filter(c => c.url.includes('/asks/')).length, 1, 'still zero POST before explicit confirmation');
// Explicit confirmation advances round to 2 and mints a fresh submission_id.
L.confirmAskNewRound(askNewer, 2);
assert.equal(askNewer.round, 2, 'explicit confirmation advances round');
await L.sendReply(askNewer, `Draft v2\n\ncoral://artifacts/${HEX1}`);
const post12 = calls.filter(c => c.url.includes('/asks/'));
assert.equal(post12.length, 2, 'confirmed fresh answer posts once');
assert.equal(post12[0].body.expected_round, 1, 'first attempt carried original round 1');
assert.equal(post12[1].body.expected_round, 2, 'confirmed fresh answer carries new round 2');
assert.notEqual(post12[1].body.submission_id, post12[0].body.submission_id, 'confirmed fresh answer mints a fresh submission_id');

console.log('send_reply_submission_29712_unit: ok');
