/* An ordinary agent send shows one provisional bubble. A refusal restores the draft (#27438).
 * Loaded on Send, so the startup path does not carry the transport lifecycle. */
import { state, sessionKey, saveSessionDraft } from './state.js';
import { sessionServer, serverRow, isCloud, sharedComputersOn } from './server_base.js';
import { cachedServerAccess } from './hub_access.js';
import { addPendingMessage, removePendingMessage, announceSendStarting } from './pending_messages.js';
import { getPendingAttachments, renderAttachments, clearAttachments } from './image_composer.js';
import { isPhoneLayout } from './phone_layout.js';
import { thumbs } from './chat_thumbs.js';

const rowViewOnly = row => !!(row && ((row.effective_mode && row.effective_mode !== 'interact' && row.effective_mode !== 'launch') || row.access_mode === 'view' || row.local_mode === 'view'));

function accessOf(cloud, row, sharedFlag, roFlag, mayInteract) {
    if (cloud && !row) return 'unknown';
    if (cloud && (roFlag || rowViewOnly(row) || mayInteract === false)) return 'view';
    return (sharedFlag === true || (row && row.shared === true && row.owner !== true)) ? 'shared' : 'owned';
}

/** Snapshot-based send target guard (#29755, #29763, #29780), kept off the start path inside send_acceptance.js.
 *  In Cloud mode, non-terminal targets always require resolved Hub server inventory regardless of sharedComputersOn(). */
export function sendGuard(snap, hadUploads = false) {
    const cloud = isCloud();
    const access = accessOf(cloud, snap.row, snap.shared, snap.ro, snap.mayInteract);
    const req = snap.agentType !== 'terminal' || sharedComputersOn() || snap.shared || hadUploads || !state.servers?.length;
    const reason = (requireResolved = req) => {
        const cur = state.currentSession;
        if (!cur || cur.type !== 'live' || cur.session_id !== snap.id) return 'Session changed, send cancelled';
        if (sessionServer(cur) !== snap.server) return 'Computer changed, send cancelled';
        const mustResolve = requireResolved || cur.agent_type !== 'terminal';
        const now = accessOf(cloud, serverRow(snap.server), cur.shared === true, !!cur.hubReadOnly, cachedServerAccess(snap.server)?.mayInteract);
        if ((now === 'unknown' || access === 'unknown') && (mustResolve || now !== access)) return 'Computer access could not be verified, send cancelled';
        if (now === 'view' || now !== access) return `${now === 'view' ? 'Computer access' : 'Computer sharing'} changed, send cancelled`;
        return '';
    };
    return {
        shared: access === 'shared',
        hubShared: cloud && access === 'shared',
        owned: access === 'owned',
        reason,
        retryDrift: fresh => reason(true) || (fresh && (fresh.shared === true || sessionServer(fresh) !== snap.server) ? 'Computer access changed, send cancelled' : ''),
    };
}

export function createSendAcceptance(session, input, text, command, at, defer, attachments) {
    const sid = session.session_id;
    announceSendStarting(sid);
    const original = input.value.trim() === text ? input.value : text;
    let committed = false, pending = false;
    // A sent picture's local preview is its thumbnail in the Sending bubble and in the sent message (task #28192): drawn at once, not fetched while the chat shows its name.
    const hexOf = p => (/([0-9a-f]{64})$/.exec(p.artifact?.uri || '') || [])[1];
    for (const p of attachments) if (p.previewUrl && !p.isFile && hexOf(p)) thumbs.set(hexOf(p), p.previewUrl);
    // Keep preview URLs alive until POST settles. The next draft can already have pictures.
    const desktopChat = session.agent_type !== 'terminal' && !isPhoneLayout();
    const redraw = () => {
        if (state.currentSession?.session_id === sid) renderAttachments(session);
    };
    const finishAttachments = () => {
        for (const p of attachments) if (p.previewUrl && thumbs.get(hexOf(p)) === p.previewUrl) p.previewUrl = ''; // the thumbnails keep it now
        for (const [k, v] of thumbs) { if (thumbs.size <= 32) break; thumbs.delete(k); URL.revokeObjectURL(v); }
        if (!desktopChat) return clearAttachments(session);
        for (const picture of attachments.splice(0)) {
            if (picture.previewUrl) URL.revokeObjectURL(picture.previewUrl);
        }
    };
    const restoreDraft = () => {
        for (const p of attachments) if (thumbs.get(hexOf(p)) === p.previewUrl) thumbs.delete(hexOf(p)); // back in the message box, which may let it go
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
