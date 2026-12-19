/* Dismiss a wait that is no longer true (#11352): a "Permission needed" card and its Needs you row that stay after the agent went on (the operator's report). Only the Operator: through Coral Hub the account this
 * computer is linked to alone (the machine answers anyone else 403 owner_only, and the toast says so). It clears Coral's own record of the wait (POST .../dismiss-wait); it sends nothing to the agent and presses nothing in its terminal. Offered for a request of the agent's own
 * kinds (permission, question, plan), never for a sign-in or a launch prompt, and not where the person may not act. */
import { serverFetch, sessionServer, isCloud } from './server_base.js';
import { loadLiveSessions } from './api.js';
import { askedBefore, dismissAsked } from './asked_before_restart.js';
import { openAgent } from './agent_live.js';
import { dialogOf } from './at_dialog.js';
import { state } from './state.js';
import { importOnce } from './import_once.js';
const { needsToast } = await importOnce('./needs_toast.js');
const { remoteRemoveWaitAllowed, removeWaitRequest } = await importOnce('./remove_wait_policy.js');

/** Whether the Dismiss is drawn for an agent's open request: every waiting agent has one (#11946). The machine clears a permission, question or plan in its record of the wait; any other request (an input prompt, a
 *  dialog, an elicitation, a sign-in) it keeps as hidden, per agent and request, until the agent asks something new; a request made before the agent slept is hidden in this browser. Nothing is sent to the agent. */
export function canDismissWait(session, kind) {
    return !!(session && session.session_id && session.agent_type && !session.review && !session.autorun);
}
const isAsked = (session) => !!askedBefore(session); // a request made before the agent slept lives in its record, not in a live wait: the machine has nothing to clear or hide

/** The button the card and the row draw: text, a name that says what it does, and what it never does. */
export function dismissButton(className, session) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = 'Dismiss';
    b.title = 'Take this request out of Needs you. Nothing is sent to the agent.'; // one press (#22175)
    b.dataset.dismissSession = session.session_id;
    return b;
}

/** What a Dismiss says (#12465): it clears Coral's record and sends nothing, so an agent that is still waiting (Hermes on a prompt in its terminal) keeps waiting there: the notice offers the agent.
 *  One line, and one notice at a time (#22175: the beta walk's 4-line notice, two stacked over the list). */
function saidDismiss(text, session) {
    needsToast(`${text} Nothing was sent to the agent.`, false, 30000, { action: { label: 'Open agent', onClick: () => openAgent(session) } });
}

/** One press (#22175, the Orchestrator's call on the beta walk): a Dismiss of a live wait, which the machine keeps as hidden, goes on to "Remove from Needs you", so the card leaves and the number drops. Where the machine
 *  may not remove it (through the Hub, not its owner or an older computer; a request with no time of its own) it stays as before, still waiting. Nothing is sent to the agent either way. */
async function removeAfterDismiss(session) {
    const server = sessionServer(session);
    if (!((!isCloud() && server === 'local') || remoteRemoveWaitAllowed(server, state.servers, { cloud: isCloud() }))) return false;
    try {
        const request = removeWaitRequest(session, server), response = await serverFetch(request.server, request.path, request.options);
        return response.ok && (await response.json().catch(() => ({}))).removed === true;
    } catch { return false; }
}

/** The keyboard stays in the list (#17226): called before the write, it notes the row beside the one this button is in (the next, or the previous at the end); the function it returns, called after the list is drawn again, puts the
 *  focus on that row's first control. Only for the keyboard that was on the button; a pointer's press moves nothing. */
export function keepNeighbour(button) {
    const tr = button && button.closest('tr, .nl-row'), kb = tr && tr.contains(document.activeElement), near = kb && (tr.nextElementSibling || tr.previousElementSibling), key = near && (near.dataset.key || near.dataset.needsKey); // the keyboard was on the button or in its row's menu
    return async () => {
        if (!key) return;
        for (let i = 0; i < 90 && tr.isConnected; i++) await new Promise(r => requestAnimationFrame(r));
        if (tr.isConnected) return; // the row is still there (a redraw that kept it): the keyboard stays where it is
        const row = document.getElementById('group-table-view')?.querySelector(`tr[data-key="${CSS.escape(key)}"], .nl-row[data-needs-key="${CSS.escape(key)}"]`);
        if (row?.matches('.nl-row')) { row.focus({ preventScroll: true }); return; }
        [...(row?.querySelectorAll('button, .dt-primary') || [])].find(b => b.getBoundingClientRect().width && !b.classList.contains('dt-star'))?.focus({ preventScroll: true });
    };
}

/** The row leaves at once (task #24040): the person's own Dismiss is not held under the pointer that rests on the list, and it does not wait for the machine's two writes and the list read. The wait is marked removed in the rows Coral
 *  holds, the table is drawn once (the action pair the other actions use) and the number follows; the returned function puts the wait back, drawn the same way, when the machine refuses or keeps it. */
function leaveNow(session) {
    const rows = (state.liveSessions || []).filter(x => x.session_id === session.session_id && sessionServer(x) === sessionServer(session)), saved = rows.map(r => [r, r.wait_removed]);
    const began = { table: null };
    document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
    const draw = () => { document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began })); importOnce('./inbox_tab.js').then(m => m.updateInboxTab()).catch(() => {}); };
    rows.forEach(r => { r.wait_removed = true; }); // the machine's own mark of a removed wait: Needs you does not list it
    draw();
    return () => { saved.forEach(([r, was]) => { r.wait_removed = was; }); draw(); };
}

/** Clears the wait of a session and says so; the live list is read again so the card and the row go. */
export async function dismissWait(session, button) {
    const settle = keepNeighbour(button);
    if (isAsked(session)) { // asked before the agent went to sleep: hidden in this browser, for that request only
        dismissAsked(session);
        await settle();
        saidDismiss('Hidden until the agent asks something new.', session);
        return;
    }
    if (button) button.disabled = true;
    const putBack = leaveNow(session);
    try {
        const resp = await serverFetch(sessionServer(session), `/api/sessions/live/${encodeURIComponent(session.name)}/dismiss-wait`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: session.session_id, agent_type: session.agent_type || '', ...(dialogOf(session)?.since ? { dialog_since: new Date(dialogOf(session).since).toISOString() } : {}) }),
        });
        if (resp.status === 403 && await resp.json().then(b => b && (b.code === 'owner_only' || b.error === 'owner_only'), () => false)) {
            if (button) button.disabled = false;
            putBack();
            needsToast('Only the account this computer is linked to can dismiss it.', true);
            return;
        }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const said = await resp.json().catch(() => ({}));
        if (said.dialog_hidden) { putBack(); saidDismiss('Dismissed until a new dialog.', session); }
        else if (said.hidden) { const gone = await removeAfterDismiss(session); if (!gone) putBack(); saidDismiss(gone ? 'Removed from Needs you.' : 'Dismissed.', session); } // kept: its card says it is still waiting in its terminal // hidden: a live wait the machine keeps (#11946); one press removes it (#22175)
        else if (said.dismissed) saidDismiss('Dismissed.', session); else needsToast('It was not waiting any more.', false, 4000);
        await loadLiveSessions();
        await settle();
    } catch {
        if (button) button.disabled = false;
        putBack();
        needsToast('Could not dismiss it. Try again.', true);
    }
}

/** Explicit removal hides only this dismissed request, never answers its terminal. */
export function canRemoveWait(session) {
    const server = sessionServer(session);
    const targetAllowed = (!isCloud() && server === 'local') || remoteRemoveWaitAllowed(server, state.servers, { cloud: isCloud() });
    return targetAllowed && canDismissWait(session) &&
        !!session.waiting_for_input && !!session.wait_ignored && !session.wait_removed &&
        !session.sleeping && !session.archived && Number.isFinite(Date.parse(session.waiting_since));
}
export const REMOVE_WAIT_LINE = 'Hides this request from Needs you. Nothing is sent to the agent.';
export async function removeWait(session, button) {
    const current = (state.liveSessions || []).find(row => row.session_id === session.session_id && sessionServer(row) === sessionServer(session));
    if (!canRemoveWait(current) || current.waiting_since !== session.waiting_since || current.waiting_kind !== session.waiting_kind) {
        needsToast('This request has changed. Check the current request.', true); return;
    }
    if (button) button.disabled = true;
    try {
        const request = removeWaitRequest(session, sessionServer(session));
        const response = await serverFetch(request.server, request.path, request.options);
        const body = await response.json().catch(() => ({}));
        if (response.status === 403 && (body.code === 'owner_only' || body.error === 'owner_only')) { needsToast('Only the account this computer is linked to can remove it.', true); return; }
        if (!response.ok) { needsToast(typeof body.error === 'string' ? body.error : `Could not remove it (HTTP ${response.status}).`, true); return; }
        if (body.removed === true) needsToast('Removed from Needs you. Nothing was sent to the agent.', false, undefined, { action: { label: 'Open agent', onClick: () => openAgent(session) } });
        else if (body.dismissed === false) needsToast('It was not waiting any more.');
        await loadLiveSessions();
    } catch { needsToast('Could not remove it. Try again.', true); }
    finally { if (button) button.disabled = false; }
}
