// Task #24946 (goal #387, the Operator: "just make it say docs and put these link outs on most pages in automations and queues"): every Automations folder and every Queues view has a Docs button at the right
// of its header, beside More (Automations) or on the title row (Queues), named "Docs: <page>", that opens the agent_docs page that fits. Same place at 1280 and 390, light and dark.
// Not here yet: Spend and All resources (their slices have not landed), Reminders and Checks (not Automations folders).
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const sceneShots = require('./helpers/scene_shots');

const MERGES = { queue: { id: 1, name: 'coral-go main', repository: { branch: 'main', available: true }, definition: {} }, queues: [{ id: 1, name: 'coral-go main' }], rows: [], releases: [] };
const STUB = `(() => { const real = window.fetch.bind(window);
    const queue = { resources: [{ name: 'mac-heavy', slots: 2, description: 'The Mac: browser suites and stress.', holders: [], queue: [] }, { name: 'heavy', slots: 3, members: ['mac-heavy', 'mini'], description: 'Heavy runs: browser suites and go test. A run goes to the first computer with a free slot.', holders: [{ id: 1, agent: 'Backend Dev', task: 12, project: 'web', note: 'go test ./...', member: 'mini', machine: 'mini', enqueued_at: new Date(Date.now() - 600000).toISOString(), granted_at: new Date(Date.now() - 540000).toISOString(), lease_until: new Date(Date.now() + 1320000).toISOString() }], queue: [{ id: 2, agent: 'QA Engineer', task: 13, project: 'web', note: 'browser suites', place: 1, enqueued_at: new Date(Date.now() - 180000).toISOString() }] }] };
    const answers = { '/api/resources': queue, '/api/resource-spread': { boxes: [], boxes_used: 0, long_waits: [], fallbacks: [], setup_faults: 0, accepted_boxes: false, accepted_waits: true, accepted_falls: true, dropped: 0 }, '/api/merges/queues': { queues: [{ id: 1, name: 'coral-go main' }] }, '/api/merges': ${JSON.stringify(MERGES)} };
    window.fetch = (u, o = {}) => {
        const path = new URL(String(u), location.origin).pathname;
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o);
    };
})();`;
// view -> [address, the page its Docs button opens, the name the button carries]
const VIEWS = [
    ['automations-running', '/automations/running', 'scheduled-jobs', 'Scheduled jobs'],
    ['automations-failed', '/automations/failed', 'scheduled-jobs', 'Scheduled jobs'],
    ['automations-recent', '/automations/recent', 'scheduled-jobs', 'Scheduled jobs'],
    ['automations-jobs', '/automations/jobs', 'scheduled-jobs', 'Scheduled jobs'],
    ['automations-workflows', '/automations/workflows', 'workflows', 'Workflows'],
    ['automations-asks', '/automations/asks', 'playbooks', 'Playbooks'],
    ['queues-resource', '/queue?resource=mac-heavy', 'resource-queue', 'Resource queue'],
    ['queues-pool', '/queue?resource=heavy', 'resource-queue', 'Resource queue'],
    ['queues-spread', '/queue?resource=heavy&tab=spread', 'resource-queue', 'Resource queue'],
    ['queues-deploys', '/queue?deploy=1', 'merges-view', 'Merges'],
];
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'docs-button');
    const problems = [];
    const visible = `[...document.querySelectorAll('.docs-link-btn')].filter(b => b.getClientRects().length && !b.closest('[hidden]'))`;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            for (const [name, url, topic, page] of VIEWS) {
                const at = `${w}px ${name}: `;
                await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev);
                if (process.env.DOCS_BEFORE) { // the "before" shots of a build without the button: the same views, no assertions
                    await waitFor(`!!document.querySelector('.page-header-actions, #queue-tab-body h2')`, at + 'the header', 15000);
                    for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await shot(`${name}-${w}-${theme}`); }
                    continue;
                }
                if (mobile && name.startsWith('automations-')) {
                    await waitFor(`!!document.getElementById('phone-library-more')`,at+'top-bar More');
                    await ev(`document.getElementById('phone-library-more').click()`);
                    await waitFor(`!document.getElementById('phone-library-more-menu').hidden`,at+'More opens');
                    const label = `Docs: ${page}`;
                    const docs = await ev(`[...document.querySelectorAll('#phone-library-more-menu button')].filter(b=>b.textContent===${JSON.stringify(label)}).map(b=>{const r=b.getBoundingClientRect();return {w:r.width,h:r.height,l:r.left,r:r.right};})`);
                    assert.equal(docs.length,1,at+'one Docs action in More');
                    assert.ok(docs[0].h>=44 && docs[0].l>=0 && docs[0].r<=w,at+'Docs is a visible touch target');
                    await ev(`[...document.querySelectorAll('#phone-library-more-menu button')].find(b=>b.textContent===${JSON.stringify(label)}).click()`);
                    await waitFor(`location.pathname === '/docs/${topic}'`,at+'Docs opens '+topic,10000);
                    await waitFor(`document.body.getAttribute('data-nav-tab') === 'docs' && document.querySelector('#docs-view')?.textContent.length > 200`,at+'the page is read',10000);
                    continue;
                }
                await waitFor(`${visible}.length === 1`, at + 'one Docs button', 15000);
                const b = await ev(`(() => { const e = ${visible}[0], r = e.getBoundingClientRect(); const head = e.closest('.page-header, .queue-tab-head'), t = head?.querySelector(':scope > h2')?.getBoundingClientRect(); return { text: e.textContent.trim(), label: e.getAttribute('aria-label'), topic: e.dataset.docsTopic, right: r.right, top: r.top, w: r.width, h: r.height, vw: innerWidth, head: head?.className || '', titleRow: t ? r.top < t.bottom && r.bottom > t.top : null }; })()`);
                assert.equal(b.text, 'menu_book', at + 'the button is the Docs icon (the Docs tab\'s book), named by its label');
                assert.equal(b.label, `Docs: ${page}`, at + 'its name carries the page');
                assert.equal(b.topic, topic, at + 'it names the page that fits');
                assert.ok(b.right <= b.vw + 0.5 && b.right >= b.vw * (mobile ? 0.6 : 0.5), at + `at the right of the header (right ${b.right}, window ${b.vw})`);
                // in the header, not a fixed height: at 390 the Queues' strips sit above it, two of them when a group is open (the approved mock of task #24956, "mini at 390: the pool's computers in a second strip"; task #25076)
                assert.ok(b.head && b.titleRow !== false && b.w > 20 && b.h >= (mobile ? 40 : 24), at + `in the header, on the title's row, and a touch target (head '${b.head}', title row ${b.titleRow}, top ${b.top}, ${b.w}x${b.h})`);
                assert.equal(await ev(`document.documentElement.scrollWidth <= innerWidth + 1`), true, at + 'no sideways scroll');
                for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await shot(`${name}-${w}-${theme}`); }
                await setTheme(ev, 'dark');
                await ev(`${visible}[0].click(); true`);
                await waitFor(`location.pathname === '/docs/${topic}'`, at + 'Docs opens ' + topic, 10000);
                await waitFor(`document.body.getAttribute('data-nav-tab') === 'docs' && document.querySelector('#docs-view')?.textContent.length > 200`, at + 'the page is read', 10000);
            }
        }
        // the old Asks button is gone: no "Playbooks" button anywhere on the Asks header
        await Page.navigate({ url: BASE + '/automations/asks' }); await Page.loadEventFired(); await install(); await coralReady(ev);
        await waitFor(`!!document.getElementById('phone-library-more')`, 'Asks phone header again', 15000);
        assert.equal(await ev(`[...document.querySelectorAll('.page-header-actions button')].some(b => b.textContent.trim() === 'Playbooks')`), false, 'no Playbooks button');
        assert.deepEqual(problems, []);
        console.log('PASS Docs button: ' + VIEWS.length + ' views at 1280 and 390 each open their page');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
