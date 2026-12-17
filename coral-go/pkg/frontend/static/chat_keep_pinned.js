/* The chat's pin to the bottom and its autoScroll (moved out of app_wiring.js and off the start path, task #24120). */
import { state } from './state.js';
import { pinChat } from './chat_jump_latest.js';

/** A chat pinned to the bottom stays there when a row of it changes height after it was drawn (#10851): an image that loads late, a block that is restyled, the needs-input card, a pending row. Every row is watched, and the pane itself;
 *  a reader who has scrolled up is not touched (the browser's own scroll anchoring holds their place). Only moving up unpins: growth's scroll event comes before the pin (#24120); any move up does (#26640). */
export function keepChatPinned(container) {
    let top = 0;
    container.addEventListener("scroll", () => {
        const { scrollTop, scrollHeight, clientHeight } = container, dist = scrollHeight - scrollTop - clientHeight;
        // Any move up unpins at once, however small (a trackpad's few pixels, an arrow key): within 50 px of the bottom it stayed pinned and the next row snapped the
        // reader back down (task #26640). A move up that ends on the bottom is the browser pulling the view back as the chat got shorter: still pinned.
        // Moving down to within 50 px of the bottom pins again (a scroll event that did not move, such as the browser's own after a script's scroll, changes nothing).
        if (scrollTop < top - 1) state.autoScroll = dist <= 1;
        else if (dist <= 1 || scrollTop > top + 1 && dist < 50) state.autoScroll = true;
        top = scrollTop;
    });
    if (typeof ResizeObserver === 'undefined') return;
    const pin = () => { if (state.autoScroll) pinChat(container); top = container.scrollTop; };
    const ro = new ResizeObserver(pin);
    ro.observe(container);
    for (const row of container.children) ro.observe(row);
    new MutationObserver(changes => { for (const c of changes) for (const n of c.addedNodes) if (n.nodeType === 1) ro.observe(n); pin(); }).observe(container, { childList: true });
}
