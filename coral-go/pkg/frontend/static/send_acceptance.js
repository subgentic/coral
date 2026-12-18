/* An ordinary agent send shows one provisional bubble. A refusal restores the draft (#27438).
 * Loaded on Send, so the startup path does not carry the transport lifecycle. */
import { state, sessionKey, saveSessionDraft } from './state.js';
import { addPendingMessage, removePendingMessage, announceSendStarting } from './pending_messages.js';
import { getPendingAttachments, renderAttachments, clearAttachments } from './image_composer.js';
import { isPhoneLayout } from './phone_layout.js';

export function createSendAcceptance(session, input, text, command, at, defer, attachments) {
    const sid = session.session_id;
    announceSendStarting(sid);
    const original = input.value.trim() === text ? input.value : text;
    let committed = false, pending = false;
    // Keep preview URLs alive until POST settles. The next draft can already have pictures.
    const desktopChat = session.agent_type !== 'terminal' && !isPhoneLayout();
    const redraw = () => {
        if (state.currentSession?.session_id === sid) renderAttachments(session);
    };
    const finishAttachments = () => {
        if (!desktopChat) return clearAttachments(session);
        for (const picture of attachments.splice(0)) {
            if (picture.previewUrl) URL.revokeObjectURL(picture.previewUrl);
        }
    };
    const restoreDraft = () => {
        if (committed && desktopChat && attachments.length) {
            getPendingAttachments(session).unshift(...attachments.splice(0));
            redraw();
        }
        const key = sessionKey(session);
        const here = sessionKey(state.currentSession) === key;
        if (!original || (here ? input.value : state.sessionInputText[key])) return;
        saveSessionDraft(key, original);
        if (here) {
            input.value = original;
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
    };
    const acceptDraft = () => {
        if (committed) return;
        committed = true;
        if (desktopChat && attachments.length) {
            const list = getPendingAttachments(session);
            for (const picture of attachments) {
                const index = list.indexOf(picture);
                if (index >= 0) list.splice(index, 1);
            }
            redraw();
        }
        const k = sessionKey(session);
        if (state.currentSession?.session_id === sid && input.value.trim() === text) {
            input.value = '';
            if (k) saveSessionDraft(k, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (k && state.sessionInputText[k]?.trim() === text) saveSessionDraft(k, '');
    };
    const acceptedPending = () => {
        if (pending) return; // even if a fast transcript already consumed the bubble
        pending = true;
        acceptDraft();
        addPendingMessage(sid, command, at, { sending: true, defer, announce: false });
    };
    // Start the transport before clearing the input (autosize) or measuring the chat.
    // The provisional bubble pins the pane. A known question has no bubble to do it.
    // Keep rendering errors out of the transport's refusal path.
    const dispatched = () => queueMicrotask(() => {
        if (session.agent_type === 'terminal') return;
        const here = state.currentSession?.session_id === sid;
        if (here) state.autoScroll = true;
        if (!defer) acceptedPending();
        if (here) {
            const pane = document.getElementById('live-history-messages');
            if (pane) {
                if (defer) pane.scrollTop = pane.scrollHeight;
                pane._keepGapJumped?.();
            }
        }
    });
    const waitForSocket = (accepted, id, settle) => new Promise(done => {
        const onHeld = e => {
            if (e.detail?.sessionId !== sid || e.detail?.id !== id) return;
            document.removeEventListener('coral:terminal-input-held', onHeld);
            if (pending) {
                removePendingMessage(sid, at, { announce: false });
                pending = false; // the later delivery ack can create its own row
            }
            acceptDraft(); done();
        };
        document.addEventListener('coral:terminal-input-held', onHeld);
        accepted.then(ok => {
            document.removeEventListener('coral:terminal-input-held', onHeld);
            if (ok) acceptedPending();
            else restoreDraft();
            settle(ok); done();
        });
        dispatched();
    });
    return { acceptDraft, acceptedPending, dispatched, waitForSocket, restoreDraft, finishAttachments };
}
