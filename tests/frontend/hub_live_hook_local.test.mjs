// Task #28589, (f): at this computer (not through Coral Hub) the Hub hook never runs and no hub slot is made, even with a handler installed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
globalThis.fetch = window.fetch = async () => Response.json({ links: [] }, { status: 404 });
const { syncLiveEntry } = await importUi('agent_live_entry');
test('local mode: select is never called and no #hub-live-slot exists', async () => {
    const calls = []; globalThis.coralHubLive = { select: t => calls.push(t) };
    await syncLiveEntry({ server: 'local', board_project: 'dev', board_subscriber_id: 'Ana', agent_type: 'claude', type: 'live' });
    await syncLiveEntry({ type: 'history' });
    assert.deepEqual(calls, []);
    assert.equal(document.getElementById('hub-live-slot'), null);
});
test.after(() => window.close());
