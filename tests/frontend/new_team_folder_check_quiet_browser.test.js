// A launch into a folder that is not there yet logs no failed request (task #25090, beta walk of v2.1.31, task #24942: "Failed to load resource: 403" in the console when a team launched). The New team
// wizard, its suggested <home>/Coral/<name> folder and the New agent folder check ask whether a folder is there; a folder that is not there was a 403, which the browser logs as a failed load. Now they
// ask with check=1 and a missing folder is the answer missing. Against the isolated dev server's own folders, nothing stubbed: no /api/filesystem request answers 400 or more, and each check still says
// that Coral makes the new folder. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, ev, waitFor, PRELOAD, install } = await connect();
    const failed = [];
    client.Network.responseReceived(e => { if (e.response.url.includes('/api/filesystem/') && e.response.status >= 400) failed.push(`${e.response.status} ${e.response.url}`); });
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'liveList', 'settings');
        const home = await ev(`fetch('/api/filesystem/list?path=' + encodeURIComponent('~')).then(r => r.json()).then(d => d.path)`);
        assert.ok(home, 'the server names its home folder');
        const typed = `${home}/typed-new-25090`;
        assert.equal(await ev(`fetch('/api/filesystem/list?path=' + encodeURIComponent('~')).then(r => r.json()).then(d => d.entries.includes('typed-new-25090'))`), false, 'the typed folder is not there yet');

        console.log('New team, the suggested folder: <home>/Coral/<name> is not there on a new install');
        const openTeam = async () => { await ev(`(async () => { await window.showLaunchModal(); window._selectLaunchType('team'); return true; })()`);
            await waitFor(`(s => !!s && getComputedStyle(s).display !== 'none' && s.dataset.stage === 'team')(document.getElementById('launch-step-team')) && !!document.getElementById('team-board-name') && !!document.getElementById('launch-team-dir')`, 'the team step'); };
        await openTeam();
        await ev(`{ const n = document.getElementById('team-board-name'); n.value = 'quiet-folder-25090'; n.dispatchEvent(new Event('input', { bubbles: true })); } true`);
        await waitFor(`document.getElementById('launch-team-dir').value.includes('quiet-folder-25090')`, 'the suggested folder follows the name');
        await ev(`document.getElementById('launch-team-next').click(); true`);
        await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'members'`, 'Next goes on to Members with the suggested folder');

        console.log('New team, a typed folder that is not there yet, inside the home folder');
        await ev(`window.hideLaunchModal(); true`); await openTeam();
        await ev(`{ const n = document.getElementById('team-board-name'); n.value = 'typed-folder-25090'; n.dispatchEvent(new Event('input', { bubbles: true }));
            const d = document.getElementById('launch-team-dir'); d.value = ${JSON.stringify(typed)}; d.dispatchEvent(new Event('input', { bubbles: true })); } true`);
        await ev(`document.getElementById('launch-team-next').click(); true`);
        await waitFor(`document.getElementById('launch-team-dir').dataset.createNew === ${JSON.stringify(typed)}`, 'the wizard says Coral creates the typed folder');
        await waitFor(`document.getElementById('launch-step-team').dataset.stage === 'members'`, 'and goes on to Members');
        await ev(`window.hideLaunchModal(); true`);

        console.log('New agent, a typed folder that is not there yet');
        const agent = await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'agent_new_folder.js'); const { LOCAL_SERVER } = await import((window.__coralStatic || '/static/') + 'server_base.js');
            const input = document.createElement('input'); input.value = ${JSON.stringify(typed)}; const line = document.createElement('div'); line.hidden = true;
            const ok = await m.checkNewAgentFolder({ input, line, server: LOCAL_SERVER }); return { ok, createNew: input.dataset.createNew || '', line: line.hidden ? '' : line.textContent }; })()`);
        assert.deepEqual([agent.ok, agent.createNew], [true, typed], 'the agent check lets the launch make the folder: ' + JSON.stringify(agent));
        assert.match(agent.line, /does not exist yet\. Coral creates it inside/, 'and says so');

        assert.deepEqual(failed, [], 'no folder check is answered with an error status the browser logs as a failed load');
        console.log('PASS: the New team and New agent folder checks log no failed request');
    } finally {
        try { await ev(`window.hideLaunchModal && window.hideLaunchModal(); true`); } catch (_) { /* the page may be gone */ }
        await client.close();
    }
})().catch(e => { console.error('FAIL', e && e.stack || e); process.exit(1); });
