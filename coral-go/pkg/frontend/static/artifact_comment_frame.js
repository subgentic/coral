/* The comments panel and an HTML preview's marks (#622, the approved note revision 4, section 3): a selection in the preview offers the panel's
 * "Add comment" button beside it, "Comment on an element" (a button above the preview; Esc leaves) comments on the block clicked, the open
 * comments are marked in the page, and a mark and its card lead to each other. The frame's side is artifact_html_marks.js. Loaded by
 * artifact_comments.js through importOnce when such a preview is drawn. */

/** The marks of an open HTML comment, as the frame finds them: the place in THIS version (a carried comment's carried anchor). */
function markOf(c, active) {
    const a = (c.fromVersion != null && c.carriedAnchor) ? c.carriedAnchor : c.anchor;
    if (!a || a.space !== 'html-text') return null;
    if (c.fromVersion != null && c.carried !== 'found' && c.carried !== 'text_changed') return null;
    return { id: c.id, quote: a.quote || '', prefix: a.prefix || '', suffix: a.suffix || '', ...(a.position != null && !a.quote ? { position: a.position } : {}), active };
}

/** Bind the panel (`api`: what attachComments lends it) to a preview's marks controller `ctl`; returns { placed, sync(), detach() }. */
export function bindFrameComments(ctl, wrapper, api) {
    const { st } = api;
    let lastKey = '', modeBtn = null;
    const live = () => ctl.frame.isConnected;
    const writable = () => !!(st.data && st.data.canComment && !st.data.locked);
    const composing = () => !!st.composing;
    ctl.on.selection = ({ quote, occurrence, rect }) => {
        if (!live() || composing() || !writable()) return; // an open composer ignores what the frame proposes
        st.frameSel = { space: 'html-text', quote, occurrence };
        api.placeSelButton(rect);
    };
    ctl.on.clear = () => { if (composing()) return; st.frameSel = null; api.hideSelButton(); };
    ctl.on.element = ({ quote, position }) => {
        if (!live() || composing() || !writable()) return;
        setMode('select');
        api.compose({ space: 'html-text', quote, position });
    };
    ctl.on.click = id => { if (!live() || composing()) return; api.fromMark(id); };
    ctl.on.rects = () => { if (!composing()) api.render(); }; // only on a change of what is placed (the controller), never under an open composer: closing it draws the panel again anyway
    ctl.on.mode = m => { syncButton(m); };
    function setMode(m) { ctl.setMode(m); syncButton(m); if (m === 'element') api.drawing?.(); } // a phone's sheet steps aside while a block is chosen
    function syncButton(m) { if (modeBtn) { modeBtn.setAttribute('aria-pressed', String(m === 'element')); modeBtn.classList.toggle('btn-primary', m === 'element'); } }
    function drawButton() {
        if (modeBtn || !wrapper) return;
        modeBtn = document.createElement('button');
        modeBtn.type = 'button'; modeBtn.className = 'btn btn-small ac-element-mode'; modeBtn.textContent = 'Comment on an element';
        modeBtn.setAttribute('aria-pressed', 'false');
        modeBtn.title = 'Click a heading, paragraph, table cell or picture in the preview to comment on it. Esc leaves.';
        modeBtn.addEventListener('click', () => setMode(ctl.mode === 'element' ? 'select' : 'element'));
        const bar = wrapper.querySelector('.artifact-scripts-bar') || wrapper.querySelector('.artifact-linked-notice');
        if (bar) bar.append(modeBtn); else wrapper.insertBefore(modeBtn, ctl.frame);
    }
    const onKey = e => { if (e.key === 'Escape' && ctl.mode === 'element' && live()) { e.preventDefault(); e.stopPropagation(); setMode('select'); } }; // first: Esc leaves the mode, it does not close the viewer
    window.addEventListener('keydown', onKey, true);
    return {
        get placed() { return live() ? ctl.placed : new Set(); },
        show: id => ctl.show(id),
        sync() {
            if (!live()) return;
            if (writable()) drawButton();
            if (modeBtn) modeBtn.hidden = !writable();
            const marks = [];
            if (st.data) for (const { c } of api.threads()) { if (c.deleted || c.resolved || api.groupOf(c) !== 'main') continue; const k = markOf(c, st.active === c.id); if (k) marks.push(k); }
            const key = JSON.stringify(marks);
            if (key === lastKey) return;
            lastKey = key;
            ctl.setMarks(marks);
        },
        detach() { window.removeEventListener('keydown', onKey, true); ctl.on = {}; if (ctl.mode === 'element') ctl.setMode('select'); modeBtn?.remove(); modeBtn = null; },
    };
}
