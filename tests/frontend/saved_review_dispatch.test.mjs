// #29869: pause between query compatibility resolution and actual transport.
// Use the live pager for first load, refresh, append and retry.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'cloud', boot: { inbox: 'native', sharedComputers: true } });
const { state } = await importUi('state');
const base = await importUi('server_base');
const { reportRegistry } = await importUi('shared_computers');
const { registerBundled, importOnce } = await importUi('import_once');
const owned = ['alpha','beta'].map(id => ({ id, status: 'online', owner: true, coral_version: '2.2.13' }));
const mixed = [owned[0], { ...owned[1], owner: false, shared: true }];
state.hub = true;
base.applyWsServers(owned);
const sent = [];
let fail = false;
globalThis.fetch = window.fetch = async input => {
    const u = new URL(input, location.href);
    if (u.pathname === '/api/account') return Response.json({ saved_native: true });
    if (u.pathname === '/api/servers') return Response.json({ servers: owned });
    if (!u.pathname.endsWith('/api/team-artifacts')) return Response.json([]);
    const tag = u.searchParams.get('tag');
    if (u.pathname.includes('/beta/')) sent.push(tag);
    if (fail && tag === 'saved') return new Response('', { status: 502 });
    const more = tag === 'saved' && !u.searchParams.has('cursor');
    const artifacts = tag === 'saved' ? [{
        id: (more ? 'a' : 'b').repeat(64), board_id: 'team', name: more ? 'one' : 'two',
        tags: ['saved', 'for review'], available: true,
    }] : [];
    return Response.json({ artifacts, total: artifacts.length, has_more: more, next_cursor: more ? 'next' : '' });
};
await base.initCloudAccountFlags();
assert.equal(base.nativeSaved(), true);
const inventory = await importOnce('./saved_inventory.js');
const ready = new Promise(resolve => document.addEventListener('coral:servers-updated', resolve, { once: true }));
inventory.watchSavedInventory();
await ready;
assert.equal(inventory.savedInventoryReady(), true);
const transport = await importUi('artifact_reads');
let hold;
registerBundled({ 'artifact_reads.js': {
    async readArtifacts(server, path, options) {
        const q = new URL(path, location.href).searchParams;
        if (hold && server === 'beta' && q.get('tag') === 'saved') {
            const gate = hold;
            hold = null;
            gate.arrive({ signal: options.signal, cursor: q.get('cursor') });
            await gate.release;
        }
        return transport.readArtifacts(server, path, options);
    },
} });
const reviews = await importUi('inbox_reviews');
const update = servers => {
    base.applyWsServers(servers);
    reportRegistry({ servers });
};
async function delayed(label, start, cursor = null, notify = true) {
    let release;
    const gate = { release: new Promise(resolve => { release = resolve; }) };
    const arrived = new Promise(resolve => { gate.arrive = resolve; });
    hold = gate;
    const pending = start();
    const request = await Promise.race([arrived, pending.then(() => assert.fail(label + ' never queued Beta'))]);
    assert.equal(request.cursor, cursor);
    sent.length = 0;
    if (notify) {
        update(mixed);
        assert.equal(inventory.savedInventoryReady(), false);
        assert.equal(request.signal.aborted, true, label + ' invalidated before release');
    }
    else state.servers = mixed; // ownership changed just before the notification
    release();
    await pending;
    assert.ok(!sent.includes('saved'), label + ' dispatched to shared Beta');
    if (!notify) update(mixed);
    sent.length = 0;
    await reviews.refreshReviews(true);
    assert.ok(sent.includes('for review'), label + ' ordinary shared review still dispatched');
    assert.ok(!sent.includes('saved'), label + ' no Saved refresh during fallback');
    update(owned);
}
await delayed('activation', () => reviews.activateSavedReviews());
await reviews.activateSavedReviews();
await delayed('refresh', () => reviews.refreshReviews(true));
await reviews.activateSavedReviews();
await delayed('dispatch before notification', () => reviews.refreshReviews(true), null, false);
await reviews.activateSavedReviews();
await delayed('pagination', () => reviews.loadMoreSavedFiles('beta'), 'next');
fail = true;
await reviews.activateSavedReviews();
assert.ok(reviews.savedReviewPages().find(p => p.server === 'beta').error);
fail = false;
await delayed('retry', () => reviews.loadMoreSavedFiles('beta'));
// An unchanged inventory must leave the queued read live and keep its cursor.
sent.length = 0;
let release;
const gate = { release: new Promise(resolve => { release = resolve; }) };
const arrived = new Promise(resolve => { gate.arrive = resolve; });
hold = gate;
const pending = reviews.activateSavedReviews();
const request = await Promise.race([arrived, pending.then(() => assert.fail('missing control read'))]);
update(owned);
assert.equal(request.signal.aborted, false);
release();
await pending;
assert.deepEqual(sent.filter(t => t === 'saved'), ['saved']);
assert.deepEqual(reviews.savedFiles().map(r => r.server).sort(), ['alpha', 'beta']);
await reviews.loadMoreSavedFiles('alpha');
assert.equal(reviews.savedFiles().filter(r => r.server === 'alpha').length, 2);
(await importUi('local_store')).forgetAccountMemory();
console.log('saved_review_dispatch: ok');
