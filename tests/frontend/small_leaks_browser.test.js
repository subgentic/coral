// Three small leaks and a wasteful scroll handler (task #28955, the frontend audit's Perf 7, 8 and 10): a scripted HTML preview that is closed keeps its window message listener (and the whole file's
// HTML) until the page goes; Docs adds a window resize listener for every table of every page shown; the keyboard-area mark reads layout and writes an attribute on every scroll of the page while keyboard
// marks are off. Each check counts what the page holds after the work, against what it held before. Drives Chrome over CDP through agent_view_harness.js.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const listeners = async (type) => {
        const { result } = await client.Runtime.evaluate({ expression: 'window', objectGroup: 'leak' });
        const { listeners: l } = await client.DOMDebugger.getEventListeners({ objectId: result.objectId });
        await client.Runtime.releaseObjectGroup({ objectGroup: 'leak' });
        return l.filter(x => x.type === type).length;
    };
    const problems = [];
    const part = async (title, fn) => { console.log(title); try { await fn(); } catch (e) { problems.push(title + ': ' + e.message.split('\n')[0]); console.log('   ✗ ' + e.message.split('\n')[0]); } };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.setItem('docs-audience', 'agent');" });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install();
        await coralReady(ev, 'startup', 'settings');

        await part('1. A scripted preview that is closed takes its message listener off, and the file is not held', async () => {
        await ev(`(async () => { const m = await import((window.__coralStatic || '/static/') + 'artifact_scripts.js'); window.__draw = m.drawScripted; return true; })()`);
        const msgBase = await listeners('message');
        await ev(`(() => { for (let i = 0; i < 8; i++) {
            const w = document.createElement('div'); document.body.append(w);
            window.__draw(w, { html: '<p>' + 'x'.repeat(1000) + i + '</p>', name: 'f' + i, hex: 'ab'.repeat(32), turnOff() {}, line() {} });
            w.remove();
        } return true; })()`);
        await ev(`new Promise(r => { window.addEventListener('message', () => r(true), { once: true }); window.postMessage('ping', '*'); })`); // any message from anywhere clears the listeners of frames that left the page
        await ev(`new Promise(r => setTimeout(r, 50))`); // sleep-ok: the page's own message handlers all ran in the same task
        const msgAfter = await listeners('message');
        assert.equal(msgAfter, msgBase, `message listeners after 8 closed previews: ${msgAfter}, before: ${msgBase}`);
        console.log(`   ✓ ${msgBase} before, ${msgAfter} after`);
        });

        await part('2. Docs: showing pages with tables does not add a resize listener each', async () => {
        await ev(`window.switchNavTab('docs'); true`);
        await waitFor(`document.querySelectorAll('#docs-nav-list .row-btn').length > 3`, 'the topics', 10000);
        await ev(`window.selectDoc('README'); true`);
        await waitFor(`document.querySelectorAll('#docs-content .docs-table-wrap').length > 0`, 'a doc with tables', 10000);
        const names = await ev(`[...document.querySelectorAll('#docs-nav-list .row-btn')].map(b => b.dataset.doc || b.textContent.trim()).slice(0, 6)`);
        const resizeBase = await listeners('resize');
        for (let i = 0; i < 10; i++) {
            await ev(`window.selectDoc(${JSON.stringify(i % 2 ? 'README' : (names.find(n => n !== 'README') || 'README'))}); true`);
            await ev(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        }
        const tables = await ev(`document.querySelectorAll('#docs-content .docs-table-wrap').length`);
        const resizeAfter = await listeners('resize');
        assert.ok(tables > 0, 'the page shown has tables');
        assert.equal(resizeAfter, resizeBase, `resize listeners after 10 more pages: ${resizeAfter}, before: ${resizeBase}`);
        await ev(`window.dispatchEvent(new Event('resize')); true`);
        console.log(`   ✓ ${resizeBase} before, ${resizeAfter} after (${tables} tables on the page)`);
        });

        await part('3. Keyboard marks off: scrolling the page writes nothing to the area mark', async () => {
        await ev(`(async () => { await import((window.__coralStatic || '/static/') + 'kbd_areas.js'); delete document.documentElement.dataset.kbd; window.dispatchEvent(new Event('resize')); return true; })()`);
        await waitFor(`!!document.getElementById('kbd-area-mark')`, 'the mark', 5000);
        const writes = await ev(`new Promise(r => { const mark = document.getElementById('kbd-area-mark'); let n = 0; const mo = new MutationObserver(rec => { n += rec.length; }); mo.observe(mark, { attributes: true });
            for (let i = 0; i < 30; i++) document.dispatchEvent(new Event('scroll', { bubbles: false }));
            setTimeout(() => { n += mo.takeRecords().length; mo.disconnect(); r(n); }, 50); })`);
        assert.equal(writes, 0, `the mark was written ${writes} times by 30 scrolls with keyboard marks off`);
        console.log('   ✓ 30 scrolls, 0 writes');
        });
        assert.deepEqual(problems, []);
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
