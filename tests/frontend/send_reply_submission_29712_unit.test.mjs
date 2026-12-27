// sendReply (task #29712): a typed answer to a board question carries one submission id per draft. A retry of the same words after an error keeps the id (the server then returns the first
// reply instead of taking a second answer); other words are another draft; a 409 re-reads the list; a sent answer clears its draft.
import assert from 'node:assert/strict';
globalThis.location = { protocol: 'http:', host: 'x', search: '', hash: '', pathname: '/' };
const calls = [];
let reply = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/asks/')) {
    calls.push({ url: u, body: JSON.parse(init.body || '{}') });
    const next = reply.shift() || { status: 200, body: { id: 1 } };
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const L = await import('../../coral-go/pkg/frontend/static/leave_at_once.js');
const ask = { kind: 'ask', id: 7, board: 'team', server: 'local', asker: 'Lead' };

reply = [{ status: 500, body: { error: 'boom' } }, { status: 200, body: { id: 5 } }];
await assert.rejects(L.sendReply(ask, 'Yes'), /Not sent/);
await L.sendReply(ask, 'Yes');
assert.equal(calls.length, 2);
assert.match(calls[0].body.submission_id, /^[A-Za-z0-9_-]{1,64}$/, 'a valid id');
assert.equal(calls[1].body.submission_id, calls[0].body.submission_id, 'the retry of the same words keeps the id');

reply = [{ status: 500, body: { error: 'boom' } }, { status: 200, body: { id: 6 } }];
await assert.rejects(L.sendReply(ask, 'No'), /Not sent/);
await L.sendReply(ask, 'Other words');
assert.notEqual(calls[3].body.submission_id, calls[2].body.submission_id, 'other words are another draft');

await L.sendReply(ask, 'Yes');
assert.notEqual(calls[4].body.submission_id, calls[0].body.submission_id, 'a sent answer clears its draft');

reply = [{ status: 409, body: { code: 'already_answered', error: 'This question was already answered (the first answer stands).' } }];
await assert.rejects(L.sendReply(ask, 'Again'), /already answered/, 'a 409 shows the server sentence');

console.log('send_reply_submission_29712_unit: ok');
