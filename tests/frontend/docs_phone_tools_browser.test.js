// #27450: real keyboard traversal and fallback-note geometry on an isolated server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { BASE } = require('./test_base');
const { coralReady, nextFrame } = require('./helpers/wait');
const { setTheme } = require('./helpers/contrast');
(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = [], measurements = [];
    const dir = process.env.CORAL_SCREENSHOT_DIR || path.resolve(__dirname, '../../coral-go/scratchpad/docs-phone-tools');
    fs.mkdirSync(dir, { recursive: true });
    const check = (ok, text, data) => { if (!ok) failures.push(text + ': ' + JSON.stringify(data)); };
    const key = async (key, code, n) => {
        await client.Input.dispatchKeyEvent({ type: 'keyDown', key, code, windowsVirtualKeyCode: n });
        await client.Input.dispatchKeyEvent({ type: 'keyUp', key, code, windowsVirtualKeyCode: n });
    };
    const go = async topic => {
        await Page.navigate({ url: BASE + '/docs/' + topic }); await Page.loadEventFired();
        await install(); await coralReady(ev);
        await waitFor(`!!document.querySelector('#docs-content h1')`, 'loaded topic', 15000);
    };
    try {
        await Page.enable(); await Emulation.setTimezoneOverride({ timezoneId: 'UTC' });
        await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: "localStorage.setItem('docs-audience', 'person');" });
        await Emulation.setFocusEmulationEnabled({ enabled: true });
        for (const width of [390, 1280]) {
            await Emulation.setDeviceMetricsOverride({ width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
            await Emulation.setTouchEmulationEnabled({ enabled: width === 390 });
            await go('README');
            await waitFor(`!document.getElementById('docs-audience-note').hidden`, 'fallback reason', 10000);
            const geometry = await ev(`(() => { const box = s => { const r = document.querySelector(s).getBoundingClientRect(); return { top:r.top, bottom:r.bottom, left:r.left, right:r.right, width:r.width, height:r.height }; }; return { note:box('#docs-audience-note'), bar:box('#docs-content .phone-title-row, #docs-content h1'), copy:box('#docs-copy-agent-line'), article:box('#docs-content'), disabled:document.querySelector('#docs-audience input[value=person]').disabled, described:document.getElementById('docs-audience').getAttribute('aria-describedby') }; })()`);
            check(geometry.disabled && geometry.described === 'docs-audience-note', 'disabled choice has a described reason', geometry);
            if (width === 390) {
                check(geometry.note.top >= geometry.bar.bottom && geometry.note.top - geometry.bar.bottom <= 12, 'fallback reason directly below title bar', geometry);
                check(geometry.copy.top >= geometry.article.bottom, 'copy follows article', geometry);
                const copyHelpOrder = await ev(`(() => { const article = document.getElementById('docs-content'), copy = document.getElementById('docs-copy-agent-line'), help = document.querySelector('.docs-toolbar-hint:not(#docs-audience-note)'); return { text:help.textContent, adjacent:copy.nextElementSibling === help, afterArticle:!!(article.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING) }; })()`);
                check(copyHelpOrder.adjacent && copyHelpOrder.afterArticle, 'Paste-to-agent help immediately follows Copy docs in DOM after article', copyHelpOrder);

                await ev(`document.getElementById('docs-phone-back').focus({preventScroll:true}); true`);
                await key('Tab', 'Tab', 9);
                check(await ev(`document.activeElement?.matches('#docs-audience input[value=agent]')`), 'Tab goes from back to visible audience switch', await ev(`document.activeElement?.outerHTML`));
                await ev(`document.getElementById('docs-view').scrollTop=200; true`); await nextFrame(ev);
                measurements.push(await ev(`(() => { const b=document.querySelector('#docs-content .phone-title-row').getBoundingClientRect(), f=document.getElementById('docs-audience').getBoundingClientRect(); return {scene:'sticky',barTop:b.top,switchTop:f.top,switchBottom:f.bottom,barBottom:b.bottom}; })()`));
                await ev(`document.getElementById('docs-view').scrollTop=0; true`);
            }
            for (const theme of ['dark', 'light']) {
                await setTheme(ev, theme); await ev(`document.fonts.ready`); await nextFrame(ev);
                check(!(await ev(`document.documentElement.scrollWidth > innerWidth + 1`)), 'no horizontal page overflow', { width, theme });
                const clip = await ev(`(() => { const b=document.querySelector('.local-auth-banner'), y=b?.checkVisibility()?b.getBoundingClientRect().bottom:0; return {x:0,y,width:innerWidth,height:innerHeight-y,scale:1}; })()`);
                fs.writeFileSync(path.join(dir, width + '-' + theme + '.png'), Buffer.from((await Page.captureScreenshot({ format: 'png', clip })).data, 'base64'));
                measurements.push({ width, theme, clip, ...geometry });
            }
            if (width === 390) {
                await go('quickstart');
                await ev(`document.querySelector('#docs-audience input[value=person]').focus(); true`);
                await key('ArrowRight', 'ArrowRight', 39);
                await waitFor(`document.querySelector('#docs-audience input[value=agent]').checked && document.querySelector('#docs-content h1')?.textContent !== 'Start your first team'`, 'Agent rendered', 15000);
                check(await ev(`document.activeElement?.matches('#docs-audience input[value=agent]')`), 'radio focus survives article redraw', await ev(`document.activeElement?.outerHTML`));
                await go('README');
                await Emulation.setDeviceMetricsOverride({ width:1280,height:900,deviceScaleFactor:1,mobile:false });
                await Emulation.setTouchEmulationEnabled({ enabled:false }); await nextFrame(ev);
                check(await ev(`!!(document.querySelector('.docs-toolbar-hint:not(#docs-audience-note)').compareDocumentPosition(document.getElementById('docs-content')) & Node.DOCUMENT_POSITION_FOLLOWING)`), 'desktop resize restores copy help before article', null);
                check(await ev(`!!document.getElementById('docs-audience').closest('.docs-toolbar') && !!document.getElementById('docs-copy-agent-line').closest('.docs-toolbar')`), 'desktop resize restores toolbar tools', null);
            }
        }
        fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify(measurements, null, 2));
        assert.deepEqual(failures, [], 'phone Docs tool order and fallback reason');
        console.log('PASS docs phone tools: fallback placement, actual Tab traversal, radio focus, desktop restoration, 390/1280 dark/light');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
