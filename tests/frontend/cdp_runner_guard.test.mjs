// Browser suites run only under the runner (task #25265).
//
// A suite started with plain `node x_browser.test.js` used to attach to whatever Chrome sat on :9222 and load
// pages from another agent's test server. (This file spells the module name in parts: suites.mjs counts a file
// that names it as a CDP suite, and this is a plain node check.) helpers/cdp.js now refuses to start without the runner's marker
// (CORAL_CDP_RUNNER=1, set by run_cdp_suites.mjs and run.sh with their own CDP_PORT and CORAL_TEST_URL). This
// pins, with no Chrome and no Coral:
//   1. plain node on a suite of each kind (the shared harness, its own CDP client, a
//      helper that connects for it) exits 2 with the runner command, and never opens a connection to the
//      CDP_PORT or the server it was pointed at (a listening socket here counts them);
//   2. the marker alone is not enough: no CDP_PORT, or no CORAL_TEST_URL, exits 2 too;
//   3. under the marker, a connection to any other port or host is refused before the network;
//   4. no suite or helper gets the CDP module any other way (the runner and the loader hooks aside).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from './helpers/child_process.js';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// A socket that only counts who connects: a suite that reached it would show here.
async function watcher() {
    let hits = 0;
    const server = net.createServer(s => { hits++; s.destroy(); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    return { port: server.address().port, hits: () => hits, close: () => new Promise(r => server.close(r)) };
}

// cleanEnv is this process's environment without anything a runner would set.
function cleanEnv(extra = {}) {
    const env = { ...process.env };
    for (const k of ['CORAL_CDP_RUNNER', 'CDP_PORT', 'CORAL_CDP_PORT', 'CORAL_TEST_URL', 'NODE_OPTIONS']) delete env[k];
    return { ...env, ...extra };
}

function run(args, env) {
    return new Promise(resolve => {
        const p = spawn(process.execPath, args, { cwd: here, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '';
        p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
        const t = setTimeout(() => p.kill('SIGKILL'), 20000);
        p.on('exit', code => { clearTimeout(t); resolve({ code, out, err }); });
    });
}

const SUITES = [
    ['a11y_dashboard_browser.test.js', 'through agent_view_harness.js'],
    ['capture_poll_304_browser.test.js', 'its own CDP client'],
    ['terminal_switch_desktop_browser.test.js', 'through helpers/terminal_switch_common.js'],
    ['acf_model_field.test.js', 'a CDP suite without the _browser name'],
];

test('plain node on a browser suite exits 2 before it connects, and says how to run it', async () => {
    const cdp = await watcher(), coral = await watcher();
    try {
        for (const [file, how] of SUITES) {
            assert.ok(fs.existsSync(path.join(here, file)), `${file} is still here`);
            const r = await run([file], cleanEnv({ CDP_PORT: String(cdp.port), CORAL_TEST_URL: `http://127.0.0.1:${coral.port}` }));
            const name = file.replace(/\.test\.js$/, '');
            assert.equal(r.code, 2, `${file} (${how}) exits 2 without the runner: ${r.err.slice(-400)}`);
            assert.match(r.err, new RegExp(`run_cdp_suites\\.mjs --only ${name}\\b`), `${file} names the runner command: ${r.err.slice(-400)}`);
        }
        assert.equal(cdp.hits(), 0, 'no suite opened a connection to the CDP port it was given');
        assert.equal(coral.hits(), 0, 'no suite opened a connection to the server it was given');
    } finally { await cdp.close(); await coral.close(); }
});

test('the marker alone is not enough: no CDP_PORT or no CORAL_TEST_URL exits 2', async () => {
    const cdp = await watcher();
    try {
        const file = SUITES[1][0];
        const noPort = await run([file], cleanEnv({ CORAL_CDP_RUNNER: '1', CORAL_TEST_URL: 'http://127.0.0.1:1' }));
        assert.equal(noPort.code, 2, `no CDP_PORT: ${noPort.err.slice(-300)}`);
        assert.match(noPort.err, /no CDP_PORT/);
        const noUrl = await run([file], cleanEnv({ CORAL_CDP_RUNNER: '1', CDP_PORT: String(cdp.port) }));
        assert.equal(noUrl.code, 2, `no CORAL_TEST_URL: ${noUrl.err.slice(-300)}`);
        assert.match(noUrl.err, /no CORAL_TEST_URL/);
        assert.equal(cdp.hits(), 0);
    } finally { await cdp.close(); }
});

test('under the runner, a connection to another port or host is refused before the network', async () => {
    const cdp = await watcher();
    try {
        const probe = `
            const CDP = require('./helpers/' + 'cdp');
            const tries = [
                ['the default port', () => CDP({ port: 9222 })],
                ['another host', () => CDP({ host: '192.0.2.1', port: ${cdp.port} })],
                ['New on another port', () => CDP.New({ port: 9223 })],
                ['List on another port', () => CDP.List({ port: 8420 })],
            ];
            (async () => {
                for (const [what, f] of tries) {
                    try { await f(); console.log('CONNECTED ' + what); } catch (e) { console.log((/refusing/.test(e.message) ? 'REFUSED ' : 'OTHER ') + what + ': ' + e.message); }
                }
            })();`;
        const r = await run(['-e', probe], cleanEnv({ CORAL_CDP_RUNNER: '1', CDP_PORT: String(cdp.port), CORAL_TEST_URL: 'http://127.0.0.1:1' }));
        assert.equal(r.code, 0, r.err);
        const lines = r.out.trim().split('\n');
        assert.equal(lines.length, 4, r.out);
        for (const l of lines) assert.match(l, /^REFUSED /, l);
        assert.equal(cdp.hits(), 0, 'nothing reached even the runner port: every try was refused');
    } finally { await cdp.close(); }
});

test('no suite or helper gets the CDP module except through helpers/cdp.js', () => {
    const allowed = new Set(['helpers/cdp.js', 'run_cdp_suites.mjs' /* the runner's own client */]);
    const M = ['chrome', 'remote', 'interface'].join('-');
    const q = `['"]${M}['"]`;
    const direct = new RegExp(`require\\(\\s*${q}\\s*\\)|\\)\\(\\s*${q}\\s*\\)|from\\s+${q}|import\\(\\s*${q}\\s*\\)`);
    const bad = [];
    const walk = dir => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
            const p = path.join(dir, e.name);
            if (e.isDirectory()) { walk(p); continue; }
            if (!/\.(c|m)?js$/.test(e.name)) continue;
            const rel = path.relative(here, p).split(path.sep).join('/');
            if (allowed.has(rel)) continue;
            if (direct.test(fs.readFileSync(p, 'utf8'))) bad.push(rel);
        }
    };
    walk(here);
    assert.deepEqual(bad, [], `these load the CDP module themselves; use the helpers/cdp.js require so a plain node run exits 2: ${bad.join(', ')}`);
});
