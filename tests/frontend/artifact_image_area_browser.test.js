// #622 step 4 (the approved note revision 4, "Images" and section 6): "Comment on an area" of a picture, against the REAL isolated server.
// The button over the picture starts the mode; a drag (a mouse, or one finger on a phone) draws a rectangle and opens the composer on it; the server
// stores it as fractions of the picture with its pixel size. The open comments' areas are drawn over the picture and follow its zoom; an area and its
// card lead to each other; a drag in the mode never pans; a click or a tiny drag is not an area; Esc leaves the mode. A new version of the same size
// keeps the area; one of another size shows it unplaced, with a thumbnail cut from the version it was drawn on. 1280 px and 390 px (touch).
const os = require('node:os');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady } = require('./helpers/wait');
const { guardSettings } = require('./helpers/settings_guard');

// a real PNG: w x h, filled with one colour, plus a few random pixels so each run's bytes (and digest) are its own
function png(w, h, rgb) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = rgb[0]; raw[o + 1] = rgb[1]; raw[o + 2] = rgb[2]; } }
    crypto.randomBytes(24).copy(raw, 1);
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([len, td, crc]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const { Input } = client;
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity: put back at the end
    const results = [];
    const check = (label, cond, detail) => { results.push(!!cond); console.log(`[${cond ? 'PASS' : 'FAIL'}] ${label}${detail !== undefined ? ' — ' + detail : ''}`); };
    const api = (method, p, body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, body: ${body ? JSON.stringify(JSON.stringify(body)) : 'undefined'} }).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))`);
    const S = `(window.__coralStatic || '/static/')`;
    let sid = '', sname = '';
    const upload = async (bytes, previous) => {
        const r = await ev(`(async () => { const b = Uint8Array.from(atob(${JSON.stringify(bytes.toString('base64'))}), c => c.charCodeAt(0));
            const h = { 'X-Artifact-Name': 'chart.png', 'X-Artifact-Media-Type': 'image/png' }; ${previous ? `h['X-Artifact-New-Version-Of'] = 'coral://artifacts/${previous}';` : ''}
            const r = await fetch('/api/agent/artifacts?session_id=${sid}', { method: 'POST', headers: h, body: b }); return { status: r.status, body: await r.json().catch(() => ({})) }; })()`);
        const hex = String((r.body && (r.body.digest || r.body.id || r.body.hex)) || '').replace(/^sha256:/, '').replace(/^coral:\/\/artifacts\//, '');
        if (r.status >= 300 || hex.length !== 64) throw new Error('upload: ' + JSON.stringify(r).slice(0, 300));
        return hex;
    };
    const comments = async (hex) => (await api('GET', `/api/artifacts/${hex}/comments?state=all`)).body.comments || [];
    const open = async (hex) => {
        await ev(`(() => { const c = document.querySelector('#artifact-viewer:not([hidden]) .artifact-viewer-close'); if (c) c.click(); return true; })()`);
        await ev(`import(${S} + 'artifact_viewer.js').then(m => m.openArtifactViewer('${hex}', { filename: 'chart.png', mediaType: 'image/png' })); true`);
        await waitFor(`(() => { const i = document.querySelector('#artifact-viewer:not([hidden]) .image-panes img'); return !!i && i.complete && i.naturalWidth > 0 && !!document.querySelector('.ac-panel'); })()`, 'the picture and the panel', 15000);
    };
    const imgBox = () => ev(`(() => { const r = document.querySelector('#artifact-viewer .image-panes img').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const write = async (text) => {
        await waitFor(`!!document.querySelector('.ac-panel .ac-input')`, 'the composer', 5000);
        return ev(`(() => { const ta = document.querySelector('.ac-panel .ac-input'); ta.value = ${JSON.stringify(text)}; ta.dispatchEvent(new Event('input', { bubbles: true })); ta.closest('form').requestSubmit(); return true; })()`);
    };
    const until = async (fn, what, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => undefined); if (v) return v; if (Date.now() > end) throw new Error('timed out: ' + what); await new Promise(r => setTimeout(r, 100)); } }; // sleep-ok: polls the server, which sends no event
    const drafts = async (hex) => (await api('GET', `/api/artifacts/${hex}/review-drafts`)).body.drafts || [];
    const saved = async (hex, body) => { const c = await until(async () => [...await drafts(hex), ...await comments(hex)].find(c => c.body === body), `"${body}" saved`).catch(async e => { throw new Error(e.message + ': the panel says ' + JSON.stringify(await ev(`(document.querySelector('.ac-panel') || {}).innerText`).catch(() => '')).slice(0, 600)); }); await waitFor(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`, 'the composer closed', 10000); return c; };
    const mouseDrag = async (x0, y0, x1, y1) => {
        await Input.dispatchMouseEvent({ type: 'mouseMoved', x: x0, y: y0 });
        await Input.dispatchMouseEvent({ type: 'mousePressed', x: x0, y: y0, button: 'left', buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 5; i++) await Input.dispatchMouseEvent({ type: 'mouseMoved', x: x0 + (x1 - x0) * i / 5, y: y0 + (y1 - y0) * i / 5, button: 'left', buttons: 1 });
        await Input.dispatchMouseEvent({ type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 });
    };
    const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol;
    const pressMode = () => ev(`(() => { const b = document.querySelector('#artifact-viewer .ac-area-mode-btn'); b.click(); return b.getAttribute('aria-pressed'); })()`);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        await Emulation.setDeviceMetricsOverride({ width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        const launch = await api('POST', '/api/sessions/launch', { working_dir: os.tmpdir(), agent_type: 'terminal', display_name: 'Area Maker' });
        sid = launch.body.session_id; sname = launch.body.session_name || launch.body.name;
        if (!sid) throw new Error('no session: ' + JSON.stringify(launch));
        const v1 = await upload(png(240, 140, [40, 120, 200]));

        // 1. Drag an area at 1280 px: the composer opens on it, the server stores fractions and the picture's size
        await open(v1);
        await waitFor(`(() => { const b = document.querySelector('#artifact-viewer .ac-area-mode-btn'); return !!b && !b.hidden; })()`, 'Comment on an area', 10000);
        check('the mode button is pressed', await pressMode() === 'true');
        let ib = await imgBox();
        const tBefore = await ev(`document.querySelector('#artifact-viewer .image-panes img').style.transform`);
        await mouseDrag(ib.x + ib.w * 0.25, ib.y + ib.h * 0.25, ib.x + ib.w * 0.75, ib.y + ib.h * 0.6);
        await waitFor(`!!document.querySelector('.ac-panel .ac-composer .ac-quote')`, 'the composer on the area', 5000);
        check('the composer says it is an area of the picture', await ev(`document.querySelector('.ac-panel .ac-composer .ac-quote').textContent`) === 'An area of the picture');
        check('a drag in the mode does not pan the picture', await ev(`document.querySelector('#artifact-viewer .image-panes img').style.transform`) === tBefore);
        check('the mode ends with the drag', await ev(`document.querySelector('#artifact-viewer .ac-area-mode-btn').getAttribute('aria-pressed')`) === 'false');
        await write('area one');
        const d1 = await saved(v1, 'area one'); // a file in review: the person's comment is a draft until they send the review
        const r1 = (d1.anchor || {}).region || {};
        check('the server stored the area and the picture size', near(r1.x, 0.25) && near(r1.y, 0.25) && near(r1.w, 0.5) && near(r1.h, 0.35) && r1.width === 240 && r1.height === 140, JSON.stringify(d1.anchor));
        // a comment on the same area (not a draft): what the panel draws over the picture
        const posted = await api('POST', `/api/artifacts/${v1}/comments`, { body: 'area posted', anchor: { region: { x: 0.25, y: 0.25, w: 0.5, h: 0.35 } } });
        const c1 = posted.body;
        check('a posted comment takes the area too', posted.status < 300 && c1 && c1.anchor && c1.anchor.region && c1.anchor.region.width === 240, JSON.stringify(posted).slice(0, 300));
        await open(v1);

        // 2. The area is drawn over the picture, and follows its zoom
        await waitFor(`!!document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]')`, 'the area drawn', 5000);
        const fracs = () => ev(`(() => { const a = document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]').getBoundingClientRect(), i = document.querySelector('#artifact-viewer .image-panes img').getBoundingClientRect(); return { x: (a.left - i.left) / i.width, y: (a.top - i.top) / i.height, w: a.width / i.width, h: a.height / i.height }; })()`);
        let f = await fracs();
        check('the area is where it was drawn', near(f.x, 0.25) && near(f.y, 0.25) && near(f.w, 0.5) && near(f.h, 0.35), JSON.stringify(f));
        ib = await imgBox();
        await ev(`[...document.querySelectorAll('#artifact-viewer .image-zoom-controls button')].find(b => b.title === 'Zoom in').click(); true`);
        await waitFor(`document.querySelector('#artifact-viewer .image-panes img').style.transform.includes('scale(1.5)')`, 'the picture zoomed', 5000);
        ib = await imgBox(); // and a pan: a real drag on the picture, out of the mode
        await mouseDrag(ib.x + ib.w * 0.9, ib.y + ib.h * 0.9, ib.x + ib.w * 0.9 - 40, ib.y + ib.h * 0.9 - 20);
        f = await until(async () => { const v = await fracs(); return near(v.x, 0.25) && near(v.w, 0.5) ? v : null; }, 'the area follows the zoom', 3000).catch(async () => fracs());
        check('the area follows the zoom and the pan', near(f.x, 0.25) && near(f.y, 0.25) && near(f.w, 0.5) && near(f.h, 0.35), JSON.stringify(f));
        await ev(`(() => { const b = [...document.querySelectorAll('#artifact-viewer .image-zoom-controls button')].find(b => b.textContent === 'Fit'); if (b) b.click(); return true; })()`);

        // 3. An area and its card lead to each other
        await ev(`document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]').click(); true`);
        await waitFor(`document.querySelector('.ac-card.ac-active') && document.querySelector('.ac-card.ac-active').dataset.id === '${c1.id}'`, 'the area opens its card', 5000);
        check('a click on an area makes its card current', true);
        await ev(`(() => { document.querySelector('.ac-card.ac-active .ac-quote').click(); return true; })()`);
        await waitFor(`document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]').classList.contains('ac-area-flash') || document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]').classList.contains('ac-area-active')`, 'the card lights its area', 5000);
        check('a click on the card lights its area', true);

        // 4. A click or a tiny drag is not an area; Esc leaves the mode
        check('the mode is on again', await pressMode() === 'true');
        ib = await imgBox();
        await mouseDrag(ib.x + ib.w * 0.5, ib.y + ib.h * 0.5, ib.x + ib.w * 0.5 + 2, ib.y + ib.h * 0.5 + 2);
        await new Promise(r => setTimeout(r, 300)); // sleep-ok: nothing must happen, so there is no event to wait for
        check('a tiny drag opens no composer', await ev(`!document.querySelector('.ac-panel .ac-composer .ac-quote')`) === true);
        await Input.dispatchKeyEvent({ type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await Input.dispatchKeyEvent({ type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        check('Esc leaves the mode and the viewer stays', await ev(`document.querySelector('#artifact-viewer .ac-area-mode-btn').getAttribute('aria-pressed') === 'false' && !document.getElementById('artifact-viewer').hidden`) === true);

        // 5. A new version of the same size keeps the area; one of another size shows it unplaced, with a thumbnail of the old area
        const v2 = await upload(png(240, 140, [200, 120, 40]), v1);
        await open(v2);
        await waitFor(`!!document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]')`, 'the area on v2', 10000);
        check('a version of the same size keeps the area', true);
        const v3 = await upload(png(300, 140, [40, 200, 120]), v2);
        await open(v3);
        await waitFor(`!!document.querySelector('.ac-card[data-id="${c1.id}"]')`, 'the card on v3', 10000);
        check('a version of another size does not draw the area', await ev(`!document.querySelector('#artifact-viewer .ac-area[data-id="${c1.id}"]')`) === true);
        const v3card = await until(() => ev(`(() => { const c = document.querySelector('.ac-card[data-id="${c1.id}"]'); const t = c && c.querySelector('.ac-area-thumb img'); return t && t.complete && t.naturalWidth > 0 ? { from: c.textContent.includes('from v1'), note: c.textContent.includes('another size'), natural: t.naturalWidth } : null; })()`), 'the thumbnail');
        check('it says the area is from v1 and not placed, why, and shows a thumbnail cut from v1', v3card.from && v3card.note && v3card.natural === 240, JSON.stringify(v3card));

        // 6. 390 px with touch: one finger draws the area, the sheet opens on the composer
        await Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await Emulation.setTouchEmulationEnabled({ enabled: true });
        await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
        await open(v1);
        await waitFor(`(() => { const b = document.querySelector('#artifact-viewer .ac-area-mode-btn'); return !!b && !b.hidden; })()`, '390: Comment on an area', 10000);
        const inside = await ev(`(() => { const r = document.querySelector('#artifact-viewer .ac-area-mode-btn').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`);
        check('390: the mode button is on screen', inside === true);
        await ev(`document.querySelector('#artifact-viewer .ac-area-mode-btn').click(); true`);
        ib = await imgBox();
        const tp = (x, y) => [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }];
        const x0 = ib.x + ib.w * 0.1, y0 = ib.y + ib.h * 0.2, x1 = ib.x + ib.w * 0.5, y1 = ib.y + ib.h * 0.8;
        await Input.dispatchTouchEvent({ type: 'touchStart', touchPoints: tp(x0, y0) });
        for (let i = 1; i <= 5; i++) await Input.dispatchTouchEvent({ type: 'touchMove', touchPoints: tp(x0 + (x1 - x0) * i / 5, y0 + (y1 - y0) * i / 5) });
        await Input.dispatchTouchEvent({ type: 'touchEnd', touchPoints: [] });
        await waitFor(`!!document.querySelector('.ac-panel .ac-composer .ac-quote')`, '390: the composer on the area', 5000);
        await write('area on a phone');
        const c2 = await saved(v1, 'area on a phone');
        const r2 = (c2.anchor || {}).region || {};
        check('390: one finger drew the area', near(r2.x, 0.1, 0.03) && near(r2.y, 0.2, 0.03) && near(r2.w, 0.4, 0.03) && near(r2.h, 0.6, 0.03), JSON.stringify(c2.anchor));
    } catch (e) {
        check('the suite ran to the end', false, e && e.stack || String(e));
    } finally {
        if (sname) await api('POST', `/api/sessions/live/${encodeURIComponent(sname)}/kill`, { session_id: sid, agent_type: 'terminal' }).catch(() => {});
        await guard.restore().catch(() => {});
        await client.close().catch(() => {});
    }
    const passed = results.filter(Boolean).length;
    console.log(`artifact_image_area_browser: ${passed}/${results.length} passed`);
    process.exit(passed === results.length && results.length > 0 ? 0 : 1);
})();
