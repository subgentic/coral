// The phone's side panel tabs say their words (#17242, walk 57 F4): at 390 the tabs were icons alone until one was opened, so Activity took a guess; the strip scrolls, so every shown tab carries
// its word and its name. Task #23363: and each says it once.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;

(async () => {
    const { client, Page, Emulation, ev, waitFor, sleep, PRELOAD, install } = await connect();
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await Emulation.setTouchEmulationEnabled({ enabled: true, maxTouchPoints: 5 });
        await Page.navigate({ url: BASE }); await Page.loadEventFired(); await install();
        await ev(`(async () => { localStorage.setItem('coral-live-view-mode', 'chat'); window.__m.add('phone-agent', 'P', 3, { sleeping: false }); await window.selectLiveSession('phone-agent', 'claude', 'phone-agent-id', 'local'); return true; })()`);
        await ev(`(async () => { const b = document.getElementById('panel-toggle-btn'); if (b && b.getBoundingClientRect().width > 0) b.click(); else (await import((window.__coralStatic || '/static/') + 'sidebar.js')).toggleAgenticPanel(true); return true; })()`);
        await waitFor(`document.getElementById('agentic-state').classList.contains('mobile-panel-overlay')`, 'the panel overlay', 5000);
        await sleep(400); // sleep-ok: the tab row measures its words after the panel opens
        const tabs = await ev(`[...document.querySelectorAll('#agentic-state .agentic-state-tabs .agentic-tab')].filter(t => t.getBoundingClientRect().width > 0 && getComputedStyle(t).display !== 'none' && !t.classList.contains('tab-more')).map(t => { const w = t.querySelector('.agentic-tab-word'); return { id: t.id, label: t.getAttribute('aria-label'), word: w && getComputedStyle(w).display !== 'none' ? w.textContent.trim() : '' }; })`);
        assert.ok(tabs.length >= 4, 'the panel shows its tabs: ' + JSON.stringify(tabs));
        const bare = tabs.filter(t => ['agentic-tab-files', 'agentic-tab-artifacts', 'agentic-tab-tasks'].includes(t.id)).filter(t => !t.word || !t.label).map(t => t.id);
        assert.deepEqual(bare, [], 'every tab of the phone panel shows its word and has its name: ' + JSON.stringify(tabs));
        console.log('PASS phone panel tabs: ' + tabs.length + ' tabs, each with its word (' + tabs.map(t => t.word).join(', ') + ')');
        // Task #23363: the open tab said its name twice ('Info Info'): its word showed and the phone rule added its aria-label after it. Each tab says its name once, in both themes; the
        // icons-alone strip (no words) still names the open tab (#7063).
        const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; require('node:fs').mkdirSync(d, { recursive: true }); require('node:fs').writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
        const says = `(() => { const row = document.querySelector('#agentic-state .agentic-state-tabs'); return [...row.querySelectorAll('.agentic-tab')].filter(t => t.getBoundingClientRect().width > 0).map(t => { const w = t.querySelector('.agentic-tab-word'); const word = w && getComputedStyle(w).display !== 'none' ? w.textContent.trim() : ''; const a = getComputedStyle(t, '::after').content; const after = a && a !== 'none' && a !== 'normal' ? t.getAttribute('aria-label') : ''; return { id: t.id, active: t.classList.contains('active'), shown: [word, after].filter(Boolean) }; }); })()`;
        for (const theme of ['light', 'dark']) {
            await ev(`localStorage.setItem('coral-theme', '${theme}'); document.documentElement.setAttribute('data-theme', '${theme}'); document.getElementById('agentic-tab-info').click(); true`);
            await waitFor(`document.getElementById('agentic-tab-info').classList.contains('active')`, 'Info open', 5000);
            await sleep(300); // sleep-ok: the tab row measures its words after a switch
            const now = await ev(says);
            const twice = now.filter(t => t.shown.length > 1);
            assert.deepEqual(twice, [], `${theme}: each tab says its name once: ` + JSON.stringify(now));
            const info = now.find(t => t.id === 'agentic-tab-info');
            assert.deepEqual(info.shown, ['Info'], `${theme}: the open Info tab says Info once: ` + JSON.stringify(info));
            await shot(`tab-once-390-${theme}`);
            const bare = await ev(`(() => { const row = document.querySelector('#agentic-state .agentic-state-tabs'); row.removeAttribute('data-words'); const t = document.getElementById('agentic-tab-info'); const a = getComputedStyle(t, '::after').content; return { word: getComputedStyle(t.querySelector('.agentic-tab-word')).display, after: a }; })()`);
            assert.equal(bare.word, 'none', `${theme}: icons alone hide the word`);
            assert.ok(bare.after && !['none', 'normal'].includes(bare.after), `${theme}: icons alone, the open tab still says its name (#7063): ` + JSON.stringify(bare));
            await ev(`window.dispatchEvent(new Event('resize')); document.dispatchEvent(new CustomEvent('coral:dock-changed')); true`);
        }
        console.log('PASS the open tab says its name once in light and dark, and icons alone still name it');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
