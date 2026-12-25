// Task #29425 (Hub #29389 Slice B): remote Update UI for shared Launch collaborators gated on server_collab_update/1
// + Local Settings disclosure note beside "Let Coral Hub relaunch this Coral to install updates".
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

const LAUNCH_CAP = '11111111-1111-4111-8111-111111111111';
const LAUNCH_OLD = '22222222-2222-4222-8222-222222222222';
const INTERACT_CAP = '33333333-3333-4333-8333-333333333333';
const VIEW_CAP = '44444444-4444-4444-8444-444444444444';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        // Part 1: Zero-owned-computers Hub recipient with 4 shared computers.
        await setupHubWorld({
            client, Page, Emulation,
            width: 1280, height: 900, mobile: false,
            inbox: 'native', needs: true, hubFeed: true,
            bootExtra: '"sharedComputers":true',
        });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `(() => {
                window.__noComputers = true;
                const LAUNCH_CAP = ${JSON.stringify(LAUNCH_CAP)};
                const LAUNCH_OLD = ${JSON.stringify(LAUNCH_OLD)};
                const INTERACT_CAP = ${JSON.stringify(INTERACT_CAP)};
                const VIEW_CAP = ${JSON.stringify(VIEW_CAP)};
                const sharedRows = [
                    { id: LAUNCH_CAP, label: 'Collab Launch New', shared: true, owner: false, online: true, access_mode: 'launch', effective_mode: 'launch', coral_version: '2.2.7', latest_coral: '2.2.8', update: 'available', capabilities: ['server_collab_areas/1', 'server_collab_update/1'] },
                    { id: LAUNCH_OLD, label: 'Collab Launch Old', shared: true, owner: false, online: true, access_mode: 'launch', effective_mode: 'launch', coral_version: '2.2.6', latest_coral: '2.2.8', update: 'available', capabilities: ['server_collab_areas/1'] },
                    { id: INTERACT_CAP, label: 'Collab Interact', shared: true, owner: false, online: true, access_mode: 'interact', effective_mode: 'interact', coral_version: '2.2.7', latest_coral: '2.2.8', update: 'available', capabilities: ['server_collab_update/1'] },
                    { id: VIEW_CAP, label: 'Collab View', shared: true, owner: false, online: true, access_mode: 'view', effective_mode: 'view', coral_version: '2.2.7', latest_coral: '2.2.8', update: 'available', capabilities: ['server_collab_update/1'] },
                ];
                window.__updCalls = [];
                window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'none', hub_state: 'hub_relaunch_off', relaunch: { available: false, reason: 'hub_relaunch_off', restarts: [] } } };
                window.__relaunchReply = { status: 202, body: { ok: true, operation: 'op-1' } };
                window.__relaunchBodies = [];
                const prev = window.fetch;
                const json = (x, status = 200) => Promise.resolve(new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => {
                    const p = new URL(String(u), location.href);
                    if (p.pathname === '/api/servers') return json({ servers: sharedRows });
                    const m = p.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                    if (m) {
                        const [, srv, path] = m;
                        if (path === '/api/sessions/live') return json({ sessions: srv === LAUNCH_CAP ? [{ session_id: 's1', name: 'worker-1', display_name: 'Worker', agent_type: 'claude', working_directory: '/tmp/w', server: 'local', sleeping: false, archived: false, status: 'idle' }] : [] });
                        if (path === '/api/system/update') {
                            window.__updCalls.push({ srv, path, method: (o.method || 'GET').toUpperCase() });
                            return json(window.__updReply.body, window.__updReply.status);
                        }
                        if (path === '/api/system/update/relaunch') {
                            window.__updCalls.push({ srv, path, method: (o.method || 'GET').toUpperCase() });
                            try { window.__relaunchBodies.push(JSON.parse(o.body || '{}')); } catch {}
                            return json(window.__relaunchReply.body, window.__relaunchReply.status);
                        }
                    }
                    return prev(u, o);
                };
            })();`,
        });

        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady(ev, 'startup', 'settings');
        await waitFor(`document.body.textContent.includes('Worker')`, 'zero-owned-computers recipient loads shared agent', 15000);

        await ev(`window.switchNavTab('servers'); true`);
        await waitFor(`!!document.getElementById('server-row-${LAUNCH_CAP}')`, 'Computers list renders shared computers', 10000);

        // Verify exact list-row gating across all 4 shared computers.
        const listTags = await ev(`Object.fromEntries(${JSON.stringify([LAUNCH_CAP, LAUNCH_OLD, INTERACT_CAP, VIEW_CAP])}.map(id => {
            const el = document.querySelector('#server-row-' + id + ' .server-update-badge');
            return [id, { tag: el?.tagName || null, aria: el?.getAttribute('aria-label') || '' }];
        }))`);
        assert.equal(listTags[LAUNCH_CAP].tag, 'BUTTON', 'shared Launch WITH server_collab_update/1 gets active Update button in list');
        assert.match(listTags[LAUNCH_CAP].aria, /Collab Launch New/, 'list button carries accessible computer name');
        assert.equal(listTags[LAUNCH_OLD].tag, 'SPAN', 'shared Launch WITHOUT server_collab_update/1 stays passive in list');
        assert.equal(listTags[INTERACT_CAP].tag, 'SPAN', 'shared Interact WITH server_collab_update/1 stays passive in list');
        assert.equal(listTags[VIEW_CAP].tag, 'SPAN', 'shared View WITH server_collab_update/1 stays passive in list');

        // Verify no /api/system/update calls went to ineligible shared computers.
        assert.equal(await ev(`window.__updCalls.some(c => c.srv !== ${JSON.stringify(LAUNCH_CAP)})`), false, 'ineligible shared computers never receive /api/system/update calls');

        // Check machine page for View (passive Update + no Change to Interact), Old Launch (passive Update), and New Launch (active Update).
        await ev(`document.querySelector('#server-row-${VIEW_CAP} .cs-open').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${VIEW_CAP}.cs-page')`, 'View page opens', 6000);
        assert.equal(await ev(`document.querySelector('#server-row-${VIEW_CAP}.cs-page .server-update-badge').tagName`), 'SPAN', 'View page keeps Update passive');
        assert.equal(await ev(`!!document.querySelector('#server-row-${VIEW_CAP}.cs-page .computer-start-change')`), false, 'View page keeps Change to Interact owner-only');
        assert.equal(await ev(`!!document.querySelector('#server-row-${VIEW_CAP}.cs-page .cs-shared-update-limits')`), false, 'View page omits shared update limits note');
        await ev(`document.getElementById('servers-back').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${LAUNCH_OLD} .cs-open')`, 'back to list', 6000);

        await ev(`document.querySelector('#server-row-${LAUNCH_OLD} .cs-open').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${LAUNCH_OLD}.cs-page')`, 'Old Launch page opens', 6000);
        assert.equal(await ev(`document.querySelector('#server-row-${LAUNCH_OLD}.cs-page .server-update-badge').tagName`), 'SPAN', 'Old Launch page (missing capability) keeps Update passive');
        assert.equal(await ev(`!!document.querySelector('#server-row-${LAUNCH_OLD}.cs-page .cs-shared-update-limits')`), false, 'Old Launch page omits shared update limits note');
        await ev(`document.getElementById('servers-back').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${LAUNCH_CAP} .cs-open')`, 'back to list', 6000);

        await ev(`document.querySelector('#server-row-${LAUNCH_CAP} .cs-open').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${LAUNCH_CAP}.cs-page button.server-update-badge')`, 'New Launch page shows active Update button', 6000);
        assert.equal(await ev(`!!document.querySelector('#server-row-${LAUNCH_CAP}.cs-page .cs-rename-btn')`), false, 'New Launch page omits owner Rename');
        assert.equal(await ev(`!!document.querySelector('#server-row-${LAUNCH_CAP}.cs-page .cs-more-btn')`), false, 'New Launch page omits owner More/Revoke');
        assert.match(await ev(`document.querySelector('#server-row-${LAUNCH_CAP}.cs-page .cs-shared-update-limits')?.textContent || ''`), /Update checks and restart limits are shared with the owner\./, 'shared Launch page shows shared limits note');

        const clickPageUpdate = () => ev(`document.querySelector('#server-row-${LAUNCH_CAP}.cs-page button.server-update-badge').click(); true`);
        const dialogVisible = () => ev(`(() => { const d = document.getElementById('update-confirm-modal'); return !!d && d.style.display !== 'none'; })()`);

        // 1. HubRelaunchSetting off: clear toast, no dialog.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'none', hub_state: 'hub_relaunch_off', relaunch: { available: false, reason: 'hub_relaunch_off', restarts: [] } } }; true`);
        await clickPageUpdate();
        await waitFor(`/relaunch to install updates/i.test(document.body.innerText)`, 'hub_relaunch_off toast shown', 6000);
        assert.equal(await dialogVisible(), false, 'hub_relaunch_off does not open confirmation dialog');

        // 2. Windows local approval required: clear toast, no dialog.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', staged: { version: '2.2.8', verified: true }, relaunch: { available: false, reason: 'local_approval_needed', restarts: [] } } }; true`);
        await clickPageUpdate();
        await waitFor(`/Windows needs someone at this computer/i.test(document.body.innerText)`, 'Windows local approval refusal surfaced', 6000);
        assert.equal(await dialogVisible(), false, 'Windows local approval does not open confirmation dialog');

        // 3. Grant revoked before status read (403 without leaking raw error text).
        await ev(`window.__updReply = { status: 403, body: { code: 'revoked', error: '<img src=x onerror=alert(1)>' } }; true`);
        await clickPageUpdate();
        await waitFor(`/revoked or is no longer allowed/i.test(document.body.innerText)`, 'revoked 403 refusal surfaced cleanly', 6000);
        assert.equal(await ev(`document.body.innerText.includes('<img')`), false, 'raw error text never echoed');
        assert.equal(await dialogVisible(), false, 'revoked 403 does not open dialog');

        // 4. Staged + verified with relaunch.available=true and absent ack (#29495 / Hub #380193):
        //    preserves readable status, disables relaunch, shows exact confirmation-unavailable text, never auto-relaunches,
        //    and re-enables relaunch once a manual status refresh returns a valid ack.
        await ev(`window.__updCalls.length = 0; window.__relaunchBodies.length = 0;
            window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: true, restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } } }; true`);
        await clickPageUpdate();
        await waitFor(`document.getElementById('update-confirm-modal')?.style.display === 'flex'`, 'dialog opens preserving readable status when ack is absent', 6000);
        const missingAckState = await ev(`(() => {
            const m = document.getElementById('update-confirm-modal');
            const go = m.querySelector('.update-go');
            const ref = m.querySelector('.update-refresh');
            return {
                text: m.innerText,
                goDisabled: !!go?.disabled,
                refreshVisible: !!ref && !ref.hidden && !ref.disabled,
                refreshText: ref?.textContent?.trim() || '',
                relaunchPosts: window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length,
            };
        })()`);
        assert.match(missingAckState.text, /2\.2\.8/, 'staged version preserved');
        assert.match(missingAckState.text, /2\.2\.7/, 'installed version preserved');
        assert.match(missingAckState.text, /Worker/, 'restarting agent list preserved');
        assert.match(missingAckState.text, /Update confirmation unavailable\. Check status again shortly\./, 'exact missing-ack message shown');
        assert.match(missingAckState.text, /Update checks and restart limits are shared with the owner\./, 'shared limits note visible in shared collaborator dialog');
        assert.equal(missingAckState.goDisabled, true, 'relaunch button disabled while ack is absent');
        assert.equal(missingAckState.refreshVisible, true, 'status refresh button usable while ack is absent');
        assert.equal(missingAckState.relaunchPosts, 0, 'no automatic relaunch POST when ack is absent');

        // Refreshing while ack is still blank keeps status readable and relaunch disabled.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: true, ack: '   ', restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } } };
            window.__statusCountBefore = window.__updCalls.filter(c => c.path === '/api/system/update').length;
            document.querySelector('#update-confirm-modal .update-refresh').click(); true`);
        await waitFor(`window.__updCalls.filter(c => c.path === '/api/system/update').length > window.__statusCountBefore`, 'manual status refresh fires fresh GET', 6000);
        await waitFor(`!document.querySelector('#update-confirm-modal .update-refresh')?.disabled`, 'refresh button re-enables when ack is still missing', 6000);
        assert.equal(await ev(`document.querySelector('#update-confirm-modal .update-go').disabled`), true, 'relaunch stays disabled when refreshed ack is blank');
        assert.match(await ev(`document.getElementById('update-confirm-modal').innerText`), /Update confirmation unavailable\. Check status again shortly\./);
        assert.equal(await ev(`window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length`), 0, 'still no relaunch POST after blank-ack refresh');

        // Refreshing once Hub supplies a valid ack re-enables relaunch cleanly WITHOUT auto-relaunching.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: true, ack: 'collab-ack-1', restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } } };
            document.querySelector('#update-confirm-modal .update-refresh').click(); true`);
        await waitFor(`document.querySelector('#update-confirm-modal .update-go')?.disabled === false`, 'relaunch re-enables after fresh status read supplies ack', 6000);
        assert.equal(await ev(`!!document.querySelector('#update-confirm-modal .update-missing-ack')`), false, 'missing-ack notice clears once ack arrives');
        assert.equal(await ev(`window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length`), 0, 'fresh ack never triggers automatic relaunch');
        assert.match(await ev(`document.getElementById('update-confirm-modal').innerText`), /Worker/);

        // 5. Mid-flow 403 revocation inside dialog surfaces refusal; then 202 succeeds with the refreshed ack.
        await ev(`window.__relaunchReply = { status: 403, body: { error: 'grant revoked mid-flow' } }; true`);
        await ev(`document.querySelector('#update-confirm-modal .update-go').click(); true`);
        await waitFor(`/revoked or is no longer allowed/i.test(document.getElementById('update-confirm-modal')?.innerText || '')`, 'mid-flow 403 revocation surfaced in dialog', 6000);
        assert.equal(await ev(`document.getElementById('update-confirm-modal').innerText.includes('grant revoked mid-flow')`), false, 'raw 403 error string never echoed in dialog');

        await ev(`window.__relaunchReply = { status: 202, body: { ok: true, operation: 'op-2' } }; true`);
        await ev(`document.querySelector('#update-confirm-modal .update-go').click(); true`);
        await waitFor(`/Installing Coral 2\\.2\\.8/.test(document.getElementById('update-confirm-modal')?.innerText || '')`, '202 relaunch proceeds cleanly', 6000);
        assert.deepEqual(await ev(`window.__relaunchBodies.slice(-1)`), [{ ack: 'collab-ack-1' }], 'relaunch sends exact ack');

        // 6. Ambiguous 502 on relaunch POST (#29506 / Hub #380355):
        //    strictly ONE relaunch POST (zero retries), automatic single status GET, exact unknown-status text when
        //    re-read fails or cannot confirm outcome, manual Check status stays enabled and updates once confirmed.
        await ev(`document.querySelector('#update-confirm-modal .update-later').click();
            window.__updCalls.length = 0; window.__relaunchBodies.length = 0;
            window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: true, ack: 'collab-ack-502', restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } } };
            true`);
        await clickPageUpdate();
        await waitFor(`document.getElementById('update-confirm-modal')?.style.display === 'flex' && document.querySelector('#update-confirm-modal .update-go')?.disabled === false`, 'dialog reopens ready for 502 test', 6000);
        await ev(`window.__updCalls.length = 0;
            window.__relaunchReply = { status: 502, body: { error: 'upstream bad gateway' } };
            window.__updReply = { status: 502, body: { error: 'status bad gateway' } };
            document.querySelector('#update-confirm-modal .update-go').click(); true`);
        await waitFor(`!!document.querySelector('#update-confirm-modal .update-restart-unknown')`, '502 relaunch enters restart-unknown state after automatic GET', 6000);
        const s502 = await ev(`(() => {
            const m = document.getElementById('update-confirm-modal');
            const go = m.querySelector('.update-go');
            const ref = m.querySelector('.update-refresh');
            return {
                text: m.innerText,
                goDisabled: !!go?.disabled,
                refreshEnabled: !!ref && !ref.hidden && !ref.disabled,
                posts: window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length,
                gets: window.__updCalls.filter(c => c.path === '/api/system/update').length,
            };
        })()`);
        assert.equal(s502.posts, 1, '502 relaunch sends strictly one POST (zero retries)');
        assert.equal(s502.gets, 1, '502 relaunch triggers one automatic status GET');
        assert.match(s502.text, /Restart status unknown\. Check status again shortly\./, 'exact restart-unknown message shown');
        assert.match(s502.text, /Update checks and restart limits are shared with the owner\./, 'shared limits note preserved after 502');
        assert.match(s502.text, /2\.2\.8/, 'staged version preserved after 502');
        assert.match(s502.text, /Worker/, 'restarting agent list preserved after 502');
        assert.equal(s502.text.includes('bad gateway'), false, 'raw 502 error text never echoed');
        assert.equal(s502.goDisabled, true, 'relaunch button stays disabled while restart status is unknown');
        assert.equal(s502.refreshEnabled, true, 'manual Check status button stays enabled while restart status is unknown');

        // Manual Check status when status still cannot confirm restart outcome (unchanged staged) keeps unknown text and zero retries.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', relaunching: false, staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: true, ack: 'collab-ack-after', restarts: [{ session_id: 's1', name: 'Worker', state: 'working' }] } } };
            document.querySelector('#update-confirm-modal .update-refresh').click(); true`);
        await waitFor(`window.__updCalls.filter(c => c.path === '/api/system/update').length === 2`, 'manual Check status fires fresh GET', 6000);
        await waitFor(`!document.querySelector('#update-confirm-modal .update-refresh')?.disabled`, 'Check status re-enables while still unknown', 6000);
        assert.match(await ev(`document.getElementById('update-confirm-modal').innerText`), /Restart status unknown\. Check status again shortly\./);
        assert.equal(await ev(`document.querySelector('#update-confirm-modal .update-go').disabled`), true, 'relaunch remains disabled on unconfirmed staged re-read');
        assert.equal(await ev(`window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length`), 1, 'manual refresh never repeats relaunch POST');

        // Manual Check status when Hub confirms relaunching=true transitions cleanly to Installing state with zero extra POSTs.
        await ev(`window.__updReply = { status: 200, body: { enabled: true, installed: '2.2.7', state: 'staged', hub_state: 'staged', relaunching: true, staged: { version: '2.2.8', verified: true, staged_at: '2026-12-25T17:00:00Z', days_ready: 0 }, relaunch: { available: false, reason: 'applying', restarts: [] } } };
            document.querySelector('#update-confirm-modal .update-refresh').click(); true`);
        await waitFor(`/Installing Coral 2\\.2\\.8/.test(document.getElementById('update-confirm-modal')?.innerText || '')`, 'manual Check status confirms in-flight restart cleanly', 6000);
        assert.equal(await ev(`window.__updCalls.filter(c => c.path === '/api/system/update/relaunch').length`), 1, 'confirmed restart still has strictly one relaunch POST');
        assert.deepEqual(await ev(`window.__cspViolations`), [], 'zero CSP violations');
    } finally {
        await client.close();
    }

    // Part 2: Local Settings disclosure note (Settings > Coral Hub and remote access + Settings > Updates).
    const c2 = await connect();
    try {
        await c2.Page.enable();
        await c2.Page.addScriptToEvaluateOnNewDocument({ source: c2.PRELOAD });
        await c2.Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await c2.Page.navigate({ url: process.env.CORAL_TEST_URL + '/' });
        await c2.Page.loadEventFired();
        await c2.install();
        await coralReady(c2.ev);
        await c2.ev(`(() => {
            window.__needsHere = false;
            const R = window.fetch;
            const json = b => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
            window.fetch = (u, o = {}) => {
                const p = new URL(String(u), location.origin).pathname;
                if (p === '/api/cloud/status') return json({ configured: true, state: 'connected', hub_url: 'https://app.coralhub.dev', label: 'my-mac', max_mode: 'launch', max_mode_saved: true, hub_relaunch_updates: false, hub_relaunch_available: true, hub_relaunch_needs_here: window.__needsHere });
                if (p === '/api/system/update') return json({ enabled: true, relaunch_available: true, installed: '2.2.7', state: 'none', relaunch: { available: false, reason: 'nothing_staged', restarts: [] } });
                return R(u, o);
            };
            return import((window.__coralStatic || '/static/') + 'update_flag.js').then(m => { m.setUpdatesEnabled(true); return true; });
        })()`);
        await c2.ev(`window.showSettingsModal('network'); true`);
        await c2.waitFor(`!!document.getElementById('settings-cloud-hub-relaunch-collab')`, 'hub relaunch disclosure note exists', 8000);
        await c2.waitFor(`!document.getElementById('settings-cloud-more')?.hidden && !document.getElementById('settings-cloud-hub-relaunch-collab')?.hidden`, 'hub relaunch disclosure note shown on non-Windows', 8000);
        // A status poll can redraw the section and close the fold again, so open it each time the wait looks (task #29473: failed 1 run in 3 alone).
        await c2.waitFor(`(() => { const d = document.getElementById('settings-cloud-more'); if (d) d.open = true; const n = document.getElementById('settings-cloud-hub-relaunch-collab'); return !!n && n.getClientRects().length > 0; })()`, 'hub relaunch disclosure note is drawn', 8000);
        const netNote = await c2.ev(`(() => {
            const box = document.getElementById('settings-cloud-hub-relaunch');
            const note = document.getElementById('settings-cloud-hub-relaunch-collab');
            return { text: note.textContent.trim(), describedBy: box.getAttribute('aria-describedby') || '', visible: note.getClientRects().length > 0 };
        })()`);
        assert.equal(netNote.visible, true, 'disclosure note is visible beside the local Hub update switch');
        assert.match(netNote.describedBy, /settings-cloud-hub-relaunch-collab/, 'switch is described by the collaborator disclosure note');
        assert.match(netNote.text, /collaborators with Launch access/i);
        assert.match(netNote.text, /restarts Coral only/i);
        assert.match(netNote.text, /tmux agents keep running.*non-tmux agents stop/i);
        assert.match(netNote.text, /does not reboot/i);

        // On Windows (hub_relaunch_needs_here: true), the collaborator note is hidden alongside the Windows-only state text.
        await c2.ev(`window.__needsHere = true; import((window.__coralStatic || '/static/') + 'cloud_connect.js').then(m => m.loadCloudStatus()).then(() => true)`);
        await c2.waitFor(`document.getElementById('settings-cloud-hub-relaunch-collab').hidden === true`, 'Windows hides collaborator update note', 6000);

        // Settings > Updates pane also shows the disclosure note beside "Relaunch from Coral Hub" on non-Windows.
        await c2.ev(`window.__needsHere = false; import((window.__coralStatic || '/static/') + 'update_ui.js').then(async m => { if (m.startUpdateUi) m.startUpdateUi(); await m.refreshUpdateStatus(); window.showSettingsModal('updates'); return true; })`);
        await c2.waitFor(`!!document.querySelector('#update-pane-body .update-hub-collab-note')`, 'Updates pane shows collaborator disclosure note', 8000);
        const updNote = await c2.ev(`document.querySelector('#update-pane-body .update-hub-collab-note').textContent.trim()`);
        assert.match(updNote, /collaborators with Launch access.*does not reboot/i);
        console.log('PASS shared_collab_update_browser: Slice B capability gate, refusal surfacing, and Settings disclosure pass');
    } finally {
        await c2.client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
