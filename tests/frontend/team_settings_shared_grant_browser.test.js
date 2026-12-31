// Shared Team settings on legacy and governance-capable computers (#29374, #29450).
const assert = require('node:assert/strict');
const { safePaused } = require('./helpers/paused');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Fetch, Network } = client;
    const ok = name => console.log(`   ✓ ${name}`);
    const NAME = 'settings-grant-' + Date.now().toString(36);
    const GRANT = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    const TEAM = '@' + GRANT + '/' + NAME;
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: process.env.CORAL_TEST_URL + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        for (const [id, title] of [['Boss', 'Orchestrator'], ['Dev One', 'Developer']]) {
            const r = await ev(`fetch('/api/board/${NAME}/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: ${JSON.stringify(id)}, job_title: ${JSON.stringify(title)}, session_name: ${JSON.stringify(id.toLowerCase().replace(' ', '-') + '-' + NAME)} }) }).then(r => r.status)`);
            assert.ok(r < 300, `subscribe ${id}: ${r}`);
        }
        // A Hub session whose computer list has one shared, non-owner row; the computer's own routes are answered by this server (the remote prefix is dropped).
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
        assert.equal(await ev(`JSON.parse(document.getElementById('coral-boot').textContent).mode`), 'cloud');
        await ev(`window.__puts = []; window.__shared = true; window.__owner = false; { const w = window.fetch; const prefix = '/api/remote/${GRANT}'; window.fetch = (u, o = {}) => { let url = String(u);
            if (/\\/api\\/servers$/.test(url)) return Promise.resolve(new Response(JSON.stringify({ servers: [{ id: '${GRANT}', shared: window.__shared, owner: window.__owner, online: true, effective_mode: window.__mode || 'launch', capabilities: window.__caps }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            if (url.startsWith(prefix)) url = url.slice(prefix.length);
            if ((window.__owner || window.__caps) && url.endsWith('/guide-roster')) {
                if (o.method === 'PUT') {
                    window.__puts.push(JSON.parse(o.body));
                    (window.__matches ||= []).push(new Headers(o.headers).get('If-Match'));
                    if (window.__conflict) return Promise.resolve(Response.json({ error: window.__conflict === 412 ? 'stale_revision' : 'precondition_required', revision: 'obsolete' }, {status: window.__conflict}));
                    return Promise.resolve(Response.json({ ...JSON.parse(o.body), revision: 'saved' }));
                }
                return Promise.resolve(Response.json({ roster: { 'hub-user-12345678': window.__conflict ? 'Latest' + window.__conflict : 'Guide' }, revision: 'read' + (window.__conflict || '') }));
            }
            if ((o.method || 'GET') === 'GET' && /\\/api\\/board\\/[^/]+\\/(orchestrator-grant|guide-roster)$/.test(url)) return Promise.resolve(new Response(JSON.stringify({ error: 'owner_only', code: 'owner_only' }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
            if ((o.method || 'GET') === 'GET' && /\\/api\\/board\\/[^/]+\\/review-size$/.test(url)) return Promise.resolve(new Response(JSON.stringify({ error: 'settings_unavailable', code: 'settings_unavailable' }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
            if ((o.method || 'GET') === 'PUT' && /\\/api\\/board\\/[^/]+\\/settings$/.test(url)) { window.__puts.push(JSON.parse(o.body));
                if (window.__deny) return Promise.resolve(Response.json({ code: window.__deny }, { status: 403 }));
                return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })); }
            return w(url, o); }; } true`);
        await ev(`import((window.__coralStatic || '/static/') + 'team_settings_page.js').then(m => m.showTeamSettingsPage(${JSON.stringify(TEAM)}, { page: document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' })) })); true`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'the settings page to load', 15000);
        const locked = n => ev(`(() => { const e = document.querySelector('#team-settings-workspace [name=' + ${JSON.stringify(n)} + ']'); return e ? (e.disabled || e.readOnly || e.getAttribute('aria-disabled') === 'true') : null; })()`);
        assert.equal(await locked('require_goal'), true, 'the goal rule is the owner\'s: read-only on a given computer');
        assert.equal(await locked('goal_requests'), true);
        assert.equal(await locked('planning_approval'), true, 'planning_approval is owner-only on a shared computer');
        assert.equal(await locked('goals_need_approval'), true, 'goals_need_approval is owner-only on a shared computer');
        assert.equal(await locked('tasks_need_approval'), true, 'tasks_need_approval is owner-only on a shared computer');
        assert.equal(await locked('roles_only'), false, 'the workers-only switch is open to a Launch collaborator');
        assert.match(await ev(`document.getElementById('team-settings-workspace').textContent`), /Shared access requires Launch permission/);
        ok('shared computer: the goal rule reads as the owner\'s, the other switches are open');

        // Slice A (#29396): Orchestrator access, Review size guard, and Guides stay visible with clear unavailable copy on refused reads (not silently hidden).
        for (const [section, expected] of [
            ['orchestrator', 'Orchestrator access: Only the account this computer is linked to can do that through Coral Hub.'],
            ['review-size', 'Review size guard: These settings are not available through Coral Hub.'],
            ['guides', 'Guides: Shared access requires Launch permission and a computer that supports team governance.'],
        ]) {
            await ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=${JSON.stringify(section)}]').click(); true`);
            const info = await ev(`(() => { const p = document.querySelector('#team-settings-workspace .settings-pane[data-section=${JSON.stringify(section)}]'); return { hidden: p?.hidden, note: p?.querySelector('.ts-group-unavailable')?.textContent?.trim() || '', inputs: p ? p.querySelectorAll('input, select, textarea').length : -1 }; })()`);
            assert.equal(info.hidden, false, `${section} pane opens when clicked`);
            assert.equal(info.note, expected, `${section} shows clear non-silent refusal copy`);
            assert.equal(info.inputs, 0, `${section} renders no editable inputs on refused read`);
        }
        await ev(`document.querySelector('#team-settings-workspace .settings-tab[data-section=workflow]').click(); true`);
        ok('shared computer: refused Orchestrator access, Review size guard, and Guides groups stay visible with clear copy');

        // A real edit to the open-goals limit: one PUT carrying that field (and the subscriber), taken cleanly.
        await ev(`(() => { const e = document.querySelector('#team-settings-workspace #tsr-max-goals'); e.focus(); e.value = '7'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })(); true`);
        await ev(`document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor(`window.__puts.length >= 1`, 'the save to be sent', 10000);
        const puts = await ev(`window.__puts`);
        assert.deepEqual(puts, [{ subscriber_id: 'Operator', max_open_goals: 7 }], 'only the changed, permitted field is sent');
        await waitFor(`/Saved/.test(document.querySelector('#team-settings-workspace .sv-status')?.textContent || '')`, 'the save to be said', 10000);
        assert.doesNotMatch(await ev(`document.querySelector('#team-settings-workspace .sv-status')?.textContent || ''`), /linked to can do that|Could not save/);
        assert.doesNotMatch(await ev(`document.getElementById('team-settings-workspace').innerText`), /linked to can do that|Could not save/);
        ok('shared computer: editing the open-goals limit sends only that field and is saved');
        for (const mode of ['view', 'interact', 'launch']) {
            await ev(`document.querySelector('#qa-ts-host').remove(); window.__puts = []; window.__shared = true; window.__owner = false; window.__mode = '${mode}'; window.__caps = ['server_collab_governance/1']; true`);
            await ev(`import((window.__coralStatic || '/static/') + 'team_settings_page.js').then(m => m.showTeamSettingsPage(${JSON.stringify(TEAM)}, { page: document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' })) })); true`);
            await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'the settings page to load', 15000);
            for (const key of ['require_goal', 'goal_requests']) assert.equal(await locked(key), mode !== 'launch', mode + ' ' + key);
            for (const key of ['auth_request_notify', 'planning_approval', 'goals_need_approval', 'tasks_need_approval']) assert.equal(await locked(key), true, mode + ' ' + key + ' stays owner-only under server_collab_governance/1');
            assert.equal(await ev(`!!document.querySelector('#team-settings-guides .gr-name')`), mode === 'launch', mode + ' roster');
        }
        assert.match(await ev(`document.querySelector('#team-settings-workspace .sv-row[data-key=planning_approval] .sv-help')?.textContent || ''`), /Only the owner of this computer can change this/, 'planning_approval shows owner-only lock reason for Launch collaborator');
        // Even a synthetic change event on the locked planning_approval select cannot flip owner-only approval flags or send them on save (#29486).
        await ev(`(() => {
            const root = document.querySelector('#team-settings-workspace');
            const pa = root.querySelector('select[name=planning_approval]');
            pa.value = 'tasks';
            pa.dispatchEvent(new Event('change', { bubbles: true }));
        })(); true`);
        assert.equal(await ev(`document.querySelector('#team-settings-workspace input[name=goals_need_approval]').checked`), false, 'locked planning_approval change cannot flip goals_need_approval');
        assert.equal(await ev(`document.querySelector('#team-settings-workspace input[name=tasks_need_approval]').checked`), false, 'locked planning_approval change cannot flip tasks_need_approval');
        await ev(`(() => {
            const root = document.querySelector('#team-settings-workspace');
            for (const key of ['require_goal', 'goal_requests']) root.querySelector('input[name=' + key + ']').click();
            const name = root.querySelector('.gr-name');
            name.value = 'Updated';
            name.dispatchEvent(new Event('input', { bubbles: true }));
            root.querySelector('.sv-save').click();
        })(); true`);
        await waitFor(`window.__puts.length >= 3`, 'governance saves');
        assert.deepEqual(await ev('window.__puts'), [
            { subscriber_id: 'Operator', require_goal: true },
            { subscriber_id: 'Operator', goal_requests: true },
            { roster: { 'hub-user-12345678': 'Updated' } },
        ]);
        await waitFor(`/Saved/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'saved governance');
        assert.equal(await ev(`document.querySelector('#team-settings-workspace .sv').dataset.dirty || ''`), '', 'form goes clean after collaborator governance save');
        ok('shared Launch collaborator with server_collab_governance/1: edits require_goal, goal_requests, and Guides while planning_approval stays owner-only');

        assert.deepEqual(await ev('window.__matches'), ['"read"']);
        for (const status of [412, 428]) {
            await ev(`(() => {
                window.__conflict = ${status};
                const root = document.querySelector('#team-settings-workspace');
                const name = root.querySelector('.gr-name');
                name.value = 'Draft';
                name.dispatchEvent(new Event('input', { bubbles: true }));
                root.querySelector('.sv-save').click();
            })(); true`);
            await waitFor(`document.querySelector('#team-settings-workspace .gr-name').value === 'Latest${status}' && /reloaded/i.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'conflict reload ' + status);
        }
        assert.deepEqual(await ev('window.__matches'), ['"read"', '"saved"', '"read412"']);
        await ev(`window.__deny = 'hub_changes_off'; document.querySelector('#team-settings-workspace input[name=goal_requests]').click(); document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor(`/turned off on this computer/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'changes disabled');
        await ev(`window.__deny = 'owner_only'; document.querySelector('#team-settings-workspace .sv-save').click(); true`);
        await waitFor(`/linked to can do that/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'access revoked');
        assert.equal(await ev('window.__matches.length'), 3, 'refreshed roster is clean on unrelated saves');

        // Cloud owner preserves full planning_approval control (#29486).
        await ev(`document.querySelector('#qa-ts-host').remove(); window.__deny = null; window.__puts = []; window.__shared = false; window.__owner = true; window.__mode = 'launch'; window.__caps = []; true`);
        await ev(`import((window.__coralStatic || '/static/') + 'team_settings_page.js').then(m => m.showTeamSettingsPage(${JSON.stringify(TEAM)}, { page: document.body.appendChild(Object.assign(document.createElement('div'), { id: 'qa-ts-host', style: 'position:fixed;inset:0;display:flex;z-index:50;background:var(--bg-primary)' })) })); true`);
        await waitFor(`!!document.querySelector('#team-settings-workspace .sv[data-ready]')`, 'owner settings page to load', 15000);
        for (const key of ['auth_request_notify', 'planning_approval', 'goals_need_approval', 'tasks_need_approval', 'require_goal', 'goal_requests']) {
            assert.equal(await locked(key), false, 'owner unlocks ' + key);
        }
        await ev(`(() => {
            const root = document.querySelector('#team-settings-workspace');
            const pa = root.querySelector('select[name=planning_approval]');
            pa.value = 'tasks';
            pa.dispatchEvent(new Event('input', { bubbles: true }));
            pa.dispatchEvent(new Event('change', { bubbles: true }));
            root.querySelector('.sv-save').click();
        })(); true`);
        await waitFor(`window.__puts.length >= 2`, 'owner planning_approval save');
        assert.deepEqual(await ev('window.__puts'), [
            { subscriber_id: 'Operator', require_goal: true },
            { subscriber_id: 'Operator', goals_need_approval: true, tasks_need_approval: true },
        ], 'owner planning_approval preset saves require_goal and both approval flags');
        await waitFor(`/Saved/.test(document.querySelector('#team-settings-workspace .sv-status').textContent)`, 'owner planning_approval saved');
        ok('cloud owner: full planning_approval preset control preserved');
    } catch (e) {
        console.error(e);
        process.exitCode = 1;
    } finally {
        await removeBoards(ev, [NAME]);
        await client.close();
    }
})();
