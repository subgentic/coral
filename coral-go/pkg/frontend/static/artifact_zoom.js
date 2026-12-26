/* Preview-only zoom (#24142). The opaque frame keeps its sandbox, CSP and messages.
 * Scale its viewport from outside; document scripts, styles and scroll position survive. */
export function attachArtifactZoom(dialog) {
    const body = dialog.querySelector('.artifact-viewer-body');
    const group = document.createElement('span');
    group.className = 'artifact-preview-zoom'; group.hidden = true;
    group.setAttribute('role', 'group'); group.setAttribute('aria-label', 'Preview zoom');
    const button = (label, text) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn';
        b.setAttribute('aria-label', label); b.title = label; b.textContent = text; group.append(b); return b;
    };
    const minus = button('Zoom out', '−'), reset = button('Reset preview zoom to 100%', '100%'), plus = button('Zoom in', '+');
    dialog.querySelector('.artifact-viewer-fullscreen').before(group);
    let current = null, zoomPercent = 100, resize = null;
    function paint() {
        if (!current) return;
        const { frame, viewport, stage } = current, scale = zoomPercent / 100;
        viewport.style.overflow = zoomPercent === 100 ? 'hidden' : 'auto';
        // At 100% the frame and stage follow the viewport in CSS, in the same layout: sized from the ResizeObserver they kept the old height until its callback, so a row drawn above the
        // frame (the Allow scripts row, after the trust check) left the frame 48-60 px past the dialog's body for that moment (task #25899). Zoomed, they are sized from the measured viewport.
        const w = viewport.offsetWidth, h = viewport.offsetHeight, fit = zoomPercent === 100;
        frame.style.width = fit ? '100%' : `${w}px`; frame.style.height = fit ? '100%' : `${h}px`;
        frame.style.transform = fit ? '' : `scale(${scale})`;
        stage.style.width = fit ? '100%' : `${w * scale}px`; stage.style.height = fit ? '100%' : `${h * scale}px`;
        reset.textContent = `${zoomPercent}%`; reset.setAttribute('aria-label', `Preview zoom ${zoomPercent}%. Reset to 100%`); minus.disabled = zoomPercent <= 50; plus.disabled = zoomPercent >= 300; reset.disabled = false;
    }
    function set(value) {
        if (!current) return;
        const old = zoomPercent; zoomPercent = Math.max(50, Math.min(300, value));
        const { viewport } = current, x = viewport.scrollLeft / old, y = viewport.scrollTop / old;
        paint(); viewport.scrollLeft = x * zoomPercent; viewport.scrollTop = y * zoomPercent;
    }
    minus.addEventListener('click', () => set(zoomPercent - 25));
    reset.addEventListener('click', () => set(100)); plus.addEventListener('click', () => set(zoomPercent + 25));
    const sync = () => {
        if (current && !body.contains(current.frame)) { resize?.disconnect(); current = null; zoomPercent = 100; }
        // The renderers put the frame in its zoom box before it loads (artifact_preview.js placeFrame, task #26132): it is adopted here, never moved (moving a connected frame loads its document again)
        const stage = body.querySelector('.artifact-linked-preview > .artifact-zoom-viewport > .artifact-zoom-stage'), frame = stage?.querySelector(':scope > iframe');
        if (frame && frame !== current?.frame && (frame.hasAttribute('srcdoc') || (frame.getAttribute('src') || '').split('#')[0] === '/static/artifact_host.html')) {
            resize?.disconnect();
            current = { frame, viewport: stage.parentElement, stage }; zoomPercent = 100;
            resize = new ResizeObserver(paint); resize.observe(current.viewport); paint();
        }
        if (dialog.layoutMark) dialog.layoutMark('has-preview-zoom', !!current); else dialog.classList.toggle('has-preview-zoom', !!current); // a page's zoom row is there from the window's first frame (task #26939): off until its frame is
        group.hidden = !dialog.classList.contains('has-preview-zoom'); if (!current) minus.disabled = reset.disabled = plus.disabled = true;
    };
    dialog.addEventListener('av-layout', sync);
    new MutationObserver(sync).observe(body, { childList: true, subtree: true });
    // The Mac app's View menu (Zoom In, Zoom Out, Actual Size: Cmd +, Cmd -, Cmd 0) zooms the whole window. With an HTML preview open it zooms the preview instead (task #24686): with the focus
    // in the sandboxed frame the keys never reach the handler below, the menu took them, and the window grew until the viewer fell into its phone layout. theme_init.js asks here first.
    window.__coralPreviewZoom = by => { if (!current || !dialog.getClientRects().length) return false; set(by ? zoomPercent + 25 * Math.sign(by) : 100); return true; };
    dialog.addEventListener('keydown', e => {
        if (!current || !(e.metaKey || e.ctrlKey) || e.altKey || e.target.closest?.('input,textarea,[contenteditable="true"]')) return;
        const next = e.key === '+' || e.key === '=' ? zoomPercent + 25 : e.key === '-' ? zoomPercent - 25 : e.key === '0' ? 100 : null;
        if (next === null) return;
        e.preventDefault(); e.stopPropagation(); set(next);
    }, true);
    sync();
}
