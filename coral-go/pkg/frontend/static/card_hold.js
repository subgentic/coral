/* The open prompt card holds still and remembers what was answered (#27247). Lazy: needs_input_card.js loads it with the first card.
 * Holds still: the card is never taken out of the page to put it in its place; what belongs before or after it is moved around it. A moved node flashes, is read out again and loses a
 * click that is under way (the waiting-messages marker keeps itself last, and the card moved itself last too, so each poll re-inserted it).
 * Remembers: an answered QUESTION says the answer until a reply shows the agent moved on. A reply read before the answer (or a tool call not yet closed) names the same question, which
 * is not asked again; one the server still reports after HELD_MS is, so an answer that did not take can be given again. */
import { escapeHtml } from './html_escape.js';
import { refreshNeedsInputCard } from './needs_input_card.js';

const HELD_MS = 10000;
const drawn = new Map(); // session_id -> the card's info as last read
const answers = new Map(); // session_id -> { tool, screen, title, words, at }

const idOf = info => ({ tool: info.tool?.tool_use_id || '', screen: info.screen?.options?.length ? info.screen.question || '' : '' });

/** The answer `words` was accepted: true when the card stays to say so (a question's). */
export function sent(sessionId, words) {
    const info = drawn.get(sessionId);
    if (info?.kind !== 'question') return false;
    const id = idOf(info);
    answers.set(sessionId, { ...id, title: id.screen || info.tool?.input?.questions?.[0]?.question || '', words, at: Date.now() });
    setTimeout(refreshNeedsInputCard, HELD_MS + 100); // timeout-ok: an answer that did not take is asked again even with no new reply
    return true;
}

/** The card to draw for `info`: the answered one while `info` is still the question just answered. */
export function read(sessionId, info) {
    if (!info) { drawn.delete(sessionId); answers.delete(sessionId); return info; }
    drawn.set(sessionId, info);
    const a = answers.get(sessionId);
    if (!a) return info;
    const now = idOf(info);
    const same = info.kind === 'question' && (!now.tool || !a.tool || now.tool === a.tool) && (!now.screen || !a.screen || now.screen === a.screen);
    if (!same || Date.now() - a.at >= HELD_MS) { answers.delete(sessionId); return info; }
    return { kind: 'question', sentHtml: '<div class="cni-head"><span class="cni-dot" aria-hidden="true"></span><span class="cni-kicker">Question</span></div>'
        + (a.title ? `<div class="cni-question">${escapeHtml(a.title)}</div>` : '')
        + `<div class="cni-context-text cni-sent">You answered: ${escapeHtml(a.words)}</div>` };
}

/** `el` in its place in the chat: below the messages and the Sent ones, above the Queued and the waiting-messages marker. */
export function place(container, el) {
    const after = `#composer-waiting-notice${container.querySelector(':scope > .pending-queued') ? ', .pending-queued, .pending-sending' : ''}`;
    if (el.parentNode !== container) { container.insertBefore(el, container.querySelector(`:scope > :is(${after})`)); return; }
    for (let n = el.nextElementSibling, next; n; n = next) { next = n.nextElementSibling; if (!n.matches(after)) container.insertBefore(n, el); }
    el.after(...[...container.querySelectorAll(`:scope > :is(${after})`)].filter(n => el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING));
}
