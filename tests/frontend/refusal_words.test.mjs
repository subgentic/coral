// Task #26010: a refused request never shows a raw code. refusal_words.js gives a code it knows its plain sentence, a code it does not know the general words, and keeps a sentence the server wrote.
// The callers (review drafts, review save, Needs you asks, ask dismissal, the JSON request helper) use it for the text of the error they throw. Run: node refusal_words.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { plainReason, isCode, refusedError } = await importUi('refusal_words');

assert.equal(isCode('operator_only'), true);
assert.equal(isCode('forbidden'), false, 'a lone word is a sentence');
assert.equal(isCode('The computer refused it.'), false);
for (const code of ['operator_only', 'owner_only', 'hub_owner_stamp_refused']) {
    for (const body of [{ code }, { error: code }, { code, message: code }, { code, error: 'HTTP 403' }, { code, message: 'HTTP 403 Forbidden', error: code }]) { // (b) a code alone, (c) a raw code or HTTP status as the message: the code's words
        const t = plainReason(body, 403);
        assert.ok(t.includes(' ') && !t.includes(code), `${code}: plain words, not the code (${t})`);
    }
}
assert.equal(plainReason({ error: 'some_new_code' }, 409), 'Not done (HTTP 409).', 'an unknown code gets the general words');
assert.equal(plainReason({ code: 'some_new_code' }, 500, 'Could not save (HTTP 500).'), 'Could not save (HTTP 500).');
assert.equal(plainReason({ error: 'Name is taken.' }, 409), 'Name is taken.', "the server's own sentence stays");
assert.equal(plainReason({ message: 'Try later.', error: 'busy_now' }, 503), 'Try later.');
assert.equal(plainReason(null, 502), 'Not done (HTTP 502).');

// the callers: each throws the plain words for a refusal that came as a code
const json = (d, status) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async () => json({ error: 'hub_owner_stamp_refused' }, 403);
const api = await importUi('artifact_review_drafts_api');
await assert.rejects(api.readDrafts('a'.repeat(64), 'local', ''), e => { assert.ok(!/hub_owner_stamp_refused/.test(e.message) && /out of date/.test(e.message), e.message); assert.equal(e.code, 'hub_owner_stamp_refused'); return true; });
const jr = await importUi('json_requests');
await assert.rejects(jr.requestJson('POST', '/api/x', {}), e => { assert.ok(!/hub_owner_stamp_refused/.test(e.message), e.message); return true; });
// Needs you's ask buttons throw refusedError(resp): the plain words, the code on .code; a body that is not JSON gets the general words
const e1 = await refusedError(json({ code: 'operator_only' }, 403));
assert.ok(!/operator_only/.test(e1.message) && /not approved/.test(e1.message) && e1.code === 'operator_only', e1.message);
// (a) task #26042: a code with the server's own sentence shows the sentence, which says more than the code's words; the code stays on .code
for (const body of [{ code: 'owner_only', error: 'This Hub is not approved to read comments on this computer.' }, { code: 'operator_only', message: 'This Hub is not approved to read comments on this computer.', error: 'operator_only' }, { error: 'owner_only', message: 'This Hub is not approved to read comments on this computer.' }]) {
    assert.equal(plainReason(body, 403), 'This Hub is not approved to read comments on this computer.', JSON.stringify(body));
}
const e3 = await refusedError(json({ code: 'owner_only', error: 'Only the person who linked it can remove it.' }, 403));
assert.equal(e3.message, 'Only the person who linked it can remove it.'); assert.equal(e3.code, 'owner_only');
// task #26065: a remote server's sentence is shown at most 300 characters long, cut with an ellipsis (a long one, or one of emoji, is not split mid-character)
const long = 'Refused: ' + 'word '.repeat(200);
const cut = plainReason({ error: long }, 403);
assert.ok([...cut].length <= 300 && cut.endsWith('\u2026') && long.startsWith(cut.slice(0, -1).trimEnd()), JSON.stringify(cut.length));
const wide = plainReason({ message: '\u{1F600}'.repeat(400) }, 403);
assert.ok([...wide].length <= 300 && wide.endsWith('\u2026') && !/[\uD800-\uDBFF]\u2026$/.test(wide), wide.length);
assert.equal(plainReason({ error: 'x'.repeat(300) }, 403), 'x'.repeat(300), 'exactly 300 stays whole');
assert.ok((await refusedError(json({ code: 'owner_only', error: long }, 403))).message.length <= 300);
const e2 = await refusedError(new Response('<html>', { status: 502 }));
assert.equal(e2.message, 'Not done (HTTP 502).'); assert.equal(e2.code, undefined);
console.log('refusal_words: ok');
process.exit(0);
