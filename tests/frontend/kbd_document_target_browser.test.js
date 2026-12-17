'use strict';
// Task #27441: a keydown whose target is the document itself (a synthetic event, or some focus states) is no row's key. rowKey used to call t.closest on it and
// threw "t.closest is not a function" from kbd_areas.js onKey. The keys the map handles, sent to the document at 1280 and 390: no page error.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 800, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const got = await ev(`(async () => {
                const errors = [];
                const onError = e => errors.push(String(e.error?.message || e.message)), onReject = e => errors.push(String(e.reason?.message || e.reason));
                addEventListener('error', onError); addEventListener('unhandledrejection', onReject);
                const kbd = await import((window.__coralStatic || '/static/') + 'kbd_areas.js'); // both ways in: the page's lazy one (shortcuts.js) and the module's own listener
                const keys = ['j', 'k', 'x', 'g', 'i', '/', '.', 'Escape', 'ArrowDown', 'Home'];
                const sent = [];
                for (const key of keys) {
                    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
                    try { kbd.onKey(new KeyboardEvent('keydown', { key })); } catch (e) { errors.push('onKey ' + key + ': ' + e.message); } // an event never dispatched: its target is null
                    sent.push(key);
                }
                await ${framesJs(2)}; // the lazy listener answers on a promise; give it its turn
                removeEventListener('error', onError); removeEventListener('unhandledrejection', onReject);
                return { errors, sent: sent.length };
            })()`);
            if (got.sent !== 10) problems.push(`${w}: sent ${got.sent} keys`);
            if (got.errors.length) problems.push(`${w}: page errors: ${got.errors.join(' | ')}`);
        }
        assert.equal(problems.join('\n'), '', 'keys aimed at the document:');
        console.log('PASS kbd_document_target: keys aimed at the document throw nothing at 1280 and 390');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
