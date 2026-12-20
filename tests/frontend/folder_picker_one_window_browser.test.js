// Task #28190 (the Operator, 2026-12-19: "We should use the same browse view across all of our surfaces"): every Browse opens the one Choose a folder window New team has (the Operator-approved mock v4):
// a title bar, Up and the path as a breadcrumb, Filter folders, Recent and Places at the side, the folders, the chosen folder with Cancel and Use this folder. Open folder, New agent, New terminal, Resume and
// New automation opened a list under their field instead. A folder row's hover tip ("design") drew over the window's title: rows carry no title (their name is shown whole). Cancel puts the field back.
// At 1280 and 390 px, the real server's folder list of a folder made here. Drives Chrome over CDP through agent_view_harness.js against the isolated dev server.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

const launchStep = (arg, step) => `(async () => { window.hideLaunchModal?.(); window.hideOpenFolderModal?.(); window.hideResumeModal?.(); window.hideJobModal?.(); await window.showLaunchModal(); document.querySelector('#launch-step-chooser [data-arg="${arg}"]').click(); return true; })()`;
const SURFACES = [
    { name: 'New agent', open: launchStep('agent'), input: 'launch-dir', panel: 'dir-browser' },
    { name: 'New terminal', open: launchStep('terminal'), input: 'launch-terminal-dir', panel: 'dir-browser-terminal' },
    { name: 'New team', open: launchStep('team'), input: 'launch-team-dir', panel: 'dir-browser-team', team: true },
    { name: 'Open folder', open: `(() => { window.hideLaunchModal?.(); window.hideOpenFolderModal?.(); window.hideResumeModal?.(); window.hideJobModal?.(); window.showOpenFolderModal(); return true; })()`, input: 'open-folder-dir', panel: 'open-folder-browser' },
    { name: 'Resume', open: `(async () => { window.hideLaunchModal?.(); window.hideOpenFolderModal?.(); window.hideResumeModal?.(); window.hideJobModal?.(); const M = f => import((window.__coralStatic || '/static/') + f); const { state } = await M('state.js'); state.currentSession = { type: 'history', name: 'fp-hist', session_id: 'fp-hist', agent_type: 'claude' }; state.historySessionsList = [{ session_id: 'fp-hist', source_type: 'claude' }]; await (await M('resume_dialog.js')).showResumeModal(); return true; })()`, input: 'resume-dir', panel: 'resume-dir-browser' },
    { name: 'New automation', open: `(async () => { window.hideLaunchModal?.(); window.hideOpenFolderModal?.(); window.hideResumeModal?.(); window.hideJobModal?.(); await window.showJobModal(); return true; })()`, input: 'job-modal-repo', panel: 'dir-browser-job' },
];

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = []; let checks = 0;
    const check = (label, cond, detail) => { checks++; if (!cond) failures.push(`${label}${detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`); };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-window-'));
    fs.mkdirSync(path.join(root, 'design')); fs.mkdirSync(path.join(root, 'docs'));
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            for (const s of SURFACES) {
                const at = `${w}px ${s.name}`, P = `document.getElementById('${s.panel}')`, I = `document.getElementById('${s.input}')`;
                await ev(s.open);
                await waitFor(`!!${I} && !!document.querySelector('[data-browser~="${s.panel}"]')`, `${at}: the dialog and its Browse`, 10000);
                if (!s.team) await ev(`(() => { const i = ${I}; i.value = ${JSON.stringify(root)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
                const before = await ev(`${I}.value`);
                await ev(`document.querySelector('[data-browser~="${s.panel}"]').click(); true`);
                await waitFor(`${P} && ${P}.style.display !== 'none' && (${P}.querySelectorAll('.dir-browser-list li[data-name]').length > 0 || ${s.team ? 'true' : 'false'} && !/Loading/.test(${P}.querySelector('.dir-browser-list').textContent))`, `${at}: the folder list`, 10000) // New team opens at the server's home folder (an empty one here)
                    .catch(async e => { throw new Error(e.message + ' ' + await ev(`JSON.stringify({ panel: !!${P}, display: ${P}?.style.display, list: ${P}?.querySelector('.dir-browser-list')?.textContent.trim().slice(0, 200), value: ${I}?.value, browse: !!document.querySelector('[data-browser~="${s.panel}"]'), visible: document.querySelector('[data-browser~="${s.panel}"]')?.getClientRects().length })`)); });
                if (!s.team) await waitFor(`${P}.querySelector('.dir-browser-list li[data-name="design"]')`, `${at}: the folders of the folder made here`, 8000);
                await waitFor(`(() => { const f = ${P}.querySelector('.dir-browser-header .dir-browser-search'); return !!f && f.getClientRects().length > 0; })()`, `${at}: Filter folders (browser_filter.js mounts it once the window is open)`, 8000).catch(() => {});
                const shape = await ev(`(() => {
                    const p = ${P}, vis = e => !!e && e.getClientRects().length > 0, r = p.getBoundingClientRect(), t = p.querySelector('.dir-browser-title');
                    const tr = t && t.getBoundingClientRect(), top = tr && document.elementFromPoint(tr.left + 20, tr.top + tr.height / 2);
                    return { role: p.getAttribute('role'), label: p.getAttribute('aria-label'), title: vis(t) ? t.textContent.replace('✕', '').trim() : '', crumb: vis(p.querySelector('.dir-browser-crumb')),
                        filter: vis(p.querySelector('.dir-browser-header .dir-browser-search')), side: !!p.querySelector('.dir-browser-side'), cancel: [...p.querySelectorAll('.dir-browser-foot button')].some(b => vis(b) && b.textContent.trim() === 'Cancel'),
                        use: vis(p.querySelector('.dir-browser-foot .dir-browser-use')), selected: vis(p.querySelector('.dir-browser-selected code')),
                        inView: r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 && r.width > 300, titleOnTop: !!top && (t === top || t.contains(top)),
                        tips: [...p.querySelectorAll('.dir-browser-list li[title], .dir-browser-list li [title], .dir-browser-recent[title]')].map(e => e.getAttribute('title')) };
                })()`);
                check(`${at}: Browse opens the Choose a folder window (title, Up and path, Filter folders, Recent and Places, Selected, Cancel, Use this folder)`, shape.role === 'dialog' && shape.label === 'Choose a folder' && shape.title === 'Choose a folder' && shape.crumb && shape.filter && shape.side && shape.cancel && shape.use && shape.selected, shape);
                check(`${at}: the window is on screen with its title on top`, shape.inView && shape.titleOnTop, shape);
                check(`${at}: no folder or Recent row has a hover tip that draws over the window (their names are shown whole)`, shape.tips.length === 0, shape.tips);
                // Focus goes into the window when it opens, on the Filter field: Escape and Tab then work in the window, not in the dialog behind it (UI Accessibility on task #28190)
                const focused = await waitFor(`${P}.contains(document.activeElement) && document.activeElement.matches('.dir-browser-search')`, `${at}: focus in the window`, 4000).then(() => true, () => false);
                check(`${at}: focus is in the window, on Filter folders`, focused, await ev(`({ active: document.activeElement && (document.activeElement.id || document.activeElement.className), inPanel: ${P}.contains(document.activeElement) })`));
                if (!s.team) { // Cancel: the field goes back to what it held when Browse opened (the list writes it at every step)
                    await ev(`${P}.querySelector('.dir-browser-list li[data-name="design"]').click(); true`);
                    await waitFor(`${I}.value !== ${JSON.stringify(before)}`, `${at}: going into a folder`, 8000);
                    await ev(`[...${P}.querySelectorAll('.dir-browser-foot button')].find(b => b.textContent.trim() === 'Cancel').click(); true`);
                    const after = await ev(`({ v: ${I}.value, open: ${P}.style.display !== 'none' })`);
                    check(`${at}: Cancel closes the window and puts the folder back`, !after.open && after.v === before, { before, after });
                } else await ev(`[...${P}.querySelectorAll('.dir-browser-foot button')].find(b => b.textContent.trim() === 'Cancel').click(); true`);
                // Escape from inside the window closes the window (not the dialog) and puts the folder back
                await ev(`document.querySelector('[data-browser~="${s.panel}"]').click(); true`);
                await waitFor(`${P}.style.display !== 'none' && ${P}.contains(document.activeElement)`, `${at}: the window again, focus in it`, 8000);
                if (!s.team) { await waitFor(`${P}.querySelector('.dir-browser-list li[data-name="design"]')`, `${at}: the folders again`, 8000); await ev(`${P}.querySelector('.dir-browser-list li[data-name="design"]').click(); true`); await waitFor(`${I}.value !== ${JSON.stringify(before)}`, `${at}: going into a folder again`, 8000); }
                await ev(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); true`);
                const esc = await ev(`({ v: ${I}.value, open: ${P}.style.display !== 'none', dialog: ${I}.getClientRects().length > 0 || !!document.querySelector('[data-browser~="${s.panel}"]')?.getClientRects().length })`);
                check(`${at}: Escape closes the window, keeps the dialog, and puts the folder back`, !esc.open && esc.dialog && esc.v === before, { before, esc });
            }
        }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
    const expected = 2 * (SURFACES.length * 5 + SURFACES.filter(s => !s.team).length); // five checks a surface and width (shape, on screen, no tips, focus, Escape), and Cancel on each field the test fills
    if (checks !== expected) failures.push(`ran ${checks} checks, not ${expected}`);
    if (failures.length) { console.error('FAIL\n  ' + failures.join('\n  ')); process.exit(1); }
    console.log('folder_picker_one_window_browser: ok');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
