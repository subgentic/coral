/* Sending a prompt card's answer (task #24082: moved out of chat_prompt_empty.js, which is on the start path, and loaded when an answer is first sent; no behaviour change). */
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { showToast } from './utils.js';
import { serverFetch, sessionServer } from './server_base.js';
import { responseError } from './server_status.js';
import { reportSendError, noteHooksAnswered } from './terminal_gone.js';
import { announcePrompt, promptOptionsBySession, setPrompt, syncNeedsInputCard } from './needs_input_card.js';
import { noteOwnAnswer, answeredElsewhere } from './held_sends.js';
import { showConfirmModal } from "./confirm_dialog.js";

// Answering: the server re-reads the terminal and sends the digit (plus the
// typed text for a text option) only if that option is still on screen with
// this label.
export async function sendPromptAnswer(card, n, label, action, text) {
    const session = state.currentSession;
    if (!session || session.type !== "live") return false;
    if (action === "select" && promptOptionsBySession.get(session.session_id)?.options.find(o => o.n === n)?.role === "credits" // Claude's usage-limit menu: switching to usage credits spends money, so it asks first (task #26131)
        && !await new Promise(done => showConfirmModal("Use paid credits?", "This uses paid credits. Claude switches to usage credits and carries on.", () => done(true), () => done(false), { label: "Use credits", danger: true }))) return false;
    const answeredCardKey = card?.dataset.key;
    const holdModule = importOnce('./card_hold.js').catch(() => null); // the answered question's card (#27247)
    const answeredPrompt = promptOptionsBySession.get(session.session_id);
    const controls = card ? Array.from(card.querySelectorAll(".cni-answer, .cni-text-form button, .cni-text-form input:not(.cni-attach-input)")) : [];
    // A disabled control loses focus: remember which one had it, and put it back (a toggle keeps it) or, when the card goes with the answer, move it to the message box (#5252).
    const hadFocus = card && card.contains(document.activeElement) ? document.activeElement : null;
    controls.forEach(c => { c.disabled = true; });
    const giveFocusBack = (to) => { if (hadFocus && to && to.isConnected) to.focus({ preventScroll: true }); };
    try {
        const resp = await serverFetch(sessionServer(session), `/api/sessions/live/${encodeURIComponent(session.name)}/answer-prompt`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(action === "submit" || action === "cancel"
                ? { session_id: session.session_id, agent_type: session.agent_type || "", [action]: true }
                : { session_id: session.session_id, agent_type: session.agent_type || "", n, label, text: text || "" }),
        });
        if (!resp.ok) {
            if (resp.status === 409 && answeredElsewhere(session.session_id)) { controls.forEach(c => { c.disabled = false; }); return false; } // another device answered it first: said under the box, not an error (#10301)
            const { text, code } = await responseError(resp, sessionServer(session), "Could not send the answer. Use the terminal.");
            // The card is read again from the terminal after any refusal, so the buttons left on it are the ones the terminal shows now (task #28638: the old ones were re-enabled as they were).
            const reread = () => (state.currentSession === session ? importOnce('./live_history.js').then(m => m.refreshLiveHistory()) : Promise.resolve()).catch(() => {});
            if (code === 'answer_sent_prompt_open') { // the key went and the server still saw a prompt: when the terminal now shows another question, or none, the answer was taken and there is nothing to report (the Inbox row does the same, #11981)
                await reread();
                const now = promptOptionsBySession.get(session.session_id);
                if (!now?.options?.length || (now.ask_id && now.ask_id !== answeredPrompt?.ask_id)) {
                    noteHooksAnswered();
                    if (action !== "chat") giveFocusBack(document.getElementById("command-input"));
                    return true;
                }
            } else reread();
            if (code === 'only_reject') { // the request can only be rejected: the card says so in its own note, never the message box (task #25811)
                announcePrompt(text);
                const container = document.getElementById("live-history-messages");
                if (container) syncNeedsInputCard(container, session);
            } else reportSendError(session, text, code); // under the composer (#3218)
            controls.forEach(c => { c.disabled = false; });
            giveFocusBack(hadFocus);
            return false;
        }
        if (action === "toggle") {
            // A box of a multi-select question: nothing is answered. The card shows the screen the server
            // read after the toggle (the mark it confirmed), never a mark flipped here (#5232).
            const po = (await resp.json().catch(() => null) || {}).prompt_options;
            if (po) setPrompt(session.session_id, po);
            const container = document.getElementById("live-history-messages");
            if (container) syncNeedsInputCard(container, session);
            controls.forEach(c => { c.disabled = false; });
            giveFocusBack(hadFocus);
            const row = ((po && po.options) || []).find(o => Number(o.n) === n);
            if (row) announcePrompt(`${row.label}, ${row.checked ? "checked" : "not checked"}`);
            return true;
        }
        // The card refreshes from the terminal: the next question, the review
        // step, or gone once the tool runs.
        noteOwnAnswer(session.session_id, (await resp.clone().json().catch(() => null) || {}).at); // so the note about another device's answer is not said to this one
        // The route has freshly confirmed this answer. Do not leave its disabled card
        // waiting for another hook/history tick (#26405). A different question may
        // already have redrawn the same element while the request was in flight.
        if (promptOptionsBySession.get(session.session_id) === answeredPrompt) promptOptionsBySession.delete(session.session_id);
        // An answered question says what was answered until the agent moves on (#27247); every other card is replaced by its receipt at once.
        const held = action !== "chat" && (await holdModule)?.sent(session.session_id, action === "text" ? text : label); // loaded while the answer was on its way: no frame passes before the card is drawn again
        const chat = document.getElementById("live-history-messages");
        if (held && chat && state.currentSession === session) syncNeedsInputCard(chat, session);
        else if (card && card.dataset.key === answeredCardKey) {
            // Replace the prompt and draw its acknowledgement in one frame (#27230).
            const receipt = document.createElement('div');
            receipt.className = 'chat-note chat-answer-receipt';
            receipt.textContent = action === 'chat' ? 'Reply in the message box below.' : 'Answer sent.';
            if (card.parentElement) card.parentElement._answerReceipt = receipt;
            card.replaceWith(receipt);
        }
        if (state.currentSession === session) importOnce('./live_history.js').then(m => m.refreshLiveHistory()).catch(() => {});
        noteHooksAnswered();
        if (action === "submit") announcePrompt("Answer sent");
        if (action !== "chat") giveFocusBack(document.getElementById("command-input")); // the card goes with its answer: focus goes to the message box
        if (action === "chat") {
            const input = document.getElementById("command-input");
            if (input) input.focus();
            showToast("Type your reply below");
        }
        return true;
    } catch {
        showToast("Could not send the answer. Use the terminal.", true);
        controls.forEach(c => { c.disabled = false; });
        return false;
    }
}
