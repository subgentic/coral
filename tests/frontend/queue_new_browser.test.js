// Task #24849 (spec #24830 slice 8, mock 5): New queue. The Queues sidebar has New queue (a phone has + New after its chips); it opens the picker: Resources, Deploys and Spend, each with its
// templates, those of a later Coral shown as Not yet; the command an agent would run; Next asks for the name and the few parts the template needs and says what it will make (PUT ?check=1); Create
// makes it through the same route as coral-board queues create and opens it. Against the isolated server's own routes: nothing here is stubbed. 1280 and 390.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const sceneShots = require('./helpers/scene_shots');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const shot = sceneShots(Page, 'queue-new');
    const open = async url => { await Page.navigate({ url: BASE + url }); await Page.loadEventFired(); await install(); await coralReady(ev); await waitFor(`!!document.querySelector('#queue-tab-body > h2')`, 'Queues drawn', 10000); };
    const dlg = '#queue-new-dialog';
    const text = sel => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent || ''`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        // Making a queue is the Operator's (or an Orchestrator's): the browser signs in once with the server's key, as the app's own key link does (#7399), so the dashboard is the Operator
        const key = require('node:fs').readFileSync(require('node:path').join(process.env.CORAL_TEST_DATA_DIR, 'api_key'), 'utf8').trim();
        await Page.navigate({ url: `${BASE}/queue?api_key=${encodeURIComponent(key)}` }); await Page.loadEventFired();
        for (const [w, mobile] of [[1280, false], [390, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: 900, deviceScaleFactor: 1, mobile });
            await open('/queue');
            const opener = mobile ? '#queue-tab-body > .queue-new-chip' : '.queue-nav-head .queue-new-btn';
            await waitFor(`(() => { const b = document.querySelector('${opener}'); return !!b && b.getClientRects().length > 0; })()`, w + ': New queue is shown', 10000);
            assert.equal(await ev(`document.querySelectorAll('.queue-new-btn, .queue-new-chip').length`), mobile ? 2 : 1, 'one opener on a wide screen; on a phone the chip (the sidebar is closed)');
            if (mobile) assert.equal(await ev(`(() => { const s = document.querySelector('#queue-tab-body > .view-list').getBoundingClientRect(), c = document.querySelector('${opener}').getBoundingClientRect(); return Math.abs((s.top + s.bottom) / 2 - (c.top + c.bottom) / 2) < 12 && c.right <= innerWidth; })()`), true, '390: + New sits at the end of the chips, on screen: ' + await ev(`JSON.stringify([...document.querySelectorAll('#queue-tab-body > .view-list, ${opener}')].map(e => { const r = e.getBoundingClientRect(); return [e.className, Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom), getComputedStyle(e).display]; }))`));
            await ev(`document.querySelector('${opener}').click(); true`);
            await waitFor(`!!document.querySelector('${dlg}[open] .queue-new-card')`, 'the picker', 10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${dlg} .queue-new-group h3')].map(h => h.textContent)`), ['Resources', 'Deploys', 'Spend']);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${dlg} .queue-new-card')].map(c => c.dataset.template + (c.getAttribute('aria-disabled') === 'true' ? ':later' : ''))`),
                ['computer', 'pool', 'test-servers', 'merges', 'release-branch:later', 'staging-production:later', 'blank', 'daily-tokens:later', 'team-budget:later', 'paid-api:later'], 'the ten templates; a later Coral\'s say so');
            assert.equal(await ev(`document.activeElement?.dataset?.template`), 'computer', 'focus is on the picked card');
            if (!mobile) assert.equal(await ev(`Math.round(document.querySelector('${dlg}').getBoundingClientRect().width)`), 820, 'mock 5\'s width');
            assert.equal(await ev(`[...document.querySelectorAll('${dlg} .queue-new-card:not([aria-checked="true"])')].some(c => /Not yet/.test(c.textContent) || getComputedStyle(c).color !== getComputedStyle(document.querySelector('${dlg} [data-template="pool"]')).color)`), false, 'a later Coral\'s template is drawn as mock 5 draws it: like the others');
            assert.equal(await text(`${dlg} .queue-new-ask code`), 'coral-board queues create --template computer --name computer');
            await ev(framesJs(2)); await shot(`picker-${w}`);
            // a template of a later Coral says why and is not picked
            await ev(`document.querySelector('${dlg} [data-template="daily-tokens"]').click(); true`);
            assert.match(await text(`${dlg} .queue-new-status`), /^Daily token budget: not yet\. Spend comes with a later Coral\.$/);
            assert.equal(await ev(`document.querySelector('${dlg} [data-template="daily-tokens"]').getAttribute('aria-checked')`), 'false');
            // the arrow keys move the pick across ready cards
            await ev(`document.querySelector('${dlg} [data-template="computer"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); true`);
            assert.equal(await ev(`document.querySelector('${dlg} [aria-checked="true"]').dataset.template`), 'pool');
            await ev(`document.querySelector('${dlg} [data-template="test-servers"]').click(); true`);
            assert.equal(await text(`${dlg} .queue-new-ask code`), 'coral-board queues create --template test-servers --name test-servers', 'the command an agent would run');
            assert.equal(await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')].map(b => b.textContent).join('|')`), 'Cancel|Next: Test servers');
            await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')].pop().click(); true`);
            // step 2: the name and the parts; what it will make, from the server
            await waitFor(`/^It makes 4 slots, each with 10 ports from 8450 and a folder \\(\\/tmp\\/ts-\\{slot\\}\\); a lease of 30 min\\.$/.test(document.querySelector('${dlg} .queue-new-meaning')?.textContent || '')`, w + ': the check says what it makes', 10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${dlg} .form-row label')].map(l => l.textContent)`), ['Name', 'Description', 'Slots', 'Ports', 'Ports per slot', 'Folder']);
            assert.equal(await ev(`document.activeElement?.id`), 'queue-new-f-name', 'focus is on the name');
            const name = `ts-${w}`;
            await ev(`(() => { const n = document.getElementById('queue-new-f-name'); n.value = '${name}'; const s = document.getElementById('queue-new-f-slots'); s.value = '5'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`document.querySelector('${dlg} .queue-new-meaning.queue-new-error') && /handouts/.test(document.querySelector('${dlg} .queue-new-meaning').textContent)`, w + ': 5 slots of 10 ports do not fit 8450-8489: the server says so', 10000);
            await ev(`(() => { const s = document.getElementById('queue-new-f-slots'); s.value = '4'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`!document.querySelector('${dlg} .queue-new-meaning.queue-new-error') && /^It makes 4 slots/.test(document.querySelector('${dlg} .queue-new-meaning').textContent)`, 'back to a queue that fits', 10000);
            await ev(framesJs(2)); await shot(`form-${w}`);
            await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')].pop().click(); true`);
            try { await waitFor(`!document.querySelector('${dlg}') && location.search === '?resource=${name}' && document.querySelector('#queue-tab-body > h2')?.textContent === '${name}'`, w + ': made and opened', 10000); }
            catch (e) { throw new Error(`${e.message}; the page: ${await ev(`JSON.stringify({ dialog: !!document.querySelector('${dlg}'), status: document.querySelector('${dlg} .queue-new-status')?.textContent, search: location.search, h2: document.querySelector('#queue-tab-body > h2')?.textContent })`)}`); }
            assert.equal(await text('#queue-tab-body > .queue-tab-desc'), 'Resources · A port range and a data folder for one test server. Claim it, start your server on the ports you are given, and use the folder for its data.');
            assert.equal(await ev(`[...document.querySelectorAll('${mobile ? '#queue-tab-body > .view-list' : '#queue-nav-list'} button[data-key]')].some(b => b.dataset.key === 'resource:${name}')`), true, 'the new queue is listed');
            await ev(framesJs(2)); await shot(`made-${w}`);
            // Deploys: the repository must be one the agents work in; the server's own words say so before anything is made
            await ev(`document.querySelector('${opener}').click(); true`);
            await waitFor(`!!document.querySelector('${dlg}[open] [data-template="merges"]')`, 'the picker again', 10000);
            await ev(`document.querySelector('${dlg} [data-template="merges"]').click(); true`);
            await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')].pop().click(); true`);
            await waitFor(`!!document.getElementById('queue-new-f-repo')`, 'the deploys form', 10000);
            assert.deepEqual(await ev(`[...document.querySelectorAll('${dlg} .form-row label')].map(l => l.textContent)`), ['Name', 'Description', 'Repository folder', 'Branch']);
            await ev(`(() => { const r = document.getElementById('queue-new-f-repo'); r.value = '/nowhere-${w}'; r.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
            await waitFor(`/repo: that folder is not in a repository a team's agents work in/.test(document.querySelector('${dlg} .queue-new-meaning')?.textContent || '')`, w + ': an unknown folder is refused by the check', 10000);
            await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')][0].click(); true`);
            await waitFor(`!!document.querySelector('${dlg} .queue-new-card')`, 'Back returns to the picker', 10000);
            assert.equal(await ev(`document.querySelector('${dlg} [aria-checked="true"]').dataset.template`), 'merges', 'Back keeps the pick');
            await ev(`[...document.querySelectorAll('${dlg} .modal-actions button')][0].click(); true`);
            await waitFor(`!document.querySelector('${dlg}')`, 'Cancel closes it', 10000);
        }
        if (process.env.QUEUES_MOCK_DIR) { // the spec's mock 5 at the same widths, for the side-by-side review
            const tree = await Page.getFrameTree();
            for (const mw of [1280, 390]) {
                await Emulation.setDeviceMetricsOverride({ width: mw === 390 ? 430 : 1300, height: 900, deviceScaleFactor: 1, mobile: false });
                await Page.setDocumentContent({ frameId: tree.frameTree.frame.id, html: require('node:fs').readFileSync(require('node:path').join(process.env.QUEUES_MOCK_DIR, `mock-${mw}.html`), 'utf8') });
                await ev(framesJs(2)); await shot(`mock-${mw}`);
            }
        }
        console.log('PASS queue_new_browser: New queue picker, check, create and open at 1280 and 390');
    } catch (e) {
        console.error('FAIL queue_new_browser:', e?.message || e); process.exitCode = 1;
    } finally { await client.close(); }
})();
