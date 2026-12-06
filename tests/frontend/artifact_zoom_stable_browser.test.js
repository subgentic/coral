// Task #24686 (the Operator: "zooming to 200% in the html review is causing the window to resize then it gets stuck and I have to esc out"): zooming an HTML file's preview scales only the document
// inside the frame. The viewer, its header and the page keep their size (within 1 px) at 200% and at the highest zoom, nothing keeps resizing a second later, and Zoom out, 100% and Close stay on screen
// and work. The Mac app's View menu (Zoom In, Zoom Out, Actual Size) zooms the open preview, not the window, and the window again once the viewer is closed. An HTML file in the Needs-you review (its comments column and decisions), in the normal dialog and full screen, at 1280, 1440 and a 390 phone.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const HEX = 'd'.repeat(64), OTHER = 'e'.repeat(64);
const { coralReady } = require('./helpers/wait');

const DOC = '<!doctype html><html><body style="margin:0;font:16px sans-serif"><h1>Usage limits</h1><table style="width:100%;border-collapse:collapse">' + Array.from({ length: 60 }, (_, i) => `<tr><td style="border:1px solid #888;padding:4px">Row ${i + 1}</td><td style="border:1px solid #888;padding:4px">A value that takes some room</td></tr>`).join('') + '</table></body></html>';

const FIXTURE = (() => {
    return `(() => {
        const real = fetch;
        window.__reviewRow = { id: '${HEX}', uri: 'coral://artifacts/${HEX}', name: 'usage-limits.html', media_type: 'text/html', available: true, tags: ['for review'], team: 'draft-test', board_id: 'draft-test', produced_by: 'Frontend Dev', version: 2, created_at: new Date().toISOString() }; window.__drafts = []; window.__revision = 0; window.__writes = []; window.__batches = []; window.__unknown = false; window.__refuse = false; window.__seen = {}; window.__published = []; window.__decisions = []; window.__decisionReplay = null; window.__loseDecision = false;
        const json = (data, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
        window.fetch = (u, options = {}) => {
            const url = new URL(String(u), location.href), method = options.method || 'GET';
            if (url.pathname.endsWith('/comment-images')) return json({hex:'f'.repeat(64),name:'review.png',content_type:'image/png'});
            if (url.pathname === '/api/artifacts/' + 'f'.repeat(64)) return Promise.resolve(new Response(Uint8Array.from(atob(''), c => c.charCodeAt(0)), {headers:{'Content-Type':'image/png'}}));
            const body = options.body ? JSON.parse(options.body) : {};
            if (url.pathname.endsWith('/tags') && method === 'PUT') { window.__reviewRow.tags = body.tags; return json({tags:body.tags}); }
            if (url.pathname === '/api/team-artifacts' && window.__reviewRow) return json(window.__reviewFixturePage(u, location.href, { 'draft-test': [{ ...window.__reviewRow, draft_count: window.__drafts.length }] }));
            if (url.pathname.endsWith('/review') && method === 'POST') {
                if (window.__decisionReplay) return json(window.__decisionReplay);
                window.__decisions.push(body); window.__drafts = []; window.__revision++;
                if (window.__loseDecision) { window.__loseDecision = false; window.__decisionReplay = { status: 'sent', request_id: body.send_drafts.request_id, replayed: true }; return Promise.reject(new TypeError('Decision response lost')); }
                return json({ state: body.decision === 'approve' ? 'approved' : 'changes', changed: true, tags: ['approved'], review: { state: body.decision === 'approve' ? 'approved' : 'changes' }, delivered: true, to: 'Builder', drafts_sent: true, batch: { status: window.__batchStatus || 'sent' } });
            }
            if (url.pathname.includes('/review-drafts')) {
                if (method === 'GET' && window.__draftsStatus) return json({ error: 'refused', message: 'refused' }, window.__draftsStatus); // a Hub without the route (404), a person who may not keep drafts (403)
                if (method === 'GET') return json({ drafts: url.pathname.includes('${OTHER}') ? [] : window.__drafts, revision: window.__revision, count: url.pathname.includes('${OTHER}') ? 0 : window.__drafts.length, drafts_supported: true, can_write: window.__writeAllowed !== false, can_send: window.__sendAllowed !== false, reason: window.__reason || '', targets: window.__targets || ['Builder'] });
                window.__writes.push({ url: url.pathname, method, body });
                if (url.pathname.endsWith('/send')) {
                    if (window.__refuse) return json({ code: window.__refuseCode || 'not_delivered', error: window.__refuseWords || 'Agent unavailable. Drafts kept.' }, 409);
                    if (window.__seen[body.request_id]) return json({ ...window.__seen[body.request_id], replayed: true });
                    if (body.revision !== window.__revision) return json({ code: 'stale_revision', error: 'Drafts changed. Reload before sending.' }, 409);
                    window.__batches.push(window.__drafts.map(d => ({ ...d })));
                    window.__published.push(...window.__drafts.map(d => ({ ...d, author: { kind: 'owner', subject: 'Operator' }, created_at: new Date().toISOString(), can: {} })));
                    window.__drafts = []; window.__revision++;
                    const result = { ok: true, status: 'sent', revision: window.__revision, remaining_count: 0 };
                    window.__seen[body.request_id] = result;
                    if (window.__unknown) { window.__unknown = false; return Promise.reject(new TypeError('Connection lost after delivery')); }
                    return json(result);
                }
                if (method === 'POST') { window.__drafts.push({ ...body, id: window.__revision + 1, source: 'owner' }); window.__revision++; return json({ draft: window.__drafts.at(-1), revision: window.__revision, count: window.__drafts.length }, 201); }
                const id = Number(url.pathname.split('/').at(-1));
                if (method === 'PATCH') window.__drafts = window.__drafts.map(d => d.id === id ? { ...d, body: body.body } : d);
                if (method === 'DELETE') window.__drafts = window.__drafts.filter(d => d.id !== id);
                window.__revision++; return json({ ok: true, revision: window.__revision });
            }
            if (url.pathname.includes('/api/artifacts/') && url.pathname.includes('/comments')) {
                if (method !== 'GET') { window.__writes.push({ url: url.pathname, method, body }); return json({ error: 'Published writes forbidden in draft fixture' }, 500); }
                return json({ comments: window.__published, locked: false, you: { kind: 'owner', name: 'Operator', can_comment: true, can_lock: true }, limits: { body: 8192 } });
            }
            if (url.pathname === '/api/artifacts/${HEX}' || url.pathname === '/api/artifacts/${OTHER}') return Promise.resolve(new Response(${JSON.stringify(DOC)}, { headers: { 'Content-Type': 'text/html' } }));
            return real(u, options);
        }; return true;
    })()`;
})();

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = async n => { const d = process.env.CORAL_SCREENSHOT_DIR; if (!d) return; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/${n}.png`, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64')); };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    // the sizes a person would see change: the dialog, its header and body, the page and the window
    const BOX = `(() => { const d = document.querySelector('.artifact-viewer'), r = e => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)]; };
        return { dialog: r(d), header: r(d.querySelector('.artifact-viewer-header')), body: r(d.querySelector('.artifact-viewer-body')), page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], win: [innerWidth, innerHeight] }; })()`;
    const level = `document.querySelector('.artifact-preview-zoom button:nth-child(2)').textContent`;
    // counts resizes of the dialog and the preview's scroll box from now on
    const watch = `(() => { window.__rz = 0; window.__rzo?.disconnect(); let first = true; const o = new ResizeObserver(() => { if (first) { first = false; return; } window.__rz++; }); for (const e of [document.querySelector('.artifact-viewer'), document.querySelector('.artifact-viewer-body'), document.querySelector('.artifact-zoom-viewport')]) if (e) o.observe(e); window.__rzo = o; return true; })()`;
    const visible = sel => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return false; const b = e.getBoundingClientRect(); return b.width > 0 && b.left >= 0 && b.right <= innerWidth + 0.5 && b.top >= 0 && b.bottom <= innerHeight + 0.5; })()`;
    const failures = [];
    const check = (ok, what) => { if (!ok) failures.push(what); console.log(`      [${ok ? 'PASS' : 'FAIL'}] ${what}`); };
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Page.addScriptToEvaluateOnNewDocument({ source: `window.__appZoom = []; window._coralAppZoom = f => { window.__appZoom.push(f); };` }); // the Mac app's window zoom, recorded instead of applied
        for (const [w, h, mobile] of [[1280, 800, false], [1440, 900, false], [390, 844, true]]) for (const full of [false, true]) {
            if (mobile && full) continue; // the phone viewer is already full screen
            const at = `${w}${full ? ' full screen' : ''}: `;
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(FIXTURE);
            await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer('${HEX}', { filename: 'usage-limits.html', mediaType: 'text/html', board: 'draft-test' })).then(() => true)`);
            await waitFor(`!!document.querySelector('.artifact-zoom-viewport iframe') && !!document.querySelector('.artifact-preview-zoom:not([hidden])')`, at + 'the HTML preview with its zoom tools', 12000);
            await waitFor(`!!document.querySelector('.artifact-viewer[data-document-review]') && !document.querySelector('.artifact-review-approve').hidden`, at + 'the Needs-you review, with Approve', 12000);
            if (!mobile) await waitFor(`!!document.querySelector('.artifact-viewer .ac-panel.ac-sheet-open')`, at + 'the review comments column', 12000);
            const pressed = await ev(`document.querySelector('.artifact-viewer-fullscreen').getAttribute('aria-pressed') === 'true'`);
            if (!mobile && pressed !== full) { await ev(`document.querySelector('.artifact-viewer-fullscreen').click(); true`); await waitFor(`(document.querySelector('.artifact-viewer-fullscreen').getAttribute('aria-pressed') === 'true') === ${full}`, at + 'full screen ' + full); }
            await sleep(400); // sleep-ok: layout settles before the first measurement
            const before = await ev(BOX);
            for (const [target, presses] of [['200%', 4], ['top', 12]]) {
                for (let i = 0; i < presses; i++) { const plus = await ev(`(() => { const b = document.querySelector('.artifact-preview-zoom button:last-child'); if (!b || b.disabled) return false; b.click(); return true; })()`); if (!plus) break; }
                if (target === '200%') check(await ev(level) === '200%', at + 'four presses of + read 200%: ' + await ev(level));
                await sleep(300); // sleep-ok: the zoomed layout settles
                const z = await ev(level);
                await ev(watch); await sleep(1000); // sleep-ok: resizes are counted for one second
                const after = await ev(BOX), resizes = await ev('window.__rz');
                await shot(`zoom-stable-${w}${full ? '-full' : ''}-${z.replace('%', '')}`);
                const same = (a, b) => a.every((x, i) => Math.abs(x - b[i]) <= 1);
                check(same(after.dialog, before.dialog) && same(after.header, before.header) && same(after.body, before.body), `${at}at ${z} the viewer, its header and body keep their size: ${JSON.stringify({ before, after })}`);
                check(same(after.page, before.page) && same(after.win, before.win), `${at}at ${z} the page and the window keep their size: ${JSON.stringify({ before: [before.page, before.win], after: [after.page, after.win] })}`);
                check(resizes === 0, `${at}at ${z} nothing resizes in the second after zooming: ${resizes} resizes`);
                check(await ev(visible('.artifact-preview-zoom button:first-child')) && await ev(visible('.artifact-preview-zoom button:nth-child(2)')) && await ev(visible('.artifact-viewer-close')), `${at}at ${z} Zoom out, the zoom level and Close are on screen`);
                if (!mobile) check(await ev(visible('.artifact-review-approve')), `${at}at ${z} Approve is on screen`);
                check(await ev(`(() => { const v = document.querySelector('.artifact-zoom-viewport'); return v.scrollHeight > v.clientHeight + 1; })()`), `${at}at ${z} the document scrolls inside the frame`);
            }
            // the Mac app's View menu (Cmd +, Cmd -, Cmd 0) runs these in the page (cmd/coral-app/app_zoom_darwin.go); with the focus in the frame it is what the keys do
            const menu = { in: `window.__coralTextSize.step(1)`, out: `window.__coralTextSize.step(-1)`, reset: `window.__coralTextSize && (window.__coralTextSize.reset ? window.__coralTextSize.reset() : window.__coralTextSize.set(100))` };
            await ev(`document.querySelector('.artifact-preview-zoom button:nth-child(2)').click(); window.__appZoom = []; true`);
            await sleep(300); // sleep-ok: the 100% layout settles
            const atRest = await ev(BOX);
            for (let i = 0; i < 4; i++) await ev(menu.in);
            await sleep(300); // sleep-ok: the zoomed layout settles
            check(await ev(level) === '200%', `${at}the app's Zoom In, four times, zooms the preview to 200%: ${await ev(level)}`);
            check((await ev('window.__appZoom')).length === 0 && await ev('window.__coralTextSize.get()') === 100, `${at}the app's Zoom In leaves the window and the text size alone: ${JSON.stringify(await ev('[window.__appZoom, window.__coralTextSize.get()]'))}`);
            { const b = await ev(BOX), same = (a, c) => a.every((x, i) => Math.abs(x - c[i]) <= 1); check(same(b.dialog, atRest.dialog) && same(b.win, atRest.win), `${at}the app's Zoom In keeps the viewer and window size: ${JSON.stringify({ atRest, b })}`); }
            await ev(menu.out); check(await ev(level) === '175%', `${at}the app's Zoom Out zooms the preview out: ${await ev(level)}`);
            await ev(menu.reset); check(await ev(level) === '100%' && (await ev('window.__appZoom')).length === 0, `${at}the app's Actual Size resets the preview, not the window`);
            for (let i = 0; i < 12; i++) await ev(menu.in);
            const top = await ev(level);
            await ev(`document.querySelector('.artifact-preview-zoom button:first-child').click(); true`);
            check(await ev(level) !== top, `${at}Zoom out works at the top zoom: ${top} -> ${await ev(level)}`);
            await ev(`document.querySelector('.artifact-preview-zoom button:nth-child(2)').click(); true`);
            check(await ev(level) === '100%', `${at}100% resets the zoom`);
            await ev(`document.querySelector('.artifact-viewer-close').click(); true`);
            await waitFor(`!document.querySelector('#artifact-viewer') || document.querySelector('#artifact-viewer').hidden`, at + 'Close closes the viewer');
            check(true, `${at}Close closes the viewer`);
            await ev(menu.in); check(JSON.stringify(await ev('window.__appZoom')) === '[1.15]', `${at}with the viewer closed the app's Zoom In zooms the window again: ${JSON.stringify(await ev('window.__appZoom'))}`);
            await ev(menu.reset); check(await ev('window.__coralTextSize.get()') === 100, `${at}and Actual Size puts the window back`);
        }
        assert.deepEqual(failures, [], 'zoom keeps the viewer still');
        console.log('PASS HTML preview zoom to 200% and the top zoom keeps the viewer, header and window still, with no resize loop, at 1280, 1440 and 390, in review and full screen');
    } catch (e) { console.error(e); process.exitCode = 1; } finally { await client.close(); }
})();
