/* The comments panel and a picture in the viewer (#622, the approved note revision 4, "Images"; step 4): "Comment on an area" (a button over the
 * picture; Esc leaves) lets the person drag a rectangle on it, with a mouse or one finger, and opens the composer on that area. The open comments'
 * areas are drawn over the picture and follow its zoom and pan; an area and its card lead to each other. The server checks the area (fractions of
 * the picture, 0..1) and adds the picture's size; an area is carried to a version of the same size only (artifact_comment_carry.go). Loaded by
 * artifact_comments.js through importOnce when a picture is drawn. */

const MIN_PX = 6; // a drag smaller than this on screen is a click, not an area

/** The area of an open comment in THIS version (a carried comment's carried anchor, when it was found), or null. */
export function areaOf(c) {
    const a = (c.fromVersion != null && c.carriedAnchor) ? c.carriedAnchor : c.anchor;
    if (!a || !a.region || (c.fromVersion != null && c.carried !== 'found')) return null;
    const r = a.region;
    return [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0 ? r : null;
}

/** A thumbnail of an area on the picture it was drawn on (`url`): for a comment whose area is not placed in the version on show. */
export function areaThumb(url, r, max = 120) {
    const box = document.createElement('div');
    box.className = 'ac-area-thumb';
    const pw = Number(r.width) > 0 ? r.width : 1, ph = Number(r.height) > 0 ? r.height : 1;
    const aw = r.w * pw, ah = r.h * ph, s = max / Math.max(aw, ah, 1);
    const w = Math.max(8, Math.round(aw * s)), h = Math.max(8, Math.round(ah * s));
    box.style.width = w + 'px'; box.style.height = h + 'px';
    const img = document.createElement('img');
    img.alt = 'The area, on the version it was drawn on'; img.loading = 'lazy'; img.decoding = 'async'; img.src = url;
    img.style.width = Math.round(pw * s) + 'px'; img.style.height = Math.round(ph * s) + 'px';
    img.style.left = -Math.round(r.x * pw * s) + 'px'; img.style.top = -Math.round(r.y * ph * s) + 'px';
    box.append(img);
    return box;
}

const clamp01 = v => Math.min(1, Math.max(0, v));
const round4 = v => Math.round(v * 10000) / 10000;

/** Bind the panel (`api`: what attachComments lends it) to the picture `img` in its pane `frame`; returns { placed, show(id), sync(), detach() }. */
export function bindImageComments(frame, img, api) {
    const { st } = api;
    const fig = frame.parentElement, panes = frame.closest('.image-panes');
    let mode = false, btn = null, drag = null, lastKey = '', placed = new Set(), detached = false;
    const areas = new Map(); // id -> { el, r }
    const live = () => !detached && frame.isConnected && img.isConnected;
    const writable = () => !!(st.data && st.data.canComment && !st.data.locked);
    const composing = () => !!st.composing;

    frame.classList.add('ac-area-host');
    const layer = document.createElement('div');
    layer.className = 'ac-area-layer';
    frame.append(layer);

    // where a fraction of the picture is in the frame, as the picture is drawn now (zoomed and panned: its box, transform included)
    function put(el, r) {
        const fr = frame.getBoundingClientRect(), ir = img.getBoundingClientRect();
        if (!ir.width || !ir.height) { el.hidden = true; return; }
        el.hidden = false;
        const ox = ir.left - fr.left - frame.clientLeft, oy = ir.top - fr.top - frame.clientTop;
        el.style.left = (ox + r.x * ir.width) + 'px'; el.style.top = (oy + r.y * ir.height) + 'px';
        el.style.width = Math.max(2, r.w * ir.width) + 'px'; el.style.height = Math.max(2, r.h * ir.height) + 'px';
    }
    const reposition = () => { if (!live()) return; for (const { el, r } of areas.values()) put(el, r); if (drag && drag.el) put(drag.el, drag.r); };
    const styleObs = new MutationObserver(reposition); // zoom and pan write the picture's transform
    styleObs.observe(img, { attributes: true, attributeFilter: ['style'] });
    const sizeObs = typeof ResizeObserver === 'function' ? new ResizeObserver(reposition) : null;
    sizeObs?.observe(frame);
    img.addEventListener('load', reposition);

    function draw(marks) {
        for (const { el } of areas.values()) el.remove();
        areas.clear();
        for (const { id, r, active } of marks) {
            const el = document.createElement('button');
            el.type = 'button'; el.className = 'ac-area' + (active ? ' ac-area-active' : ''); el.dataset.id = String(id);
            el.setAttribute('aria-label', 'An area with a comment: show its comment');
            el.addEventListener('click', e => { e.stopPropagation(); if (!live() || composing() || mode) return; api.fromMark(id); });
            el.addEventListener('pointerdown', e => { if (!mode) e.stopPropagation(); }); // a press on an area is its click, not the start of a pan
            layer.append(el);
            areas.set(id, { el, r });
            put(el, r);
        }
        placed = new Set(areas.keys());
    }

    // ── "Comment on an area": drag a rectangle on the picture
    function setMode(on) {
        mode = !!on;
        fig.classList.toggle('ac-area-mode', mode);
        if (btn) { btn.setAttribute('aria-pressed', String(mode)); btn.classList.toggle('btn-primary', mode); }
        if (!mode) endDrag(); else api.drawing?.();
    }
    function drawButton() {
        if (btn || !panes) return;
        btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'btn btn-small ac-area-mode-btn'; btn.textContent = 'Comment on an area';
        btn.setAttribute('aria-pressed', 'false');
        btn.title = 'Drag a rectangle on the picture to comment on that area. Esc leaves.';
        btn.addEventListener('click', () => setMode(!mode));
        panes.append(btn);
    }
    const at = e => { const ir = img.getBoundingClientRect(); return { x: clamp01((e.clientX - ir.left) / (ir.width || 1)), y: clamp01((e.clientY - ir.top) / (ir.height || 1)), px: e.clientX, py: e.clientY }; };
    function endDrag() { if (drag) { drag.el.remove(); try { fig.releasePointerCapture(drag.pointer); } catch { /* released already */ } } drag = null; }
    const onDown = e => {
        if (!mode || !live() || e.button > 0 || drag) return;
        if (!frame.contains(e.target)) return;
        e.preventDefault(); e.stopPropagation(); // the pan does not start: the drag draws an area
        const p = at(e), el = document.createElement('div');
        el.className = 'ac-area ac-area-new';
        layer.append(el);
        drag = { pointer: e.pointerId, start: p, r: { x: p.x, y: p.y, w: 0, h: 0 }, el };
        try { fig.setPointerCapture(e.pointerId); } catch { /* not capturable: moves still reach the figure while over it */ }
        put(el, drag.r);
    };
    const onMove = e => {
        if (!drag || e.pointerId !== drag.pointer) return;
        e.preventDefault(); e.stopPropagation();
        const p = at(e), s = drag.start;
        drag.r = { x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) };
        drag.end = p;
        put(drag.el, drag.r);
    };
    const onUp = e => {
        if (!drag || e.pointerId !== drag.pointer) return;
        e.preventDefault(); e.stopPropagation();
        const { r, start, end } = drag;
        endDrag();
        if (e.type === 'pointercancel' || !end || Math.abs(end.px - start.px) < MIN_PX || Math.abs(end.py - start.py) < MIN_PX || r.w <= 0 || r.h <= 0) return; // a click or a tiny drag: still in the mode
        if (!live() || composing() || !writable()) return;
        setMode(false);
        api.compose({ region: { x: round4(r.x), y: round4(r.y), w: round4(Math.min(r.w, 1 - r.x)), h: round4(Math.min(r.h, 1 - r.y)) } });
    };
    // on the figure, in the capture phase: before the frame's own pan and pinch
    fig.addEventListener('pointerdown', onDown, true);
    fig.addEventListener('pointermove', onMove, true);
    fig.addEventListener('pointerup', onUp, true);
    fig.addEventListener('pointercancel', onUp, true);
    const onKey = e => { if (e.key === 'Escape' && mode && live()) { e.preventDefault(); e.stopPropagation(); setMode(false); } }; // first: Esc leaves the mode, it does not close the viewer
    window.addEventListener('keydown', onKey, true);

    return {
        get placed() { return live() ? placed : new Set(); },
        show(id) {
            const a = areas.get(id);
            if (!a || !live()) return;
            a.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            a.el.classList.remove('ac-area-flash'); void a.el.offsetWidth; a.el.classList.add('ac-area-flash');
        },
        sync() {
            if (!live()) return;
            if (writable()) drawButton();
            if (btn) { btn.hidden = !writable(); if (btn.hidden && mode) setMode(false); }
            const marks = [];
            if (st.data) for (const { c } of api.threads()) { if (c.deleted || c.resolved || api.groupOf(c) !== 'main') continue; const r = areaOf(c); if (r) marks.push({ id: c.id, r, active: st.active === c.id }); }
            const key = JSON.stringify(marks);
            if (key === lastKey) return;
            lastKey = key;
            draw(marks);
        },
        detach() {
            detached = true;
            window.removeEventListener('keydown', onKey, true);
            fig.removeEventListener('pointerdown', onDown, true); fig.removeEventListener('pointermove', onMove, true);
            fig.removeEventListener('pointerup', onUp, true); fig.removeEventListener('pointercancel', onUp, true);
            img.removeEventListener('load', reposition);
            styleObs.disconnect(); sizeObs?.disconnect();
            endDrag(); fig.classList.remove('ac-area-mode'); frame.classList.remove('ac-area-host');
            layer.remove(); btn?.remove(); btn = null; areas.clear(); placed = new Set();
        },
    };
}
