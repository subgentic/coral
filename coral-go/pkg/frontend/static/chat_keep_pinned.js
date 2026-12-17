/* The chat's pin to the bottom and its autoScroll (moved out of app_wiring.js and off the start path, task #24120). */
import { state } from './state.js';
import { noteUnseenChat, syncJumpToLatest } from './chat_jump_latest.js';

/* A new reply taller than the pane stops at its first line (task #27265): the chat that follows the bottom jumped up to 3000 px in one frame to the end of it. The reader scrolls
 * down to read on, and the jump control shows with its dot. A shorter reply is followed as before; one that grows past the pane while it is written stops the same way, for the
 * first seconds after it arrived. The replies on screen when this agent's chat is first pinned are the reader's, not new. */
const NEW_REPLY_MS = 10000;
function pinChat(c) {
    const rows = c.querySelectorAll(':scope > .chat-bubble.assistant:not(.commentary)'), r = rows[rows.length - 1], sid = state.currentSession?.session_id;
    if (c._tallFor !== sid) { c._tallFor = sid; for (const x of c.children) x._tallDone = x._tallSeen = true; }
    const fresh = [...c.children].filter(x => !x._tallSeen);
    for (const x of fresh) x._tallSeen = true;
    if (fresh.length > 5) for (const x of fresh) x._tallDone = true; // a whole chat drawn at once is not a new reply
    if (r && !r._tallDone) {
        r._tallAt ??= performance.now();
        if (performance.now() - r._tallAt > NEW_REPLY_MS) r._tallDone = true;
        else if (r.offsetHeight > c.clientHeight) {
            r._tallDone = true; state.autoScroll = false;
            c.scrollTop += r.getBoundingClientRect().top - c.getBoundingClientRect().top;
            noteUnseenChat([{ type: 'assistant' }]); // the end of the reply is unread: the button shows, with its dot
            syncJumpToLatest();
            return;
        }
    }
    c.scrollTop = c.scrollHeight;
}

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
