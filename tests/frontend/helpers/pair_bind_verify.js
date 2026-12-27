// Task #29671 (rev 2 of #29665, Hub #383168): the browser's rule for the pairing completion signal, with WebCrypto only. One file, two homes: Node (tests/frontend/pair_bind_vectors.test.mjs) and a real Chrome page
// (pair_bind_browser.test.js evaluates this same source in the page). Every MAC is checked with crypto.subtle.verify, never with === or a string compare, and each of the three auth values is read only in canonical
// base64url (no padding, no line break, no non-zero trailing bits) and exactly 32 bytes. Nothing here is shipped: the Hub's page has its own copy of the rule, held to the same vectors.
(function (root) {
    const subtle = root.crypto.subtle;
    const enc = new TextEncoder();
    const hex = (s) => (s === '' ? new Uint8Array(0) : Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16)));
    const toB64u = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    function b64u(s) { // canonical only: the alphabet, no padding or line break, and the same text again when encoded; null otherwise
        if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) return null;
        let bin;
        try { bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)); } catch { return null; }
        const out = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return toB64u(out) === s ? out : null;
    }
    const mac32 = (s) => { const b = b64u(s); return b && b.length === 32 ? b : null; };
    const cat = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
    const lp = (b) => cat(Uint8Array.of(b.length >> 8, b.length & 255), b);

    class Size extends Error {}
    async function key(secret, info, usage) {
        const ikm = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
        const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }, ikm, 256);
        return subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
    }
    const verifyMac = async (k, mac, data) => (mac instanceof Uint8Array) && mac.length === 32 && subtle.verify('HMAC', k, mac, data);
    const validPerson = (p) => typeof p === 'string' && /^hub-person-v1-[0-9a-f]{32}$/.test(p);

    function inputs(b) {
        const i = { secret: hex(b.secret_hex), userCode: enc.encode(b.user_code), pk: hex(b.pk_hex), cpub: hex(b.computer_pub_hex), computer: enc.encode(b.computer), link: enc.encode(b.link), person: b.expected_hub_person };
        if (i.secret.length !== 16 || i.pk.length !== 65 || i.cpub.length !== 32 || i.userCode.length > 0xffff || i.computer.length > 0xffff || i.link.length > 0xffff) throw new Size('size');
        return i;
    }

    function make(spec) {
        const INFO = { reply: spec.reply_key, bind: spec.bind_key, person: spec.person_key };
        const personTag = spec.person_commit.match(/'([^']+)'/)[1];
        const bindTag = spec.bind_mac.match(/'([^']+)'/)[1];
        const common = (i) => cat(lp(i.userCode), i.pk, i.cpub, lp(i.computer), lp(i.link));
        const replyData = (i) => cat(enc.encode('v1\0'), i.userCode, Uint8Array.of(0), i.pk, Uint8Array.of(0), i.cpub);
        const personData = (i) => { if (!validPerson(i.person)) throw new Size('person'); return cat(enc.encode(personTag), common(i), enc.encode(i.person)); };
        const bindData = (i, bit, commit) => cat(enc.encode(bindTag), common(i), Uint8Array.of(bit ? 1 : 0), lp(commit));

        // the browser's rule: every MAC is recomputed from the browser's own values and checked with subtle.verify
        async function verifyAnswer(b, a) {
            const i = inputs(b);
            const v = { reply_mac: false, bind_mac: false, person_commit: null, pin_person: false, pin_label_only: false, dedicated_path: 'refuse' };
            const rep = mac32(a.reply_mac);
            v.reply_mac = rep !== null && await verifyMac(await key(i.secret, INFO.reply, 'verify'), rep, replyData(i));
            const legacy = a.link === undefined && a.person_bound === undefined && a.bind_mac === undefined && a.person_commit === undefined;
            if (a.computer !== b.computer || a.link !== b.link || typeof a.person_bound !== 'boolean' || typeof a.bind_mac !== 'string') {
                v.pin_label_only = v.reply_mac && a.computer === b.computer && legacy;
                return v;
            }
            let commit = new Uint8Array(0);
            if (a.person_commit !== undefined) {
                commit = mac32(a.person_commit);
                if (commit === null) return v;
            }
            if (a.person_bound !== (a.person_commit !== undefined)) return v; // true needs a commitment, false carries none
            const bm = mac32(a.bind_mac);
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

        // The dedicated person-bound path: a reply that does not verify as bound creates or replaces NO pin and only counts a refusal. A legacy label-only pin never enables name editing.
        function applyDedicated(store, b, verdict) {
            if (verdict.dedicated_path === 'pin') store.pins[b.computer + ' ' + b.link] = { computer: b.computer, link: b.link, expected_hub_person: b.expected_hub_person };
            else store.refusals += 1;
            return store;
        }

        const sign = async (i, info, data) => new Uint8Array(await subtle.sign('HMAC', await key(i.secret, info, 'sign'), data)); // only to rebuild the pairs
        return { verifyAnswer, applyDedicated, inputs, replyData, bindData, personData, key, verifyMac, sign, INFO, Size };
    }
    const api = { make, hex, b64u, mac32, Size };
    if (typeof module === 'object' && module.exports) module.exports = api; else root.PairBind = api;
})(typeof globalThis === 'object' ? globalThis : this);
