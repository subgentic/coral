// #24029: measured target 100 ms; platform slowdown guards use medians on three
// fresh pages. Controlled #24016 responses add no artificial request delay.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { connect } = require('./agent_view_harness');
const { coralReady, bind } = require('./helpers/wait');
const { removeBoards } = require('./helpers/board_cleanup');
const { installReviewOpenFixture } = require('./helpers/review_open_fixture');
const rf = require('./helpers/review_fixture');
const BASE = require('./test_base').BASE;
const guard = process.platform === 'linux' || process.env.CI ? 300 : 150;

function recordOpen() {
    window.__warmOpening = null;
    document.addEventListener('pointerdown', () => {
        const start = performance.now();
        const observer = new MutationObserver(() => {
            const d = document.getElementById('artifact-viewer');
            if (!d || d.hidden || d.hasAttribute('aria-busy')) return;
            observer.disconnect();
            const ready = performance.now() - start;
            requestAnimationFrame(() => { // raf-ok: measure the first display frame after readiness; the caller has a bounded wait
                window.__warmOpening = { ready, paint: performance.now() - start,
                    modules: performance.getEntriesByType('resource').filter(r => r.startTime >= start && /\.(js|css)(\?|$)/.test(r.name)).map(r => r.name) };
            });
        });
        observer.observe(document.body, { attributes: true, childList: true, subtree: true });
    }, { capture: true, once: true });
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

(async () => {
    const h = await connect(), { client, Page, Emulation, ev, PRELOAD, install } = h;
    const team = 'review-warm-' + Date.now().toString(36), results = [];
    const helpers = `(()=>{const reviewFixtureDigest=${rf.reviewFixtureDigest};window.__reviewFixtureURL=${rf.reviewFixtureURL};window.__reviewFixturePage=${rf.reviewFixturePage};})()`;
    let browser;
    async function sample(engine, width, evaluate, navigate, click) {
        const wait = bind(evaluate), trials = [];
        for (let n = 0; n < 3; n++) {
            await navigate();
            await coralReady(evaluate, 'startup', 'liveList', 'liveListLoaded', 'settings');
            assert.equal(await evaluate(`fetch('/api/board/${team}/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({subscriber_id:'Review Writer',job_title:'Writer'})}).then(r=>r.status)`), 200);
            const name = await evaluate(`(${installReviewOpenFixture})(${JSON.stringify({ team, kind: 'markdown' })})`);
            await evaluate(`window.switchNavTab('hub-inbox');true`);
            await evaluate(`import((window.__coralStatic||'/static/')+'inbox_tab.js').then(m=>m.selectInboxTab('needs')).then(()=>true)`);
            await wait.waitFor(`!![...document.querySelectorAll('.nl-file')].find(r=>r.getClientRects().length&&r.textContent.includes(${JSON.stringify(name)}))`, 'review row');
            // Give the real Inbox an idle opportunity; neither the harness nor
            // the timing probe imports the viewer on the product's behalf.
            await wait.settle(2500, 500);
            const preloaded = await evaluate(`import((window.__coralStatic||'/static/')+'import_once.js').then(m=>!!m.loadedModule('./artifact_viewer.js'))`);
            assert.equal(await evaluate(`window.__reviewOpenRequests.filter(r => { const p = new URL(r.url,location.href).pathname, raw = '/api/artifacts/' + '1'.padStart(64,'0'); return p === raw || p === raw + '/opened'; }).length`), 0, 'idle preparation never reads file bytes or marks a file opened');
            assert.equal(await evaluate(`document.getElementById('artifact-viewer')?.hidden !== false`), true, 'idle preparation keeps the viewer hidden');
            await evaluate(`(${recordOpen})()`);
            await click(name);
            await wait.waitFor('window.__warmOpening', 'prepared document paint', { timeout: 15000 });
            trials.push({ preloaded, first: await evaluate('window.__warmOpening') });
            await evaluate(`document.querySelector('.artifact-viewer-close').click();true`);
            await wait.waitFor('document.querySelector("#artifact-viewer").hidden', 'viewer closed');
        }
        const first = median(trials.map(t => t.first.ready));
        const result = { engine, width, first, firstPaint: median(trials.map(t => t.first.paint)), trials };
        results.push(result);
        console.log('MEASURE', JSON.stringify({ engine, width, first, firstPaint: result.firstPaint, target: 100, guard, preloaded: trials.map(t => t.preloaded) }));
    }
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 390]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 800, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await sample('chromium', width, ev, async () => { await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install(); }, async name => {
                const point = await ev(`(()=>{const r=[...document.querySelectorAll('.nl-file')].find(r=>r.textContent.includes(${JSON.stringify(name)}));const b=r.querySelector('.nl-file-open').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
                await client.Input.dispatchMouseEvent({ type: 'mousePressed', button: 'left', clickCount: 1, ...point });
                await client.Input.dispatchMouseEvent({ type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
            });
        }
        if (process.env.REVIEW_OPEN_WEBKIT) {
            const pw = require(process.env.REVIEW_OPEN_WEBKIT); browser = await pw.webkit.launch();
            const cookies = (await client.Network.getAllCookies()).cookies.map(({ name, value, domain, path, expires, httpOnly, secure, sameSite }) => ({ name, value, domain, path, expires, httpOnly, secure, sameSite: sameSite || 'Lax' }));
            for (const width of [1280, 390]) {
                const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block', hasTouch: width === 390, isMobile: width === 390, timezoneId: 'UTC' });
                await context.addCookies(cookies); const page = await context.newPage(); await page.addInitScript({ content: helpers + ';' + PRELOAD });
                await sample('Playwright WebKit 2388', width, expression => page.evaluate(expression), () => page.goto(BASE), name => page.locator('.nl-file').filter({ hasText: name }).first().locator('.nl-file-open').click());
                await context.close();
            }
        }
        if (process.env.CORAL_SCREENSHOT_DIR) { fs.mkdirSync(process.env.CORAL_SCREENSHOT_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.CORAL_SCREENSHOT_DIR, 'first-open.json'), JSON.stringify(results, null, 2)); }
        for (const r of results) {
            assert.ok(r.firstPaint < guard, `${r.engine} ${r.width}: first paint ${r.firstPaint.toFixed(1)} ms median (guard ${guard} ms; measured target 100 ms)`);
        }
        console.log(`PASS first open under ${guard} ms median guard (100 ms measured target): three fresh pages per browser/width`);
    } finally { await browser?.close(); await removeBoards(ev, [team]); await client.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
