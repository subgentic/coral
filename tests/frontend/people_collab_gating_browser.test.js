// Task #29458 (Hub #379639): browser verification of people.js record-actors gating on server_collab_people/1
// (omitting empty/non-board `board` param) and people_prompt.js hiding the name-saving prompt for unsupported callers.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { setupHubWorld, BASE } = require('./helpers/hub_world');
const { coralReady } = require('./helpers/wait');

const SHARED_CAP = '11111111-1111-4111-8111-111111111111';
const SHARED_OLD = '22222222-2222-4222-8222-222222222222';
const OWNED_VIEW = '33333333-3333-4333-8333-333333333333';
const OWNED_INTERACT = '44444444-4444-4444-8444-444444444444';

(async () => {
    const { client, Page, Emulation, ev, waitFor } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    try {
        await setupHubWorld({
            client, Page, Emulation,
            width: 1280, height: 900, mobile: false,
            inbox: 'native', needs: true, hubFeed: true,
            bootExtra: '"sharedComputers":true',
        });
        await Page.addScriptToEvaluateOnNewDocument({
            source: `(() => {
                const SHARED_CAP = ${JSON.stringify(SHARED_CAP)};
                const SHARED_OLD = ${JSON.stringify(SHARED_OLD)};
                const OWNED_VIEW = ${JSON.stringify(OWNED_VIEW)};
                const OWNED_INTERACT = ${JSON.stringify(OWNED_INTERACT)};
                const ownedRows = [
                    { id: OWNED_VIEW, label: 'Owned View', owner: true, shared: false, status: 'online', online: true, access_mode: 'view', local_mode: 'launch', effective_mode: 'view', capabilities: ['server_collab_people/1'] },
                    { id: OWNED_INTERACT, label: 'Owned Interact', owner: true, shared: false, status: 'online', online: true, access_mode: 'interact', local_mode: 'launch', effective_mode: 'interact', capabilities: ['server_collab_people/1'] },
                ];
                if (Array.isArray(window.__computers)) window.__computers.splice(0, window.__computers.length, ...ownedRows);
                const sharedRows = [
                    { id: SHARED_CAP, label: 'Shared People Cap', shared: true, owner: false, status: 'online', online: true, access_mode: 'launch', effective_mode: 'launch', capabilities: ['server_collab_areas/1', 'server_collab_people/1'] },
                    { id: SHARED_OLD, label: 'Shared No Cap', shared: true, owner: false, status: 'online', online: true, access_mode: 'launch', effective_mode: 'launch', capabilities: ['server_collab_areas/1'] },
                ];
                window.__peopleCalls = [];
                window.__meByServer = {
                    [SHARED_CAP]: { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'Shared People Cap' },
                    [SHARED_OLD]: { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'Shared No Cap' },
                    [OWNED_VIEW]: { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'Owned View' },
                    [OWNED_INTERACT]: { name: '', from: 'Coral Hub', kind: 'coral-hub', max: 40, computer: 'Owned Interact' },
                };
                const prev = window.fetch;
                const json = (x, status = 200) => Promise.resolve(new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } }));
                window.fetch = (u, o = {}) => {
                    const p = new URL(String(u), location.href);
                    const method = (o.method || 'GET').toUpperCase();
                    if (p.pathname === '/api/servers') return json({ servers: ownedRows.concat(sharedRows) });
                    if (p.pathname === '/api/sessions/live') return json({ sessions: [], servers: ownedRows });
                    const m = p.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                    if (m) {
                        const [, srv, path] = m;
                        if (path === '/api/sessions/live') return json({ sessions: [] });
                        if (srv === SHARED_CAP && path === '/api/people') return json({ ...(window.__viewer ?? { me:'p-viewer' }), people: [
                            { key:'p-first', n:1, kind:'coral-hub', from:'pro', ...window.__first },
                            { key:'p-second', n:2, kind:'coral-hub', from:'pro', ...window.__second },
                        ] });
                        if (path === '/api/record-actors' && p.searchParams.get('ref') === 'shared-chat') return json({ people:['p-first','p-second'] });
                        if (path === '/api/record-actors' || path === '/api/people/me' || path === '/api/people/me/name') {
                            window.__peopleCalls.push({ srv, method, path, search: p.search });
                        }
                        if (path === '/api/record-actors') {
                            const refs = (p.searchParams.get('refs') || '').split(',').filter(Boolean);
                            const by_ref = Object.fromEntries(refs.map(r => [r, [{ kind: p.searchParams.get('kind'), ref: r, at: '2026-12-25T19:00:00Z', person: 'p-0123456789abcdef' }]]));
                            return json({ by_ref });
                        }
                        if (path === '/api/people/me') return json(window.__meByServer[srv] || { name: '', from: 'Coral Hub', kind: 'coral-hub', max: 40, computer: srv });
                        if (path === '/api/people/me/name') return json({ name: 'Alice' });
                    }
                    return prev(u, o);
                };
            })();`,
        });

        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await coralReady(ev, 'startup', 'liveList');
        await waitFor(`window.__coralReady && (document.body.textContent.length > 0)`, 'dashboard ready', 10000);
        // Wait until shared_computers.js has merged the shared rows into state.servers.
        await waitFor(`import(${S} + 'state.js').then(m => Array.isArray(m.state.servers) && m.state.servers.some(s => s.id === ${JSON.stringify(SHARED_CAP)}))`, 'shared rows loaded into state.servers', 10000);

        // 1. people.js actorsOf: skips /api/record-actors when server_collab_people/1 is absent; calls it when present; omits empty/non-board board param.
        const actorResults = await ev(`(async () => {
            const P = await import(${S} + 'people.js');
            window.__peopleCalls.length = 0;
            const skipped = await P.actorsOf('artifact_comment', ['c1'], { server: ${JSON.stringify(SHARED_OLD)} });
            const comment = await P.actorsOf('artifact_comment', ['c1', 'c2'], { board: 'ignored', server: ${JSON.stringify(SHARED_CAP)} });
            const term = await P.actorsOf('terminal_input', ['s1'], { board: 'ignored', server: ${JSON.stringify(SHARED_CAP)} });
            const dec = await P.actorsOf('artifact_decision', ['d1'], { board: 'team-1', server: ${JSON.stringify(SHARED_CAP)} });
            const decEmpty = await P.actorsOf('artifact_decision', ['d2'], { board: '', server: ${JSON.stringify(SHARED_CAP)} });
            return {
                skippedSize: skipped.size,
                commentVal: comment.get('c1') || '',
                termVal: term.get('s1') || '',
                decVal: dec.get('d1') || '',
                decEmptyVal: decEmpty.get('d2') || '',
                calls: window.__peopleCalls.slice(),
            };
        })()`);
        assert.equal(actorResults.skippedSize, 0, 'computer without server_collab_people/1 skips record-actors');
        assert.equal(actorResults.commentVal, 'p-0123456789abcdef');
        assert.equal(actorResults.termVal, 'p-0123456789abcdef');
        assert.equal(actorResults.decVal, 'p-0123456789abcdef');
        assert.equal(actorResults.decEmptyVal, 'p-0123456789abcdef');
        assert.deepEqual(actorResults.calls, [
            { srv: SHARED_CAP, method: 'GET', path: '/api/record-actors', search: '?kind=artifact_comment&refs=c1,c2' },
            { srv: SHARED_CAP, method: 'GET', path: '/api/record-actors', search: '?kind=terminal_input&refs=s1' },
            { srv: SHARED_CAP, method: 'GET', path: '/api/record-actors', search: '?kind=artifact_decision&board=team-1&refs=d1' },
            { srv: SHARED_CAP, method: 'GET', path: '/api/record-actors', search: '?kind=artifact_decision&refs=d2' },
        ]);

        // 2. people_prompt.js: hides name-saving prompt & blocks PUT for unsupported callers (shared computers, view-only owner, coral-hub kind); shows for self-hosted owned interact.
        const promptResults = await ev(`(async () => {
            const PP = await import(${S} + 'people_prompt.js');
            window.__peopleCalls.length = 0;
            const sharedCap = await PP.askName(${JSON.stringify(SHARED_CAP)});
            const sharedOld = await PP.askName(${JSON.stringify(SHARED_OLD)});
            const ownedView = await PP.askName(${JSON.stringify(OWNED_VIEW)});
            const putShared = await PP.saveMyName('Alice', ${JSON.stringify(SHARED_CAP)});
            const coralHub = await PP.askName(${JSON.stringify(OWNED_INTERACT)});
            const dlgAfterUnsupported = !!document.getElementById('people-name-dialog');
            const callsAfterUnsupported = window.__peopleCalls.slice();
            window.__meByServer[${JSON.stringify(OWNED_INTERACT)}] = { name: '', from: 'team-hub', kind: 'self-hosted', max: 40, computer: 'Owned Interact' };
            const selfHosted = await PP.askName(${JSON.stringify(OWNED_INTERACT)}, { again: true });
            const dlgOpen = document.getElementById('people-name-dialog')?.open === true;
            document.getElementById('people-name-dialog')?.remove();
            return { sharedCap, sharedOld, ownedView, putSharedOk: putShared.ok, coralHub, dlgAfterUnsupported, callsAfterUnsupported, selfHosted, dlgOpen };
        })()`);
        assert.equal(promptResults.sharedCap, false, 'shared computer hides name prompt');
        assert.equal(promptResults.sharedOld, false, 'shared computer without cap hides name prompt');
        assert.equal(promptResults.ownedView, false, 'view-only owner hides name prompt');
        assert.equal(promptResults.putSharedOk, false, 'saveMyName refuses shared computer without PUT');
        assert.equal(promptResults.coralHub, false, 'coral-hub managed kind hides name prompt');
        assert.equal(promptResults.dlgAfterUnsupported, false, 'no dialog shown for any unsupported caller');
        assert.equal(promptResults.callsAfterUnsupported.some(c => c.srv !== OWNED_INTERACT || c.method === 'PUT'), false, 'no /api/people/me to unsupported servers and zero PUTs');
        assert.equal(promptResults.selfHosted, true, 'self-hosted owned interact caller still gets prompt');
        assert.equal(promptResults.dlgOpen, true, 'prompt dialog opens for supported self-hosted caller');
        assert.deepEqual(await ev(`window.__cspViolations`), [], 'zero CSP violations');
        // Real chat renderer, with the same opaque person keys in history and live messages.
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 844, mobile: width === 390, deviceScaleFactor: 1 });
            await Page.reload({ ignoreCache: true });
            await Page.loadEventFired();
            await coralReady(ev, 'startup', 'liveList');
            await ev(`(async () => {
                const { state } = await import(${S} + 'state.js');
                const { renderMessage } = await import(${S} + 'chat_messages.js');
                const { loadStyles } = await import(${S} + 'lazy_styles.js');
                await loadStyles('chat.css');
                const server = '${SHARED_CAP}';
                state.currentSession = { server, session_id: 'shared-chat' };
                const chat = document.createElement('section');
                chat.id = 'sender-fixture';
                chat.className = 'chat-content chat-messages chat-prose';
                chat.style.cssText = 'position:fixed;inset:0;z-index:50;background:var(--bg-primary)';
                document.body.append(chat);
                window.__append = person => renderMessage({ type:'user', person, timestamp:'2026-12-26T16:05:00Z', content:'Same text' }, chat);
                window.__first = { display_name:'  Sky Blue  ', email:'hidden@example.invalid' };
                window.__second = { display_name:'River Green' };
                window.__append('p-first');
                return true;
            })()`);
            const labels = '#sender-fixture .chat-person-label';
            await waitFor(`document.querySelectorAll('${labels}').length === 1`, 'history byline', 10000);
            await ev(`window.__append('p-second'); true`);
            await waitFor(`document.querySelectorAll('${labels}').length === 2`, 'live byline', 10000);
            const read = () => ev(`[...document.querySelectorAll('${labels}')].map(l => {
                const by = l.querySelector('.by'), via = by.querySelector('.via'), time = l.querySelector('.message-time'), mark = by.querySelector('.pav');
                return { key: by.dataset.person, name: by.querySelector('b').textContent, initials: mark.textContent,
                    color: getComputedStyle(mark).backgroundColor, source: via.textContent, time: time.textContent,
                    fits: via.clientWidth >= via.scrollWidth && via.getBoundingClientRect().right < time.getBoundingClientRect().left && time.getBoundingClientRect().right <= innerWidth };
            })`);
            const check = async expected => {
                const rows = await read();
                assert.deepEqual(rows.map(r => [r.key, r.name, r.initials]), expected);
                assert.notEqual(rows[0].color, rows[1].color);
                assert.ok(rows.every(r => r.source === 'pro' && r.time && r.fits), JSON.stringify(rows));
                assert.ok(await ev('document.documentElement.scrollWidth <= innerWidth && document.getElementById("sender-fixture").scrollWidth <= innerWidth'));
            };
            await check([['p-first', 'Sky Blue', 'SB'], ['p-second', 'River Green', 'RG']]);
            const refresh = (first, second, viewer = { me:'p-viewer' }) => ev(`(async () => {
                window.__viewer = ${JSON.stringify(viewer)};
                window.__first = ${JSON.stringify(first)};
                window.__second = ${JSON.stringify(second)};
                await (await import(${S} + 'people.js')).loadPeople(true, '${SHARED_CAP}');
                return true;
            })()`);
            const longName = 'Sky ' + 'Blue'.repeat(30);
            const email = 'river.' + 'green'.repeat(25) + '@example.invalid';
            await refresh({ display_name:longName }, { display_name:'  ', email });
            await check([['p-first', longName, 'SB'], ['p-second', email, 'RG']]);
            await refresh({}, {});
            await check([['p-first', 'Operator 1', 'O1'], ['p-second', 'Operator 2', 'O2']]);
            // #29608: both Hub responses without a viewer key keep history and live attribution.
            const times = (await read()).map(row => row.time);
            for (const viewer of [{}, { me: '' }]) {
                await refresh({ name:'Local Override' }, {}, viewer);
                await check([['p-first', 'Local Override', 'LO'], ['p-second', 'Operator', 'Op']]);
                assert.deepEqual((await read()).map(row => row.time), times);
                await refresh({}, {}, viewer);
                await check([['p-first', 'Operator 1', 'O1'], ['p-second', 'Operator 2', 'O2']]);
                assert.deepEqual((await read()).map(row => row.time), times);
                assert.equal(await ev(`document.querySelector('#sender-fixture .by i') !== null`), false, 'neither key is the viewer');
            }
        }
        console.log('PASS people_collab_gating_browser: record-actors gating and people_prompt unsupported caller suppression pass');
    } finally {
        await client.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
