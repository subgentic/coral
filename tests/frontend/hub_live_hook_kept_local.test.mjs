// Task #28653: at this computer, a Stop or Open button kept after the slot was cleared (Laptop -> another agent -> Laptop, no link now) does nothing; the current ones still work.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const calls = []; let links = [];
globalThis.fetch = window.fetch = async (url, opts = {}) => {
    const u = String(url); calls.push(`${opts.method || 'GET'} ${u}`);
    if (u === '/api/live/links') return Response.json({ links });
    return Response.json({}, { status: 404 });
};
const { syncLiveEntry } = await importUi('agent_live_entry');
const agent = key => ({ server: 'local', board_project: 'dev', board_subscriber_id: key, agent_type: 'claude', type: 'live' });
const tick = () => new Promise(r => setTimeout(r, 0));
const slot = () => document.getElementById('agent-live-slot');
const live = key => ({ id: `lv-${key}`, team: 'dev', state: 'live', draft: { agent_key: key } });
const calledOther = () => calls.filter(c => c !== 'GET /api/live/links');

test('#28653: a kept Stop and Open (local) fire nothing once their slot was cleared; the current ones fire', async () => {
    links = [live('Ana')];
    await syncLiveEntry(agent('Ana'));
    const keptStop = slot().querySelector('.agent-live-stop'), keptOpen = slot().querySelector('button.agent-live-chip');
    assert.ok(keptStop && keptOpen, 'Live and Stop are drawn');
    links = [];
    await syncLiveEntry(agent('Bo')); await syncLiveEntry(agent('Ana')); // away and back, Ana has no link now
    assert.ok(!keptStop.isConnected && !keptOpen.isConnected, 'the kept buttons are out of the slot');
    calls.length = 0;
    keptStop.click(); keptOpen.click(); await tick(); await tick();
    assert.deepEqual(calledOther(), [], 'a kept Stop sends no request and a kept Open opens nothing');
    links = [live('Ana')];
    await syncLiveEntry(agent('Ana'));
    calls.length = 0;
    slot().querySelector('.agent-live-stop').click(); await tick(); await tick();
    assert.ok(calledOther().some(c => c.startsWith('POST /api/live/links/lv-Ana/stop')), `the current Stop still posts: ${JSON.stringify(calls)}`);
});
test.after(() => window.close());
