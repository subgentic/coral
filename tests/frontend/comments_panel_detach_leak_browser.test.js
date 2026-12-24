// A comments panel leaves nothing behind when it is closed (task #28938): an inline diff or a goal's Comments tab mounts attachComments each time it opens and drops it when it closes, and the
// panel's window resize, document visibilitychange and selectionchange listeners and its MutationObserver / ResizeObserver kept running (one more of each per open, every caret move in the page
// started a timer for each). The check: mount and destroy a panel 20 times on plain boxes, then the page's listeners are back to what they were before and every observer made was disconnected.
// Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const TYPES = ['resize', 'visibilitychange', 'selectionchange'];
const CYCLES = 20;

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const counts = async () => {
        const out = {};
        for (const [label, expr] of [['window', 'window'], ['document', 'document']]) {
            const { result } = await client.Runtime.evaluate({ expression: expr, objectGroup: 'leak' });
            const { listeners } = await client.DOMDebugger.getEventListeners({ objectId: result.objectId });
            for (const t of TYPES) out[`${label} ${t}`] = listeners.filter(l => l.type === t).length;
        }
        await client.Runtime.releaseObjectGroup({ objectGroup: 'leak' });
        return out;
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'settings');
        const before = await counts();
        const made = await ev(`(async () => {
            const { attachComments } = await import((window.__coralStatic || '/static/') + 'artifact_comments.js');
            const seen = [], gone = new Set();
            for (const K of [MutationObserver, ResizeObserver]) {
                const off = K.prototype.disconnect;
                K.prototype.disconnect = function () { gone.add(this); return off.call(this); };
                const Real = K, Wrapped = function (cb) { const o = new Real(cb); seen.push(o); return o; };
                Wrapped.prototype = Real.prototype;
                window[K === MutationObserver ? 'MutationObserver' : 'ResizeObserver'] = Wrapped;
            }
            for (let i = 0; i < ${CYCLES}; i++) {
                const box = document.createElement('div'), body = document.createElement('div');
                box.append(body); document.body.append(box);
                const c = attachComments(box, body, box, { toggleHost: true, compact: true, sheet: () => false, shown: () => true, words: { quote: '' } });
                (c.destroy || c.close).call(c);
                box.remove();
            }
            return { observers: seen.length, disconnected: seen.filter(o => gone.has(o)).length };
        })()`);
        const after = await counts();
        assert.ok(made.observers >= CYCLES * 2, 'the panels make their observers: ' + JSON.stringify(made));
        assert.equal(made.disconnected, made.observers, 'every observer a closed panel made is disconnected');
        assert.deepEqual(after, before, `the page's resize, visibilitychange and selectionchange listeners are back to what they were after ${CYCLES} opens and closes`);
        console.log(`comments panel detach: ${CYCLES} mounts, ${made.observers} observers all disconnected, listeners unchanged ${JSON.stringify(after)}`);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
