/* Comments on a place in an HTML file's preview (#622, the approved note revision 4, sections 3 and 4). Not on the start path: the preview
 * loads it through importOnce when the single-artifact viewer draws an HTML file.
 *
 * The plain preview is the marks host (/static/artifact_marks_host.html: the file's own scripts never run there, Coral's marking script does,
 * by its nonce). The dashboard hands it the file, cleaned (preview_doc.js), and the marking script below, as text, ONCE; the host writes both
 * into its child frame and relays coral-marks-* messages, each rebuilt from checked fields. The parent side here checks them again: the
 * frame, the opaque origin, the channel of this load, at most 20 a second, sizes capped, numbers finite, control characters gone. Nothing from
 * a message is used as HTML, a URL or a selector. A quote is only ever a proposal: the server checks it against the file, and the person sees
 * it in the composer before it is saved. */

import { importOnce } from './import_once.js';

const HOST_URL = '/static/artifact_marks_host.html';
const MAX_QUOTE_BYTES = 2048; // the server's limit on a quote (maxCommentQuote)
const RATE = 20; // messages a second from the frame
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g; // a quote keeps its line ends (the rendered text has them), nothing else of the kind

/* The marking script. It runs FIRST in the preview's child frame, as text (its source is sent, not a reference), so it uses nothing outside
 * itself. It keeps its own references to what it uses, taken before the file is parsed: with the file's scripts on, a page that breaks them
 * gets no marks, nothing worse. The rendered text follows the server's rules (artifact_html_text.go): the same text, the same blocks, so a
 * quote's occurrence and a block's position mean the same place on both sides. It never contains a closing script tag (the host refuses one). */
function coralMarksChild(channel) {
    'use strict';
    var W = window, D = document, P = W.parent, send, getSel, createRange, highlights, HighlightC, setT, clearT, caretPos, caretRange, MO, CSSSheet;
    try {
        send = P.postMessage.bind(P); getSel = W.getSelection.bind(W); createRange = D.createRange.bind(D);
        highlights = W.CSS && W.CSS.highlights; HighlightC = W.Highlight; setT = W.setTimeout.bind(W); clearT = W.clearTimeout.bind(W);
        caretPos = D.caretPositionFromPoint ? D.caretPositionFromPoint.bind(D) : null; caretRange = D.caretRangeFromPoint ? D.caretRangeFromPoint.bind(D) : null;
        MO = W.MutationObserver; CSSSheet = W.CSSStyleSheet;
    } catch (e) { return; }
    function up(m) { m.channel = channel; try { send(m, '*'); } catch (e) { /* nothing to say it to */ } }
    var SKIP = {}, BLOCK = {}, COMMENTABLE = {};
    'script style template title link meta noscript iframe frame frameset object embed noembed noframes'.split(' ').forEach(function (t) { SKIP[t] = 1; });
    ('address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ' +
        'ol p pre section table ul tr td th caption thead tbody tfoot summary img').split(' ').forEach(function (t) { BLOCK[t] = 1; });
    'h1 h2 h3 h4 h5 h6 p li tr td th figure img pre blockquote'.split(' ').forEach(function (t) { COMMENTABLE[t] = 1; });
    var overlay = null, mode = 'select', idx = null, marks = [], ranges = {}, sent = false, timer = 0, touchPending = null;

    // The rendered text: for each of its characters, the text node and the index in it it came from (a collapsed space: the first white
    // space of its run; a line end: the last character before it), and the commentable blocks with their run of the text.
    function build() {
        var text = [], nodes = [], at = [], blocks = [], byEl = new Map(), space = false, mid = false, len = 0, textEnd = 0, wsN = null, wsI = 0, lastN = null, lastI = 0;
        function push(c, n, i) { text.push(c); nodes.push(n); at.push(i); len++; }
        function endLine() { space = false; if (mid) { push('\n', lastN, lastI); mid = false; } }
        function textNode(n) {
            var s = n.data;
            for (var i = 0; i < s.length; i++) {
                var c = s.charCodeAt(i);
                if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) { if (!space) { space = true; wsN = n; wsI = i; } continue; }
                if (space && mid) push(' ', wsN, wsI);
                space = false; mid = true;
                push(s[i], n, i); lastN = n; lastI = i; textEnd = len;
            }
        }
        function walk(e, depth) {
            if (e === overlay || depth > 512) return;
            var t = e.localName;
            if (SKIP[t]) return;
            if (t === 'br') { endLine(); return; }
            var block = BLOCK[t] === 1, b = -1;
            if (block) { endLine(); if (COMMENTABLE[t]) { b = blocks.length; blocks.push({ el: e, start: len, end: len }); byEl.set(e, b); } }
            for (var c = e.firstChild; c; c = c.nextSibling) { if (c.nodeType === 3) textNode(c); else if (c.nodeType === 1) walk(c, depth + 1); }
            if (block) { if (b >= 0) blocks[b].end = Math.max(textEnd, blocks[b].start); endLine(); }
        }
        if (D.documentElement) walk(D.documentElement, 0);
        return { text: text.join(''), nodes: nodes, at: at, blocks: blocks, byEl: byEl };
    }
    function index() { if (!idx) idx = build(); return idx; }
    if (MO) try { new MO(function () { idx = null; }).observe(D, { childList: true, subtree: true, characterData: true }); } catch (e) { /* rebuilt each time instead */ }

    function box(r) { return { x: r.left, y: r.top, w: r.width, h: r.height }; }
    function blockText(ix, b) { return ix.text.slice(ix.blocks[b].start, ix.blocks[b].end).replace(/\n+$/, ''); }
    function utf8Cut(s, n) { // at most n bytes of s, cut on a character
        var bytes = 0;
        for (var i = 0; i < s.length; i++) {
            var c = s.charCodeAt(i), w = c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xd800 && c <= 0xdbff) ? 4 : 3;
            if (bytes + w > n) return s.slice(0, i);
            bytes += w; if (w === 4) i++;
        }
        return s;
    }
    function occurrenceBefore(text, q, s) { // copies of q that start before s, overlapping ones too (the server's nthIndex)
        var k = 0, from = 0;
        for (;;) { var i = text.indexOf(q, from); if (i < 0 || i >= s || k > 100000) return k; k++; from = i + 1; }
    }
    function isWS(c) { return c === ' ' || c === '\n'; }

    // ── a selection: its text and which copy of it it is
    function selectionMessage() {
        var sel = getSel();
        if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
        var r = sel.getRangeAt(0), ix = index(), n = ix.nodes.length;
        function first(after) { // the first character of the text that is in the range (after=false), or after it (true)
            var lo = 0, hi = n;
            while (lo < hi) { var mid = (lo + hi) >> 1, c; try { c = r.comparePoint(ix.nodes[mid], ix.at[mid]); } catch (e) { c = -1; } if (after ? c > 0 : c >= 0) hi = mid; else lo = mid + 1; }
            return lo;
        }
        var s = first(false), e = first(true);
        while (s < e && isWS(ix.text[s])) s++;
        while (e > s && isWS(ix.text[e - 1])) e--;
        if (e <= s) return null;
        var q = utf8Cut(ix.text.slice(s, e), 2048);
        if (!q) return null;
        return { type: 'coral-marks-selection', quote: q, occurrence: occurrenceBefore(ix.text, q, s), rect: box(r.getBoundingClientRect()) };
    }
    function selectionChanged() {
        if (mode !== 'select') return;
        var m = selectionMessage();
        if (m) { sent = true; up(m); } else if (sent) { sent = false; up({ type: 'coral-marks-clear' }); }
    }
    D.addEventListener('selectionchange', function () { clearT(timer); timer = setT(selectionChanged, 150); });

    // ── element mode: the block under the pointer is outlined; a click (on a touch screen, a second tap) comments on it
    function blockOf(t) { var ix = index(); for (var e = t; e && e.nodeType === 1; e = e.parentNode) { var b = ix.byEl.get(e); if (b !== undefined) return b; } return -1; }
    function outline(b) {
        if (!overlay) { overlay = D.createElement('div'); overlay.style.cssText = 'position:fixed;pointer-events:none;outline:2px solid #2563eb;outline-offset:1px;border-radius:2px;z-index:2147483647;display:none'; D.documentElement.appendChild(overlay); }
        if (b < 0) { overlay.style.display = 'none'; return; } // display-ok: in the file's own document (no dom_write.js there), and its CSS could undo a hidden attribute
        var r = index().blocks[b].el.getBoundingClientRect();
        overlay.style.left = r.left + 'px'; overlay.style.top = r.top + 'px'; overlay.style.width = r.width + 'px'; overlay.style.height = r.height + 'px'; overlay.style.display = 'block'; // display-ok: as above
    }
    function elementMessage(b) {
        var ix = index();
        return { type: 'coral-marks-element', quote: utf8Cut(blockText(ix, b), 2048), position: b, rect: box(ix.blocks[b].el.getBoundingClientRect()) }; // a long block's first 2 KB, as the server cuts it
    }
    D.addEventListener('mousemove', function (e) { if (mode === 'element' && !touchPending) outline(blockOf(e.target)); }, true);
    D.addEventListener('pointerdown', function (e) {
        if (mode !== 'element' || e.pointerType !== 'touch') return;
        var b = blockOf(e.target);
        e.preventDefault();
        if (b >= 0 && touchPending === b) { touchPending = null; outline(-1); up(elementMessage(b)); return; }
        touchPending = b; outline(b);
    }, true);
    D.addEventListener('click', function (e) {
        if (mode === 'element') {
            e.preventDefault(); e.stopPropagation();
            if (e.pointerType === 'touch' || touchPending !== null) return;
            var b = blockOf(e.target);
            if (b >= 0) up(elementMessage(b));
            return;
        }
        var sel = getSel();
        if (sel && !sel.isCollapsed) return;
        var id = markAt(e.clientX, e.clientY, e.target);
        if (id) up({ type: 'coral-marks-click', id: id });
    }, true);
    D.addEventListener('keydown', function (e) { if (e.key === 'Escape' && mode === 'element') { setMode('select'); up({ type: 'coral-marks-clear' }); } }, true);
    // A link never leaves the preview (Security, #622 step 3a review 3): its navigation is cancelled after the file's own handlers have had it (they may cancel it themselves), and a
    // #fragment link scrolls here, where the browser would resolve it against the host page's address and blank the preview.
    W.addEventListener('click', function (e) {
        if (e.defaultPrevented || mode === 'element') return;
        var t = e.target, a = null;
        while (t && t !== D) { var n = t.localName; if ((n === 'a' || n === 'area') && t.getAttribute) { a = t; break; } t = t.parentNode; }
        if (!a) return;
        var href = a.getAttribute('href');
        if (href === null && a.getAttributeNS) href = a.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        if (href === null) return;
        href = href.trim();
        if (/^javascript:/i.test(href)) return; // runs in place with the file's scripts on (and is refused by the policy with them off): never a navigation
        e.preventDefault();
        if (href.charAt(0) !== '#') return;
        var id = href.slice(1);
        try { id = decodeURIComponent(id); } catch (err) { /* as written */ }
        if (!id || id.toLowerCase() === 'top') { W.scrollTo(0, 0); return; }
        var to = D.getElementById(id) || D.getElementsByName(id)[0];
        if (to && to.scrollIntoView) to.scrollIntoView();
    }, false);
    function setMode(m) { mode = m; touchPending = null; if (overlay) outline(-1); if (D.documentElement) D.documentElement.style.cursor = m === 'element' ? 'pointer' : ''; }

    // ── marks: the open comments' places, lit with the CSS Custom Highlight API (the page's DOM is not changed)
    function findQuote(text, k) { // one copy, or the one copy whose context matches longest (marks only: a running page may have changed text near it)
        var at = [], from = 0;
        for (;;) { var i = text.indexOf(k.quote, from); if (i < 0) break; at.push(i); if (at.length > 64) break; from = i + 1; }
        if (at.length === 1) return at[0];
        var best = -1, bestScore = 0, tie = false;
        for (var j = 0; j < at.length; j++) {
            var p = at[j], e = p + k.quote.length, a = 0, b = 0;
            while (a < k.prefix.length && a < p && text[p - 1 - a] === k.prefix[k.prefix.length - 1 - a]) a++;
            while (b < k.suffix.length && e + b < text.length && text[e + b] === k.suffix[b]) b++;
            if (a + b > bestScore) { best = p; bestScore = a + b; tie = false; } else if (a + b === bestScore && bestScore > 0) tie = true;
        }
        return tie ? -1 : best;
    }
    function rangeOf(ix, k) {
        var r = createRange();
        if (!k.quote) { // a block with no text of its own (a picture): its position
            if (k.position == null || k.position >= ix.blocks.length) return null;
            r.selectNode(ix.blocks[k.position].el); return r;
        }
        var s = findQuote(ix.text, k);
        if (s < 0) return null;
        var e = s + k.quote.length - 1;
        r.setStart(ix.nodes[s], ix.at[s]); r.setEnd(ix.nodes[e], ix.at[e] + 1);
        return r;
    }
    var sheet = null;
    function paint() {
        if (!highlights || typeof HighlightC !== 'function') return;
        if (!sheet && CSSSheet) {
            try { sheet = new CSSSheet(); sheet.replaceSync('::highlight(coral-mark){background-color:rgba(250,204,21,.35)}::highlight(coral-mark-active){background-color:rgba(245,158,11,.55)}::highlight(coral-mark-flash){background-color:rgba(234,88,12,.7)}'); D.adoptedStyleSheets = D.adoptedStyleSheets.concat([sheet]); } catch (e) { sheet = null; }
        }
        var all = [], active = [];
        for (var i = 0; i < marks.length; i++) { var r = ranges[marks[i].id]; if (!r) continue; all.push(r); if (marks[i].active) active.push(r); }
        highlights.delete('coral-mark'); highlights.delete('coral-mark-active');
        if (all.length) highlights.set('coral-mark', new HighlightC(...all));
        if (active.length) highlights.set('coral-mark-active', new HighlightC(...active));
    }
    function setMarks(list) {
        marks = list; ranges = {};
        var ix = index(), out = [];
        for (var i = 0; i < marks.length; i++) {
            var r = null;
            try { r = rangeOf(ix, marks[i]); } catch (e) { r = null; }
            if (r) ranges[marks[i].id] = r;
            out.push({ id: marks[i].id, placed: !!r, rect: r ? box(r.getBoundingClientRect()) : null });
        }
        try { paint(); } catch (e) { /* no marks, the outline still lists each comment */ }
        up({ type: 'coral-marks-rects', rects: out });
    }
    function markAt(x, y, target) {
        var node = null, off = 0;
        if (caretPos) { var p = caretPos(x, y); if (p) { node = p.offsetNode; off = p.offset; } } else if (caretRange) { var cr = caretRange(x, y); if (cr) { node = cr.startContainer; off = cr.startOffset; } }
        for (var i = 0; i < marks.length; i++) {
            var r = ranges[marks[i].id]; if (!r) continue;
            try { if ((node && r.isPointInRange(node, off)) || (!marks[i].quote && r.intersectsNode(target))) return marks[i].id; } catch (e) { /* a range gone with its nodes */ }
        }
        return 0;
    }
    var flashT = 0;
    function show(id) {
        var r = ranges[id]; if (!r) return;
        var n = r.startContainer, el = n.nodeType === 1 ? (r.startOffset < n.childNodes.length ? n.childNodes[r.startOffset] : n) : n.parentElement;
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
        if (!highlights || typeof HighlightC !== 'function') return;
        highlights.set('coral-mark-flash', new HighlightC(r));
        clearT(flashT); flashT = setT(function () { highlights.delete('coral-mark-flash'); }, 1200);
    }
    W.addEventListener('message', function (e) {
        var m = e.data;
        if (e.source !== P || !m || typeof m !== 'object' || m.channel !== channel) return;
        if (m.type === 'coral-marks-set' && Array.isArray(m.marks)) { if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', function () { setMarks(m.marks); }); else setMarks(m.marks); }
        else if (m.type === 'coral-marks-show') show(m.id);
        else if (m.type === 'coral-marks-mode' && (m.mode === 'select' || m.mode === 'element')) setMode(m.mode);
    });
    function hello() { up({ type: 'coral-marks-hello' }); }
    if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', hello); else hello();
}

const finiteRect = (r, frame) => {
    if (!r || typeof r !== 'object') return null;
    const v = [r.x, r.y, r.w, r.h];
    if (!v.every(n => typeof n === 'number' && Number.isFinite(n))) return null;
    const b = frame.getBoundingClientRect(), clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
    const x = clamp(r.x, 0, b.width), y = clamp(r.y, 0, b.height);
    return { left: b.left + x, top: b.top + y, right: b.left + clamp(r.x + r.w, x, b.width), bottom: b.top + clamp(r.y + r.h, y, b.height) };
};
const wholeNumber = (n, hi) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= hi ? n : null;
function utf8Cut(s, n) {
    const bytes = new TextEncoder().encode(s);
    if (bytes.length <= n) return s;
    return new TextDecoder().decode(bytes.subarray(0, n)).replace(/�$/, '');
}
/** A string from the frame, as plain data: control characters but the line end removed, at most MAX_QUOTE_BYTES. */
export const cleanQuote = s => typeof s === 'string' ? utf8Cut(s.replace(CONTROL, ''), MAX_QUOTE_BYTES) : null;

function randomChannel() {
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

/** The marks of one preview frame: what the comments panel talks to (see mountMarks). `handle(e)` takes a message from the frame's host and
 * says whether it was one of the marks' (the caller handles the rest: host-ready, height...); `load()` is what the host's load message
 * carries; `reset()` is called when the host is loaded again. */
export function createMarksController(frame) {
    const channel = randomChannel(), script = coralMarksChild.toString();
    let hello = false, pending = null, last = null, windowAt = 0, inWindow = 0, sentIds = new Set();
    const ctl = { on: {}, frame, placed: new Set(), mode: 'select' };
    const post = m => { if (frame.contentWindow) frame.contentWindow.postMessage({ ...m, channel }, '*'); };
    // the panel redraws for a change of what is placed at most about once a second; a later change waits for the next second, so the last state is always drawn (Security, #622 step 3b review 4)
    let rectsAt = 0, rectsTimer = 0;
    const placedChanged = () => {
        const wait = rectsAt + 1000 - Date.now();
        if (wait <= 0) { rectsAt = Date.now(); ctl.on.rects?.(ctl.placed); return; }
        if (!rectsTimer) rectsTimer = setTimeout(() => { rectsTimer = 0; if (!frame.isConnected) return; rectsAt = Date.now(); ctl.on.rects?.(ctl.placed); }, wait); // sleep-ok: the redraw cap, not a wait for an event
    };
    ctl.load = () => ({ channel, script });
    ctl.reset = () => { hello = false; ctl.placed = new Set(); ctl.on.rects?.(ctl.placed); pending = last; }; // a new load is marked again when it says hello
    ctl.handle = e => {
        if (e.source !== frame.contentWindow || e.origin !== 'null') return false; // this frame's host, an opaque origin, nothing else
        const m = e.data;
        if (!m || typeof m !== 'object' || typeof m.type !== 'string' || !m.type.startsWith('coral-marks-')) return false;
        if (m.channel !== channel) return true; // a message of an earlier load (it tells stale from current; it is not authentication)
        const now = Date.now(); if (now - windowAt > 1000) { windowAt = now; inWindow = 0; }
        if (++inWindow > RATE) return true;
        switch (m.type) {
        case 'coral-marks-hello': hello = true; if (pending) { post(pending); pending = null; } if (ctl.mode === 'element') post({ type: 'coral-marks-mode', mode: 'element' }); break;
        case 'coral-marks-selection': { const quote = cleanQuote(m.quote), occurrence = wholeNumber(m.occurrence, 100000), rect = finiteRect(m.rect, frame); if (quote && occurrence !== null && rect) ctl.on.selection?.({ quote, occurrence, rect }); break; }
        case 'coral-marks-element': { if (ctl.mode !== 'element') break; // only while the person has element mode on: a file's script cannot open the composer by itself (Security, 3a review 4)
            const quote = cleanQuote(m.quote), position = wholeNumber(m.position, 1000000), rect = finiteRect(m.rect, frame); if (quote !== null && position !== null && rect) ctl.on.element?.({ quote, position, rect }); break; }
        case 'coral-marks-clear': if (ctl.mode === 'element') { ctl.mode = 'select'; ctl.on.mode?.('select'); } ctl.on.clear?.(); break;
        case 'coral-marks-click': { const id = wholeNumber(m.id, Number.MAX_SAFE_INTEGER); if (id && sentIds.has(id)) ctl.on.click?.(id); break; }
        case 'coral-marks-rects': if (Array.isArray(m.rects)) { // the panel hears only a CHANGE of what is placed: a flood of the same rects redraws nothing (Security, 3a review 5)
            const placed = new Set(m.rects.filter(r => r && r.placed === true && sentIds.has(r.id)).map(r => r.id));
            if (placed.size === ctl.placed.size && [...placed].every(id => ctl.placed.has(id))) break;
            ctl.placed = placed; placedChanged(); } break;
        default: break; // unknown types are dropped
        }
        return true;
    };
    ctl.setMarks = marks => {
        sentIds = new Set(marks.map(k => k.id));
        const m = { type: 'coral-marks-set', marks: marks.map(k => ({ id: k.id, quote: k.quote || '', prefix: k.prefix || '', suffix: k.suffix || '', ...(k.position != null ? { position: k.position } : {}), active: !!k.active })) };
        last = m;
        if (hello) post(m); else pending = m;
    };
    ctl.show = id => { if (hello && sentIds.has(id)) post({ type: 'coral-marks-show', id }); };
    ctl.setMode = mode => { if (mode !== 'select' && mode !== 'element') return; ctl.mode = mode; if (hello) post({ type: 'coral-marks-mode', mode }); };
    return ctl;
}

/** Tell the comments panel a preview with marks is drawn: `wrapper.coralMarks` and a bubbling coral-marks-ready event. */
export function announceMarks(wrapper, ctl) {
    wrapper.coralMarks = ctl;
    wrapper.dispatchEvent(new CustomEvent('coral-marks-ready', { bubbles: true }));
}

/** The plain preview of an HTML file with marks: the marks host in `oldFrame`'s place. The controller is what the comments panel talks to:
 * `on.selection({quote, occurrence, rect})`, `on.element({quote, position, rect})`, `on.clear()`, `on.click(id)`, `on.rects(placedIds)`,
 * `on.mode(mode)`; `setMarks([{id, quote, prefix, suffix, position, active}])`, `show(id)`, `setMode('select'|'element')`. */
export async function mountMarks(wrapper, oldFrame, html, name) {
    const { cleanedBody } = await importOnce('./preview_doc.js');
    if (!oldFrame.isConnected) return null; // replaced while the cleaner loaded (a scripted preview drawn meanwhile): a late plain one must not take its place
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-label', `Preview of ${name || 'artifact'}`);
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.className = oldFrame.className;
    const ctl = createMarksController(frame);
    let ready = false, loaded = false;
    const handler = e => {
        if (ctl.handle(e) || e.source !== frame.contentWindow || e.origin !== 'null') return;
        const m = e.data;
        if (!m || typeof m !== 'object') return;
        if (m.type === 'coral-artifact-host-ready') {
            if (ready) { loaded = false; ctl.reset(); } // the host frame was loaded again (a move): hand the file over again
            ready = true;
            if (!loaded) { loaded = true; frame.contentWindow.postMessage({ type: 'coral-artifact-load', html: cleanedBody(html), marks: ctl.load() }, '*'); }
        } else if (m.type === 'coral-artifact-navigated') ctl.reset();
    };
    window.addEventListener('message', handler);
    ctl.detach = () => window.removeEventListener('message', handler);
    frame.coralDetach = ctl.detach;
    frame.src = HOST_URL;
    oldFrame.replaceWith(frame);
    announceMarks(wrapper, ctl);
    return ctl;
}

export const marksChildSource = () => coralMarksChild.toString(); // for the tests: the host refuses a script that closes its element
