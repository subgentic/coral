/* The chat's pin to the bottom and its autoScroll (moved out of app_wiring.js and off the start path, task #24120). */
import { state } from './state.js';

/** A chat pinned to the bottom stays there when a row of it changes height after it was drawn (#10851): an image that loads late, a block that is restyled, the needs-input card, a pending row. Every row is watched, and the pane itself;
 *  for a reader higher up, keep the first visible row at the same offset through zoom and text-size reflows. Only moving up unpins: growth's scroll event comes before the pin (#24120); any move up does (#26640). */
export function keepChatPinned(container) {
    let top = 0, row = null, offset = 0, rowHeight = 0;
    const size = () => window.__coralTextSize?.get();
    let width = window.innerWidth, textSize = size();
    let restoring = false;
    const changing = () => typeof ResizeObserver !== 'undefined' && (width !== window.innerWidth || textSize !== size());
    function remember() {
        if (state.autoScroll || !container.clientHeight) { row = null; return; }
        const edge = container.getBoundingClientRect().top;
        // Walk from the previous row for ordinary scrolling, not from the start of a long chat.
        let el = row?.parentElement === container ? row : container.lastElementChild;
        while (el?.previousElementSibling && (!el.offsetHeight || el.getBoundingClientRect().top > edge)) el = el.previousElementSibling;
        while (el && (!el.offsetHeight || el.getBoundingClientRect().bottom <= edge)) el = el.nextElementSibling;
        row = el;
        if (row) { const r = row.getBoundingClientRect(); offset = r.top - edge; rowHeight = r.height; }
    }
    container.addEventListener("scroll", () => {
        // Zoom can dispatch scroll before ResizeObserver. Do not mistake it for a reader gesture.
        if (restoring || changing()) return;
        const { scrollTop, scrollHeight, clientHeight } = container, dist = scrollHeight - scrollTop - clientHeight;
        // Any move up unpins at once, however small (a trackpad's few pixels, an arrow key): within 50 px of the bottom it stayed pinned and the next row snapped the
        // reader back down (task #26640). A move up that ends on the bottom is the browser pulling the view back as the chat got shorter: still pinned.
        // Moving down to within 50 px of the bottom pins again (a scroll event that did not move, such as the browser's own after a script's scroll, changes nothing).
        if (scrollTop < top - 1) state.autoScroll = dist <= 1;
        else if (dist <= 1 || scrollTop > top + 1 && dist < 50) state.autoScroll = true;
        top = scrollTop;
        remember();
    });
    function align() {
        if (state.autoScroll) container.scrollTop = container.scrollHeight;
        else if (row?.parentElement === container && row.offsetHeight) {
            // a row cut by the top keeps the same share of it above the top, not the same px: turned to landscape a message is shorter and would go off the top (task #27252)
            const r = row.getBoundingClientRect(), off = offset < 0 && rowHeight ? offset * r.height / rowHeight : offset;
            container.scrollTop += r.top - container.getBoundingClientRect().top - off;
        }
        top = container.scrollTop;
    }
    const pin = () => {
        if (!container.clientHeight) return;
        if (changing() || restoring) {
            width = window.innerWidth;
            textSize = size();
            align();
            // Native pageZoom resizes the window directly. WKWebView may defer
            // animation frames and ResizeObserver while the app is occluded.
            if (window._coralAppZoom) return;
            // The browser can still apply its own scroll adjustment after layout.
            if (!restoring) {
                restoring = true;
                requestAnimationFrame(() => {
                    restoring = false;
                    align();
                    remember();
                });
            }
        } else {
            if (state.autoScroll) align();
            remember();
        }
    };
    if (typeof ResizeObserver === 'undefined') return;
    if (window._coralAppZoom) window.addEventListener('resize', pin);
    else {
        // A fixed-width pane may not resize with the viewport. Clear the pending
        // change even when no observed box changes size.
        const check = () => requestAnimationFrame(() => { if (changing()) pin(); });
        window.addEventListener('resize', check);
        window.addEventListener('coral:text-size', check);
    }
    const ro = new ResizeObserver(pin);
    ro.observe(container);
    for (const row of container.children) ro.observe(row);
    new MutationObserver(changes => { for (const c of changes) for (const n of c.addedNodes) if (n.nodeType === 1) ro.observe(n); pin(); }).observe(container, { childList: true });
}
