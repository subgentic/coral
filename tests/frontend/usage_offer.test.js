// Unit test for the usage statistics question (task #25263): asked once per install, never on a browser's first visit, never with the alert offer, and the answer is saved as telemetry_consent.
//   node usage_offer.test.js
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM } = require('jsdom');

(async () => {
    const dir = path.resolve(__dirname, '../../coral-go/pkg/frontend/static');
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8450/', pretendToBeVisual: true });
    for (const k of ['window', 'document', 'localStorage', 'navigator']) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    for (const k of ['MutationObserver', 'HTMLElement', 'Node', 'getComputedStyle', 'Event']) if (dom.window[k]) Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    const observers = [];
    globalThis.ResizeObserver = class {
        constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
        observe(target) { this.target = target; this.callback(); }
        disconnect() { this.disconnected = true; }
    };
    let privacy = { telemetry_consent: '', telemetry_env_disabled: false }, putOK = true;
    const puts = [];
    globalThis.fetch = async (url, opts = {}) => {
        if (String(url).startsWith('/api/system/privacy')) return { ok: true, json: async () => ({ ...privacy }) };
        if (url === '/api/settings' && opts.method === 'PUT') { puts.push(JSON.parse(opts.body)); return { ok: putOK, json: async () => ({}) }; }
        return { ok: false, json: async () => ({}) };
    };
    class FakeNotification { static get permission() { return 'default'; } static async requestPermission() { return 'default'; } }
    for (const o of [globalThis, dom.window]) Object.defineProperty(o, 'Notification', { value: FakeNotification, configurable: true, writable: true }); // a browser that could still turn alerts on: the alert offer would show
    const m = await import(pathToFileURL(path.join(dir, 'usage_offer.js')).href);
    const alerts = await import(pathToFileURL(path.join(dir, 'alerts_offer.js')).href);
    const banner = () => document.getElementById(m.BANNER_ID);
    const reset = () => { banner()?.remove(); document.getElementById('alerts-offer-banner')?.remove(); document.querySelectorAll('.toast').forEach(t => t.remove()); puts.length = 0; };
    const tick = () => new Promise(r => setTimeout(r, 20));

    // the rule itself
    assert.strictEqual(m.usageQuestionDue({ telemetry_consent: '' }), true, 'unset: asked');
    assert.strictEqual(m.usageQuestionDue({ telemetry_consent: 'yes' }), false, 'yes: answered');
    assert.strictEqual(m.usageQuestionDue({ telemetry_consent: 'no' }), false, 'no: answered');
    assert.strictEqual(m.usageQuestionDue({ telemetry_consent: '', telemetry_env_disabled: true }), false, 'CORAL_TELEMETRY_DISABLED: not asked');
    assert.strictEqual(m.usageQuestionDue({ telemetry_consent: '', hub_only: true }), false, 'hub-only (read-only settings): not asked');
    assert.strictEqual(m.usageQuestionDue(null), false, 'no answer from the server: not asked');

    // a browser's first visit: not asked, and the visit is remembered
    assert.strictEqual(await m.offerUsageStats(), false, 'not on a first visit');
    assert.strictEqual(banner(), null);
    assert.strictEqual(dom.window.localStorage.getItem(m.USAGE_VISITED_KEY), '1');

    // a later visit: asked, with the approved words, a link to what is sent, and two buttons
    assert.strictEqual(await m.offerUsageStats(), true, 'asked on a later visit');
    assert.ok(banner(), 'the strip is up');
    assert.match(banner().textContent, /Help improve Coral by sharing anonymous usage statistics\?/);
    assert.match(banner().textContent, /never your prompts, files or names/);
    assert.strictEqual(banner().querySelector('a').getAttribute('href'), '/docs/telemetry');
    assert.deepStrictEqual([...banner().querySelectorAll('button')].map(b => b.textContent), ['Share usage stats', 'No thanks']);
    assert.strictEqual(banner().parentElement, document.body, 'fixed at the foot: a child of the body, not in the page\'s flow');

    // one strip at a time: the alert offer is not shown (nor spent) while the question is up
    assert.strictEqual(alerts.offerAlertsAfterLaunch(), false, 'no alert offer while the usage question is up');
    assert.strictEqual(dom.window.localStorage.getItem(alerts.ALERTS_OFFERED_KEY), null, 'the alert offer is not spent');

    // Share usage stats: saves yes, the strip goes, a short thanks
    banner().querySelector('.usage-offer-yes').click(); await tick();
    assert.deepStrictEqual(puts, [{ telemetry_consent: 'yes' }]);
    assert.strictEqual(banner(), null, 'gone after the answer');
    assert.ok(observers.filter(o => o.target?.id === m.BANNER_ID).every(o => o.disconnected), 'answer disconnects height observer');
    assert.strictEqual(document.documentElement.style.getPropertyValue('--usage-offer-height'), '', 'answer releases reserved space');
    assert.ok([...document.querySelectorAll('.toast')].some(t => /Change this any time in Settings > Security and privacy/.test(t.textContent)), 'the thanks toast');
    reset();

    // No thanks: saves no
    await m.offerUsageStats(); banner().querySelector('.usage-offer-no').click(); await tick();
    assert.deepStrictEqual(puts, [{ telemetry_consent: 'no' }]);
    assert.strictEqual(banner(), null);
    reset();

    // a save that fails keeps the question, and the buttons work again
    putOK = false;
    await m.offerUsageStats(); banner().querySelector('.usage-offer-yes').click(); await tick();
    assert.ok(banner(), 'kept when the answer was not saved');
    assert.strictEqual(banner().querySelector('.usage-offer-yes').disabled, false);
    putOK = true; reset();

    // answered (on this computer or another browser): never asked again
    privacy = { telemetry_consent: 'no' };
    assert.strictEqual(await m.offerUsageStats(), false, 'answered: not asked');
    privacy = { telemetry_consent: '', telemetry_env_disabled: true };
    assert.strictEqual(await m.offerUsageStats(), false, 'env opt-out: not asked');
    privacy = { telemetry_consent: '' };

    // the alert offer is up: the question waits for a later visit
    const a = document.createElement('div'); a.id = 'alerts-offer-banner'; document.body.append(a);
    assert.strictEqual(await m.offerUsageStats(), false, 'not with the alert offer');
    assert.strictEqual(banner(), null);
    reset();

    // behind the first-run password prompt: asked when it closes
    const pw = document.createElement('div'); pw.id = 'set-password-modal'; document.body.append(pw);
    assert.strictEqual(await m.offerUsageStats(), false, 'not behind the password prompt');
    pw.remove(); document.dispatchEvent(new dom.window.Event('coral:password-prompt-closed')); await tick();
    assert.ok(banner(), 'asked once the prompt has closed');
    reset();

    // the race (UI review of task #25263): the alert offer comes due first and waits for a still pointer; the usage question comes up during that wait.
    // The question keeps the place, and the alert offer is not spent: a later agent start offers it.
    const store = dom.window.localStorage, still = () => new Promise(r => setTimeout(r, alerts.STILL_MS + 400));
    store.removeItem(alerts.ALERTS_OFFERED_KEY); store.removeItem(alerts.ALERTS_REOFFERED_KEY);
    assert.strictEqual(alerts.offerAlertsAfterLaunch(), true, 'the alert offer is due and waits');
    assert.strictEqual(await m.offerUsageStats(), true, 'the usage question comes up during the wait');
    await still();
    assert.strictEqual(document.getElementById('alerts-offer-banner'), null, 'one strip at a time: no alert strip under the question');
    assert.strictEqual(store.getItem(alerts.ALERTS_OFFERED_KEY), null, 'the alert offer was given back, not spent');
    reset();
    assert.strictEqual(alerts.offerAlertsAfterLaunch(), true, 'a later agent start offers it again');
    await still();
    assert.ok(document.getElementById('alerts-offer-banner'), 'and it shows once the question is gone');
    assert.strictEqual(store.getItem(alerts.ALERTS_OFFERED_KEY), '1', 'now it is spent');
    reset();
    // the same for the one second offer
    assert.strictEqual(alerts.offerAlertsAgain(0, alerts.REOFFER_AFTER_MS + 1), true, 'the second offer is due and waits');
    await m.offerUsageStats();
    await still();
    assert.strictEqual(document.getElementById('alerts-offer-banner'), null);
    assert.strictEqual(store.getItem(alerts.ALERTS_REOFFERED_KEY), null, 'the second offer was given back, not spent');
    reset();

    console.log('PASS usage_offer');
    process.exit(0);
})().catch(err => { console.error(err); process.exit(1); });
