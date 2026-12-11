/* A permission request that can only be rejected here (it holds characters that can hide what it does, task #25811): the card says so in a calm warning box that wraps the whole note, shows the
 * request with its <U+....> marks in the box that scrolls (needs_input_card.js), and keeps its two actions together in the foot: Reject and Open terminal, never an Allow. Loaded with card_attach.js,
 * which a card with a note loads, so the start path holds none of it. The server refuses an Allow for it as well (#11399). */
import { loadStyles } from './lazy_styles.js';

await loadStyles('only_reject_card.css');

/** Draw `card` as a request that can only be rejected, when the server says it is one (only_reject on the pending tool or the screen's prompt) and the card shows its note. */
export function drawOnlyReject(card, pt, po) {
    const only = (pt && pt.input && pt.input.only_reject === true) || !!(po && (po.only_reject || (po.po && po.po.only_reject)));
    const foot = card.querySelector('.cni-foot'), open = foot && foot.querySelector('[data-on-click="terminal-view-open"]');
    if (!only || !card.querySelector('.cni-note') || !open) return;
    card.classList.add('cni-only-reject');
    const [reject, ...rest] = card.querySelectorAll('.cni-options .cni-answer, .cni-standing .cni-answer');
    rest.forEach(b => b.remove());
    if (reject) { // the card drew only the refusing answers: the first is Reject, beside Open terminal
        reject.className = 'cni-answer btn cni-reject';
        reject.textContent = 'Reject';
        reject.title = `Answers "${reject.dataset.label}" in the agent's terminal`;
        foot.insertBefore(reject, open);
    }
    card.querySelectorAll('.cni-options, .cni-standing').forEach(n => { if (!n.querySelector('.cni-answer')) n.remove(); });
    const unreadable = (pt && pt.input && pt.input.unreadable === true) || !!(po && po.po && po.po.unreadable === true);
    if (!unreadable) open.className = 'btn cni-open-terminal'; // a request not read in full has Open terminal as its one primary action already (card_attach.js)
    const spacer = foot.querySelector('.cni-foot-spacer'), dismiss = foot.querySelector('[data-on-click="dismiss-wait"]');
    if (spacer && dismiss) spacer.after(dismiss); // the quiet Dismiss goes apart from the two actions
}
