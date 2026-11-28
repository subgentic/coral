// #22280: execute the keep-place lifecycle with controlled viewer creation and timers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../../coral-go/pkg/frontend/static/needs_ledger.js', import.meta.url), 'utf8');
const fn = source.slice(source.indexOf('    function keepPlaceAfterViewer('), source.indexOf('    function saveFile('));
function fixture(existing = false) {
    let viewer = existing ? { hidden: false } : null, observer;
    const timers = new Map(), row = { parentElement: null, getClientRects: () => [1] }, near = { dataset: { needsKey: 'next' }, getClientRects: () => [1] };
    const context = { keyOf: () => 'file', CSS: { escape: s => s }, root: { querySelectorAll: () => [row, near] },
        document: { getElementById: () => viewer, querySelector: () => row, scrollingElement: { scrollTop: 0 }, body: {} },
        MutationObserver: class { constructor(cb) { observer = this; this.callback = cb; this.disconnected = false; } observe(target) { this.target = target; this.disconnected = false; } disconnect() { this.disconnected = true; } },
        setTimeout: (cb, ms) => { assert.equal(ms, 10000); timers.set(1, cb); return 1; }, clearTimeout: id => timers.delete(id) };
    vm.runInNewContext(fn + '\nkeepPlaceAfterViewer({});', context);
    return { observer, timers, build: async () => { viewer = { hidden: false }; await observer.callback(); return viewer; }, body: context.document.body };
}
const missing = fixture();
assert.equal(missing.observer.target, missing.body);
assert.equal(missing.timers.size, 1, 'a failed viewer open has a bounded body observer');
missing.timers.get(1)();
assert.equal(missing.observer.disconnected, true, 'expiry disconnects the body observer');
const built = fixture();
assert.equal(await built.build(), built.observer.target, 'creation transfers observation to the viewer');
assert.equal(built.timers.size, 0, 'creation cancels expiry so a long review remains observed');
assert.equal(built.observer.disconnected, false);
const existing = fixture(true);
assert.equal(existing.timers.size, 0, 'an existing viewer needs no construction timeout');
console.log('PASS needs_viewer_observer: missing viewer expires; built viewer cancels expiry and remains observed');
