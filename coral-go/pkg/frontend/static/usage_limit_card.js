/* Claude Code's usage-limit menu as a chat card (task #26131): lazy, loaded when the first such menu is read off the screen (needs_input_card.js). The server finds the menu by its structure and sends the kind of limit and the reset as the
 * screen words them; the choices are the card's ordinary answer buttons (the screen's own labels), and "Not now" is Esc, sent only while the menu is still on the screen. */
export function parts(limit, question, esc, controls, readOnly) {
    if (!readOnly) controls.foot += `<button type="button" class="cni-link cni-answer" data-n="0" data-label="Esc" data-action="cancel">Not now</button>`;
    return {
        kicker: "Usage limit reached",
        question: `You've hit your ${limit.kind} limit${limit.reset ? ` · resets ${limit.reset}` : ""}`,
        context: `<div class="cni-context-text">${esc(question)}</div>`,
    };
}
