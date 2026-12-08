// chrome-remote-interface for the browser suites, only under a runner (task #25265).
//
// A suite run with plain `node x_browser.test.js` used to attach to whatever Chrome sat on :9222 and load
// pages from whatever server sat on its default port: twice on 12-08 that was another agent's review Chrome
// and test server, and it could be the Operator's. Every suite, the shared harness and the helpers get
// chrome-remote-interface from here instead, so:
//   1. loading this file without the runner's marker (CORAL_CDP_RUNNER=1, which run_cdp_suites.mjs and run.sh
//      export with their own CDP_PORT and CORAL_TEST_URL) exits 2 before anything connects;
//   2. a connection goes only to the runner's CDP_PORT on this computer: no port means that one, any other
//      port or host is refused. There is no default port to fall back to (9222, 8420, 846x).
// The loader hooks run_cdp_suites.mjs adds (keep_page_visible.js, start_on_agents.js) still wrap the real
// module: they see the require below.
'use strict';
const path = require('node:path');

function suiteName() {
    const file = path.basename(process.argv[1] || 'the suite');
    return file.replace(/\.test\.(c|m)?js$/, '').replace(/\.(c|m)?js$/, '');
}

// runnerPort returns the runner's CDP port, or why there is none.
function runnerPort(env = process.env) {
    if (env.CORAL_CDP_RUNNER !== '1') return { why: 'it was not started by the runner' };
    if (!/^\d+$/.test(env.CDP_PORT || '') || Number(env.CDP_PORT) <= 0) return { why: `the runner set no CDP_PORT (${JSON.stringify(env.CDP_PORT || '')})` };
    if (!env.CORAL_TEST_URL) return { why: 'the runner set no CORAL_TEST_URL' };
    return { port: Number(env.CDP_PORT) };
}

const at = runnerPort();
if (!at.port) {
    console.error(`refusing to run ${suiteName()}: ${at.why}, so it could reach another Chrome or Coral on a default port.\n` +
        `Run this suite through node tests/frontend/run_cdp_suites.mjs --only ${suiteName()}`);
    process.exit(2);
}
const PORT = at.port;
const LOCAL = new Set([undefined, '127.0.0.1', 'localhost', '::1', '[::1]']);

// checked returns the options with the runner's port, or throws for another port or host.
function checked(options) {
    const o = options && typeof options === 'object' ? { ...options } : {};
    if (!LOCAL.has(o.host)) throw new Error(`helpers/cdp.js: refusing CDP host ${o.host}: the suite drives the runner's Chrome on 127.0.0.1:${PORT} only`);
    if (o.port === undefined || o.port === null || o.port === '') o.port = PORT;
    if (Number(o.port) !== PORT) throw new Error(`helpers/cdp.js: refusing CDP port ${o.port}: the runner's Chrome is on ${PORT}`);
    o.port = PORT;
    return o;
}

const real = require('chrome-remote-interface');

function CDP(options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    let o;
    try { o = checked(options); } catch (e) {
        if (typeof callback === 'function') { process.nextTick(() => callback(e)); return undefined; }
        return Promise.reject(e);
    }
    return typeof callback === 'function' ? real(o, callback) : real(o);
}
for (const k of Object.keys(real)) {
    const v = real[k];
    CDP[k] = typeof v === 'function' && /^[A-Z]/.test(k)
        ? (options, callback) => { // List, New, Activate, Close, Version, Protocol: the same port rule
            if (typeof options === 'function') { callback = options; options = {}; }
            let o;
            try { o = checked(options); } catch (e) {
                if (typeof callback === 'function') { process.nextTick(() => callback(e)); return undefined; }
                return Promise.reject(e);
            }
            return typeof callback === 'function' ? v(o, callback) : v(o);
        }
        : v;
}
module.exports = CDP;
module.exports.runnerPort = runnerPort;
