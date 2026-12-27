// Task #29667 / #29671 (Hub #383130, #383168): the Node WebCrypto check of the pairing completion vectors. It reads the SAME bytes as the Go test (coral-go/internal/devicekey/testdata/pair_bind_vectors.json) and uses
// the one browser rule in helpers/pair_bind_verify.js (HKDF for the keys, subtle.verify for every comparison, never === on a MAC). The real Chrome run of the same rule is pair_bind_browser.test.js.
// The output names cases and verdicts only: no secret, key, computer or person is logged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PB = require('./helpers/pair_bind_verify.js');
const raw = readFileSync(new URL('../../coral-go/internal/devicekey/testdata/pair_bind_vectors.json', import.meta.url));
const V = JSON.parse(raw.toString('utf8'));
const R = PB.make(V.spec);
const unhex = PB.hex;

let n = 0;
for (const c of V.cases) {
    assert.deepEqual(await R.verifyAnswer(c.browser, c.answer), c.expected_verify, c.name);
    const i = R.inputs(c.browser);
    assert.ok(await R.verifyMac(await R.key(i.secret, R.INFO.reply, 'verify'), unhex(c.hex.reply_mac), R.replyData(i)), `${c.name}: hex reply_mac`);
    n++;
}
const byName = Object.fromEntries(V.cases.map((c) => [c.name, c.expected_verify]));
assert.equal(V.cases.filter((c) => c.expected_verify.pin_person).length, 1, 'only the positive case pins a person');
assert.equal(byName.positive_person_a.dedicated_path, 'pin');
for (const c of V.cases) assert.equal(c.expected_verify.dedicated_path === 'pin', c.expected_verify.pin_person, c.name);
for (const name of ['noncanonical_trailing_bits_reply_mac', 'noncanonical_trailing_bits_bind_mac', 'noncanonical_trailing_bits_person_commit', 'padded_person_commit', 'line_break_in_bind_mac']) assert.equal(byName[name].pin_person, false, name);
for (const name of ['label_mismatch_unbound', 'unbound_guest', 'legacy_already_listed_key', 'unstamped_pairing', 'v1_compat_answer']) assert.ok(byName[name].pin_label_only && !byName[name].pin_person && byName[name].dedicated_path === 'refuse', name);
for (const c of V.cases) { // a real connector link and the real computer id: the hash of the computer key
    assert.match(c.browser.link, /^lnk-[0-9a-f]{8}$/, c.name);
    const h = createHash('sha256').update(unhex(c.browser.computer_pub_hex)).digest('base64url');
    assert.equal(c.browser.computer, h, `${c.name}: computer id`);
}

for (const c of V.cases) { // the hex of the correct values are real MACs of the case's own inputs
    if (c.hex.bind_mac === '') continue;
    const i = R.inputs(c.browser);
    assert.ok(await R.verifyMac(await R.key(i.secret, R.INFO.bind, 'verify'), unhex(c.hex.bind_mac), R.bindData(i, c.hex.person_commit !== '', unhex(c.hex.person_commit))), `${c.name}: hex bind_mac`);
}
for (const p of V.encoding_pairs) {
    const base = V.cases.find((c) => c.name === 'positive_person_a').browser;
    const mk = async (side) => {
        const i = R.inputs(base);
        i.userCode = unhex(side.user_code_hex);
        i.link = unhex(side.link_hex);
        const commit = side.person_bound ? await R.sign(i, R.INFO.person, R.personData(i)) : new Uint8Array(0);
        assert.ok(await R.verifyMac(await R.key(i.secret, R.INFO.bind, 'verify'), unhex(side.bind_mac_hex), R.bindData(i, side.person_bound, commit)), `${p.name}: stored bind_mac`);
        return unhex(side.bind_mac_hex);
    };
    const [a, b] = [await mk(p.A), await mk(p.B)];
    assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0, p.expected_distinct, p.name);
}
for (const r of V.refusals) {
    let err = null;
    try { R.personData(R.inputs(r.browser)); } catch (e) { err = e; }
    assert.ok(err instanceof R.Size, r.name);
}
assert.ok(V.allow_snapshots.find((s) => s.name === 'consistent_allow_snapshot').expected_person_bound === true);
assert.equal(V.allow_snapshots.filter((s) => s.expected_person_bound).length, 1);
for (const q of V.sequences) assert.ok(q.steps.some((s) => s.op === 'poll'), q.name);

// a strict reader on its own: the three auth values in the three non-canonical spellings
const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; // the next character: the same 32 bytes to a lax reader, non-zero trailing bits
const good = V.cases.find((c) => c.name === 'positive_person_a').answer.bind_mac;
assert.notEqual(PB.mac32(good), null);
for (const bad of [good + '=', good.slice(0, 10) + '\n' + good.slice(10), good.slice(0, -1) + ALPHA[ALPHA.indexOf(good.at(-1)) + 1], good.slice(0, 42), good + 'A', '']) assert.equal(PB.mac32(bad), null);

const digest = createHash('sha256').update(raw).digest('hex');
console.log(`pair_bind_vectors webcrypto (node): ok, ${n} cases, ${V.encoding_pairs.length} pairs, ${V.refusals.length} refusals, ${V.allow_snapshots.length} snapshots, ${V.sequences.length} sequences, sha256 ${digest}`);
