// #27630: a tall draft on the left must not move the report being read on the right.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { coralReady, framesJs } = require('./helpers/wait');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install, select } = await connect();
    const results = [];
    try {
        await Page.enable();
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const width of [1280, 1670]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: false });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const name = 'qa-' + width;
            await ev(`localStorage.setItem('coral-live-view-mode','chat'); window.__m.add('${name}', 'A', 40, { sleeping: false }); true`);
            await select(name);
            await waitFor('window.__rendered().length > 0', 'chat loaded');
            await ev(`(async () => {
                const real = window.fetch;
                const report = Array.from({ length: 90 }, (_, i) => '## Section ' + i + '\\n\\n1. **Preview report** with some text that wraps across a few lines in the column.').join('\\n\\n');
                window.fetch = (u, o) => {
                    if (String(u).includes('/file-content?')) return Promise.resolve(Response.json({ filepath: 'report.md', content: report }));
                    return real(u, o);
                };
                window.switchAgenticTab('files', 'top');
                window.openFilePreview('report.md');
            })()`);
            await waitFor(`document.querySelector('.preview-pane')?.innerText.includes('Section 89')`, 'long markdown report');
            await ev(`if (!document.querySelector('#preview-column .preview-pane')) document.getElementById('preview-dock-btn').click(); true`);
            await waitFor(`document.querySelector('#preview-column #preview-body')?.scrollHeight > 1000`, 'report docked beside chat');
            await ev(framesJs(5));
            const before = await ev(`(() => {
                const box = document.getElementById('command-input');
                box.value = '';
                box.dispatchEvent(new Event('input', { bubbles: true }));
                const pane = document.querySelector('#preview-column #preview-body');
                pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
                const top = pane.scrollTop, height = box.offsetHeight;
                window.__position = { top, height, delta: 0, count: 0, reveals: 0 };
                // A resize may reveal a tab horizontally. Never ask WebKit to scroll its ancestors.
                const tab = document.querySelector('#preview-tabs .preview-tab.active');
                const reveal = tab.scrollIntoView.bind(tab);
                tab.scrollIntoView = options => { window.__position.reveals++; reveal(options); };
                const measure = () => {
                    const r = window.__position;
                    r.delta = Math.max(r.delta, Math.abs(pane.scrollTop - top));
                    r.final = pane.scrollTop; r.grown = box.offsetHeight - height; r.connected = pane.isConnected; r.inputTop = box.scrollTop;
                };
                pane.addEventListener('scroll', measure);
                box.addEventListener('input', () => { window.__position.count++; measure(); });
                window.__measure = measure;
                box.focus();
                return window.__position;
            })()`);
            assert.ok(before.top > 100);
            const type = async text => {
                const enter = text === '\n';
                const key = enter ? { key: 'Enter', code: 'Enter', modifiers: 8, windowsVirtualKeyCode: 13 } :
                    { key: text, code: text === ' ' ? 'Space' : 'Key' + text.toUpperCase(), windowsVirtualKeyCode: text.toUpperCase().charCodeAt(0) };
                await client.Input.dispatchKeyEvent({ type: 'keyDown', ...key, text: enter ? '\r' : text });
                await client.Input.dispatchKeyEvent({ type: 'keyUp', ...key });
            };
            for (const text of 'word '.repeat(24) + '\n'.repeat(24)) await type(text);
            await ev(framesJs(2));
            await ev("window.dispatchEvent(new Event('resize')); true");
            for (const text of 'text '.repeat(16)) await type(text);
            await ev(framesJs(4));
            const after = await ev('window.__measure(); window.__position');
            console.log(width, JSON.stringify(after));
            results.push({ width, ...after });
        }
    } finally { await client.close(); }
    for (const r of results) {
        assert.ok(r.count === 224 && r.inputTop > 0 && r.grown > 0 && r.connected && r.delta <= 1 && r.reveals === 0, JSON.stringify(r));
    }
})().catch(e => { console.error(e); process.exitCode = 1; });
