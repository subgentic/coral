/* Preview-only zoom (#24142). The opaque frame keeps its sandbox and CSP. Script-enabled frames may request bounded zoom.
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
    let zoomTick = 0, zoomPending = null, zoomWindow = 0, zoomCount = 0;
    function paint() {
        if (!current) return;
        const { frame, viewport, stage } = current, scale = zoomPercent / 100;
        viewport.style.overflow = zoomPercent === 100 ? 'hidden' : 'auto';
        const w = viewport.offsetWidth, h = viewport.offsetHeight;
        frame.style.width = `${w}px`; frame.style.height = `${h}px`;
        frame.style.transform = `scale(${scale})`;
        stage.style.width = `${w * scale}px`; stage.style.height = `${h * scale}px`;
        reset.textContent = `${zoomPercent}%`; reset.setAttribute('aria-label', `Preview zoom ${zoomPercent}%. Reset to 100%`); minus.disabled = zoomPercent <= 50; plus.disabled = zoomPercent >= 300;
    }
    function set(value) {
        if (!current) return;
        const old = zoomPercent; zoomPercent = Math.max(50, Math.min(300, value));
        const { viewport } = current, x = viewport.scrollLeft / old, y = viewport.scrollTop / old;
        paint(); viewport.scrollLeft = x * zoomPercent; viewport.scrollTop = y * zoomPercent;
    }
    // Source identity scopes this to the active host; it does not prove a real gesture.
    // An artifact can spoof zoom only in its own preview, with no other dashboard effect.
    const zoomMessage = e => {
        if (!dialog.isConnected || dialog.hidden || !current || !body.contains(current.frame) ||
            current.frame.getAttribute('src') !== '/static/artifact_host.html' || e.source !== current.frame.contentWindow) return;
        const m = e.data;
        if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).length !== 2 ||
            m.type !== 'coral-artifact-zoom' || !['in', 'out', 'reset'].includes(m.op)) return;
        const now = Date.now(); if (now - zoomWindow >= 1000) { zoomWindow = now; zoomCount = 0; }
        if (++zoomCount > 30) return;
        zoomPending = { frame: current.frame, op: m.op };
        if (!zoomTick) zoomTick = requestAnimationFrame(() => {
            zoomTick = 0; const pending = zoomPending; zoomPending = null;
            if (!dialog.isConnected || dialog.hidden || !current || current.frame !== pending.frame || !body.contains(current.frame)) return;
            set(pending.op === 'reset' ? 100 : zoomPercent + (pending.op === 'in' ? 25 : -25));
        });
    };
    window.addEventListener('message', zoomMessage);
    const lifetime = new MutationObserver(() => {
        if (dialog.isConnected) return;
        window.removeEventListener('message', zoomMessage); cancelAnimationFrame(zoomTick);
        resize?.disconnect(); observer.disconnect(); lifetime.disconnect();
    });
    lifetime.observe(document.body, { childList: true, subtree: true });
    minus.addEventListener('click', () => set(zoomPercent - 25));
    reset.addEventListener('click', () => set(100)); plus.addEventListener('click', () => set(zoomPercent + 25));
    const sync = () => {
        if (current && !body.contains(current.frame)) { resize?.disconnect(); current = null; zoomPercent = 100; }
        const frame = body.querySelector('.artifact-linked-preview > iframe');
        if (frame && (frame.hasAttribute('srcdoc') || frame.getAttribute('src') === '/static/artifact_host.html')) {
            const viewport = document.createElement('div'), stage = document.createElement('div');
            viewport.className = 'artifact-zoom-viewport'; stage.className = 'artifact-zoom-stage';
            frame.before(viewport); viewport.append(stage); stage.append(frame);
            current = { frame, viewport, stage }; zoomPercent = 100;
            resize = new ResizeObserver(paint); resize.observe(viewport); paint();
        }
        group.hidden = !current; dialog.classList.toggle('has-preview-zoom', !!current);
    };
    const observer = new MutationObserver(sync); observer.observe(body, { childList: true, subtree: true });
    dialog.addEventListener('keydown', e => {
        if (!current || !(e.metaKey || e.ctrlKey) || e.altKey || e.target.closest?.('input,textarea,[contenteditable="true"]')) return;
        const next = e.key === '+' || e.key === '=' ? zoomPercent + 25 : e.key === '-' ? zoomPercent - 25 : e.key === '0' ? 100 : null;
        if (next === null) return;
        e.preventDefault(); e.stopPropagation(); set(next);
    }, true);
    sync();
}
