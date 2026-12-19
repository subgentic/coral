// One notice per recorded waiting episode, even if a transient feed update clears it.
import { state } from './state.js';
import { sessionServer } from './server_base.js';
import { resolveSessionIdentity, askWords } from './session_state.js';
import { withTeam } from './team_names.js';
import { dialogDue, DIALOG_WORDS } from './at_dialog.js';
import { showNotificationToast, escapeHtml } from './utils.js';
import { importOnce } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { needsInputAttention } from './display_activity_hint.js';
const shown = new Map();
const popups = new Map(); // id -> { el, sid, srv, since }: the popup up for that agent's prompt
// A popup closes once its prompt is gone (task #25097's walk, #25174): answered in the terminal, or the agent moved on. A feed update can clear a wait for a moment
// (see the top), so it closes only when the wait has stayed gone, or another prompt has stood in its place, for GONE_MS.
const GONE_MS = 3000;
const goneAt = new Map();
/** A popup closes with its spoken line: the polite region keeps the last words said ("Lead needs your answer: ..."), which would stand there after the prompt is answered (the Codex beta walk, task #27975). */
function closePopup(id, p) {
    p.el?.remove(); popups.delete(id); goneAt.delete(id);
    const said = document.getElementById('notice-live');
    if (said && /needs your answer/.test(said.textContent)) said.textContent = '';
}
// The Operator answered in Coral (a Needs you row, an agent's card or the chat's question card): its popup closes at once, not after the wait has stayed gone.
document.addEventListener('coral:inbox-answered', e => {
    const d = e.detail || {};
    for (const [id, p] of [...popups]) if (p.sid === d.session_id && (!d.server || d.server === p.srv)) closePopup(id, p);
});
function closeGonePopups() {
    for (const [id, p] of popups) {
        if (!p.el?.isConnected) { popups.delete(id); goneAt.delete(id); continue; }
        const row = (state.liveSessions || []).find(x => x.session_id === p.sid && sessionServer(x) === p.srv);
        if (row && needsInputAttention(row) && (row.waiting_since || null) === p.since) { goneAt.delete(id); continue; }
        if (!goneAt.has(id)) { goneAt.set(id, Date.now()); setTimeout(closeGonePopups, GONE_MS); continue; }
        if (Date.now() - goneAt.get(id) >= GONE_MS) closePopup(id, p);
    }
}
window.addEventListener('coral:live-list-rendered', closeGonePopups);
export function raiseNeedsInputAlert(s, id) {
    const since = s.waiting_since;
    if (since && shown.get(id) === since) return;
    if (since) shown.set(id, since);
    const label = escapeHtml(withTeam(resolveSessionIdentity(s), s)); // the role or the name the row shows (the row's own words), not the folder twice; two teams: "Orchestrator (team-a)" (#10134)
    const detail = s.waiting_summary ? escapeHtml(askWords(s.waiting_summary)) : dialogDue(s) ? escapeHtml(DIALOG_WORDS) : null; // an agent at a dialog says it needs one click (#11430)
    const sessionName = s.name;
    const agentType = s.agent_type;
    const sessionId = s.session_id;
    const sessionSrv = sessionServer(s);
    const openSession = () => importOnce('./sessions.js').then(m => m.selectLiveSession(sessionName, agentType, sessionId, sessionSrv)).then(() => window.showChatView?.()); // the chat card is where the answer is (#10141)
    // The question is announced once: with its card on screen in this agent's chat (a role=alert that says it) the toast is there to see and use but does not say it again (#10374).
    const cardShown = state.currentSession?.session_id === sessionId && [...document.querySelectorAll('#live-history-messages > .chat-needs-input')].some(e => e.getClientRects().length > 0);
    // Phone, Needs you open: the row is the notice, a toast would cover it (#17733)
    const t = document.getElementById('group-table-view');
    if (!(isPhoneLayout() && t?.dataset.group === 'hub-inbox:needs' && t.getClientRects().length)) {
        // One popup per agent (#25028): its next prompt replaces the one still up, never stacks a second.
        popups.get(id)?.el?.remove(); goneAt.delete(id);
        const before = new Set(document.querySelectorAll('.notification-toast'));
        showNotificationToast(label, detail, openSession, { silent: cardShown });
        popups.set(id, { el: [...document.querySelectorAll('.notification-toast')].find(e => !before.has(e)), sid: sessionId, srv: sessionSrv, since: since || null });
    }
    // Opt-in desktop alert while this tab is in the background; names only.
    // attention.js is read when the first alert is due, not at start (the start weight is guarded): the count it keeps is only ever needed from then on
    // Whether the tab is in the background is decided now, when the alert is raised: attention.js answers after it has loaded, and a tab that was visible at the reply and hidden by then must not count it (#10396)
    if (document.hidden) importOnce('./attention.js').then(m => m.noteRow(m.KIND_NEEDS_INPUT, s, id, openSession)).catch(() => {});
}

