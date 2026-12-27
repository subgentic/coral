// Task #29671 (Hub #383168): the pairing completion rule in a REAL Chrome page. The page runs helpers/pair_bind_verify.js (WebCrypto: crypto.subtle HKDF and crypto.subtle.verify, never === on a MAC) over the
// exact bytes of coral-go/internal/devicekey/testdata/pair_bind_vectors.json, and a pin store that models the dedicated person-bound path: a reply that is missing, inconsistent, unbound, for another person, has an
// invalid MAC or a non-canonical base64url creates or replaces NO pin (only a refusal is counted); a valid person_bound:true reply with all three MACs creates or updates it. Run through run_cdp_suites.mjs.
// Names and verdicts only are printed: no secret, key, computer or person.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { connect } = require('./agent_view_harness');

const FILE = path.join(__dirname, '../../coral-go/internal/devicekey/testdata/pair_bind_vectors.json');
const HELPER = fs.readFileSync(path.join(__dirname, 'helpers/pair_bind_verify.js'), 'utf8');

(async () => {
    const raw = fs.readFileSync(FILE);
    const V = JSON.parse(raw.toString('utf8'));
    const { client, Page, ev } = await connect();
    try {
        await Page.enable();
        await Page.navigate({ url: process.env.CORAL_TEST_URL });
        await Page.loadEventFired();
        const world = await ev('JSON.stringify({ secure: window.isSecureContext, subtle: typeof crypto.subtle.verify, ua: navigator.userAgent.split(" ").pop() })');
        const w = JSON.parse(world);
        assert.equal(w.secure, true, 'the page is a secure context, so crypto.subtle exists');
        assert.equal(w.subtle, 'function');
        await ev(HELPER); // defines window.PairBind in the page

        const out = JSON.parse(await ev(`(async () => {
            const V = ${JSON.stringify(V)};
            const R = PairBind.make(V.spec);
            const res = [];
            for (const c of V.cases) {
                const verdict = await R.verifyAnswer(c.browser, c.answer);
                const key = c.browser.computer + ' ' + c.browser.link;
                const old = { computer: c.browser.computer, link: c.browser.link, expected_hub_person: 'hub-person-v1-ffeeddccbbaa99887766554433221100' };
                const store = R.applyDedicated({ pins: { [key]: old }, refusals: 0 }, c.browser, verdict);
                const empty = R.applyDedicated({ pins: {}, refusals: 0 }, c.browser, verdict);
                res.push({ name: c.name, verdict, kept: JSON.stringify(store.pins[key]) === JSON.stringify(old), refusals: store.refusals, created: Object.keys(empty.pins).length, newPerson: store.pins[key] && store.pins[key].expected_hub_person });
            }
            const strict = {};
            const good = V.cases.find(c => c.name === 'positive_person_a').answer.bind_mac;
            strict.good = PairBind.mac32(good) !== null;
            strict.padded = PairBind.mac32(good + '=') === null;
            strict.newline = PairBind.mac32(good.slice(0, 10) + '\\n' + good.slice(10)) === null;
            strict.trailing = PairBind.mac32(good.slice(0, -1) + 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[ 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(good.at(-1)) + 1]) === null;
            return JSON.stringify({ res, strict });
        })()`));

        let pinned = 0, refused = 0;
        for (const r of out.res) {
            const c = V.cases.find((x) => x.name === r.name);
            assert.deepEqual(r.verdict, c.expected_verify, `${r.name}: the same verdict as the Go reference`);
            if (c.expected_verify.dedicated_path === 'pin') {
                pinned++;
                assert.equal(r.kept, false, `${r.name}: the valid reply updates the pin`);
                assert.equal(r.newPerson, c.browser.expected_hub_person, r.name);
                assert.equal(r.created, 1, `${r.name}: and creates one when there was none`);
                assert.equal(r.refusals, 0, r.name);
            } else {
                refused++;
                assert.equal(r.kept, true, `${r.name}: an existing pin is not replaced`);
                assert.equal(r.created, 0, `${r.name}: nothing is created`);
                assert.equal(r.refusals, 1, `${r.name}: only the refusal is counted`);
            }
        }
        assert.equal(pinned, 1, 'only the positive case updates a pin');
        assert.ok(refused >= 18, `${refused} refusals`);
        assert.deepEqual(out.strict, { good: true, padded: true, newline: true, trailing: true });
        const digest = crypto.createHash('sha256').update(raw).digest('hex');
        console.log(`pair_bind_vectors real chrome (${w.ua}): ok, ${out.res.length} cases, ${pinned} pin updated, ${refused} refused without a pin change, sha256 ${digest}`);
    } finally {
        try { await client.close(); } catch { /* done */ }
    }
})().catch((e) => { console.error(e); process.exit(1); });
