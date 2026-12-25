// Shared computers on Coral Hub (#28854 / #29334): one registry, ordinary /api/remote/{id}/ URLs,
// shared:true on GET /api/servers, sharedComputers:true in cloud boot. Verifies Agents sidebar merge,
// nested-remote filtering, Computers list & machine page without owner controls or owner API calls,
// personalInboxAllowed boundaries, and zero CSP violations.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

const GRANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VIEW_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await setupHubWorld({
            client, Page, Emulation,
            width: 1280, height: 800, mobile: false,
            inbox: 'native', needs: true, hubFeed: true,
            bootExtra: '"sharedComputers":true',
        });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `(() => {
                const GRANT_ID = ${JSON.stringify(GRANT_ID)};
                const VIEW_ID = ${JSON.stringify(VIEW_ID)};
                const sharedRows = [
                    { id: GRANT_ID, label: 'Shared Mac', shared: true, online: true, access_mode: 'interact', effective_mode: 'interact', coral_version: '2.2.0', update: 'available', latest_version: '2.2.4' },
                    { id: VIEW_ID, label: 'Viewer Box', shared: true, online: true, access_mode: 'view', effective_mode: 'view' },
                ];
                window.__sharedForbiddenCalls = [];
                window.__sharedRemotePaths = [];
                const prev = window.fetch;
                const json = x => Promise.resolve(new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => {
                    const p = new URL(String(u), location.href);
                    if (p.pathname === '/api/servers') {
                        if (window.__refreshCase) {
                            if (o.cache === 'no-store') window.__watchReads++;
                            else window.__computerReads++;
                            if (window.__refreshCase === 'registry') return Promise.resolve(new Response(null, {status:503}));
                            return json({servers: window.__refreshCase === 'removed' ? [] : [sharedRows[0]]});
                        }
                        return json({ servers: (window.__noComputers ? [] : (window.__computers || [])).concat(sharedRows) });
                    }
                    const m = p.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                    if (m && (m[1] === GRANT_ID || m[1] === VIEW_ID)) {
                        const [, srv, path] = m;
                        window.__sharedRemotePaths.push({ srv, path });
                        if (path === '/api/sessions/live') {
                            if (window.__refreshCase === 'remote') return Promise.resolve(new Response(null, {status:503}));
                            if (srv === GRANT_ID) {
                                return json({
                                    sessions: [
                                        { session_id: 'shared-1', name: 'shared-1', display_name: 'Shared Agent', agent_type: 'claude', working_directory: '/tmp/shared-1', server: 'local', sleeping: false, archived: false, status: 'idle' },
                                        { session_id: 'nested-1', name: 'nested-1', display_name: 'Nested Remote', agent_type: 'claude', working_directory: '/tmp/nested-1', server: 'other-box', sleeping: false, archived: false, status: 'idle' },
                                    ],
                                });
                            }
                            return json({ sessions: [] });
                        }
                        const area = path === '/api/resources' ? (window.__queueArea || 'resources') : path === '/api/scheduled/jobs' ? 'automations' : path.startsWith('/api/token-usage') ? 'analytics' : '';
                        if (area && window.__refusal) {
                            return Promise.resolve(Response.json(window.__refusal === 403 ? { code: 'collab_area_off', area } : { error: 'unavailable' }, { status: window.__refusal }));
                        }
                        if (path === '/api/skills') return json({ skills: [{ id: 's1', name: 'deploy-helper', description: 'Shared skill', status: 'approved', version: '1.0.0' }] });
                        if (path === '/api/resources') return json({ resources: [{ name: 'mini', slots: 2, active: [], queue: [] }] });
                        if (path === '/api/scheduled/jobs') return json({ jobs: [{ id: 'j1', name: 'Nightly build', cron_expr: '0 2 * * *', enabled: true }] });
                        if (path === '/api/team-artifacts' && window.__sharedArtifactsOwnerOnly && srv === GRANT_ID) {
                            return Promise.resolve(Response.json({ error: 'owner_only', code: 'owner_only' }, { status: 403 }));
                        }
                        if (path === '/api/operator-asks' && srv === GRANT_ID && window.__sharedAsk) {
                            return json([window.__sharedAsk]);
                        }
                        if (path === '/api/proposals' && srv === GRANT_ID) return json({ proposals: [] });
                        if (path === '/api/board/shared-team/status' && srv === GRANT_ID) return json({ agents: [] });
                        if (path === '/api/board/shared-team/goals' && srv === GRANT_ID) return json({ goals: [] });
                        if (/^\\/api\\/(launch-disclosure|device-keys|update)/.test(path)) {
                            window.__sharedForbiddenCalls.push(srv + path);
                        }
                    }
                    return prev(u, o);
                };
            })();`,
        });

        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady(ev, 'startup', 'settings');

        // watchShares fetches /api/servers and /api/remote/{id}/api/sessions/live, merging shared sessions into the sidebar.
        await waitFor(`document.body.textContent.includes('Shared Agent')`, 'shared computer agent appears in Agents sidebar', 15000);
        assert.equal(await ev(`document.body.textContent.includes('Nested Remote')`), false, 'nested remote sessions from a shared hub are filtered out');

        const stateCheck = await ev(`Promise.all([import(${S} + 'server_base.js'), import(${S} + 'server_access.js'), import(${S} + 'state.js')]).then(async ([B, A, St]) => {
            const shared = (St.state.servers || []).find(s => s.id === ${JSON.stringify(GRANT_ID)});
            const access = await A.serverAccess(${JSON.stringify(GRANT_ID)});
            return {
                owner: shared?.owner,
                shared: shared?.shared,
                online: shared?.online,
                interactRead: B.personalInboxAllowed(${JSON.stringify(GRANT_ID)}, false),
                interactWrite: B.personalInboxAllowed(${JSON.stringify(GRANT_ID)}, true),
                viewRead: B.personalInboxAllowed(${JSON.stringify(VIEW_ID)}, false),
                viewWrite: B.personalInboxAllowed(${JSON.stringify(VIEW_ID)}, true),
                mayInteract: access?.mayInteract,
                mayLaunch: access?.mayLaunch,
            };
        })`);
        assert.deepEqual(stateCheck, {
            owner: false,
            shared: true,
            online: true,
            interactRead: true,
            interactWrite: true,
            viewRead: true,
            viewWrite: false,
            mayInteract: true,
            mayLaunch: false,
        }, 'shared computer inventory, access, and personalInboxAllowed flags match grant');

        // Open Computers tab and verify shared row & machine page omit owner-only controls and fetches.
        await ev(`window.switchNavTab('servers'); true`);
        await waitFor(`!!document.getElementById('server-row-${GRANT_ID}')`, 'shared computer row renders in Computers table', 10000);
        const rowInfo = await ev(`(() => {
            const tr = document.getElementById('server-row-${GRANT_ID}');
            return {
                text: tr.textContent,
                signed: tr.querySelector('.cs-col-signed')?.textContent?.trim(),
                hasSelect: !!tr.querySelector('select'),
            };
        })()`);
        assert.match(rowInfo.text, /Shared Mac/);
        assert.match(rowInfo.text, /Shared · Interact/);
        assert.equal(rowInfo.signed, '—', 'signed devices cell shows em dash for shared computer');
        assert.equal(rowInfo.hasSelect, false, 'shared computer row has no Hub access select');

        await ev(`document.querySelector('#server-row-${GRANT_ID} .cs-open').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${GRANT_ID}.cs-page')`, 'shared computer page opens', 10000);
        const pageInfo = await ev(`(() => {
            const p = document.querySelector('#server-row-${GRANT_ID}.cs-page');
            return {
                text: p.textContent,
                rename: !!p.querySelector('.cs-rename-btn'),
                more: !!p.querySelector('.cs-more-btn'),
                select: !!p.querySelector('select'),
                updateBtn: !!p.querySelector('button.server-update-badge'),
                guidance: !!p.querySelector('[data-hub-join-guidance]'),
                disclosure: !!p.querySelector('.cs-launch-disclosure'),
            };
        })()`);
        assert.match(pageInfo.text, /Shared Mac/);
        assert.match(pageInfo.text, /Shared · Interact/);
        assert.equal(pageInfo.rename, false, 'shared page has no Rename button');
        assert.equal(pageInfo.more, false, 'shared page has no More/Revoke menu');
        assert.equal(pageInfo.select, false, 'shared page has no Hub access picker');
        assert.equal(pageInfo.updateBtn, false, 'shared page has no interactive owner Update button');
        assert.equal(pageInfo.guidance, false, 'shared page omits owner join guidance');
        assert.equal(pageInfo.disclosure, false, 'shared page omits owner launch disclosure');

        // Navigate back and open the View-mode shared computer page: no Change to Interact button.
        await ev(`document.getElementById('servers-back').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${VIEW_ID} .cs-open')`, 'back to Computers list', 10000);
        await ev(`document.querySelector('#server-row-${VIEW_ID} .cs-open').click(); true`);
        await waitFor(`!!document.querySelector('#server-row-${VIEW_ID}.cs-page')`, 'View-mode shared computer page opens', 10000);
        const viewPage = await ev(`(() => {
            const p = document.querySelector('#server-row-${VIEW_ID}.cs-page');
            const btns = [...p.querySelectorAll('.computer-start-btn')];
            return {
                text: p.textContent,
                allDisabled: btns.length === 3 && btns.every(b => b.disabled),
                hasChangeBtn: !!p.querySelector('.computer-start-change'),
            };
        })()`);
        assert.match(viewPage.text, /Shared · View/);
        assert.equal(viewPage.allDisabled, true, 'View-mode shared computer disables start buttons');
        assert.equal(viewPage.hasChangeBtn, false, 'View-mode shared computer omits Change to Interact button');

        assert.deepEqual(await ev(`window.__sharedForbiddenCalls`), [], 'no owner-only launch-disclosure, device-keys, or update calls sent for shared computers');
        assert.deepEqual(await ev(`window.__cspViolations`), [], 'zero CSP violations');

        // Part 2: Recipient-only parity (ZERO owned computers — only shared:true rows from /api/servers).
        const { identifier } = await Page.addScriptToEvaluateOnNewDocument({ source: `window.__noComputers = true;` });
        try {
            await Page.navigate({ url: BASE + '/' });
            await Page.loadEventFired();
            await coralReady(ev, 'startup', 'settings');

            await waitFor(`document.body.textContent.includes('Shared Agent')`, 'recipient-only: shared agent appears in Agents sidebar', 15000);
            assert.equal(await ev(`document.body.classList.contains('hub-no-machine')`), false, 'recipient-only: no hub-no-machine empty-state dead-end');

            await ev(`window.switchNavTab('servers'); true`);
            await waitFor(`!!document.getElementById('server-row-${GRANT_ID}')`, 'recipient-only: shared computer appears in Computers list', 10000);
            assert.equal(await ev(`document.getElementById('servers-tab-body').textContent.includes('No computers connected yet')`), false, 'recipient-only: Computers list has no empty-state dead-end');
            assert.equal(await ev(`!!document.querySelector('#cs-add-machine.cs-enroll-closed')`), true, 'recipient-only: enroll panel stays collapsed');

            await ev(`window.switchNavTab('skills'); true`);
            await waitFor(`window.__sharedRemotePaths.some(r => r.srv === ${JSON.stringify(GRANT_ID)} && r.path === '/api/skills')`, 'recipient-only: Skills reads via ordinary /api/remote/{id}/api/skills', 10000);
            await waitFor(`document.getElementById('skills-view').textContent.includes('deploy-helper')`, 'recipient-only: Skills renders shared computer skill', 10000);

            await ev(`window.switchNavTab('queue'); true`);
            await waitFor(`window.__sharedRemotePaths.some(r => r.srv === ${JSON.stringify(GRANT_ID)} && r.path === '/api/resources')`, 'recipient-only: Queues reads via ordinary /api/remote/{id}/api/resources', 10000);

            await ev(`window.switchNavTab('automations'); true`);
            await waitFor(`window.__sharedRemotePaths.some(r => r.srv === ${JSON.stringify(GRANT_ID)} && r.path === '/api/scheduled/jobs')`, 'recipient-only: Automations reads via ordinary /api/remote/{id}/api/scheduled/jobs', 10000);
            await waitFor(`document.getElementById('scheduler-detail').textContent.includes('Nightly build')`, 'recipient-only: Automations renders shared computer job', 10000);

            await ev(`window.switchNavTab('tokens'); true`);
            await waitFor(`window.__sharedRemotePaths.some(r => r.srv === ${JSON.stringify(GRANT_ID)} && (r.path === '/api/token-usage' || r.path.startsWith('/api/token-usage/')))`, 'recipient-only: Analytics reads via ordinary /api/remote/{id}/api/token-usage*', 10000);

            const inboxOnly = await ev(`import(${S} + 'inbox_servers.js').then(m => m.inboxSources())`);
            assert.deepEqual(inboxOnly, [GRANT_ID, VIEW_ID], 'recipient-only: Inbox sources include shared computers without any owned computer');

            // Slice A (#29396): zero-owned-computers shared collaborator remove-wait, ask buttons, and team Needs you parity
            const sliceACheck = await ev(`Promise.all([import(${S} + 'dismiss_wait.js'), import(${S} + 'inbox_servers.js'), import(${S} + 'operator_asks.js')]).then(async ([DW, IS, OA]) => {
                const base = { name: 'shared-1', session_id: 'shared-1', agent_type: 'claude', waiting_for_input: true, wait_ignored: true, waiting_kind: 'permission', waiting_since: '2026-11-08T00:00:00Z' };
                const canRemoveInteract = DW.canRemoveWait({ ...base, server: ${JSON.stringify(GRANT_ID)} });
                const canRemoveView = DW.canRemoveWait({ ...base, server: ${JSON.stringify(VIEW_ID)} });
                window.__sharedArtifactsOwnerOnly = true;
                window.__sharedAsk = { kind: 'ask', id: 77, board: 'shared-team', board_label: 'Shared team', asker: 'Lead', text: 'Ship Slice A?', at: '2026-11-08T01:00:00Z', buttons: [{ id: 1, label: 'Yes', action: 'reply', state: 'pending' }, { id: 2, label: 'No', action: 'reply', state: 'pending' }] };
                await IS.readInboxArtifacts(new URLSearchParams({ limit: '10' }), {});
                const artifactsOwnerOnly = IS.ownerOnlyAt(${JSON.stringify(GRANT_ID)});
                const offeredCount = OA.buttonsOffered({ ...window.__sharedAsk, server: ${JSON.stringify(GRANT_ID)} }).length;
                return { canRemoveInteract, canRemoveView, artifactsOwnerOnly, offeredCount };
            })`);
            assert.deepEqual(sliceACheck, { canRemoveInteract: true, canRemoveView: false, artifactsOwnerOnly: true, offeredCount: 2 }, 'recipient-only: shared Interact allows remove-wait and artifacts owner_only does not hide ask buttons');

            await ev(`window.openTeamPage(${JSON.stringify('@' + GRANT_ID + '/shared-team')}, { tab: 'needs' }); true`);
            await waitFor(`document.querySelector('#team-panel-needs')?.textContent.includes('Ship Slice A?')`, 'recipient-only: team Needs you shows collaborator ask even when artifacts read returned owner_only', 10000);
            const teamNeedsCheck = await ev(`({
                text: document.querySelector('#team-panel-needs')?.textContent || '',
                count: document.querySelector('#team-tab-needs .team-tab-count')?.textContent?.trim() || '',
                roNote: document.querySelector('#team-panel-needs .team-needs-reviews-owner-only')?.textContent?.trim() || '',
            })`);
            assert.equal(teamNeedsCheck.text.includes("Only this computer's owner sees this."), false, 'recipient-only: team Needs you is not blanked out by artifacts owner_only');
            assert.equal(teamNeedsCheck.roNote, 'Files in review on this computer are only shown to its owner.', 'recipient-only: scoped notice explains review files are owner-only');
            assert.equal(teamNeedsCheck.count, '1', 'recipient-only: team Needs you count reflects accessible items');
            await ev(`window.__sharedArtifactsOwnerOnly = false; window.__sharedAsk = null; true`);

            assert.deepEqual(await ev(`window.__sharedForbiddenCalls`), [], 'recipient-only: zero owner-only API calls');
            assert.deepEqual(await ev(`window.__cspViolations`), [], 'recipient-only: zero CSP violations');
            for (const [status, queueArea] of [[404, 'resources'], [403, 'resources'], [403, 'queues']]) {
                await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
                await coralReady(ev, 'startup', 'settings');
                await waitFor(`document.body.textContent.includes('Shared Agent')`, 'shared inventory');
                await ev(`window.__queueArea = '${queueArea}'; window.__refusal = ${status}`);
                for (const [tab, selector, area] of [['queue', '.queue-tab-note', queueArea === 'queues' ? 'Queues' : 'Resources'], ['automations', '#scheduler-detail', 'Automations'], ['tokens', '#cost-update-required', 'Analytics']]) {
                    await ev(`window.switchNavTab('${tab}'); true`);
                    const expected = status === 403 ? 'The owner turned off ' + area : 'If this computer runs Coral earlier than v2.2.5';
                    await waitFor(`[...document.querySelectorAll('${selector}')].some(n => n.getClientRects().length && n.textContent.includes('${expected}'))`, area + ' guidance for ' + status, 8000);
                    if (queueArea === 'queues') break;
                }
            }
            // A recipient with one grant and no owned computers. Exercise both refresh loops.
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired();
            await waitFor(`document.body.textContent.includes('Shared Agent')`, 'recipient inventory');
            await ev(`Promise.all([import(${S}+'state.js'),import(${S}+'inbox_servers.js')]).then(([m,i]) => {
                window.__inventory = m.state; window.__sources = i.inboxSources;
                window.__watchReads = window.__computerReads = 0;
            })`);
            const refresh = async mode => {
                const before = await ev('window.__watchReads');
                await ev(`window.__refreshCase = '${mode}'; document.dispatchEvent(new Event('visibilitychange')); true`);
                await waitFor(`window.__watchReads > ${before}`, 'registry read for ' + mode);
            };
            await refresh('one');
            await waitFor('window.__inventory.servers.length === 1 && window.__inventory.liveSessions.length === 1', 'one grant and one agent');
            await refresh('registry');
            assert.deepEqual(await ev('[window.__inventory.servers.length,window.__inventory.liveSessions.length]'), [1,1]);
            await refresh('remote');
            await waitFor('window.__inventory.servers[0]?.online === false && !window.__sources().length', 'failed remote read removes Inbox source');
            await ev("window.switchNavTab('servers'); true");
            await waitFor(`window.__computerReads >= 2 && /offline/i.test(document.getElementById('server-row-${GRANT_ID}')?.textContent)`, 'Computers stays offline after another registry poll', 12000);
            await refresh('one');
            await waitFor('window.__sources().length === 1 && window.__inventory.liveSessions.length === 1', 'remote recovers');
            await refresh('removed');
            await waitFor(`!window.__inventory.servers.length && !window.__inventory.liveSessions.length && !document.getElementById('server-row-${GRANT_ID}')`, 'successful empty registry revokes immediately');
        } finally {
            await Page.removeScriptToEvaluateOnNewDocument({ identifier });
        }
        console.log('PASS shared_computers_browser: mixed and recipient-only (0 owned computers) shared-computer flows pass with zero CSP violations');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
