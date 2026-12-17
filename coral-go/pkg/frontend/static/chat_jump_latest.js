/* The jump to the latest message button (moved out of live_chat.js, #5065; no behaviour change). */
import { state } from './state.js';
import { registerActions } from './actions.js';
import { importOnce } from './import_once.js';
import { setLiveViewMode } from './live_view_mode.js';

// ── Jump to latest (#4511, operator request) ────────────────────────────
// Reading higher up in an agent's Chat view, a round down-arrow button above the chat input jumps to the latest message and pins
// the view again, so new messages follow. It shows once you are more than about a screen from the bottom (or when messages came
// in while you read higher up: a dot on it, the number in its name) and goes at the bottom. Its live region stays displayed and only its text changes
// (a region shown already filled can go unannounced: UX on #4502); it reads like the board's "N new messages" pill (#4502).
let _jumpUnseen = 0;

let _jumpWired = false;

const JUMP_AT_BOTTOM_PX = 50; // the pin's own threshold (state.autoScroll, app.js)

function jumpParts() {
    const region = document.getElementById('chat-jump-latest');
    return region && { btn: region.querySelector('button'), dot: region.querySelector('.chat-jump-latest-dot'), status: region.querySelector('.chat-jump-latest-status') };
}

/* A new reply taller than the pane stops at its first line (task #27265): the chat that follows the bottom jumped up to 3000 px in one frame to the end of it. The reader
 * scrolls down to read on, and the jump control shows. A shorter reply is followed as before; one that grows past the pane while it is written (a late picture, a long
 * answer drawn in pieces) stops the same way, for the first seconds after it arrived. A reply already on screen when the chat was opened is the reader's, not new. */
const NEW_REPLY_MS = 10000;
const replyRows = c => c.querySelectorAll(':scope > .chat-bubble.assistant:not(.commentary)');
export function markRepliesRead(c) { for (const r of replyRows(c)) r._tallDone = true; }
/** Where a chat that follows the latest goes: the end, or the start of a new reply too tall for the pane. */
export function pinChat(c) {
    const rows = replyRows(c), r = rows[rows.length - 1];
    if (r && !r._tallDone) {
        r._tallAt ??= performance.now();
        if (performance.now() - r._tallAt > NEW_REPLY_MS) r._tallDone = true;
        else if (r.offsetHeight > c.clientHeight) {
            r._tallDone = true; state.autoScroll = false;
            c.scrollTop += r.getBoundingClientRect().top - c.getBoundingClientRect().top;
            setJumpUnseen(Math.max(_jumpUnseen, 1)); // the end of the reply is unread: the button shows, with its dot
            syncJumpToLatest();
            return;
        }
    }
    c.scrollTop = c.scrollHeight;
}

export function syncJumpToLatest() {
    const container = document.getElementById('live-history-messages');
    const p = jumpParts();
    if (!container || !p) return;
    if (!_jumpWired) {
        _jumpWired = true;
        container.addEventListener('scroll', syncJumpToLatest, { passive: true });
        if (!container.hasAttribute('tabindex')) container.tabIndex = -1; // focus after a jump on a touch screen
    }
    const dist = container.scrollHeight - container.scrollTop - container.clientHeight;
    const atBottom = dist < JUMP_AT_BOTTOM_PX;
    if (atBottom && _jumpUnseen) setJumpUnseen(0);
    container.classList.toggle('jump-latest', !(p.btn.hidden = atBottom || !(dist > container.clientHeight || _jumpUnseen))); // a class, not a has_flags name: a data-deep change re-styles all the turns under it (task #25762)
}

function setJumpUnseen(n) {
    _jumpUnseen = n;
    const p = jumpParts();
    if (!p) return;
    const words = n ? `${n} new message${n === 1 ? '' : 's'}` : '';
    p.dot.hidden = !n; // a dot, no number: the count is in the name and the live region (the operator's restyle)
    p.btn.setAttribute('aria-label', p.btn.title = n ? `Jump to latest, ${words}` : 'Jump to latest'); // the attribute, not .ariaLabel: Firefox before 119 has no ariaLabel (task #25860)
    if (p.status.textContent !== words) p.status.textContent = words; // announced politely when the count changes
}

// The messages a poll brings while the view is not pinned: what people and the agent wrote, not tool calls and results.
export function noteUnseenChat(messages) {
    if (state.autoScroll) return;
    const n = messages.filter(m => m.type === 'user' || m.type === 'assistant').length;
    if (n) setJumpUnseen(_jumpUnseen + n);
}

function jumpToLatest() {
    const container = document.getElementById('live-history-messages');
    if (!container) return;
    setJumpUnseen(0);
    state.autoScroll = true;
    // Pinned at the bottom when the smooth scroll gets there, so new messages follow. Messages that come in on the way make the
    // scroll stop short of the new bottom: once it stops (or after a second) it is finished at once. If you scroll away from the
    // bottom meanwhile, it lets go; and it watches for that second only, so nothing is left to pull the view down later.
    const pin = () => { container.scrollTop = container.scrollHeight; state.autoScroll = true; syncJumpToLatest(); };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) pin();
    else {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
        const t0 = performance.now();
        let lastTop = container.scrollTop, lastHeight = container.scrollHeight, still = 0;
        const watch = () => {
            const top = container.scrollTop, height = container.scrollHeight;
            if (height - top - container.clientHeight < 2) { pin(); return; }
            // Scrolled back up: yours. A real drop in the top counts even when a message grew the height that frame
            // (#4601: the old height===lastHeight guard pinned the view against a scroll-up that landed on the same frame
            // as a reply); content above that shrinks can pull the top up on its own, so the drop must exceed that shrink.
            if (top < lastTop - 1 - Math.max(0, lastHeight - height)) return;
            still = top === lastTop ? still + 1 : 0;
            lastTop = top;
            lastHeight = height;
            if (still >= 3 || performance.now() - t0 > 1000) pin();
            else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
    }
    // Focus: the chat input on a desktop, to type next; on a touch screen the messages (the input would open the keyboard).
    const input = document.getElementById('command-input');
    if (!matchMedia('(pointer: coarse)').matches && input && !input.disabled && input.getClientRects().length) input.focus({ preventScroll: true });
    else container.focus({ preventScroll: true });
}

// A prompt card's Open terminal (#3645): the terminal shows, and the keyboard goes into it, where the person answers; a screen reader is told once how to leave it (#10247, the first run by keyboard: it
// dropped to the page). The terminal is built after its view shows, so its input is waited for (up to 5 s); when it never comes the view is simply shown, as before.
async function openTerminalFromCard(el) {
    if (el?.closest?.('.chat-status-terminal')) setLiveViewMode('terminal'); // the status line's switch is a chosen view, saved as the old header toggle was (task #26854); a card's Open terminal is this opening only (#4711)
    else window.showTerminalView();
    for (let i = 0; i < 50; i++) {
        const input = document.querySelector('textarea[aria-label^="Terminal:"]');
        if (input && input.getClientRects().length > 0) {
            input.focus();
            Promise.all([importOnce('./needs_input_card.js'), importOnce('./terminal_leave_key.js')]).then(([m, k]) => m.announcePrompt(`Terminal open. What you type goes to the agent. Press ${k.leaveKeyWords()} to leave it.`)).catch(() => {}); // the key for this OS: Ctrl+Shift+Escape is Task Manager on Windows (#10345)
            return;
        }
        await new Promise(r => setTimeout(r, 100)); // the terminal's own build
    }
}

// A prompt card's Open terminal (#3645), and the jump to the latest message (#4511).
registerActions({
    'terminal-view-open': openTerminalFromCard,
    'chat-jump-latest': jumpToLatest,
});
