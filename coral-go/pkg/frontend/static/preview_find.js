// In-page find for open markdown previews (Cmd/Ctrl+F, task #26878).
// Lazy-loaded on first use; uses CSS Custom Highlight API so markdown DOM and
// comment highlights are never mutated. Mounts in normal flex flow above the
// preview body so the first line is never covered (at 1280 or 390).
import { debounce } from './debounce.js';
import { platform } from './platform/detect.js';

const MAX_MATCHES = 2000;
const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY',
    'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL', 'BR',
]);

let bar = null;
let findStyles = null;
let target = null; // { host, content, before, scroll, md }
let ranges = [];
let current = -1;
let lastQuery = '';
let observer = null;
let wiredEvents = false;

const isVisible = el => {
    if (!el || !el.isConnected || el.hidden) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
};

function resolveTarget(mdEl) {
    if (!mdEl || !mdEl.isConnected) return null;
    const av = mdEl.closest('#artifact-viewer');
    if (av && !av.hidden) {
        return {
            host: av,
            content: av.querySelector('.artifact-viewer-content'),
            before: av.querySelector('.artifact-viewer-main'),
            scroll: av.querySelector('.artifact-viewer-body'),
            md: mdEl,
        };
    }
    const pp = mdEl.closest('#preview-pane');
    if (isVisible(pp)) {
        return {
            host: pp,
            content: pp,
            before: document.getElementById('preview-main'),
            scroll: document.getElementById('preview-body'),
            md: mdEl,
        };
    }
    const scroll = mdEl.parentElement;
    if (!scroll || !scroll.parentElement) return null;
    return {
        host: scroll.parentElement,
        content: scroll.parentElement,
        before: scroll,
        scroll,
        md: mdEl,
    };
}

function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.className = 'preview-find-bar';
    bar.hidden = true;
    bar.setAttribute('role', 'search');
    bar.innerHTML = `<input type="text" class="field field-dense preview-find-input" placeholder="Find in preview" aria-label="Find in preview" spellcheck="false">`
        + `<span class="preview-find-count" aria-live="polite"></span>`
        + `<span class="preview-find-actions">`
        + `<button type="button" class="btn btn-icon btn-quiet btn-small preview-find-prev" title="Previous match (Shift+Enter)" aria-label="Previous match"><span class="material-icons" aria-hidden="true">keyboard_arrow_up</span></button>`
        + `<button type="button" class="btn btn-icon btn-quiet btn-small preview-find-next" title="Next match (Enter)" aria-label="Next match"><span class="material-icons" aria-hidden="true">keyboard_arrow_down</span></button>`
        + `<button type="button" class="btn btn-icon btn-quiet btn-small preview-find-close" title="Close (Esc)" aria-label="Close find"><span class="material-icons" aria-hidden="true">close</span></button>`
        + `</span>`;
    const input = bar.querySelector('.preview-find-input');
    const onInput = () => {
        if (input.value === lastQuery && bar && !bar.hidden) return;
        lastQuery = input.value;
        runSearch(true);
    };
    input.addEventListener('input', onInput);
    input.addEventListener('keyup', onInput); // WKWebView fallback (platform.capabilities.inputEvents)
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            step(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closePreviewFind(true);
        }
    });
    bar.querySelector('.preview-find-prev').addEventListener('click', () => step(-1));
    bar.querySelector('.preview-find-next').addEventListener('click', () => step(1));
    bar.querySelector('.preview-find-close').addEventListener('click', () => closePreviewFind(true));
    if (!wiredEvents) {
        wiredEvents = true;
        window.addEventListener('hashchange', () => closePreviewFind(false));
        document.addEventListener('coral:artifact-viewer-closed', () => {
            if (target?.host?.id === 'artifact-viewer') closePreviewFind(false);
        });
    }
    return bar;
}

function mountBar(t) {
    const el = ensureBar();
    if (t.before && t.before.parentElement === t.content) {
        if (el.parentElement !== t.content || el.nextElementSibling !== t.before) {
            t.content.insertBefore(el, t.before);
        }
    } else if (t.content) {
        if (el.parentElement !== t.content) t.content.prepend(el);
    }
}

function nearestBlock(node, root) {
    let el = node.parentElement;
    while (el && el !== root) {
        if (BLOCK_TAGS.has(el.tagName)) return el;
        el = el.parentElement;
    }
    return root;
}

function collectRanges(md, query) {
    const out = [];
    if (!md || !query) return out;
    const needle = query.toLowerCase();
    const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT, {
        acceptNode(n) {
            if (!n.nodeValue) return NodeFilter.FILTER_REJECT;
            const p = n.parentElement;
            if (!p) return NodeFilter.FILTER_REJECT;
            if (p.closest('script, style, noscript, template, [hidden], .sr-only, button')) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    // Group text nodes by nearest block container so inline formatting (**bold** word) matches
    // without merging text across separate paragraphs, list items, or table cells.
    const groups = [];
    let curBlock = null;
    let curGroup = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const blk = nearestBlock(n, md);
        if (blk !== curBlock) {
            curBlock = blk;
            curGroup = { nodes: [], offsets: [], text: '' };
            groups.push(curGroup);
        }
        curGroup.offsets.push(curGroup.text.length);
        curGroup.nodes.push(n);
        curGroup.text += n.nodeValue;
    }
    for (const g of groups) {
        if (out.length >= MAX_MATCHES) break;
        const hay = g.text.toLowerCase();
        for (let idx = hay.indexOf(needle); idx !== -1 && out.length < MAX_MATCHES; idx = hay.indexOf(needle, idx + needle.length)) {
            const end = idx + needle.length;
            let sIdx = g.offsets.length - 1;
            while (sIdx > 0 && g.offsets[sIdx] > idx) sIdx--;
            let eIdx = g.offsets.length - 1;
            while (eIdx > 0 && g.offsets[eIdx] >= end) eIdx--;
            const r = document.createRange();
            r.setStart(g.nodes[sIdx], idx - g.offsets[sIdx]);
            r.setEnd(g.nodes[eIdx], end - g.offsets[eIdx]);
            out.push(r);
        }
    }
    return out;
}

function paint() {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    CSS.highlights.delete('preview-find');
    CSS.highlights.delete('preview-find-current');
    if (!ranges.length) return;
    CSS.highlights.set('preview-find', new Highlight(...ranges));
    if (current >= 0) CSS.highlights.set('preview-find-current', new Highlight(ranges[current]));
}

function updateCount(query) {
    if (!bar) return;
    const count = bar.querySelector('.preview-find-count');
    if (!query) count.textContent = '';
    else if (!ranges.length) count.textContent = 'No results';
    else count.textContent = `${current + 1} of ${ranges.length}${ranges.length >= MAX_MATCHES ? '+' : ''}`;
    bar.classList.toggle('no-results', !!query && !ranges.length);
}

function reveal(range) {
    const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    if (!el) return;
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    const scroll = target?.scroll;
    const rect = range.getBoundingClientRect();
    if (scroll && rect.height > 0) {
        const box = scroll.getBoundingClientRect();
        if (rect.top < box.top + 8 || rect.bottom > box.bottom - 8) {
            scroll.scrollTop += (rect.top + rect.height / 2) - (box.top + box.height / 2);
        }
    } else {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
}

function currentMarkdown() {
    if (!target || !target.scroll || !target.scroll.isConnected) return null;
    if (!isVisible(target.host)) return null;
    const md = target.md.isConnected ? target.md : target.scroll.querySelector('.preview-pane-markdown');
    if (!isVisible(md)) return null;
    target.md = md;
    return md;
}

function runSearch(jump) {
    if (!bar || bar.hidden) return;
    const md = currentMarkdown();
    if (!md) { closePreviewFind(false); return; }
    const query = bar.querySelector('.preview-find-input').value;
    const prev = current >= 0 ? ranges[current] : null;
    ranges = collectRanges(md, query);
    if (!ranges.length) current = -1;
    else if (jump || !prev) current = 0;
    else {
        const idx = ranges.findIndex(r => r.startContainer === prev.startContainer && r.startOffset === prev.startOffset);
        current = idx >= 0 ? idx : Math.min(current, ranges.length - 1);
    }
    paint();
    updateCount(query);
    if (jump && current >= 0) reveal(ranges[current]);
}

function step(dir) {
    if (!bar || bar.hidden || !ranges.length) return false;
    current = (current + dir + ranges.length) % ranges.length;
    paint();
    updateCount(bar.querySelector('.preview-find-input').value);
    reveal(ranges[current]);
    return true;
}

function chatIsVisible() {
    for (const id of ['live-history-messages', 'history-messages']) {
        const c = document.getElementById(id);
        if (c && c.offsetParent !== null) return true;
    }
    return false;
}

function activeMarkdownPreview() {
    const av = document.getElementById('artifact-viewer');
    if (av && !av.hidden) {
        const md = av.querySelector('.artifact-viewer-body .preview-pane-markdown');
        return isVisible(md) ? md : null;
    }
    const pp = document.getElementById('preview-pane');
    const md = isVisible(pp) && pp.querySelector('#preview-body .preview-pane-markdown');
    if (isVisible(md)) {
        const ae = document.activeElement;
        const inChat = ae && (document.getElementById('live-history-messages')?.contains(ae) || document.getElementById('command-pane')?.contains(ae));
        if ((ae && pp.contains(ae)) || pp.classList.contains('preview-maximised') || pp.classList.contains('preview-phone-full') || !chatIsVisible() || (window.__CORAL_APP__ && !inChat)) {
            return md;
        }
    }
    const ae = document.activeElement;
    const inline = ae?.closest?.('.preview-pane-markdown') || (window.__CORAL_APP__ && document.querySelector('.preview-pane-markdown'));
    return isVisible(inline) ? inline : null;
}

function openPreviewFind(mdEl) {
    const t = resolveTarget(mdEl);
    if (!t || !t.content) return false;
    // Re-enable the loaded sheet synchronously on repeat searches. Global
    // highlights slow later reviews, so disable them while Find is closed.
    if (!findStyles) {
        findStyles = document.createElement('link');
        findStyles.rel = 'stylesheet';
        findStyles.href = new URL('./css/preview_find.css', import.meta.url).href;
        document.head.appendChild(findStyles);
    } else findStyles.disabled = false;
    target = t;
    mountBar(t);
    bar.hidden = false;
    const input = bar.querySelector('.preview-find-input');
    const sel = String(window.getSelection() || '').trim();
    if (sel && sel.length < 200 && !sel.includes('\n')) input.value = sel;
    lastQuery = input.value;
    input.focus({ preventScroll: true });
    input.select();
    if (!observer) {
        const refresh = debounce(() => runSearch(false), 200);
        observer = new MutationObserver(() => {
            // The last side tab hides the pane. Release Find before the next
            // paint instead of waiting for the debounced content search.
            if (target?.host?.id === 'preview-pane' && target.host.style.display === 'none') closePreviewFind(false);
            else refresh();
        });
    }
    observer.disconnect();
    if (t.host.id === 'preview-pane') observer.observe(t.host, { attributes: true, attributeFilter: ['style'] });
    if (t.scroll) observer.observe(t.scroll, { childList: true, subtree: true, characterData: true });
    runSearch(true);
    return true;
}

function onFind(dir) {
    if (dir) return stepIfOpen(dir);
    const md = activeMarkdownPreview();
    if (!md) return false;
    openPreviewFind(md);
    return true;
}

window.__coralFind = {
    open: () => onFind(0) || (document.getElementById('artifact-viewer')?.hidden !== false && typeof window.toggleChatFind === 'function' && (window.toggleChatFind(), true)),
    step: dir => onFind(dir),
};

document.addEventListener('keydown', e => {
    const mod = platform.isMacOS ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'f' && !e.shiftKey) {
        if (e.target.closest?.('#xterm-container')) return;
        const md = activeMarkdownPreview();
        if (md) {
            e.preventDefault();
            e.stopImmediatePropagation();
            openPreviewFind(md);
        }
    } else if (k === 'g' && stepIfOpen(e.shiftKey ? -1 : 1)) {
        e.preventDefault();
        e.stopImmediatePropagation();
    }
}, true);

function closePreviewFind(restoreFocus = false) {
    const wasOpen = !!(bar && !bar.hidden);
    const prevHost = target?.host;
    if (bar) bar.hidden = true;
    if (findStyles?.sheet) findStyles.disabled = true;
    else { // Retry an interrupted or failed first load on the next search.
        findStyles?.remove();
        findStyles = null;
    }
    ranges = [];
    current = -1;
    lastQuery = '';
    if (observer) observer.disconnect();
    if (typeof CSS !== 'undefined' && CSS.highlights) {
        CSS.highlights.delete('preview-find');
        CSS.highlights.delete('preview-find-current');
    }
    target = null;
    if (wasOpen && restoreFocus && prevHost && !prevHost.hidden) {
        const back = prevHost.querySelector('.artifact-viewer-close') || prevHost.querySelector('.preview-tab.active');
        back?.focus({ preventScroll: true });
    }
    return wasOpen;
}

export function closeIfOpen(scopeEl) {
    if (!bar || bar.hidden) return false;
    if (scopeEl && target && target.host !== scopeEl && !scopeEl.contains(bar)) return false;
    return closePreviewFind(true);
}

function stepIfOpen(dir) {
    if (!bar || bar.hidden) return false;
    return step(dir) || true;
}
