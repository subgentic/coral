/* The chat's pin to the bottom and its autoScroll (moved out of app_wiring.js and off the start path, task #24120). */
import { state } from './state.js';

/** A chat pinned to the bottom stays there when a row of it changes height after it was drawn (#10851): an image that loads late, a block that is restyled, the needs-input card, a pending row. Every row is watched, and the pane itself;
 *  a reader who has scrolled up is not touched (the browser's own scroll anchoring holds their place). Only moving up unpins: growth's scroll event comes before the pin (#24120). */
export function keepChatPinned(container) {
    let top = 0;
    container.addEventListener("scroll", () => {
        const { scrollTop, scrollHeight, clientHeight } = container;
        state.autoScroll = (scrollHeight - scrollTop - clientHeight) < 50 || state.autoScroll && scrollTop >= top - 1;
        top = scrollTop;
    });
    if (typeof ResizeObserver === 'undefined') return;
    const pin = () => { if (state.autoScroll) container.scrollTop = container.scrollHeight; top = container.scrollTop; };
    const ro = new ResizeObserver(pin);
    ro.observe(container);
    for (const row of container.children) ro.observe(row);
    new MutationObserver(changes => { for (const c of changes) for (const n of c.addedNodes) if (n.nodeType === 1) ro.observe(n); pin(); }).observe(container, { childList: true });
}
