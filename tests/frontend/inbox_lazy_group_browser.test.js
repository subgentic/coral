// Task #26710: the Inbox's lazy modules are ONE file (the LazyGroup of inbox_sidebar.js), so a cold Inbox open is far fewer requests than the 197 static ones it was.
//  1. a seeded cold open stays under a static request cap, and the group's files are not each fetched;
//  2. when the group's file fails to load, the Inbox does not break the page, and opening it again loads it (importOnce forgets the failure and loads it on the next open);
//  3. a group member asked for by a stale build prefix still answers (an old page after an upgrade), and is the group's one instance.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, waitFor, waitStable } = require('./helpers/wait');
const { safePaused } = require('./helpers/paused');
const { servingFile } = require('./helpers/bundle_files'); // the group's file is named by app.js (task #27434)
const MAX_STATIC = 125; // static requests the click on the Inbox starts: 114 to 118 measured over 16 cold opens with the group (160 in all, about 200 without it); a guard against the group coming apart
const MAX_JS = 80; // 68 to 72 measured over 12 cold opens with the 37-member group (a few modules vary with timing)
const WORDS = 'which option do we ship';

(async () => {
    const { client, Page, Emulation, ev, PRELOAD, install } = await connect();
    const api = (m, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(m)}, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status }))`);
    const staticCount = async () => +(await ev(`performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.startsWith('/static/')).length`));
    const STATIC_N = `performance.getEntriesByType('resource').filter(e => new URL(e.name).pathname.startsWith('/static/')).length`;
    const settle = () => waitStable(ev, STATIC_N, 'static requests settled', 1000, { timeout: 30000 });
    const waitText = async (want, ms = 15000) => { try { await waitFor(ev, `document.body.innerText.includes(${JSON.stringify(WORDS)}) === ${want}`, `Inbox text ${want}`, { timeout: ms }); return true; } catch (e) { return false; } };
    try {
        const groupFile = await servingFile('inbox_sidebar.js');
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        const B = 'lazygroup26710';
        for (const id of ['Orchestrator', 'Lead Developer']) await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: id, job_title: id });
        for (let i = 0; i < 3; i++) await api('POST', `/api/board/${B}/messages`, { subscriber_id: 'Orchestrator', content: `@Operator question ${i}: ${WORDS}, and when should it go out?`, ask: true });

        console.log('1. A seeded cold Inbox open');
        await ev(`localStorage.clear(); true`);
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await settle();
        const t0 = +(await ev('performance.now()'));
        await ev(`window.switchNavTab('hub-inbox'); true`);
        assert.ok(await waitText(true), 'the Inbox drew the seeded asks');
        await settle();
        const after = JSON.parse(await ev(`JSON.stringify(performance.getEntriesByType('resource').filter(e => e.startTime >= ${t0}).map(e => new URL(e.name).pathname).filter(p => p.startsWith('/static/')))`));
        const files = JSON.parse(await ev(`JSON.stringify(performance.getEntriesByType('resource').map(e => new URL(e.name).pathname).filter(p => p.startsWith('/static/')))`));
        const js = after.filter(p => p.endsWith('.js')).length;
        console.log(`   static ${after.length} (js ${js}) after the click, ${files.length} in all`);
        assert.ok(after.length <= MAX_STATIC, `static requests after the click ${after.length} <= ${MAX_STATIC}`);
        assert.ok(js <= MAX_JS, `js requests after the click ${js} <= ${MAX_JS}`);
        assert.ok(files.some(p => p.endsWith('/' + groupFile)), 'the group file was fetched');
        assert.ok(!files.some(p => p.endsWith('/inbox_answer.js')), 'a member is not fetched by itself (inbox_answer.js)');

        console.log('2. The group file fails once, then loads on the next open');
        await ev(`localStorage.clear(); true`);
        await client.Network.setBypassServiceWorker({ bypass: true }); // the page's service worker would answer /static itself, past the Fetch domain below
        const Fetch = client.Fetch; let failed = 0, down = true; let onFail; // the file stays unreachable until the Inbox has been looked at: the start asks for it too (task #27434)
        const failedP = new Promise(r => { onFail = r; });
        await Fetch.enable({ patterns: [{ urlPattern: `*/${groupFile}*`, requestStage: 'Request' }] });
        safePaused(client, async ev2 => { try { if (down && ev2.request.url.includes('/' + groupFile)) { failed++; onFail(); await Fetch.failRequest({ requestId: ev2.requestId, errorReason: 'Failed' }); } else await Fetch.continueRequest({ requestId: ev2.requestId }); } catch (e) { /* the page went away */ } });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await settle();
        await ev(`window.switchNavTab('hub-inbox'); true`);
        await failedP; await settle(); // the group file's first request was failed; settle on the network going quiet
        assert.ok(failed >= 1, 'the requests for the group file were failed');
        assert.equal(await ev(`document.body.innerText.includes(${JSON.stringify(WORDS)})`), false, 'the Inbox did not draw');
        assert.equal(await ev(`typeof window.switchNavTab`), 'function', 'the page is still alive');
        down = false;
        await ev(`window.switchNavTab('docs'); true`); await waitText(false);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        assert.ok(await waitText(true), 'the Inbox opens on the next try (the failed load was forgotten)');
        await Fetch.disable();
        // After the second open (the group loaded again under a new query) a member is still answered from the registry: one instance, no second evaluation, no request.
        await settle();
        const answerFetches = () => ev(`performance.getEntriesByType('resource').filter(e => /inbox_answer\\.js/.test(e.name)).length`);
        const reqs = await staticCount();
        const again = await ev(`(async () => { const { importOnce } = await import(window.__coralStatic + 'import_once.js'); const m = await importOnce('./inbox_answer.js'); return typeof m.rowActions; })()`);
        assert.equal(again, 'function', 'a member by importOnce after the retry');
        assert.equal(await staticCount(), reqs, 'asking for a member after the retry made no request');
        assert.equal(await answerFetches(), 0, 'the member was never fetched by itself');

        console.log('3. A group member by a stale build prefix is the group\'s instance');
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await ev(`window.switchNavTab('hub-inbox'); true`);
        assert.ok(await waitText(true), 'the Inbox opens on a fresh page');
        const stale = await ev(`(async () => { const base = window.__coralStatic.replace(/bb\\/[^/]+\\//, 'bb/0000stale0000/');
            const r = await fetch(base + 'inbox_answer.js'); const text = await r.text();
            const viaUrl = await import(window.__coralStatic + 'inbox_answer.js'); const { importOnce } = await import(window.__coralStatic + 'import_once.js'); const viaOnce = await importOnce('./inbox_answer.js');
            return { status: r.status, stub: text.startsWith('import { r') && text.includes(" as run } from './${groupFile}';"), same: viaUrl.rowActions === viaOnce.rowActions && typeof viaOnce.rowActions === 'function' }; })()`);
        assert.deepEqual(stale, { status: 200, stub: true, same: true }, JSON.stringify(stale));
        console.log('   ok');
    } finally { await api('DELETE', `/api/board/lazygroup26710`).catch(() => {}); await client.close(); }
    console.log('inbox_lazy_group: ok');
})().catch(e => { console.error(e); process.exit(1); });
