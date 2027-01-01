/* The chat's pin to the bottom and its autoScroll (moved out of app_wiring.js and off the start path, task #24120). */
import { state } from './state.js';
import { onAgentView } from './agent_view.js';
import { noteUnseenChat, syncJumpToLatest } from './chat_jump_latest.js';

/* A new reply taller than the pane stops at its first line (task #27265): the chat that follows the bottom jumped up to 3000 px in one frame to the end of it. The reader scrolls
 * down to read on, and the jump control shows with its dot. A shorter reply is followed as before; one that grows past the pane while it is written stops the same way, for the
 * first seconds after it arrived. The replies on screen when this agent's chat is first pinned are the reader's, not new. */
const NEW_REPLY_MS = 10000;
/* Every chat change notes the rows that arrived since the last one, whether or not the chat follows the bottom: a reply that came in while the reader read higher up is theirs, not new, when they come back. */
function noteRows(c) {
    const sid = state.currentSession?.session_id;
    if (c._tallFor !== sid) { c._tallFor = sid; for (const x of c.children) x._tallDone = x._tallSeen = true; return; }
    const fresh = [...c.children].filter(x => !x._tallSeen);
    const away = !state.autoScroll || !c.clientHeight || fresh.length > 5; // read higher up, hidden, or a whole chat drawn at once: not a new reply
    for (const x of fresh) { x._tallSeen = true; if (away) x._tallDone = true; }
}
function pinChat(c) {
    const rows = c.querySelectorAll(':scope > .chat-bubble.assistant:not(.commentary)'), r = rows[rows.length - 1];
    if (r && !r._tallDone) {
        r._tallAt ??= performance.now();
        if (performance.now() - r._tallAt > NEW_REPLY_MS) r._tallDone = true;
        else if (r.offsetHeight > c.clientHeight * 1.5) { // well past the pane: a reply a little taller than it unpinned a reader who never scrolled (#30635)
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
 *  for a reader higher up, keep the first visible row at the same offset through zoom and text-size reflows. Only moving up unpins: growth's scroll event comes before the pin (#24120); any move up does (#26640). */
export function keepChatPinned(container) {
    let top = 0, row = null, offset = 0, rowHeight = 0;
    const place = readingPlace(container);
    // Root text can change independently of the Settings control.
    const size = () => getComputedStyle(document.documentElement).fontSize;
    const landscape = () => window.innerWidth > window.innerHeight;
    let wide = landscape(), rotating = false;
    let width = window.innerWidth, textSize = size();
    let restoring = false, showing = false;
    let hidden = !container.clientHeight;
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
        // Zoom or display:none->flex in WebKit can dispatch scroll before ResizeObserver. Do not mistake it for a reader gesture (#28008).
        if (restoring || showing || hidden || !container.clientHeight || changing()) return;
        const { scrollTop, scrollHeight, clientHeight } = container, dist = scrollHeight - scrollTop - clientHeight;
        // Any move up unpins at once, however small (a trackpad's few pixels, an arrow key): within 50 px of the bottom it stayed pinned and the next row snapped the
        // reader back down (task #26640). A move up that ends on the bottom is the browser pulling the view back as the chat got shorter: still pinned.
        // Moving down to within 50 px of the bottom pins again (a scroll event that did not move, such as the browser's own after a script's scroll, changes nothing).
        if (scrollTop < top - 1) state.autoScroll = dist <= 1;
        else if (dist <= 1 || scrollTop > top + 1 && dist < 50) state.autoScroll = true;
        top = scrollTop;
        remember();
        place.note();
    });
    function align() {
        if (state.autoScroll) container.scrollTop = container.scrollHeight;
        else if (row?.parentElement === container && row.offsetHeight) {
            // Preserve pixels through zoom. Use the fraction for rotation (#27252)
            // or when shrinking the row would put it entirely above the viewport.
            const r = row.getBoundingClientRect();
            const off = offset < 0 && rowHeight && (rotating || -offset >= r.height) ? offset * r.height / rowHeight : offset;
            container.scrollTop += r.top - container.getBoundingClientRect().top - off;
        }
        top = container.scrollTop;
    }
    function restoreAfterShow() {
        if (!hidden || !container.clientHeight) return;
        hidden = false;
        // WebKit/WKWebView can reset scrollTop to 0 and fire scroll when returning from display:none (#28008).
        // Ignore that synthetic scroll until layout settles, with a short timer fallback when WKWebView defers rAF.
        showing = true;
        if (state.autoScroll) { container.scrollTop = container.scrollHeight; top = container.scrollTop; }
        let done = false, tid = 0;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(tid);
            showing = false;
            if (!container.clientHeight) { hidden = true; return; }
            pin();
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish);
        tid = setTimeout(finish, 80);
    }
    onAgentView('coral:agent-view-hidden', () => { hidden = true; place.back(); });
    onAgentView('coral:agent-view-shown', restoreAfterShow);
    const pin = () => {
        noteRows(container);
        place.back();
        if (!container.clientHeight) { hidden = true; return; }
        if (hidden) { restoreAfterShow(); return; }
        if (changing() || restoring) {
            if (!restoring) rotating = wide !== landscape();
            wide = landscape();
            width = window.innerWidth;
            textSize = size();
            align();
            // Native pageZoom resizes the window directly. WKWebView may defer
            // animation frames and ResizeObserver while the app is occluded.
            if (window._coralAppZoom) { rotating = false; remember(); return; }
            // The browser can still apply its own scroll adjustment after layout.
            if (!restoring) {
                restoring = true;
                requestAnimationFrame(() => {
                    restoring = false;
                    align();
                    rotating = false;
                    remember();
                });
            }
        } else {
            // A font or picture above the reader can settle after the resize.
            // Leave a scroll that has not delivered its event yet alone.
            if (state.autoScroll) { pinChat(container); top = container.scrollTop; }
            else if (container.scrollTop === top) align();
            remember();
        }
    };
    // A row the reader taps open or shut is theirs: its summary stays where it was tapped, what opens grows below it (task #27253). Left at the end, the chat is pinned again.
    // Settled in the details' own toggle, after the listeners it already has: the rolled-up bar only shows its groups there.
    container.addEventListener('click', e => {
        const tapped = e.target.closest?.('summary'), details = tapped?.parentElement;
        if (details?.tagName !== 'DETAILS' || e.target.closest('a, button, input')) return; // a control inside the summary opens nothing
        const y = tapped.getBoundingClientRect().top;
        state.autoScroll = false;
        details.addEventListener('toggle', () => {
            container.scrollTop += tapped.getBoundingClientRect().top - y;
            state.autoScroll = container.scrollHeight - container.scrollTop - container.clientHeight <= 1;
            top = container.scrollTop;
            remember();
        }, { once: true });
    }, true);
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

/** Where a reader who has scrolled up was, kept for each agent while they are away (task #27260): the Inbox, Docs, another agent or the phone's list hides or redraws the chat, and it came back at the bottom or at
 *  the top. The message at the top of the view (its words) and how far below the top it was are written as the reader scrolls; when the chat is drawn again for that agent the message is put back where it was,
 *  as soon as it is drawn (a chat built in slices, or one whose older pages must load first, is waited for, for a few seconds). A reader at the end is not remembered: the chat opens at the end. */
const WAIT_MS = 8000;
function readingPlace(container) {
    const seen = new Map(); // session_id -> { id, key, off }
    let last = '', pending = '', until = 0, frame = 0;
    const keyOf = el => el.textContent.replace(/^You(?=\S)/, '').slice(0, 80); // its words (a message's label is drawn after it): the same message is a new element when the chat is drawn again
    const idOf = el => el.dataset.msgKey ? `${el.dataset.msgKey} ${el.dataset.said}` : ''; // two messages can start alike: the id first, the words only where there is none (task #27365)
    const sid = () => state.currentSession?.session_id || '';
    const visible = () => container.clientHeight > 0;
    const anchor = () => { const top = container.getBoundingClientRect().top; for (const el of container.children) { if (el.matches(".work-group, .work-rollup, .load-more-btn")) continue; const r = el.getBoundingClientRect(); if (r.height && r.bottom > top) return { id: idOf(el), key: keyOf(el), off: r.top - top }; } return null; };
    const arm = id => { if (id && seen.has(id)) { pending = id; until = Date.now() + WAIT_MS; } };
    for (const type of ['keydown', 'wheel', 'pointerdown', 'touchstart']) document.addEventListener(type, () => { pending = ''; }, { capture: true, passive: true }); // the reader's own move wins over a place not yet put back
    return {
        note() {
            const id = sid();
            if (!id || !visible() || pending === id && Date.now() < until) return;
            if (state.autoScroll) { seen.delete(id); return; } // back at the end: the chat opens there
            if (frame) return;
            frame = requestAnimationFrame(() => { frame = 0; if (sid() !== id || !visible()) return; const a = state.autoScroll ? null : anchor(); if (a) seen.set(id, a); else seen.delete(id); });
        },
        back() { // the chat was hidden or drawn again: for the agent it shows, the reader's message goes back where it was
            const id = sid();
            if (!visible()) { arm(last); return; }
            if (id !== last) { last = id; arm(id); }
            if (pending !== id) return;
            const a = seen.get(id);
            if (!a || Date.now() >= until) { pending = ''; return; }
            const rows = [...container.children], more = container.querySelector(".load-more-btn");
            let el = a.id && rows.find(e => idOf(e) === a.id);
            if (!el && !(a.id && more)) el = rows.find(e => keyOf(e) === a.key); // with an id, the words are tried only once every page is drawn
            if (!el) { more?.click(); return; } // an older page than the one drawn: load it; the next change of the chat looks again
            if (!el.getClientRects().length) return;
            state.autoScroll = false;
            container.scrollTop += el.getBoundingClientRect().top - container.getBoundingClientRect().top - a.off;
            pending = '';
        },
    };
}
