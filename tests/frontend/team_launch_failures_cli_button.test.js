// The team-launch failure dialog offers "Set CLI paths" only for a failure a path can fix (a CLI not found), not for a terminal Coral typed nothing into (#25906). Pure node with a stand-in document.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
    const dir = path.resolve(__dirname, '../../coral-go/pkg/frontend/static');
    let html = '';
    // A permissive element: any method is a no-op returning null, any other property reads as empty; only innerHTML is kept.
    const mkEl = () => new Proxy({ style: {}, dataset: {}, classList: { add() {}, remove() {}, contains: () => false, toggle() {} } }, {
        get: (t, k) => (k === 'innerHTML' ? html : k in t ? t[k] : (typeof k === 'symbol' ? undefined : (...a) => null)),
        set: (t, k, v) => { if (k === 'innerHTML') html = v; else t[k] = v; return true; },
    });
    globalThis.document = { addEventListener() {}, dispatchEvent() {}, createElement: mkEl, body: mkEl(), documentElement: mkEl(), head: mkEl(), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], activeElement: null };
    globalThis.window = globalThis;
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'jsdom' }, configurable: true });
    globalThis.addEventListener = () => {};
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
    globalThis.MutationObserver = class { observe() {} disconnect() {} };
    globalThis.ResizeObserver = globalThis.MutationObserver;
    globalThis.location = { href: 'http://127.0.0.1/', origin: 'http://127.0.0.1', pathname: '/', search: '', hash: '' };
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    globalThis.sessionStorage = globalThis.localStorage;
    const m = await import(pathToFileURL(path.join(dir, 'launch_core.js')).href);
    m.showTeamLaunchFailures([{ name: 'Orchestrator', error: 'pty launch command failed: this terminal is running -zsh: Coral can\'t see what runs in it, so it typed nothing.' }], 0, () => {});
    assert.ok(!html.includes('Set CLI paths'), 'a terminal refusal does not offer CLI paths');
    assert.ok(html.includes('data-action="close"'));
    m.showTeamLaunchFailures([{ name: 'Orchestrator', error: 'claude CLI not found' }], 0, () => {});
    assert.ok(html.includes('Set CLI paths'), 'a missing CLI still does');
    console.log('team_launch_failures_cli_button: ok');
    process.exit(0); // the modules' timers do not hold the test open
})().catch(e => { console.error(e); process.exit(1); });
