/* Jump between the messages the person typed in a chat (task #24560: "a way to jump in the chat to my previous comments, not Coral's"). Mod+Shift+Up goes to the one before, Mod+Shift+Down to the next (Cmd on a Mac,
 * Ctrl elsewhere; Alt+Up and Down are Next and previous agent). It moves over the bubbles the chat draws for the person's own turns (".chat-bubble.human": chat_messages.js draws a turn Coral delivered itself, by the origin
 * the server records (coral_notice), as a notice and not as a bubble), so agent replies, tool output and board notices are skipped. Where the one before is on an older page, older history is loaded until it comes or
 * there is no more. The message is scrolled to near the top of the chat and marked for a moment. The place is where the view is (the last bubble above the top edge), so it needs no state to forget when the view is scrolled. */
import { state } from './state.js';
import { chatHasOlder, loadMoreHistory } from './live_history.js';
import { loadStyles } from './lazy_styles.js';
import { TRAILING_CHROME } from './chat_content.js';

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

/* Your messages (task #26741, the Operator's option A of task #26739's mock): the header's toggle folds each agent turn (everything the chat drew between two of the person's messages: replies, steps, notices)
 * to one 44 px line, a native <details> row with the turn's first line and "N lines · M tools", so the person's own messages are quick to scan. A row opens its turn in place. The turn's elements stay where they
 * are, siblings in the transcript as work-group roll-ups are (chat_content.js), only hidden by a class, so everything that appends to or walks the chat is unchanged; the rows are rebuilt as the chat changes.
 * The turn still running (the chat's Working row is showing) is not folded: it folds when it ends. Find in chat opens the turn of the match it steps to (revealFolded). A view, not a layer: Esc leaves it on. */
const FOLD = 'chat-turn-fold', PART = 'cmm-part', OPEN = 'cmm-open', VIEW = 'chat-mine-view';
let viewOn = false, watched = null, watcher = null, queued = 0;
const opened = new WeakSet(); // the first element of each turn the person opened, so a rebuild keeps it open


/** Turn the view on or off (the header button). Resolves when it is drawn. */
export async function toggleMineView(on = !viewOn) {
    viewOn = on;
    if (on) await loadStyles('chat_my_messages.css');
    const btn = document.getElementById('chat-mine-btn');
    btn?.setAttribute('aria-pressed', String(on));
    const c = document.getElementById('live-history-messages');
    if (!c) return;
    watch(on ? c : null);
    apply(c);
    const status = document.getElementById('chat-reply-status');
    if (status) { flip = !flip; status.textContent = (on ? `Your messages view on: ${mine(c).length} prompts, agent turns collapsed` : 'Your messages view off: full chat') + (flip ? '' : ' '); }
}

function watch(c) {
    if (watched === c) return;
    watcher?.disconnect();
    watched = c;
    if (!c) return;
    watcher = new MutationObserver(() => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; apply(c); }); });
    watcher.observe(c, { childList: true });
}

const isFold = el => el.classList.contains(FOLD);
const isMine = el => el.matches(MINE);

/** The turns of the chat: runs of the elements between two of the person's messages (the trailing Working row, Sent bubbles and the like are not the transcript's). */
export function turns(c) {
    const out = [];
    let run = [];
    for (const el of c.children) {
        if (isFold(el)) continue;
        if (isMine(el) || el.matches(TRAILING_CHROME) || el.matches('.history-load-earlier, .load-more-btn')) { if (run.length) out.push(run); run = []; continue; }
        run.push(el);
    }
    if (run.length) out.push(run);
    return out;
}

const live = (c, run) => !!c.querySelector(':scope > .chat-working') && run[run.length - 1] === lastTranscript(c);
function lastTranscript(c) {
    let el = c.lastElementChild;
    while (el && (el.matches(TRAILING_CHROME) || isFold(el))) el = el.previousElementSibling;
    return el;
}

const textOf = el => (el?.textContent || '').replace(/\s+/g, ' ').trim();

/** The fold row's words for a run: the first line of its reply (else of what it shows first), the lines it would take and its tool steps. */
export function foldLabel(run) {
    const reply = run.find(el => el.matches('.turn-final')) || run.find(el => el.matches('.chat-bubble.assistant')) || run.find(el => textOf(el.querySelector('.message-text') || el));
    const text = reply?.querySelector('.message-text') || reply;
    const first = textOf(text?.querySelector('p, li, h1, h2, h3, h4, pre, blockquote') || text).slice(0, 200) || 'Agent turn';
    let lines = 0, tools = 0;
    for (const el of run) {
        tools += [el, ...el.querySelectorAll('.tool-call')].filter(t => t.matches('.tool-call[data-tool-use-id]')).length; // a call's card (an output whose call is on an older page is not one more tool)
        for (const b of el.querySelectorAll('.message-text p, .message-text li, .message-text h1, .message-text h2, .message-text h3, .message-text h4, .message-text tr, .message-text blockquote, pre')) lines += b.matches('pre') ? b.textContent.replace(/\n$/, '').split('\n').length : 1;
        if (!el.querySelector('.message-text, pre') && textOf(el)) lines += 1;
    }
    lines = Math.max(lines, 1);
    return { first, count: `${lines} line${lines === 1 ? '' : 's'}` + (tools ? ` \u00b7 ${tools} tool${tools === 1 ? '' : 's'}` : '') };
}

function foldRow(run) {
    const d = document.createElement('details');
    d.className = FOLD;
    const s = document.createElement('summary');
    s.className = 'chat-turn-fold-summary';
    const { first, count } = foldLabel(run);
    const a = document.createElement('span'); a.className = 'chat-turn-fold-first'; a.textContent = first;
    const b = document.createElement('span'); b.className = 'chat-turn-fold-count'; b.textContent = count;
    s.append(a, b);
    s.setAttribute('aria-label', `Agent turn: ${first}, ${count}`);
    d.append(s);
    d.open = opened.has(run[0]);
    d._run = run;
    s.addEventListener('click', () => { d._top = d.getBoundingClientRect().top; if (!d.open) state.autoScroll = false; }); // where the row was: it opens in place; a reader who opens a turn is reading it, so the chat's pin to the bottom (chat_keep_pinned.js) lets go and does not move it
    d.addEventListener('toggle', () => {
        if (d.open) opened.add(d._run[0]); else opened.delete(d._run[0]);
        for (const el of d._run) el.classList.toggle(OPEN, d.open);
        const at = d._top; d._top = null;
        if (at == null || !d.isConnected) return;
        // the turn's rows can still change height after this (copy buttons, code blocks), and a chat near its bottom pins again on its own scroll event:
        // for a short while every resize puts the row back where it was (this observer runs after the pin's, which was made first)
        const keep = () => { if (!d.isConnected) return; state.autoScroll = false; // rows rebuilt inside the window: this row is gone, its top is 0 and it has no parent (task #26784)
            const sc = scroller(d.parentElement), moved = d.getBoundingClientRect().top - at; if (Math.abs(moved) >= 1) sc.scrollTop += moved; };
        keep();
        if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(keep); ro.observe(d.parentElement); for (const el of d._run) ro.observe(el); setTimeout(() => ro.disconnect(), 800); }
        requestAnimationFrame(keep);
    });
    return d;
}

/** Draw the view as it is now: one fold row in front of each finished agent turn while on, none and nothing hidden while off. */
export function apply(c) {
    watcher?.disconnect();
    try {
        for (const old of c.querySelectorAll(`:scope > .${FOLD}`)) old.remove();
        for (const el of c.querySelectorAll(`:scope > .${PART}`)) el.classList.remove(PART, OPEN);
        c.classList.toggle(VIEW, viewOn);
        if (!viewOn) return;
        for (const run of turns(c)) {
            if (live(c, run)) continue;
            const row = foldRow(run);
            run[0].before(row);
            for (const el of run) el.classList.add(PART), el.classList.toggle(OPEN, row.open);
        }
    } finally {
        if (watcher && watched === c) { watcher.takeRecords(); watcher.observe(c, { childList: true }); }
    }
}

/** Open the folded turn that holds el (Find in chat steps to a match in it). */
export function revealFolded(el) {
    const part = el?.closest?.(`.${PART}`);
    if (!part || part.classList.contains(OPEN)) return;
    for (let r = part.previousElementSibling; r; r = r.previousElementSibling) if (r.classList.contains(FOLD)) { r.open = true; for (const x of r._run) x.classList.add(OPEN); opened.add(r._run[0]); return; }
}
