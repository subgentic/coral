// After Approve on a Needs you row, the other rows still open (#11633, the operator: "clicking other rows no longer opens them until a reload", desktop app). Real files uploaded by a stood-in terminal session of a real
// board on the isolated dev server, the real review route, REAL mouse clicks (CDP Input) on a row's name and on its body (a cell with no control). Approve one, then open another by its name, close the viewer, open the
// third by its body, approve that, click the fourth, Approve inside the viewer, and click a waiting agent's row (a stood-in live-list row). 1440 (the words) and 390 (the row's three dots). Removed again.
const os = require('node:os');
const { connect } = require('./agent_view_harness');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const B = 'walk-' + Date.now().toString(36);
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); };
    const api = (method, path, body, headers) => ev(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: ${JSON.stringify(headers || { 'Content-Type': 'application/json' })}, body: ${body === undefined ? 'undefined' : typeof body === 'string' ? JSON.stringify(body) : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const T = '#group-table-view';
    const S = `(window.__coralStatic || '/static/')`;
    const approveReady = `(() => { const viewer = document.querySelector('#artifact-viewer:not([hidden])'), button = viewer?.querySelector('.artifact-review-approve:not([hidden])'); return !!(button && !button.disabled && !viewer.dataset.contentPending); })()`;
    const messages = async () => { const r = await api('GET', `/api/board/${B}/messages?limit=200`); const b = r.body; return Array.isArray(b) ? b : (b.messages || []); };
    const tagsOf = async name => { const r = await api('GET', `/api/board/${B}/artifacts`); return ((r.body.artifacts || []).find(a => a.name === name) || {}).tags; };
    let sid = null, sname = null;
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        const pageErrors = []; await client.Runtime.enable(); client.Runtime.exceptionThrown(e => pageErrors.push(JSON.stringify(e.exceptionDetails && (e.exceptionDetails.exception && e.exceptionDetails.exception.description || e.exceptionDetails.text)).slice(0, 300)));
        for (const [w, h, mobile] of [[1280, 800, false], [390, 800, true]]) {
            const at = `${w} px: `, tag = `w${w}`;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            if (!sid) {
                const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Walk Writer' });
                sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
                if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
                check((await api('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Walk Writer', job_title: 'Writer', session_name: sname })).status < 300, 'subscribed');
            }
            const names = { a: `a-${tag}.md`, b: `b-${tag}.md`, c: `c-${tag}.md`, d: `d-${tag}.md` };
            for (const n of [names.a, ...Object.values(names)]) { // a is uploaded twice: one row, with an earlier version behind it
                const up = await api('POST', `/api/agent/artifacts?session_id=${sid}&tag=for+review&question=Approve+this%3F`, `content of ${n} ${Date.now()}`, { 'X-Artifact-Name': n, 'X-Artifact-Media-Type': 'text/markdown' });
                check(up.status < 300, at + `uploaded ${n}: ${JSON.stringify(up.body).slice(0, 120)}`);
            }
            await ev(`localStorage.removeItem('coral-inbox-needs-filters'); window.switchNavTab('hub-inbox'); true`);
            await ev(`import(${S} + 'inbox_tab.js').then(m => m.selectInboxTab('needs')).then(() => true)`);
            const rowFind = n => `[...document.querySelectorAll('${T} .nl-row.nl-file')].find(r => r.querySelector('.nl-file-open')?.textContent.trim() === ${JSON.stringify(n)})`; // a file row of the ledger is found by its file name (its label is longer now: 'File: name. To review. ...')
            const rowGone = n => `!(${rowFind(n)})`;
            const rowThere = n => `!!(${rowFind(n)})`;
            await waitFor(Object.values(names).map(rowThere).join(' && '), at + 'the four real review rows', 20000);
            // v19: a goal group with no question starts folded; open the groups as a person would (the fold is kept, so a redraw keeps them open)
            await ev(`document.querySelectorAll('${T} .nl-group-toggle[aria-expanded="false"]').forEach(b => b.click()); true`);
            await waitFor(`[...document.querySelectorAll('${T} .nl-group-toggle')].every(b => b.getAttribute('aria-expanded') === 'true')`, at + 'the groups are open', 5000);
            // Approve (v19, the approved Needs you mock): a file row has no Approve and the selection bar has Dismiss and Mark read only; Approve is the viewer's (#287650: decisions in the viewer). So
            // an Approve here opens the file by its name with a real press and approves it in the viewer's review bar, then closes the viewer: what #11633 is about (the next rows still open) is the same.
            // A visible Approve is still disabled until preview loading finishes (#15636); a real click before that does nothing.
            const press = async n => {
                const p = await where(n, 'name'); check(!!p, at + `Approve ${n}: the row's name could be reached`); if (!p) return;
                await click(p.x, p.y);
                await waitFor(approveReady, at + `Approve ${n}: the preview is rendered and Approve is enabled`, 8000);
                const q = await aimApprove();
                check(!!q, at + `Approve ${n}: the viewer's Approve could be reached`); if (!q) return;
                // aimApprove already moved the pointer and checked the resulting layout. Do not move it again before pressing.
                for (const type of ['mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x: q.x, y: q.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
                await ev(`(()=>{const m=document.getElementById('confirm-modal');if(m&&getComputedStyle(m).display!=='none')document.getElementById('confirm-modal-yes').click();return true})()`);
                await waitFor(`/Approved/.test(document.querySelector('#artifact-viewer .artifact-review-state')?.textContent || '')`, at + `Approve ${n}: approved in the viewer`, 8000);
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
                await waitFor(`document.getElementById('artifact-viewer').hidden`, at + `Approve ${n}: the viewer closes`, 4000).catch(() => {});
            };
            // A point to click on `el` (JS that finds it): scrolled into view at once (no smooth scroll to wait for), then read again until the pointer's target there really is the element, because a click on a
            // point the page has not scrolled to yet (or that a redraw moved) lands on nothing (#11680: that was the whole flake; the Approve never reached the server).
            const reveal = (finder, within = '') => ev(`(async () => { for (let i = 0; i < 40; i++) { const el = (${finder}); if (el) { el.scrollIntoView({ block: 'center', behavior: 'instant' }); await ${framesJs(2)}; const r = el.getBoundingClientRect(), x = Math.round(r.left + Math.min(r.width / 2, 30)), y = Math.round(r.top + r.height / 2), hit = document.elementFromPoint(x, y); if (hit && (hit === el || el.contains(hit))${within}) return { x, y }; } await new Promise(r => setTimeout(r, 50)); } return null; })()`);
            // Moving the pointer can change the review header's layout. Linux CPU x4 traced the old
            // coordinate landing on the breadcrumb instead of Approve. Re-aim after moving, before any press.
            const aimApprove = async () => {
                const finder = `document.querySelector('#artifact-viewer:not([hidden]) .artifact-review-approve:not([hidden]):not(:disabled)')`;
                for (let attempt = 0; attempt < 5; attempt++) {
                    const before = await reveal(finder); if (!before) return null;
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', ...before, button: 'none', buttons: 0 });
                    const after = await reveal(finder);
                    if (after && before.x === after.x && before.y === after.y) return after;
                }
                return null;
            };
            const click = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await client.Input.dispatchMouseEvent({ type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 }); };
            const where = (n, part) => ev(`(async () => { for (let k = 0; k < 40; k++) { const tr = ${rowFind(n)};
                if (tr) { tr.scrollIntoView({ block: 'center', behavior: 'instant' }); await ${framesJs(2)};
                    const R = tr.getBoundingClientRect(), y = Math.round(R.top + R.height / 2), INT = 'a, input, select, textarea, summary, label, details, button:not(.nl-file-open)';
                    if (R.height > 0 && y > 0 && y < innerHeight) {
                        if (${JSON.stringify(part)} === 'name') { const el = tr.querySelector('.nl-file-open'); if (el) { const r = el.getBoundingClientRect(), x = Math.round(r.left + Math.min(r.width / 2, 30)), hit = document.elementFromPoint(x, Math.round(r.top + r.height / 2)); if (hit && el.contains(hit)) return { x, y: Math.round(r.top + r.height / 2) }; } }
                        else for (let x = Math.round(R.right - 6); x > R.left + 40; x -= 6) { const hit = document.elementFromPoint(x, y); if (hit && tr.contains(hit) && !hit.closest(INT) && !hit.closest('.nl-file-open, .nl-hover-actions, .nl-side')) return { x, y }; }
                    } }
                await new Promise(r => setTimeout(r, 50)); } return null; })()`);
            const openBy = async (n, part, label) => {
                // Aim, then confirm the aim at the moment of the press: the list can redraw between the read and the click (a slow runner's late redraw put the sort bar under the pointer, Windows
                // v2.0.67 gate 1, #15930), so the point is read again after the pointer moves there and the press waits for it to name this row; a person who sees the list move aims again.
                let p = null;
                for (let a = 0; a < 5 && !p; a++) {
                    const q = await where(n, part); if (!q) break;
                    await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: q.x, y: q.y, button: 'none', buttons: 0, clickCount: 0 });
                    await ev(`(async () => { await ${framesJs(2)}; return true; })()`);
                    const still = await ev(`(() => { const e = document.elementFromPoint(${q.x}, ${q.y}), tr = e && e.closest('${T} .nl-row'); return !!(tr && tr.querySelector('.nl-file-open')?.textContent.trim() === ${JSON.stringify(n)}); })()`);
                    if (still) p = q;
                }
                check(!!p, at + `${label}: found ${n}'s ${part}`); if (!p) return;
                await click(p.x, p.y);
                const ok = await waitFor(`!!document.querySelector('#artifact-viewer:not([hidden])')`, at + `${label}: the viewer opens`, 6000).then(() => true, () => false);
                const seen = ok ? '' : await ev(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}), v = document.getElementById('artifact-viewer'), tr = e && e.closest('.nl-row'); return JSON.stringify({ at: e && (e.tagName + '.' + String(e.className).slice(0, 60)), row: tr && tr.className.slice(0, 80), viewer: v ? { hidden: v.hidden, display: getComputedStyle(v).display } : null,  w: innerWidth, errors: ${JSON.stringify(pageErrors.slice(-3))} }); })()`);
                check(ok, at + `${label}: a click on ${n}'s ${part} opens it (hit ${JSON.stringify(p)}; ${seen})`);
                if (!ok) return; // nothing opened: there is no viewer to close (a null close button threw here)
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
                await waitFor(`document.getElementById('artifact-viewer').hidden`, at + `${label}: the viewer closes`, 4000).catch(() => {});
                await new Promise(r => setTimeout(r, 400)); // sleep-ok: the viewer's close
            };
            await openBy(names.d, 'name', 'before any Approve (marks it read)');
            // an agent waiting beside the files (a stood-in row of the live list; the app's own opening of it is counted)
            await client.Input.dispatchMouseEvent({ type: 'mouseMoved', x: 4, y: 4 }); // the pointer is off the list: one resting on it holds a new row back until Show (#15339, walk 23 M9)
            await ev(`window.__opened = []; window.selectLiveSession = (...a) => { window.__opened.push(a[2]); return Promise.resolve(); }; T.state.liveSessions = [{ name: 'wa', session_id: '00000001-0000-4000-8000-0000000000aa', agent_type: 'claude', server: 'local', status: 'idle', display_name: 'Waiting Agent', working_directory: '/repo/a', waiting_for_input: true, waiting_kind: 'permission', waiting_since: new Date(Date.now() - 300000).toISOString(), sleeping: false }]; import(${S} + 'inbox_tab.js').then(m => { m.updateInboxTab(); return true; })`);
            await waitFor(`!![...document.querySelectorAll('${T} .nl-row')].find(r => /Waiting Agent/.test(r.textContent))`, at + 'the waiting agent row', 8000);
            await press(names.a);
            await new Promise(r => setTimeout(r, 1500)); // sleep-ok: the list settles after the approve
            console.log(at + 'page errors after Approve: ' + JSON.stringify(pageErrors) + ' open dialogs: ' + (await ev(`document.querySelectorAll('dialog[open]').length`)));
            await waitFor(rowGone(names.a), at + 'the approved row leaves', 15000).catch(() => {});
            check(await ev(rowGone(names.a)), at + 'the approved row is gone');
            await openBy(names.b, 'name', 'after Approve, by the name');
            await openBy(names.c, 'body', 'after Approve, by the body');
            await press(names.c);
            await waitFor(rowGone(names.c), at + 'the second approved row leaves', 15000).catch(() => {});
            await openBy(names.d, 'body', 'after two Approves, by the body');
            await openBy(names.b, 'name', 'after two Approves, by the name');
            // Approve inside the viewer (the review bar), then close it: the rows still open
            { const p = await where(names.d, 'name'); check(!!p, at + 'Approve in the viewer: d could be reached'); if (p) await click(p.x, p.y); await waitFor(approveReady, at + 'the preview is rendered and Approve is enabled', 8000);
              await ev(`document.querySelector('#artifact-viewer .artifact-review-approve').click(); true`);
              await waitFor(`/Approved/.test(document.querySelector('#artifact-viewer .artifact-review-state').textContent)`, at + 'approved in the viewer', 8000);
              await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
              await waitFor(`document.getElementById('artifact-viewer').hidden`, at + 'the viewer closes', 4000).catch(() => {}); }
            await waitFor(rowGone(names.d), at + 'the row approved in the viewer leaves', 15000).catch(() => {});
            await openBy(names.b, 'body', 'after Approve in the viewer, by the body');
            await openBy(names.b, 'name', 'after Approve in the viewer, by the name');
            { const q = await reveal(`[...document.querySelectorAll('${T} .nl-row')].find(r => /Waiting Agent/.test(r.textContent))${''}`); // the whole row opens the agent (a tap on a phone, a click on a card, #15162), and the first cell is the selection check
              check(!!q, at + 'the waiting agent row could be reached'); if (q) { await click(q.x, q.y); await waitFor(`window.__opened.length > 0 || !!document.querySelector('dialog.inbox-ask-dialog[open]')`, at + 'after the Approves, a click on the waiting agent opens it (its card over the Inbox for a permission, #11837, else the agent)', 4000).catch(() => check(false, at + 'after the Approves, a click on the waiting agent row opened nothing')); } }
        }
    } finally {
        if (sid) await ev(`fetch('/api/sessions/live/${encodeURIComponent(sname || '')}/kill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: ${JSON.stringify(sid)} }) }).then(() => true)`).catch(() => {});
        await removeBoards(ev, [B]).catch(() => {}); await client.close();
    }
    if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
    console.log('inbox_approve_then_open_real_browser: ok');
})().catch(e => { console.error(e); process.exit(1); });
