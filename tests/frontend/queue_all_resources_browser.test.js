// Task #24936 (the Operator, 12-07: "the global view is easier for me to look at"): the Queues sidebar's Resources section starts with All resources, the one table of every resource (who holds,
// who waits, the slots) that the Queue tab had before slice 1 (#24835). It is what /queue opens, and what the old ?view=resources and ?view=queue addresses open; ?resource=NAME still opens that
// resource. A resource's heading in the table opens its own view; All resources brings the table back. A resource's
// own how-to is behind an (i) after its name (tap, click and keyboard), under the name only what it is. 1280 and 390 (the same entry first in the strip of chips), light and dark.
// Screenshots with CORAL_SCREENSHOT_DIR.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
const sceneShots = require('./helpers/scene_shots');

const iso = ms => new Date(Date.now() + ms).toISOString();
const QUEUE = { resources: [
    { name: 'mac-heavy', slots: 1, machine: 'Mac', description: 'The Mac: browser suites.', holders: [{ id: 1, agent: 'Frontend Dev', note: 'go test ./...', task: 7, project: 'web', granted_at: iso(-60000), lease_until: iso(1500000) }], queue: [{ id: 2, agent: 'QA Engineer', note: 'browser suites', task: 8, project: 'web', enqueued_at: iso(-30000), place: 1 }] },
    { name: 'mini', slots: 2, machine: 'mini', description: 'The Mac mini.', holders: [], queue: [] }] };
const STUB = `(() => { const real = window.fetch.bind(window);
    const answers = { '/api/resources': ${JSON.stringify(QUEUE)}, '/api/merges/queues': { queues: [] } };
    window.fetch = (u, o = {}) => { const path = new URL(String(u), location.origin).pathname;
        if (answers[path] && (!o.method || o.method === 'GET')) return Promise.resolve(new Response(JSON.stringify(answers[path]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real(u, o); };
})();`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-all');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body h2')`, 'Queues drawn', 10000); };
    const title = () => ev(`document.querySelector('#queue-tab-body h2').textContent`);
    const groups = () => ev(`[...document.querySelectorAll('#queue-tab-body .queue-res-open')].map(a => a.textContent)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD }); await Page.addScriptToEvaluateOnNewDocument({ source: STUB });
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            const nav = mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list';
            const current = () => ev(`document.querySelector('${nav} button[aria-current="true"], ${nav} button[aria-selected="true"], ${nav} button.active')?.dataset.key ?? null`);
            await open('/queue');
            await waitFor(`document.querySelectorAll('${nav} button[data-key^="resource:"]').length === 3 && document.querySelectorAll('#queue-tab-body .queue-res-open').length === 2`, w + ': All resources and its table', 10000).catch(async e => { throw new Error(e.message + ' ' + await ev(`JSON.stringify({ keys: [...document.querySelectorAll('${nav} button[data-key]')].map(b => b.dataset.key), h2: document.querySelector('#queue-tab-body h2')?.textContent, groups: [...document.querySelectorAll('#queue-tab-body tr.dt-group, #queue-tab-body .queue-res-open')].map(g => g.className + ':' + g.textContent), href: location.href })`)); });
            assert.deepEqual(await ev(`[...document.querySelectorAll('${nav} button[data-key^="resource:"]')].map(b => b.dataset.key)`), ['resource:', 'resource:mac-heavy', 'resource:mini'], w + ': All resources is the first entry');
            assert.equal(await ev(`document.querySelector('${nav} button[data-key="resource:"] .view-list-name').textContent`), 'All resources');
            if (!mobile) assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-nav-list button[data-key="resource:"] .view-list-sub, #queue-nav-list button[data-key="resource:"] .view-list-count')].map(e => e.textContent)`), ['2 resources', '1 waiting'], 'what All holds, under its name, and who waits across them');
            assert.equal(await current(), 'resource:', w + ': /queue opens All resources');
            assert.equal(await title(), 'All resources');
            assert.deepEqual(await ev(`[...document.querySelectorAll('#queue-tab-body .queue-res-tab')].map(b => b.textContent)`), ['Slots and line', 'History'], 'All has Slots and line and History, and no Spread (that is one pool\'s report; task #29058)');
            assert.deepEqual(await groups(), ['mac-heavy: 1 of 1 in use, 1 waiting, on Mac', 'mini: 0 of 2 in use, on mini'], w + ': every resource in the one table');
            assert.match(await ev(`document.getElementById('queue-tab-body').textContent`), /QA Engineer/);
            assert.equal(await ev(`document.documentElement.scrollWidth > innerWidth + 1`), false, 'no sideways page scroll');
            for (const theme of ['dark', 'light']) { await setTheme(ev, theme); await ev(framesJs(2)); await shot(`all-${w}-${theme}`); }
            await setTheme(ev, 'dark');
            // a resource's heading opens its own view; All resources brings the table back
            await ev(`[...document.querySelectorAll('#queue-tab-body .queue-res-open')].find(a => a.textContent.startsWith('mini:')).click(); true`);
            await waitFor(`location.search === '?resource=mini' && document.querySelector('#queue-tab-body h2').textContent === 'mini'`, w + ': the heading opens mini', 10000);
            assert.equal(await current(), 'resource:mini');
            assert.equal(await ev(`document.querySelectorAll('#queue-tab-body .queue-res-open').length`), 0, 'a resource\'s own view does not link to itself');
            await ev(`document.querySelector('${nav} button[data-key="resource:"]').click(); true`);
            await waitFor(`location.pathname === '/queue' && location.search === '' && document.querySelector('#queue-tab-body h2').textContent === 'All resources'`, w + ': back to All resources', 10000);
            await ev(`history.back(); true`);
            await waitFor(`location.search === '?resource=mini' && document.querySelector('#queue-tab-body h2').textContent === 'mini'`, w + ': Back opens mini again', 10000);
            // the resource's how-to is behind an (i) after its name (the Operator, task #24936); the line under the name says what it is
            assert.equal(await ev(`document.querySelector('#queue-tab-body > .queue-tab-desc').textContent`), 'Resources · 2 slots on mini');
            assert.equal(await ev(`/The Mac mini/.test(document.getElementById('queue-tab-body').textContent)`), false, w + ': the description is not on the page');
            const INFO = `#queue-tab-body h2 button.ainfo-btn[aria-label="About mini"]`;
            assert.equal(await ev(`!!document.querySelector('${INFO}')`), true, w + ': an (i) named About mini after the title');
            await ev(framesJs(2)); await shot(`resource-${w}`);
            for (const how of mobile ? ['tap', 'keyboard'] : ['click', 'keyboard']) {
                if (how === 'keyboard') { await ev(`document.querySelector('${INFO}').focus(); true`); await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); }
                else { const p = await ev(`(() => { const r = document.querySelector('${INFO}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
                    if (how === 'tap') { await client.Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: [{ x: p.x, y: p.y, id: 1 }] }); await client.Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] }); }
                    else for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: p.x, y: p.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 }); }
                await waitFor(`/The Mac mini\./.test(document.querySelector('.ainfo-modal')?.textContent || '')`, `${w} ${how}: the (i) opens the description`, 5000);
                if (how !== 'keyboard') { await ev(framesJs(2)); await shot(`info-${w}`); }
                await client.Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await client.Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
                await waitFor(`!document.querySelector('.ainfo-modal')`, `${w} ${how}: Escape shuts it`, 5000);
                assert.equal(await ev(`document.activeElement?.getAttribute('aria-label')`), 'About mini', `${w} ${how}: focus goes back to the (i)`);
            }
        }
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        for (const url of ['/queue?view=resources', '/queue?view=queue', '/queue?resource=gone']) { // the old addresses, and a resource that is no longer defined
            await open(url);
            await waitFor(`document.querySelector('#queue-tab-body h2').textContent === 'All resources' && document.querySelectorAll('#queue-tab-body .queue-res-open').length === 2`, url + ' opens All resources', 10000);
        }
        await open('/queue?resource=mac-heavy');
        await waitFor(`document.querySelector('#queue-tab-body h2').textContent === 'mac-heavy'`, '?resource=mac-heavy still opens it', 10000);
        console.log('PASS Queues All resources: first entry and default at 1280 and 390, every resource in one table, a heading opens its resource, old addresses open it');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
