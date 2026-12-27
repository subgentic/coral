// Task #29667 (Hub #383130): the browser-side reference for the pairing completion vectors of rev 2 (#29665). FIXTURE ONLY: nothing here is shipped, nothing calls it.
// It reads the SAME bytes as the Go test (coral-go/internal/devicekey/testdata/pair_bind_vectors.json) and checks them with WebCrypto only: HKDF for the keys, HMAC `verify` for every
// comparison (never === on a MAC). The output prints names and verdicts only: no secret, key, computer or person is logged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const FILE = new URL('../../coral-go/internal/devicekey/testdata/pair_bind_vectors.json', import.meta.url);
const raw = readFileSync(FILE);
const V = JSON.parse(raw.toString('utf8'));
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();

const hex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
const unhex = (s) => (s === '' ? new Uint8Array(0) : hex(s));
function b64u(s) { // strict base64url, no padding; null when it is anything else
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
    return new Uint8Array(Buffer.from(s, 'base64url'));
}
const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const lp = (b) => cat(Uint8Array.of(b.length >> 8, b.length & 255), b);

class Size extends Error {}
async function key(secret, info, usage) {
    const ikm = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }, ikm, 256);
    return subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}
const verifyMac = async (k, mac, data) => (mac instanceof Uint8Array) && mac.length === 32 && subtle.verify('HMAC', k, mac, data);
const validPerson = (p) => /^hub-person-v1-[0-9a-f]{32}$/.test(p);

function inputs(b) {
    const i = { secret: unhex(b.secret_hex), userCode: enc.encode(b.user_code), pk: unhex(b.pk_hex), cpub: unhex(b.computer_pub_hex), computer: enc.encode(b.computer), link: enc.encode(b.link), person: b.expected_hub_person };
    if (i.secret.length !== 16 || i.pk.length !== 65 || i.cpub.length !== 32 || i.userCode.length > 0xffff || i.computer.length > 0xffff || i.link.length > 0xffff) throw new Size('size');
    return i;
}
const common = (i) => cat(lp(i.userCode), i.pk, i.cpub, lp(i.computer), lp(i.link));
const replyData = (i) => cat(enc.encode('v1\0'), i.userCode, Uint8Array.of(0), i.pk, Uint8Array.of(0), i.cpub);
function personData(i) {
    if (!validPerson(i.person)) throw new Size('person');
    return cat(enc.encode(V.spec.person_commit.match(/'([^']+)'/)[1]), common(i), enc.encode(i.person));
}
const bindData = (i, bit, commit) => cat(enc.encode(V.spec.bind_mac.match(/'([^']+)'/)[1]), common(i), Uint8Array.of(bit ? 1 : 0), lp(commit));

const INFO = { reply: V.spec.reply_key, bind: V.spec.bind_key, person: V.spec.person_key };

// the browser's rule: every MAC is recomputed from the browser's own values and checked with subtle.verify
async function verifyAnswer(b, a) {
    const i = inputs(b);
    const v = { reply_mac: false, bind_mac: false, person_commit: null, pin_person: false, pin_label_only: false, dedicated_path: 'refuse' };
    const rep = b64u(a.reply_mac);
    v.reply_mac = rep !== null && await verifyMac(await key(i.secret, INFO.reply, 'verify'), rep, replyData(i));
    const legacy = a.link === undefined && a.person_bound === undefined && a.bind_mac === undefined && a.person_commit === undefined;
    if (a.computer !== b.computer || a.link !== b.link || typeof a.person_bound !== 'boolean' || typeof a.bind_mac !== 'string') {
        v.pin_label_only = v.reply_mac && a.computer === b.computer && legacy;
        return v;
    }
    let commit = new Uint8Array(0);
    if (a.person_commit !== undefined) {
        commit = b64u(a.person_commit);
        if (commit === null || commit.length !== 32) return v;
    }
    if (a.person_bound !== (a.person_commit !== undefined)) return v; // true needs a commitment, false carries none
    const bm = b64u(a.bind_mac);
    v.bind_mac = bm !== null && await verifyMac(await key(i.secret, INFO.bind, 'verify'), bm, bindData(i, a.person_bound, commit));
    if (a.person_bound) {
        let ok = false;
        try { ok = await verifyMac(await key(i.secret, INFO.person, 'verify'), commit, personData(i)); } catch (e) { if (!(e instanceof Size)) throw e; }
        v.person_commit = ok;
    }
    v.pin_person = v.reply_mac && v.bind_mac && a.person_bound && v.person_commit === true;
    v.pin_label_only = v.reply_mac && v.bind_mac && !a.person_bound;
    v.dedicated_path = v.pin_person ? 'pin' : 'refuse';
    return v;
}

const sign = async (i, info, data) => new Uint8Array(await subtle.sign('HMAC', await key(i.secret, info, 'sign'), data)); // only to rebuild the pairs

let n = 0;
for (const c of V.cases) {
    assert.deepEqual(await verifyAnswer(c.browser, c.answer), c.expected_verify, c.name);
    // the hex form of the correct values is the same MAC as the case's own recomputation (verified, not compared)
    const i = inputs(c.browser);
    assert.ok(await verifyMac(await key(i.secret, INFO.reply, 'verify'), unhex(c.hex.reply_mac), replyData(i)), `${c.name}: hex reply_mac`);
    n++;
}
const byName = Object.fromEntries(V.cases.map((c) => [c.name, c.expected_verify]));
assert.equal(V.cases.filter((c) => c.expected_verify.pin_person).length, 1, 'only the positive case pins a person');
assert.equal(byName.positive_person_a.dedicated_path, 'pin');
for (const c of V.cases) assert.equal(c.expected_verify.dedicated_path === 'pin', c.expected_verify.pin_person, c.name);
for (const name of ['label_mismatch_unbound', 'unbound_guest', 'legacy_already_listed_key', 'unstamped_pairing', 'v1_compat_answer']) assert.ok(byName[name].pin_label_only && !byName[name].pin_person && byName[name].dedicated_path === 'refuse', name);

// the correct values of every case in hex are real MACs of the case's own inputs
for (const c of V.cases) {
    if (c.hex.bind_mac === '') continue;
    const i = inputs(c.browser);
    const bit = c.hex.person_commit !== '';
    assert.ok(await verifyMac(await key(i.secret, INFO.bind, 'verify'), unhex(c.hex.bind_mac), bindData(i, bit, unhex(c.hex.person_commit))), `${c.name}: hex bind_mac`);
}

for (const p of V.encoding_pairs) {
    const base = V.cases.find((c) => c.name === 'positive_person_a').browser;
    const mk = async (side) => {
        const i = inputs(base);
        i.userCode = unhex(side.user_code_hex);
        i.link = unhex(side.link_hex);
        let commit = new Uint8Array(0);
        if (side.person_bound) commit = await sign(i, INFO.person, personData(i));
        assert.ok(await verifyMac(await key(i.secret, INFO.bind, 'verify'), unhex(side.bind_mac_hex), bindData(i, side.person_bound, commit)), `${p.name}: stored bind_mac`);
        return unhex(side.bind_mac_hex);
    };
    const [a, b] = [await mk(p.A), await mk(p.B)];
    assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0, p.expected_distinct, p.name);
}

for (const r of V.refusals) {
    let err = null;
    try { const i = inputs(r.browser); personData(i); } catch (e) { err = e; }
    assert.ok(err instanceof Size, r.name);
}

// the Allow snapshot and the read-once sequences are Coral-side rules; the browser only needs to know their expected outcomes are the ones the file states
assert.ok(V.allow_snapshots.find((s) => s.name === 'consistent_allow_snapshot').expected_person_bound === true);
assert.equal(V.allow_snapshots.filter((s) => s.expected_person_bound).length, 1);
for (const q of V.sequences) assert.ok(q.steps.some((s) => s.op === 'poll'), q.name);

const digest = createHash('sha256').update(raw).digest('hex');
console.log(`pair_bind_vectors webcrypto: ok, ${n} cases, ${V.encoding_pairs.length} pairs, ${V.refusals.length} refusals, ${V.allow_snapshots.length} snapshots, ${V.sequences.length} sequences, sha256 ${digest}`);
