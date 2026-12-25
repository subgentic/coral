// Task #26936: shared probe for the Approve suites. Uploads a file for review to a throwaway mock session, opens Needs you, and runs one Approve from the review window ('viewer') or the row's More
// menu ('row-on': the real pointer rests on the menu item and so on the row, 'row-off': the pointer is elsewhere). It reports ms from the click to the server's answer, to the review window closing and to
// the row leaving Needs you, and what mounted while the window opened (dialog elements added, distinct shapes of #artifact-viewer).
const os = require('node:os');
const { framesJs } = require('./wait');
const { launchStandIn } = require('./stand_in_agent');
const T = '#group-table-view', S = `(window.__coralStatic || '/static/')`;
const INSTR = `(() => { if (window.__ap) return; const m = window.__ap = { serverAt: 0, approveAt: 0, viewerGone: 0, rowGone: 0, rowName: '', dialogs: [], shapes: [] };
    const now = () => performance.now(), origFetch = window.fetch.bind(window);
    window.fetch = async (u, o) => { const r = await origFetch(u, o); if (m.approveAt && !m.serverAt && /\\/review/.test(String(u)) && /POST/i.test((o && o.method) || '')) m.serverAt = now(); return r; };
    const sel = 'dialog, [role=dialog], .modal, .modal-content';
    new MutationObserver(list => { for (const r of list) { for (const n of r.addedNodes) if (n.nodeType === 1 && (n.matches(sel) || n.querySelector(sel))) m.dialogs.push((n.id ? '#' + n.id : '') + ' ' + n.className);
        if (r.type === 'attributes' && r.target.id === 'artifact-viewer') { const c = r.target.className + (r.target.hidden ? ' HIDDEN' : ''); if (m.shapes[m.shapes.length - 1] !== c) m.shapes.push(c); } } }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    const tick = () => { const v = document.querySelector('#artifact-viewer'), open = !!v && !v.hidden && v.getClientRects().length > 0; if (m.approveAt) { if (!open && !m.viewerGone) m.viewerGone = now();
        if (!m.rowGone && ![...document.querySelectorAll('${T} .nl-row.nl-file')].some(r => r.textContent.includes(m.rowName))) m.rowGone = now(); } ${framesJs(1)}.then(tick); }; tick(); })()`;
module.exports = async function makeProbe({ client, ev, waitFor, B, api }) {
    // The writer is a stand-in agent with its own session token (task #27593): a token-less upload counts against the one bucket every token-less upload on the server shares
    // (100 an hour), and one run uploads 28 files, so a stress's fourth run on the same server was refused 429. With a token each run has its own allowance, as a real agent has.
    const stand = await launchStandIn(async (method, path, body) => { const r = await api(method, path, body); return { status: r.status, data: r.body }; }, { workingDir: os.tmpdir(), displayName: 'Approve Probe' });
    const sid = stand.sid, sname = stand.name, token = stand.token;
    if (!token) { await stand.stop(); throw new Error('no stand-in token: ' + stand.diag); }
    await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Approve Probe', job_title: 'Writer', session_name: sname });
    const upload = (name, text) => ev(`fetch(${JSON.stringify(`/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`)}, { method: 'POST', headers: { 'X-Coral-Session-Token': ${JSON.stringify(token)}, 'X-Artifact-Name': ${JSON.stringify(name)}, 'X-Artifact-Media-Type': 'text/markdown' }, body: ${JSON.stringify(text)} }).then(async r => ({ status: r.status }))`);
    const mouse = (x, y, type) => client.Input.dispatchMouseEvent({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'mouse' });
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const menuItem = `[...document.querySelectorAll('.menu-item, [role=menuitem]')].filter(e => e.getClientRects().length && /^Approve\\b/.test(e.textContent.trim())).pop()`;
    const rect = async expr => JSON.parse(await ev(`JSON.stringify((() => { const b = ${expr}; if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })())`));
    return {
        sid, sname, stop: stand.stop, install: () => ev(INSTR),
        // one run: kind 'md' (1 version) or 'v6' (6 versions); mode 'viewer' | 'row-on' | 'row-off'
        async run({ kind, mode, tag }) {
            const stem = `ap-${tag}-${kind}-${mode}-${Date.now().toString(36)}`, name = stem + '.md', versions = kind === 'v6' ? 6 : 1;
            for (let v = 1; v <= versions; v++) { const up = await upload(name, `# ${stem}\n\nversion ${v} ${Date.now()}\n`); if (up.status >= 300) throw new Error('upload ' + JSON.stringify(up)); await sleep(25); }
            await ev(`import(${S} + 'inbox_reviews.js').then(m => m.refreshReviews(true)).then(() => true, () => true)`);
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            const row = `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.textContent.includes(${JSON.stringify(stem)}))`;
            await waitFor(`!!(${row})`, `row ${name}`, 20000);
            await ev(`(() => { const m = window.__ap; m.approveAt = 0; m.serverAt = 0; m.viewerGone = 0; m.rowGone = 0; m.dialogs = []; m.shapes = []; m.rowName = ${JSON.stringify(stem)}; return true; })()`);
            await ev(`(${row}).querySelector('.nl-file-open').click(); true`);
            await waitFor(`(() => { const v = document.querySelector('#artifact-viewer:not([hidden])'), b = v?.querySelector('.artifact-review-approve:not([hidden])'); return !!(b && !b.disabled && !v.dataset.contentPending); })()`, 'approve ready', 20000);
            await sleep(400);
            const opened = await ev(`(() => { const m = window.__ap; return { dialogs: m.dialogs.slice(), shapes: m.shapes.length }; })()`);
            if (mode === 'viewer') await ev(`(() => { const m = window.__ap; m.dialogs = []; m.serverAt = 0; m.approveAt = performance.now(); document.querySelector('#artifact-viewer .artifact-review-approve').click(); return true; })()`);
            else {
                // the viewer must be gone before the row is pressed: a close click made while it is still opening is lost, and the press then lands on the viewer
                for (let attempt = 1; ; attempt++) {
                    await ev(`document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-close')?.click(); true`);
                    try { await waitFor(`!document.querySelector('#artifact-viewer:not([hidden])')`, 'the viewer closed', 1500); break; } catch (e) { if (attempt >= 4) throw e; }
                }
                await waitFor(`!!(${row})`, 'row back', 8000);
                const more = `(${row}).querySelector('.ir-more')`;
                if (mode === 'row-on') {
                    const b = await rect(more); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: b.x, y: b.y }); await mouse(b.x, b.y, 'mousePressed'); await sleep(100); await mouse(b.x, b.y, 'mouseReleased');
                    await waitFor(`!!(${menuItem})`, 'More menu has Approve', 5000);
                    const it = await rect(menuItem); await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: it.x, y: it.y }); await sleep(150);
                    await ev(`(() => { const m = window.__ap; m.dialogs = []; m.serverAt = 0; m.viewerGone = 0; m.approveAt = performance.now() + 100; return true; })()`);
                    await mouse(it.x, it.y, 'mousePressed'); await sleep(100); await mouse(it.x, it.y, 'mouseReleased');
                } else {
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 5, y: 5 });
                    await ev(`${more}.click(); true`); await waitFor(`!!(${menuItem})`, 'More menu has Approve', 5000);
                    await ev(`(() => { const m = window.__ap; m.dialogs = []; m.serverAt = 0; m.viewerGone = 0; m.approveAt = performance.now(); (${menuItem}).click(); return true; })()`);
                }
            }
            for (let waited = 0; waited < 6000; waited += 50) { await sleep(50); if (await ev(`!!window.__ap.rowGone && !!window.__ap.serverAt`)) break; }
            const r = await ev(`(() => { const m = window.__ap, t = m.approveAt; return { server: m.serverAt ? m.serverAt - t : -1, viewer: m.viewerGone ? m.viewerGone - t : -1, row: m.rowGone ? m.rowGone - t : -1, dialogs: m.dialogs.slice() }; })()`);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`); await sleep(200);
            return { ...r, opened };
        },
    };
};
