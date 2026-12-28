// #29848 (Hub #29839 / #385771): Cloud native Saved per-(source, state) failure notices,
// scoped Retry, per-(source, state) cap naming, and Cloud agent bookmark "Open agent" link
// distinguishing identical bookmark id & session_id across two owned computers.
// Drives Chrome over CDP through agent_view_harness.js + helpers/hub_world.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: true, hubPages: true, hubFeed: true });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `(() => {
                // The registry, live list and subsequent feed snapshots must agree (#29850).
                const servers = window.__computers;
                servers.splice(0, servers.length, ...['Alpha', 'Beta'].map(label => ({
                    id: label.toLowerCase(), label, owner: true, online: true, status: 'online',
                    coral_version: '2.2.13', effective_mode: 'interact',
                })));
                const sessions = servers.map(({ id }) => ({
                    name: 'live-' + id, agent_type: 'claude', session_id: 'sess-same', server: id,
                }));
                window.__hubSessionPatch = s => s.name === 'hub-agent-1'
                    ? { ...s, server: 'alpha' }
                    : { ...s, ...sessions[s.server === 'm1' ? 0 : 1] };
                const real = window.fetch;
                window.fetch = (u, o) => {
                    const path = new URL(String(u), location.href).pathname;
                    if (path === '/api/sessions/live') return Promise.resolve(Response.json({ servers, sessions }));
                    if (path === '/api/account') return Promise.resolve(Response.json({ tasks_native: true, saved_native: true, saved_expand: true, saved_routes: { save: true, done: true, remove: true } }));
                    return real(u, o);
                };
            })()`,
        });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady(ev, 'startup', 'settings');
        await ev(`window.switchNavTab('hub-inbox'); true`);

        await ev(`(() => {
            const alphaOpen = [
                { id: 1, kind: 'agent', key: '00000000000000000005', ref: 'sess-same', agent_type: 'claude', title: 'Shared Agent', snippet: 'Alpha agent bookmark', saved_at: '2026-12-27T12:00:00Z', done_at: null },
                ...Array.from({ length: 199 }, (_, i) => ({ id: i + 2, kind: 'board', key: String(i + 2), ref: 'team-a', team: 'team-a', title: 'Team A', snippet: 'Alpha filler ' + (i + 2), saved_at: new Date(Date.UTC(2026, 11, 26, 0, 0, i + 2)).toISOString(), done_at: null })),
            ];
            const alphaDone = [
                { id: 300, kind: 'board', key: '300', ref: 'team-a', team: 'team-a', title: 'Team A', snippet: 'Alpha done bookmark', saved_at: '2026-12-27T09:00:00Z', done_at: '2026-12-27T10:00:00Z' },
            ];
            const betaOpen = [
                { id: 1, kind: 'agent', key: '00000000000000000005', ref: 'sess-same', agent_type: 'claude', title: 'Shared Agent', snippet: 'Beta agent bookmark', saved_at: '2026-12-27T11:59:00Z', done_at: null },
            ];
            const betaDone = [
                { id: 400, kind: 'board', key: '400', ref: 'team-b', team: 'team-b', title: 'Team B', snippet: 'Beta done recovered', saved_at: '2026-12-27T09:30:00Z', done_at: '2026-12-27T10:30:00Z' },
            ];
            window.__betaDoneFails = true;
            window.__savedCalls = [];
            window.__probeCalls = [];
            const real = window.fetch;
            window.fetch = (u, o = {}) => {
                const url = new URL(String(u), location.href);
                const m = url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                if (!m) return real(u, o);
                const [, srv, path] = m;
                if (path === '/api/saved') {
                    const st = url.searchParams.get('state');
                    window.__savedCalls.push({ srv, query: url.search });
                    if (srv === 'alpha') {
                        const list = st === 'done' ? alphaDone : alphaOpen;
                        return Promise.resolve(Response.json({ items: list, open: alphaOpen.length, done: alphaDone.length, total: list.length }));
                    }
                    if (srv === 'beta') {
                        if (st === 'done' && window.__betaDoneFails) return Promise.resolve(Response.json({ error: 'unreachable' }, { status: 502 }));
                        const list = st === 'done' ? betaDone : betaOpen;
                        return Promise.resolve(Response.json({ items: list, open: betaOpen.length, done: betaDone.length, total: list.length }));
                    }
                }
                if (/^\\/api\\/saved\\/\\d+\\/message$/.test(path)) {
                    return Promise.resolve(Response.json({ text: 'Stored full text on ' + srv, partial: false, reason: '' }));
                }
                if (path.includes('/chat') || path.startsWith('/api/sessions/history/')) {
                    window.__probeCalls.push({ srv, path, query: url.search });
                    return Promise.resolve(Response.json({ found: true, index: 5 }));
                }
                return real(u, o);
            };
            return true;
        })()`);

        // 1. Open tab: Alpha (200 open, capped) + Beta (1 open) visible; NO Beta failure notice; cap note names Alpha & open.
        await ev(`import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('saved'))`);
        await waitFor(`import(${S} + 'saved.js').then(m => m.savedView().shown.length === 201)`, 'Open tab loads Alpha + Beta rows');
        await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 201`, 'Saved ledger renders all 201 Open rows');

        const openNote = await ev(`document.querySelector('#group-table-view .group-table-note')?.textContent || ''`);
        assert.match(openNote, /Showing the first 200 open saved messages from Alpha/, 'Open tab cap note names Alpha & open: ' + openNote);
        assert.ok(!/Beta did not answer/.test(openNote), 'Open tab must not show Beta Done failure notice: ' + openNote);
        assert.equal(await ev(`document.querySelectorAll('#group-table-view [data-saved-retry-server]').length`), 0, 'Open tab has no Retry button when Open succeeded');

        // 2. Done tab: Alpha Done visible, NO Alpha open cap note, Beta Done failure notice + scoped Retry button shown.
        await ev(`import(${S} + 'saved.js').then(m => m.setSavedTab('done'))`);
        await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 1 && !!document.querySelector('#group-table-view [data-saved-retry-server="beta"][data-saved-retry-state="done"]')`, 'Done tab shows Alpha Done row and Beta Done Retry button');
        const doneNoteBefore = await ev(`document.querySelector('#group-table-view .group-table-note')?.textContent || ''`);
        assert.match(doneNoteBefore, /Beta did not answer, so its done saved messages are not shown\./, 'Done tab shows Beta Done failure notice: ' + doneNoteBefore);
        assert.ok(!/Showing the first 200/.test(doneNoteBefore), 'Done tab must not show Alpha Open cap notice: ' + doneNoteBefore);

        // 3. Click scoped Retry for Beta Done -> only Beta Done is fetched; Beta Done recovers; Alpha Done stays; notice & button clear.
        await ev(`window.__savedCalls = []; window.__betaDoneFails = false; document.querySelector('#group-table-view [data-saved-retry-server="beta"][data-saved-retry-state="done"]').click(); true`);
        await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 2 && !document.querySelector('#group-table-view [data-saved-retry-server]')`, 'Beta Done recovers and Retry clears');
        const retryCalls = await ev(`window.__savedCalls`);
        assert.deepEqual(retryCalls, [{ srv: 'beta', query: '?state=done&limit=200' }], 'Retry only re-fetches Beta Done');
        const doneRowsText = await ev(`[...document.querySelectorAll('#group-table-view .saved-ledger .sl-row')].map(r => r.textContent)`);
        assert.ok(doneRowsText.some(t => t.includes('Alpha done bookmark')) && doneRowsText.some(t => t.includes('Beta done recovered')), 'Both Alpha and Beta Done rows are shown');
        const doneNoteAfter = await ev(`document.querySelector('#group-table-view .group-table-note')?.textContent || ''`);
        assert.ok(!/Beta did not answer/.test(doneNoteAfter), 'Beta failure notice clears after retry: ' + doneNoteAfter);

        // 4. Gap 2: Open Alpha & Beta agent bookmarks with identical id: 1 & session_id: 'sess-same' -> each shows "Open agent" and navigates to its exact computer.
        await ev(`import(${S} + 'saved.js').then(m => m.setSavedTab('open'))`);
        await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 201`, 'back on Open tab');
        await ev(`(() => {
            window.__liveOpens = [];
            window.selectLiveSession = async (name, type, sid, srv) => { window.__liveOpens.push({ name, type, sid, srv }); };
            return true;
        })()`);

        for (const [srv, snippet, expectedName] of [['alpha', 'Alpha agent bookmark', 'live-alpha'], ['beta', 'Beta agent bookmark', 'live-beta']]) {
            await ev(`[...document.querySelectorAll('#group-table-view .saved-ledger .sl-row')].find(r => r.dataset.key === 'msg:${srv}:1').querySelector('.ir-name').click(); true`);
            await waitFor(`!document.getElementById('inbox-page').hidden && document.getElementById('inbox-page').dataset.saved === '${srv}:1'`, srv + ' bookmark detail page opens');
            const openBtn = await ev(`(() => {
                const b = [...document.querySelectorAll('#inbox-page .inbox-saved-actions button')].find(x => x.textContent.trim() === 'Open agent');
                return b ? { text: b.textContent.trim(), label: b.getAttribute('aria-label'), disabled: b.disabled, server: b.dataset.savedServer, ref: b.dataset.savedRef } : null;
            })()`);
            assert.ok(openBtn, srv + ' Cloud agent bookmark detail renders Open agent button');
            assert.equal(openBtn.disabled, false, srv + ' Open agent button is enabled');
            assert.equal(openBtn.server, srv, srv + ' Open agent button binds exact computer');
            assert.equal(openBtn.ref, 'sess-same', srv + ' Open agent button binds session_id');
            assert.match(openBtn.label, new RegExp(srv === 'alpha' ? 'Alpha' : 'Beta'), srv + ' Open agent aria-label names computer');

            await ev(`[...document.querySelectorAll('#inbox-page .inbox-saved-actions button')].find(x => x.textContent.trim() === 'Open agent').click(); true`);
            await waitFor(`window.__liveOpens.some(x => x.srv === '${srv}')`, srv + ' Open agent navigates to ' + srv);
            const last = await ev(`window.__liveOpens[window.__liveOpens.length - 1]`);
            assert.deepEqual(last, { name: expectedName, type: 'claude', sid: 'sess-same', srv }, srv + ' navigated to exact live agent on ' + srv);

            // Return to Inbox > Saved for the second computer check.
            await ev(`window.switchNavTab('hub-inbox'); import(${S} + 'inbox_sidebar.js').then(m => m.openInboxGroup('saved'))`);
            await waitFor(`document.querySelectorAll('#group-table-view .saved-ledger .sl-row').length === 201`, 'returned to Saved for next check');
        }

        const probes = await ev(`window.__probeCalls`);
        assert.ok(probes.some(p => p.srv === 'alpha' && p.path.includes('/live-alpha/chat')), 'probed alpha live agent');
        assert.ok(probes.some(p => p.srv === 'beta' && p.path.includes('/live-beta/chat')), 'probed beta live agent');

        console.log('PASS hub_saved_cloud_gaps_29848: per-(source, state) notices, scoped Retry, cap naming, and Cloud Open agent disambiguation');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
