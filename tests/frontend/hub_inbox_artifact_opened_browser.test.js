// Task #26768 (coral-hub #20252): clicking a file title in an Inbox Artifacts row through Coral Hub
// opens the detail pane preview and must send POST /api/remote/<server>/api/artifacts/<hex>/opened once per version
// when the computer is explicitly named and known, without widening inferred-source or write capabilities.
// Local dashboard behavior remains unchanged.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady } = require('./helpers/wait');
const { setupHubWorld } = require('./helpers/hub_world');
const BASE = require('./test_base').BASE;

const V1 = '1'.repeat(64);
const V2 = '2'.repeat(64);
const V3 = '3'.repeat(64);
const UNNAMED = '9'.repeat(64);

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

        // 1. Local path unchanged: opening a file from Inbox Artifacts sends POST /api/artifacts/<V1>/opened once.
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'settings');
        await ev(`(() => {
            const orig = window.fetch.bind(window);
            const json = b => Promise.resolve(Response.json(b));
            window.__localOpened = [];
            const rows = [{
                id: '${V1}', uri: 'coral://artifacts/${V1}', name: 'local-report.md',
                board_id: 'dev', team: 'dev', produced_by: 'Developer',
                media_type: 'text/markdown', size: 120, available: true,
                tags: ['for review'], series_id: 'local-series-1', version: 1,
                created_at: '2026-12-15T09:00:00Z', updated_at: '2026-12-15T09:00:00Z',
            }];
            window.fetch = (u, o = {}) => {
                const url = new URL(String(u), location.href);
                const method = (o.method || 'GET').toUpperCase();
                if (url.pathname === '/api/team-artifacts') {
                    if (url.searchParams.get('tag') === 'for review') return json(window.__reviewFixturePage(url, location.href, { dev: rows }));
                    return json({ artifacts: rows, total: rows.length, all: rows.length, has_more: false, next_cursor: '', teams: [{ board_id: 'dev', team: 'dev', all: rows.length }] });
                }
                if (url.pathname === '/api/artifacts/${V1}/opened' && method === 'POST') {
                    window.__localOpened.push({ path: url.pathname, method });
                    return json({ series_id: 'local-series-1', opened_version: 1 });
                }
                if (url.pathname === '/api/artifacts/${V1}/readers') return json({ readers: [] });
                if (url.pathname === '/api/artifacts/${V1}') return Promise.resolve(new Response('# Local Report v1', { headers: { 'Content-Type': 'text/markdown' } }));
                if (url.pathname.endsWith('/tags') && method === 'PUT') return json({ tags: ['for review', 'read'] });
                if (url.pathname === '/api/system/artifact-store/kept') return json({ kept: [] });
                return orig(u, o);
            };
            window.switchNavTab('hub-inbox');
            return import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('artifacts')).then(() => true);
        })()`);
        await waitFor(`!!document.querySelector('.ia-table .ir-row[data-key="${V1}"] .ir-name')`, 'local Inbox Artifacts row');
        await ev(`document.querySelector('.ia-table .ir-row[data-key="${V1}"] .ir-name').click(); true`);
        await waitFor(`/Local Report v1/.test(document.querySelector('.detail-pane')?.textContent || '')`, 'local detail pane rendered');
        await waitFor(`window.__localOpened.length === 1`, 'local Inbox Artifacts open records POST /api/artifacts/<V1>/opened once', 5000);
        const localCalls = await ev(`window.__localOpened`);
        assert.deepEqual(localCalls, [{ path: `/api/artifacts/${V1}/opened`, method: 'POST' }], 'local opened path unchanged');
        console.log('[PASS] local Inbox Artifacts open sends POST /api/artifacts/<v1>/opened once');

        // 2. Hub mode (two linked computers m1 Laptop, m2 Desktop):
        //    - Clicking a file title in Inbox Artifacts records POST /api/remote/m2/api/artifacts/<hex>/opened once per version.
        //    - Needs you review row on Hub also records POST /api/remote/m2/api/artifacts/<hex>/opened with sourceNamed=true.
        //    - Inferred / unnamed / local / unlisted sources on Hub never send POST .../opened.
        await setupHubWorld({ client, Page, Emulation, width: 1280, height: 900, mobile: false, inbox: 'native', needs: true, hubPages: true });
        await Page.navigate({ url: BASE + '/' });
        await Page.loadEventFired();
        await install();
        await coralReady(ev, 'startup', 'settings');
        await ev(`(() => {
            const orig = window.fetch.bind(window);
            const json = b => Promise.resolve(Response.json(b));
            window.__hubOpened = [];
            window.__bareOpened = [];
            window.__hubTagPuts = [];
            const v1Row = {
                id: '${V1}', uri: 'coral://artifacts/${V1}', name: 'release-plan.md',
                board_id: 'same-team', team: 'Release team', produced_by: 'Developer',
                media_type: 'text/markdown', size: 240, available: true,
                tags: ['for review'], series_id: 'hub-series-1', version: 1,
                created_at: '2026-12-15T09:00:00Z', updated_at: '2026-12-15T09:00:00Z',
            };
            const v2Row = {
                id: '${V2}', uri: 'coral://artifacts/${V2}', name: 'release-plan-v2.md',
                board_id: 'same-team', team: 'Release team', produced_by: 'Developer',
                media_type: 'text/markdown', size: 280, available: true,
                tags: ['for review'], series_id: 'hub-series-1', version: 2, opened_version: 1,
                created_at: '2026-12-15T09:10:00Z', updated_at: '2026-12-15T09:10:00Z',
            };
            const v3Row = {
                id: '${V3}', uri: 'coral://artifacts/${V3}', name: 'needs-review.md',
                board_id: 'same-team', team: 'Release team', produced_by: 'Developer',
                media_type: 'text/markdown', size: 300, available: true,
                tags: ['for review'], series_id: 'hub-series-2', version: 2, opened_version: 1,
                created_at: '2026-12-15T09:20:00Z', updated_at: '2026-12-15T09:20:00Z',
            };
            window.fetch = (u, o = {}) => {
                const url = new URL(String(u), location.href);
                const method = (o.method || 'GET').toUpperCase();
                if (!url.pathname.startsWith('/api/remote/') && url.pathname.endsWith('/opened')) {
                    window.__bareOpened.push({ path: url.pathname, method });
                    return Promise.resolve(new Response('not found', { status: 404 }));
                }
                const m = url.pathname.match(/^\\/api\\/remote\\/([^/]+)(\\/api\\/.*)$/);
                if (m) {
                    const [, srv, path] = m;
                    if (path === '/api/team-artifacts') {
                        if (url.searchParams.get('tag') === 'for review') {
                            return json(window.__reviewFixturePage(url, location.href, srv === 'm2' ? { 'same-team': [v3Row] } : {}));
                        }
                        const list = srv === 'm2' ? [v1Row, v2Row] : [];
                        return json({ artifacts: list, total: list.length, all: list.length, has_more: false, next_cursor: '', teams: list.length ? [{ board_id: 'same-team', team: 'Release team', all: list.length }] : [] });
                    }
                    const openedMatch = path.match(/^\\/api\\/artifacts\\/([a-f0-9]{64})\\/opened$/);
                    if (openedMatch && method === 'POST') {
                        const hex = openedMatch[1];
                        window.__hubOpened.push({ server: srv, hex, path: url.pathname, method });
                        const ver = hex === '${V1}' ? 1 : 2;
                        const sid = hex === '${V3}' ? 'hub-series-2' : 'hub-series-1';
                        return json({ series_id: sid, opened_version: ver });
                    }
                    if (/^\\/api\\/artifacts\\/[a-f0-9]{64}\\/readers$/.test(path)) return json({ readers: [] });
                    if (/^\\/api\\/artifacts\\/[a-f0-9]{64}\\/versions$/.test(path)) return json({ versions: [] });
                    if (/^\\/api\\/artifacts\\/[a-f0-9]{64}\\/comments$/.test(path)) return json({ comments: [], you: { can_comment: true } });
                    if (/^\\/api\\/artifacts\\/[a-f0-9]{64}\\/review-drafts$/.test(path)) return json({ drafts: [], revision: 0, count: 0 });
                    if (/^\\/api\\/artifacts\\/[a-f0-9]{64}\\/edit(?:\\/send)?$/.test(path)) return json({ can_edit: false, can_send_edit: false });
                    if (/^\\/api\\/board\\/same-team\\/artifacts\\/[a-f0-9]{64}\\/tags$/.test(path) && method === 'PUT') {
                        window.__hubTagPuts.push({ server: srv, path });
                        return json({ tags: ['for review', 'read'] });
                    }
                    if (path === '/api/artifacts/${V1}') return Promise.resolve(new Response('# Release Plan v1', { headers: { 'Content-Type': 'text/markdown' } }));
                    if (path === '/api/artifacts/${V2}') return Promise.resolve(new Response('# Release Plan v2', { headers: { 'Content-Type': 'text/markdown' } }));
                    if (path === '/api/artifacts/${V3}') return Promise.resolve(new Response('# Needs Review v2', { headers: { 'Content-Type': 'text/markdown' } }));
                    if (path === '/api/artifacts/${UNNAMED}') return Promise.resolve(new Response('# Unnamed Source', { headers: { 'Content-Type': 'text/markdown' } }));
                }
                return orig(u, o);
            };
            window.switchNavTab('hub-inbox');
            return import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('artifacts')).then(() => true);
        })()`);

        // Open v1 from Inbox Artifacts row on Hub
        await waitFor(`!!document.querySelector('.ia-table .ir-row[data-key="m2:${V1}"] .ir-name')`, 'Hub Inbox Artifacts v1 row');
        await ev(`document.querySelector('.ia-table .ir-row[data-key="m2:${V1}"] .ir-name').click(); true`);
        await waitFor(`/Release Plan v1/.test(document.querySelector('.detail-pane')?.textContent || '')`, 'Hub detail pane rendered v1');
        await waitFor(`window.__hubOpened.some(c => c.hex === '${V1}')`, 'Hub Inbox Artifacts v1 open sends POST /api/remote/m2/api/artifacts/<V1>/opened', 4000);
        // Let any duplicate microtask settle and verify exactly 1 POST for V1
        await new Promise(r => setTimeout(r, 100));
        const afterV1 = await ev(`({ opened: window.__hubOpened, bare: window.__bareOpened })`);
        assert.deepEqual(afterV1.opened, [{ server: 'm2', hex: V1, path: `/api/remote/m2/api/artifacts/${V1}/opened`, method: 'POST' }], 'v1 recorded once on m2');
        assert.deepEqual(afterV1.bare, [], 'no bare /api/artifacts/.../opened on Hub');
        console.log('[PASS] Hub Inbox Artifacts v1 row click sends POST /api/remote/m2/api/artifacts/<v1>/opened once');

        // Open v2 from Inbox Artifacts row on Hub
        await ev(`document.querySelector('.ia-table .ir-row[data-key="m2:${V2}"] .ir-name').click(); true`);
        await waitFor(`/Release Plan v2/.test(document.querySelector('.detail-pane')?.textContent || '')`, 'Hub detail pane rendered v2');
        await waitFor(`window.__hubOpened.some(c => c.hex === '${V2}')`, 'Hub Inbox Artifacts v2 open sends POST /api/remote/m2/api/artifacts/<V2>/opened', 4000);
        await new Promise(r => setTimeout(r, 100));
        const afterV2 = await ev(`({ opened: window.__hubOpened, bare: window.__bareOpened })`);
        assert.deepEqual(afterV2.opened, [
            { server: 'm2', hex: V1, path: `/api/remote/m2/api/artifacts/${V1}/opened`, method: 'POST' },
            { server: 'm2', hex: V2, path: `/api/remote/m2/api/artifacts/${V2}/opened`, method: 'POST' },
        ], 'each opened version recorded once on m2');
        assert.deepEqual(afterV2.bare, [], 'still no bare /opened on Hub');
        console.log('[PASS] Hub Inbox Artifacts v2 row click sends POST /api/remote/m2/api/artifacts/<v2>/opened once');

        // Negative security controls on Hub: inferred (no server), explicit sourceNamed:false, local, and unlisted computer never POST /opened
        await ev(`(async () => {
            const { renderArtifact } = await import((window.__coralStatic || '/static/') + 'artifact_preview.js');
            const { state } = await import((window.__coralStatic || '/static/') + 'state.js');
            state.selectedTeam = '@m2/same-team';
            const ctx = { isStale: () => false, renderContent: (el, t) => { el.textContent = t; }, setMeta: () => {} };
            for (const opts of [
                { filename: 'inferred.md' },
                { server: 'm2', board: 'same-team', filename: 'readonly.md', sourceNamed: false },
                { server: 'local', board: 'same-team', filename: 'local.md' },
                { server: 'unlisted-box', board: 'same-team', filename: 'unlisted.md' },
            ]) {
                const host = document.createElement('div');
                await renderArtifact(host, 'coral://artifacts/${UNNAMED}', opts, ctx);
            }
            await new Promise(r => setTimeout(r, 80));
            return true;
        })()`);
        const afterNeg = await ev(`({ unnamed: window.__hubOpened.filter(c => c.hex === '${UNNAMED}'), bare: window.__bareOpened })`);
        assert.deepEqual(afterNeg.unnamed, [], 'inferred, sourceNamed:false, local, and unlisted sources on Hub never POST /opened');
        assert.deepEqual(afterNeg.bare, [], 'never sends bare /api/artifacts/.../opened on Hub');
        console.log('[PASS] Hub negative controls (inferred, sourceNamed:false, local, unlisted) send zero POST /opened');

        // Needs you review row on Hub opens artifact_viewer with sourceNamed=true and records POST /opened once
        await ev(`import((window.__coralStatic || '/static/') + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
        await waitFor(`!![...document.querySelectorAll('.nl-file-open')].find(b => b.textContent.includes('needs-review.md'))`, 'Hub Needs you review row');
        await ev(`[...document.querySelectorAll('.nl-file-open')].find(b => b.textContent.includes('needs-review.md')).click(); true`);
        await waitFor(`/Needs Review v2/.test(document.querySelector('#artifact-viewer .artifact-viewer-body')?.textContent || '')`, 'Hub viewer rendered Needs you file');
        await waitFor(`window.__hubOpened.some(c => c.hex === '${V3}')`, 'Hub Needs you open sends POST /api/remote/m2/api/artifacts/<V3>/opened', 4000);
        await new Promise(r => setTimeout(r, 100));
        const needsCheck = await ev(`({ v3: window.__hubOpened.filter(c => c.hex === '${V3}'), sourceHidden: document.querySelector('.artifact-viewer-source')?.hidden })`);
        assert.deepEqual(needsCheck.v3, [{ server: 'm2', hex: V3, path: `/api/remote/m2/api/artifacts/${V3}/opened`, method: 'POST' }], 'Needs you review row records once on m2');
        assert.equal(needsCheck.sourceHidden, true, 'known Needs you source does not become inferred');
        console.log('[PASS] Hub Needs you review row sends POST /api/remote/m2/api/artifacts/<v3>/opened once with sourceNamed=true');

        console.log('PASS hub_inbox_artifact_opened: Hub Inbox Artifacts + Needs you record POST .../opened once per version; negative controls & local path preserved');
    } finally {
        await client.close();
    }
})().catch(e => {
    console.error(e);
    process.exit(1);
});
