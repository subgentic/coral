// Task #24517 (beta walk #24473: the guide's pictures were dark screenshots in the light theme): each of the Getting started guide's nine pictures is a pair, and only the one for the
// app's theme is drawn (theme_pictures.css: #gh-dark-mode-only / #gh-light-mode-only). Read where the guide is read: Docs (the bundled "Getting started with Coral") and the file viewer (the guide
// as the Orchestrator sends it for review, a Markdown file), at 1280 and on a 390 phone, light and dark. Each place: nine pictures drawn, all for the theme, each loaded and inside the page's width;
// switching the theme with the page open swaps them. The guide is uploaded as a real artifact from a terminal session of the isolated dev server (no agent runs). CORAL_SCREENSHOT_DIR keeps a shot of each.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const { setTheme } = require('./helpers/contrast');
const BASE = require('./test_base').BASE;
const GUIDE = fs.readFileSync(path.join(__dirname, '../../coral-go/pkg/frontend/static/guide/getting-started.md'), 'utf8');
const SHOTS = process.env.CORAL_SCREENSHOT_DIR;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { settle, coralReady } = require('./helpers/wait').bind(ev);
    const found = [];
    let checks = 0, sid = '', name = '';
    const check = (label, ok, detail) => { checks++; if (!ok) found.push(`${label}${detail === undefined ? '' : ' - ' + detail}`); };
    const shot = async n => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(`${SHOTS}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    // The pictures a document draws: how many, which theme each is for, whether each loaded, and whether each fits the document's width.
    const pictures = root => ev(`(() => { const r = document.querySelector(${JSON.stringify(root)}); if (!r) return null; const all = [...r.querySelectorAll('img')].filter(i => /^data:image\\//.test(i.getAttribute('src') || ''));
        const shown = all.filter(i => getComputedStyle(i).display !== 'none'), w = r.getBoundingClientRect().width;
        return { all: all.length, shown: shown.length, themes: [...new Set(shown.map(i => (i.getAttribute('src').match(/#gh-(dark|light)-mode-only$/) || [, 'none'])[1]))], loaded: shown.every(i => i.complete && i.naturalWidth > 0), fits: shown.every(i => i.getBoundingClientRect().width <= w + 1) }; })()`);
    const pairs = async (label, root, theme) => {
        await waitFor(`(() => { const r = document.querySelector(${JSON.stringify(root)}); return !!r && [...r.querySelectorAll('img')].filter(i => getComputedStyle(i).display !== 'none').length >= 9 && [...r.querySelectorAll('img')].every(i => i.complete); })()`, `${label}: the pictures`, 15000);
        const p = await pictures(root);
        check(`${label}: 18 pictures in the document, 9 drawn`, p && p.all === 18 && p.shown === 9, JSON.stringify(p));
        check(`${label}: every drawn picture is the ${theme} one`, p && p.themes.length === 1 && p.themes[0] === theme, JSON.stringify(p && p.themes));
        check(`${label}: every drawn picture loaded and fits the page`, p && p.loaded && p.fits, JSON.stringify(p));
    };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
        const launch = await ev(`fetch('/api/sessions/launch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ working_dir: ${JSON.stringify(os.tmpdir())}, agent_type: 'terminal', display_name: 'Guide pictures QA' }) }).then(r => r.json())`);
        sid = launch.session_id; name = launch.session_name || launch.name;
        const up = await ev(`fetch('/api/agent/artifacts?session_id=${sid}', { method: 'POST', headers: { 'X-Artifact-Name': 'getting-started.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: ${JSON.stringify(GUIDE)} }).then(async r => ({ status: r.status, body: await r.json() }))`);
        const hex = String(up.body.uri || '').split('/').pop();
        check('the guide is uploaded as a file', /^[0-9a-f]{64}$/.test(hex), JSON.stringify(up));
        for (const [label, w, h, mobile, theme] of [['1280 dark', 1280, 900, false, 'dark'], ['1280 light', 1280, 900, false, 'light'], ['390 dark', 390, 844, true, 'dark'], ['390 light', 390, 844, true, 'light']]) {
            const slug = label.replace(/\s+/g, '-');
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady('startup', 'liveList', 'settings');
            await setTheme(ev, theme);
            // Docs: the bundled guide
            await ev(`window.switchNavTab('docs'); true`);
            await waitFor(`!!document.querySelector('[data-doc="coral-guide"]')`, `${label}: the guide in Docs`, 10000);
            await ev(`[...document.querySelectorAll('[data-doc="coral-guide"]')].find(b => b.getClientRects().length).click(); true`);
            await waitFor(`document.querySelector('#docs-content h1')?.textContent.includes('Getting started with Coral')`, `${label}: the guide opens`, 10000);
            await pairs(`${label} Docs`, '#docs-content', theme);
            await ev(`(() => { const i = [...document.querySelectorAll('#docs-content img')].find(i => getComputedStyle(i).display !== 'none'); i.scrollIntoView({ block: 'start' }); return true; })()`); await settle(300);
            await shot(`guide-docs-${slug}`);
            if (label === '1280 dark') { // the theme changes with the guide open: the pictures follow without a reload
                await setTheme(ev, 'light'); await pairs(`${label} Docs, switched to light`, '#docs-content', 'light');
                await setTheme(ev, 'dark'); await pairs(`${label} Docs, switched back to dark`, '#docs-content', 'dark');
            }
            // the file viewer: the guide as the Orchestrator sends it for review
            if (hex) {
                await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(v => v.openArtifactViewer('${hex}', { filename: 'getting-started.md', mediaType: 'text/markdown' })).then(() => true)`);
                await pairs(`${label} viewer`, '.artifact-viewer-body', theme);
                await ev(`(() => { const i = [...document.querySelectorAll('.artifact-viewer-body img')].find(i => getComputedStyle(i).display !== 'none'); i.scrollIntoView({ block: 'start' }); return true; })()`); await settle(300);
                await shot(`guide-viewer-${slug}`);
                if (label === '390 light') { await setTheme(ev, 'dark'); await pairs(`${label} viewer, switched to dark`, '.artifact-viewer-body', 'dark'); }
                await ev(`document.querySelector('.artifact-viewer-close')?.click(); true`);
            }
        }
        if (found.length) { console.log(found.map(f => 'FAIL ' + f).join('\n')); throw new Error(`${found.length} of ${checks} checks failed`); }
        console.log(`PASS ${checks} checks: the guide's nine pictures follow the theme in Docs and the file viewer (nine of eighteen drawn, all for the theme, loaded, inside the page), at 1280 and 390, light and dark, and swap when the theme changes`);
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(name)}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: '${sid}' }) }).then(r => r.status)`).catch(() => {});
        await ev(`try { localStorage.removeItem('coral-theme'); } catch {} true`).catch(() => {});
        await client.close();
    }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
