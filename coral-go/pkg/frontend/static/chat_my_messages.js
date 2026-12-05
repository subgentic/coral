/* Jump between the messages the person typed in a chat (task #24560: "a way to jump in the chat to my previous comments, not Coral's"). Mod+Shift+Up goes to the one before, Mod+Shift+Down to the next (Cmd on a Mac,
 * Ctrl elsewhere; Alt+Up and Down are Next and previous agent). It moves over the bubbles the chat draws for the person's own turns (".chat-bubble.human": chat_messages.js draws a turn Coral delivered itself, by the origin
 * the server records (coral_notice), as a notice and not as a bubble), so agent replies, tool output and board notices are skipped. Where the one before is on an older page, older history is loaded until it comes or
 * there is no more. The message is scrolled to near the top of the chat and marked for a moment. The place is where the view is (the last bubble above the top edge), so it needs no state to forget when the view is scrolled. */
import { chatHasOlder, loadMoreHistory } from './live_history.js';

const MINE = '.chat-bubble.human';
const GAP = 12;      // px the message is left below the top edge
const MARK_MS = 1600; // how long it stays marked
const MAX_PAGES = 300;

/** The chat on screen: the live agent's, else a past chat's (the one with a visible box). */
export function visibleChat() {
    for (const id of ['live-history-messages', 'history-messages']) {
        const c = document.getElementById(id);
        if (c && c.getClientRects().length) return c;
    }
    return null;
}

/** The element that scrolls the chat: the chat itself, else the nearest ancestor that does (a layout that lets the chat grow scrolls its parent). */
export function scroller(c) {
    for (let n = c; n && n !== document.body; n = n.parentElement) {
        const o = getComputedStyle(n).overflowY;
        if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return document.scrollingElement || document.documentElement;
}
const edge = s => s === document.scrollingElement || s === document.documentElement ? 0 : s.getBoundingClientRect().top; // the top of what is seen
const top = (c, b) => b.getBoundingClientRect().top - edge(scroller(c));

/** The person's bubbles in the chat, in the order drawn. */
export const mine = c => [...c.querySelectorAll(MINE)];

/** The bubble to go to from where the view is: the last one above the top edge (dir -1), the first one below the place the last jump left (dir 1). */
export function pick(c, dir) {
    const list = mine(c);
    if (dir < 0) { for (let i = list.length - 1; i >= 0; i--) if (top(c, list[i]) < GAP - 8) return list[i]; return null; }
    return list.find(b => top(c, b) > GAP + 8) || null;
}

let timer = 0, flip = false;
function mark(b) {
    for (const old of document.querySelectorAll('.chat-search-target')) old.classList.remove('chat-search-target');
    b.classList.add('chat-search-target');
    clearTimeout(timer);
    timer = setTimeout(() => b.classList.remove('chat-search-target'), MARK_MS); // timer-ok: one mark at a time, replaced by the next jump
}

function say(c, b) {
    const el = document.getElementById('chat-reply-status');
    if (!el) return;
    const list = mine(c), n = list.indexOf(b) + 1, text = (b.querySelector('.message-text')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    flip = !flip;
    el.textContent = `Your message ${n} of ${list.length}: ${text}` + (flip ? '' : ' ');
}

// A past chat shows its "Load earlier messages" button while older pages are unloaded: the page's own control, so history_pages.js (on the start path) stays as it is.
const earlierButton = c => c.querySelector(':scope > .history-load-earlier');
const hasEarlier = c => c.id === 'live-history-messages' ? chatHasOlder() : !!earlierButton(c);

/** Load older history until the chat has a message of the person's before `ref` (the one jumped to last) or, with no ref, above the view; or until there is no older page. */
async function loadUntilEarlier(c, ref) {
    const have = () => ref ? mine(c).indexOf(ref) > 0 : !!pick(c, -1);
    for (let i = 0; i < MAX_PAGES && hasEarlier(c) && !have(); i++) {
        const before = c.scrollHeight;
        await (c.id === 'live-history-messages' ? loadMoreHistory() : earlierButton(c).click());
        if (c.scrollHeight === before) await new Promise(r => setTimeout(r, 100)); // timer-ok: a page already loading: wait for it
    }
}

// Keys pressed one after the other while the view is still scrolling to the last message go on from that message, not from where the view happens to be mid-scroll (which would find the same message again).
let last = null, lastAt = 0;
const CHAIN_MS = 1500;

let busy = false;
/** Go to the person's previous (dir -1) or next (dir 1) message in the chat on screen. Resolves the bubble it went to, or null. */
export async function jumpMine(key) {
    const dir = key === 'ArrowDown' ? 1 : -1;
    const c = visibleChat();
    if (!c || busy) return null;
    busy = true;
    try {
        const chained = last && last.isConnected && c.contains(last) && performance.now() - lastAt < CHAIN_MS;
        if (dir < 0) await loadUntilEarlier(c, chained ? last : null);
        let b;
        if (chained) { const list = mine(c); b = list[list.indexOf(last) + dir] || null; } else b = pick(c, dir);
        if (!b) return null;
        const reduce = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const sc = scroller(c);
        sc.scrollTo({ top: sc.scrollTop + top(c, b) - GAP, behavior: reduce ? 'auto' : 'smooth' });
        last = b; lastAt = performance.now();
        mark(b);
        say(c, b);
        return b;
    } finally { busy = false; }
}
