// Task #25028 (the Windows team's Operator: "a bunch of popups all over the screen"): an agent has one "needs your answer" popup. Its next prompt replaces the popup, it does not stack a second;
// another agent still gets its own. 1280 and 390. Then, for real (a ready mock agent, its hooks, the live feed): with Auto-accept on, a permission prompt Coral accepts itself raises no popup, and the time Coral takes is printed (the server holds the row 8 s). CORAL_SCREENSHOT_DIR saves a shot.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { readyMock } = require('./helpers/ready_mock_agent');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    let mock;
    try {
        await Page.enable();
        for (const [width, height] of [[1280, 900], [390, 844]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width === 390 });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
            const raise = (id, name, since, what) => ev(`import(${S} + 'needs_input_alert.js').then(m => { m.raiseNeedsInputAlert({ session_id: '${id}', name: '${name}', display_name: '${name}', agent_type: 'claude', waiting_since: '${since}', waiting_summary: '${what}' }, '${id}'); return true; })`);
            const toasts = () => ev(`[...document.querySelectorAll('.notification-toast')].map(t => t.textContent.replace(/\\s+/g, ' ').trim())`);
            await raise('s-one', 'Writer', '2026-12-08T01:00:00Z', 'Wants to run: ls');
            await raise('s-one', 'Writer', '2026-12-08T01:01:00Z', 'Wants to run: pwd');
            await raise('s-one', 'Writer', '2026-12-08T01:02:00Z', 'Wants to run: make');
            await waitFor(`[...document.querySelectorAll('.notification-toast')].some(t => t.textContent.includes('make'))`, `${width}: the newest prompt's popup`, 10000);
            let seen = await toasts();
            assert.equal(seen.length, 1, `${width}: one popup for one agent, replaced and not stacked: ${JSON.stringify(seen)}`);
            await raise('s-two', 'Builder', '2026-12-08T01:03:00Z', 'Wants to run: go vet');
            await waitFor(`document.querySelectorAll('.notification-toast').length === 2`, `${width}: another agent has its own popup`, 10000);
            seen = await toasts();
            assert.ok(seen.some(t => t.includes('Writer') && t.includes('make')) && seen.some(t => t.includes('Builder')), `${width}: both agents: ${JSON.stringify(seen)}`);
            const dir = process.env.CORAL_SCREENSHOT_DIR;
            if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${dir}/one-popup-${width}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); }
        }
        if (process.platform !== 'win32') { // the ready mock's wrapper is POSIX
            await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await coralReady(ev);
            const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, {method:${JSON.stringify(method)}, headers:{'Content-Type':'application/json'}, body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r => ({status:r.status, data: await r.json().catch(() => null)}))`);
            const specs = require('node:path').join(require('node:os').tmpdir(), `popup-dialogs-${process.pid}.json`); // a permission prompt as Claude Code raises one: PreToolUse, then PermissionRequest (Auto-accept needs the tool)
            fs.writeFileSync(specs, JSON.stringify({ perm: { kind: 'permission', context: ['ls -la', 'List the files'] } }));
            mock = await readyMock(api, { MOCK_AGENT_DIALOGS: specs });
            const a = await mock.launch('Auto accept mock');
            const row = `(window._coralGetLiveSessions() || []).find(s => s.session_id === ${JSON.stringify(a.session_id)})`;
            await waitFor(`!!(${row}) && !(${row}).starting`, 'the mock agent in the live feed', 40000);
            const route = `/api/sessions/live/${encodeURIComponent(a.session_name)}`;
            const on = await api('POST', route + '/auto-accept/enable', { acknowledged: true, agent_type: 'claude', session_id: a.session_id });
            assert.equal(on.status, 200, 'Auto-accept on: ' + JSON.stringify(on.data));
            await waitFor(`(${row})?.auto_accept === true`, 'the row says Auto-accept is on', 15000);
            await ev(`document.querySelectorAll('.notification-toast').forEach(t => t.remove()); window.__popups = []; new MutationObserver(m => m.forEach(x => x.addedNodes.forEach(n => { if (n.classList?.contains('notification-toast')) window.__popups.push(n.textContent.replace(/\\s+/g, ' ').trim()); }))).observe(document.body, { subtree: true, childList: true }); true`);
            const started = Date.now();
            const sent = await api('POST', route + '/send', { command: 'MOCK_DIALOG perm', agent_type: 'claude', session_id: a.session_id });
            assert.equal(sent.status, 200, JSON.stringify(sent.data));
            await waitFor(`fetch(${JSON.stringify(route + '/capture?agent_type=claude&session_id=' + a.session_id)}).then(r => r.json()).then(d => String(d.capture).includes('DIALOG perm ANSWERED option 1'))`, 'Coral accepts the prompt itself (the mock got its approve-once digit)', 20000);
            console.log(`auto-accept answered the prompt ${Date.now() - started} ms after it was sent (the hold is 8000 ms)`);
            // the live feed has caught up when the row no longer waits; no popup was raised on the way
            await waitFor(`!(${row})?.waiting_for_input`, 'the row waits for nothing', 15000);
            assert.deepEqual(await ev(`window.__popups`), [], 'no popup for a prompt Coral accepts itself');
        }
    } finally { if (mock) await mock.stop().catch(() => {}); await client.close(); }
    console.log('needs_input_one_popup_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
