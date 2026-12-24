// A full saved list (task #25967): Coral's own 409 and the Hub's 409 {"error":"saved_full"} both read as one plain line with the store's cap; any other answer keeps its own words.
//   node saved_full.test.mjs
import assert from 'node:assert/strict';

const calls = [];
const m = await import('../../coral-go/pkg/frontend/static/saved_full.js');
const line = 'Your saved list is full (2000). Remove some to save more.';
assert.equal(m.SAVED_MAX, 2000);
assert.equal(m.SAVED_FULL, line);
const e = m.fullError();
assert.ok(e instanceof Error && e.plain === line && e.message === line, 'a plain error with the line');

// saved_marks.js's save(): what a refused POST throws, for each answer
const src = (await import('node:fs')).readFileSync(new URL('../../coral-go/pkg/frontend/static/saved_marks.js', import.meta.url), 'utf8');
const body = src.slice(src.indexOf('async function save('), src.indexOf('\n}\n', src.indexOf('async function save(')) + 2);
const importOnce = async spec => { calls.push(spec); assert.equal(spec, './saved_full.js'); return m; };
const { plainReason } = await import('../../coral-go/pkg/frontend/static/refusal_words.js');
const reasonOf = async (data, fallback) => plainReason(data, 0, fallback); // request_json.js's, without its lazy load
const make = new Function('serverFetch', 'importOnce', 'validSavedItem', 'setFor', 'reasonOf', `${body}; return save;`);
const refuse = (status, out) => make(async () => ({ ok: false, status, json: async () => out }), importOnce, () => true, async () => ({ items: new Map() }), reasonOf);
const thrown = async (status, out) => { try { await refuse(status, out)({ server: 'local' }, 'k', {}); } catch (err) { return err; } assert.fail('no error'); };

for (const [what, out] of [["Coral's own 409", { error: 'at most 2000 messages can be saved; remove some first' }], ["the Hub's 409 saved_full", { error: 'saved_full' }]]) {
    const err = await thrown(409, out);
    assert.equal(err.message, line, what);
    assert.equal(err.plain, line, `${what}: shown alone`);
}
const other = await thrown(500, { error: 'could not save the message' });
assert.equal(other.message, 'could not save the message', 'another refusal keeps its words');
// A code is never shown as it is (task #28946).
const coded = await thrown(403, { error: 'operator_only' });
assert.doesNotMatch(coded.message, /operator_only/, 'a refusal code is shown as plain words');
assert.ok(!other.plain, 'and its "Could not save the message:" prefix');
assert.deepEqual(calls, ['./saved_full.js', './saved_full.js'], 'saved_full.js is loaded only for a 409');
console.log('saved_full: ok');
