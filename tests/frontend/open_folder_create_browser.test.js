// Task #28182 (the Operator, 2026-12-19: "I should be able to create the folder if it doesn't exist"): Open folder with a folder that is not there says so, with "Create this folder", which makes it and adds
// it to the list. The Choose a folder window (task #28190) does the same for a path typed in it. A folder Coral will not make (outside the home folder) gets no offer; an existing folder is added as before.
// At 1280 and 390 px, against the isolated dev server, whose home folder this test writes in (and cleans up).
const fs = require('node:fs');
const path = require('node:path');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');

(async () => {
    const { Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const failures = []; let checks = 0;
    const check = (label, cond, detail) => { checks++; if (!cond) failures.push(`${label}${detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${!cond && detail !== undefined ? ' - ' + JSON.stringify(detail) : ''}`); };
    const made = [];
    const open = `(() => { window.hideLaunchModal?.(); window.hideOpenFolderModal?.(); window.showOpenFolderModal(); return true; })()`;
    const pins = () => ev(`fetch('/api/pinned-folders').then(r => r.json()).then(j => (j.folders || []).map(f => f.path))`);
    const unpin = p => ev(`fetch('/api/pinned-folders', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: ${JSON.stringify(p)} }) }).then(r => r.status)`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            const home = await ev(`fetch('/api/filesystem/list?path=~').then(r => r.json()).then(j => j.path)`);
            const typed = path.join(home, `coral-create-${w}-${Date.now()}`), picked = path.join(home, `coral-picked-${w}-${Date.now()}`);
            made.push(typed, picked);

            // the dialog: a folder that is not there is said, with Create this folder
            await ev(open);
            await waitFor(`!!document.getElementById('open-folder-dir') && document.getElementById('open-folder-dir').getClientRects().length > 0`, `${w}: Open folder`, 8000);
            await ev(`(() => { const i = document.getElementById('open-folder-dir'); i.value = ${JSON.stringify(typed)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('open-folder-submit').click(); return true; })()`);
            await waitFor(`!document.getElementById('open-folder-error').hidden`, `${w}: the answer under the field`, 8000);
            const said = await ev(`({ text: document.getElementById('open-folder-error').textContent, create: !!document.getElementById('open-folder-create')?.getClientRects().length })`);
            check(`${w}: a folder that is not there is said, with Create this folder`, /There is no folder at/.test(said.text) && said.create, said);
            check(`${w}: nothing is made before Create this folder is pressed`, !fs.existsSync(typed), typed);
            const btn = await ev(`(() => { const b = document.getElementById('open-folder-create').getBoundingClientRect(); return { h: Math.round(b.height), inView: b.right <= innerWidth + 1 && b.left >= -1 }; })()`);
            check(`${w}: Create this folder is in view${mobile ? ' and 44 px high on a phone' : ''}`, btn.inView && (!mobile || btn.h >= 44), btn);
            await ev(`document.getElementById('open-folder-create').click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('open-folder-modal')).display === 'none'`, `${w}: the dialog closes once the folder is made`, 8000).catch(() => {});
            check(`${w}: Create this folder makes the folder and adds it to the list`, fs.existsSync(typed) && fs.statSync(typed).isDirectory() && (await pins()).includes(typed), { exists: fs.existsSync(typed), pins: await pins() });

            // a folder Coral does not make (outside the home folder): said as before, no offer
            await ev(open);
            await waitFor(`document.getElementById('open-folder-dir').getClientRects().length > 0`, `${w}: Open folder again`, 8000);
            const outside = path.join(path.parse(home).root, `coral-no-such-root-${Date.now()}`, 'x');
            await ev(`(() => { const i = document.getElementById('open-folder-dir'); i.value = ${JSON.stringify(outside)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.getElementById('open-folder-submit').click(); return true; })()`);
            await waitFor(`!document.getElementById('open-folder-error').hidden`, `${w}: the answer for a folder outside home`, 8000);
            check(`${w}: a folder Coral does not make gets no Create this folder`, !(await ev(`!!document.getElementById('open-folder-create')`)), await ev(`document.getElementById('open-folder-error').textContent`));

            // the Choose a folder window: a typed path that is not there is offered there too
            await ev(`document.getElementById('open-folder-browse').click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('open-folder-browser')).display !== 'none' && !!document.querySelector('#open-folder-browser .dir-browser-crumb')`, `${w}: the window`, 8000);
            await ev(`document.querySelector('#open-folder-browser .dir-browser-crumb').click(); true`);
            await waitFor(`(() => { const f = document.querySelector('#open-folder-browser .dir-browser-typed input'); return !!f && f.getClientRects().length > 0; })()`, `${w}: the typed-path field`, 8000);
            await ev(`(() => { const f = document.querySelector('#open-folder-browser .dir-browser-typed input'); f.value = ${JSON.stringify(picked)}; f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
            await waitFor(`!!document.querySelector('#open-folder-browser .dir-browser-missing button')`, `${w}: the window says the folder is not there`, 8000).catch(() => {});
            const win = await ev(`(() => { const li = document.querySelector('#open-folder-browser .dir-browser-missing'); return li ? { text: li.textContent, focused: li.contains(document.activeElement) } : null; })()`);
            check(`${w}: the window says the typed folder is not there and offers Create this folder (focused)`, !!win && /There is no folder at/.test(win.text) && /Create this folder/.test(win.text) && win.focused, win);
            check(`${w}: nothing is made before it is pressed`, !fs.existsSync(picked), picked);
            await ev(`document.querySelector('#open-folder-browser .dir-browser-missing button')?.click(); true`);
            await waitFor(`getComputedStyle(document.getElementById('open-folder-modal')).display === 'none'`, `${w}: the dialog closes once the window's folder is made`, 8000).catch(() => {});
            check(`${w}: the window's Create this folder makes the folder and adds it`, fs.existsSync(picked) && (await pins()).includes(picked), { exists: fs.existsSync(picked), pins: await pins() });
        }
    } finally {
        for (const p of made) { try { await unpin(p); } catch (_) { /* gone */ } try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) { /* not made */ } }
    }
    const expected = 2 * 8;
    if (checks !== expected) failures.push(`ran ${checks} checks, not ${expected}`);
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log(`PASS open folder create (${checks} checks)`);
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });

