// Task #29362 (Hub item 2): Team settings through Coral Hub are not locked to this computer. The owner of the computer saves the goal rule through the Hub (#7329) and a Launch server collaborator saves the
// workers-only and planning switches (#28860), so those switches are editable on a Hub session, the lead line says who may change them, and a save the computer refuses (403) says so in our words. The home folder
// (a path on that computer) and the existing presets (the Hub does not forward their change) stay as they were. Run against an isolated dev server.
const assert = require('node:assert/strict');
const { safePaused } = require('./helpers/paused');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch, Network } = client;
    const ok = name => console.log(`   ✓ ${name}`);
    const TEAM = 'settings-hub-' + Date.now().toString(36);
    const open = async () => {
        await ev(`document.getElementById('team-settings-workspace')?.remove(); import((window.__coralStatic || '/static/') + 'team_settings_page.js').then(m => m.showTeamSettingsPage(${JSON.stringify(TEAM)}, { page: (document.getElementById('qa-ts-host') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' }))) })); true`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'the settings page to load', 15000);
    };
    const state = () => ev(`(() => { const f = n => document.querySelector('#team-settings-workspace input[name=' + n + ']'); const lock = e => !!e && (e.disabled || e.readOnly || e.getAttribute('aria-disabled') === 'true');
        return { lead: (document.querySelector('#team-settings-workspace .sv-lead')?.textContent || '').trim(), require_goal: f('require_goal') ? lock(f('require_goal')) : null, roles_only: f('roles_only') ? lock(f('roles_only')) : null }; })()`);
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

        // Local: as before.
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        assert.equal(await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`), 'local');
        for (const [id, title] of [['Boss', 'Orchestrator'], ['Dev One', 'Developer']]) {
            const r = await ev(`fetch('/api/board/${TEAM}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: ${JSON.stringify(id)}, job_title: ${JSON.stringify(title)}, session_name: ${JSON.stringify(id.toLowerCase().replace(' ', '-') + '-' + TEAM)} }) }).then(r => r.status)`);
            assert.ok(r < 300, `subscribe ${id}: ${r}`);
        }
        await open();
        const notice = 'document.querySelector("#team-settings-workspace input[name=auth_request_notify]")';
        assert.equal(await ev(notice + '?.checked'), false, 'terminal notice defaults off');
        await ev(`window.noticeWrites=[]; window.originalFetch=window.fetch;
            window.fetch=(url,opts={})=>{
                if(String(url).endsWith('/${TEAM}/settings') && opts.method==='PUT'){
                    noticeWrites.push(JSON.parse(opts.body)); return Response.json({auth_request_notify:true});
                }
                return originalFetch(url,opts);
            };
            ${notice}.click(); document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor('noticeWrites.length===1','save terminal notice');
        assert.deepEqual(await ev('noticeWrites'), [{subscriber_id:'Operator',auth_request_notify:true}]);
        let st = await state();
        assert.equal(st.lead, 'Only the Operator on this computer can change these.');
        assert.deepEqual([st.require_goal, st.roles_only], [false, false], 'local: the goal rule and the workers-only switch are editable');
        ok('local dashboard: the switches are editable and the lead names the Operator on this computer');

        // Hub session: the page is the local server's own with the Hub's boot flag and a Hub sign-in answered, as team_presets_hub_browser does it.
        await Network.enable(); await Network.setBypassServiceWorker({ bypass: true });
        await Fetch.enable({ patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }, { urlPattern: '*/auth/session', requestStage: 'Request' }] });
        safePaused(client, async e => {
            if (e.request.url.endsWith('/auth/session')) {
                return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
                    body: Buffer.from(JSON.stringify({ authenticated: true, email: 'qa@example.com', csrf: 'qa-csrf' })).toString('base64') });
            }
            if (e.responseStatusCode !== 200) return Fetch.continueRequest({ requestId: e.requestId });
            const { body, base64Encoded } = await Fetch.getResponseBody({ requestId: e.requestId });
            const html = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body).replace(/"mode":\s*"local"/, '"mode":"cloud"');
            const headers = (e.responseHeaders || []).filter(h => !/^content-length$/i.test(h.name));
            return Fetch.fulfillRequest({ requestId: e.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(html).toString('base64') });
        });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install();
        assert.equal(await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`), 'cloud', 'the page believes it is on the Hub');
        await open();
        st = await state();
        assert.match(st.lead, /Only the owner of this computer, or someone it gave Launch access, can change these\./, 'hub: the lead says who may change them');
        assert.doesNotMatch(st.lead, /on this computer can change/, 'hub: not the local-only line');
        assert.deepEqual([st.require_goal, st.roles_only], [false, false], 'hub: the goal rule and the workers-only switch are editable');
        ok('Hub session: the switches are editable and the lead says the owner or a Launch collaborator');

        // A save the computer refuses says so in our words; one it takes is saved. The settings route is answered here: the first save is a grantee's (403 owner_only), the second the owner's.
        await ev(`window.__settingsPuts = 0; { const w = window.fetch; window.fetch = (u, o = {}) => { const url = String(u); if ((o.method || 'GET') === 'PUT' && /\\/api\\/board\\/[^/]+\\/settings$/.test(url)) { window.__settingsPuts++; return Promise.resolve(window.__settingsPuts === 1 ? new Response(JSON.stringify({ error: 'owner_only' }), { status: 403, headers: { 'Content-Type': 'application/json' } }) : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })); } return w(u, o); }; } true`);
        await ev(`document.querySelector('#team-settings-workspace input[name=roles_only]').click(); true`);
        await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor(`/linked to can do that through Coral Hub/.test(document.querySelector('#team-settings-workspace').textContent)`, 'the refusal in words', 10000);
        assert.equal(await ev(`window.__settingsPuts`), 1);
        await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor(`window.__settingsPuts === 2 && !/linked to can do that through Coral Hub/.test(document.querySelector('#team-settings-workspace .sv-status')?.textContent || '')`, 'the second save taken', 10000);
        ok('Hub session: a refused save says why in our words and the next one is sent');
    } catch (e) {
        console.error(e);
        process.exitCode = 1;
    } finally {
        await removeBoards(ev, [TEAM]);
        await client.close();
    }
})();
