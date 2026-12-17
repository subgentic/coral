/* A refused send retains its draft; acceptance/hold commits it once (#27230).
 * Loaded on Send, so the startup path does not carry the transport lifecycle. */
import { state, sessionKey, saveSessionDraft } from './state.js';
import { addPendingMessage, announceSendStarting } from './pending_messages.js';

export function createSendAcceptance(session, input, text, command, at, defer) {
    const sid = session.session_id;
    announceSendStarting(sid);
    let committed = false;
    const acceptDraft = () => {
        if (committed) return;
        committed = true;
        const k = sessionKey(session);
        if (state.currentSession?.session_id === sid && input.value.trim() === text) {
            input.value = '';
            if (k) saveSessionDraft(k, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (k && state.sessionInputText[k]?.trim() === text) saveSessionDraft(k, '');
    };
    const acceptedPending = () => {
        acceptDraft();
        addPendingMessage(sid, command, at, { sending: true, defer, announce: false });
    };
    const waitForSocket = (accepted, id, settle) => new Promise(done => {
        const onHeld = e => {
            if (e.detail?.sessionId !== sid || e.detail?.id !== id) return;
            document.removeEventListener('coral:terminal-input-held', onHeld);
            acceptDraft(); done();
        };
        document.addEventListener('coral:terminal-input-held', onHeld);
        accepted.then(ok => {
            document.removeEventListener('coral:terminal-input-held', onHeld);
            if (ok) acceptedPending();
            settle(ok); done();
        });
    });
    return { acceptDraft, acceptedPending, waitForSocket };
}
