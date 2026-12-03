/* Send now (#7727), loaded when it is pressed. The server answers sent once it has typed the board notice into the agent's terminal; that is not delivery: a screen over the
 * agent's input (beta walk 8: a hook browser) takes the keys. So a typed send is said as typed, Sent follows only when the agent has read them all (a partial read is said as
 * progress), and if some are still unread after sendConfirm.ms a toast and the Options panel say they are still held, why that may be, and the way out (task #23579).
 * Each wait belongs to one agent (its computer, session and name): the held line is drawn only while that agent is open. */
import { state } from './state.js';
import { showToast } from './utils.js';
import { serverFetch, currentServer, sessionServer } from './server_base.js';
import { responseErrorText } from './server_status.js';
import { waitingCount, watchRows } from './waiting.js';

export const TYPED = "Typed into the agent's terminal. Coral says Sent once the agent reads them.";
export const SENT = 'Sent: the agent read its team messages.';
export const HELD = 'Still held: the agent has not read them. Something may be open over its input (a menu or another screen). Use Options > Show terminal, close it, then Send now.';
export const sendConfirm = { ms: 20000 }; // how long a typed send waits for the agent to read them all before it is called held
const waits = new Map(); // agent key -> { left, timer, held }: a typed send's agent, its unread count now, and whether its wait ran out
let busy = false;

const keyOf = row => (row && row.name ? `${sessionServer(row)}\n${row.session_id || ''}\n${row.name}` : '');
const partial = (read, left) => `The agent read ${read}; ${left} still held. Coral says Sent once it reads them all.`;

/** What is said after a Send now, from the server's answer. */
export function sendNowToast(r) {
    if (r && r.nothing_waiting) return 'No unread team messages wait for this agent.';
    if (r && r.draft_in_box) return 'There is a draft in the agent\'s input box: nothing was sent. Send or clear it first.';
    if (r && r.prompt_open) return 'A prompt is open in the agent\'s terminal: nothing was sent into it. Answer it first.';
    if (r && r.sent) return TYPED;
    return 'Not sent' + (r && typeof r.why === 'string' && r.why ? ': ' + r.why : '.');
}

/** The held line, first in the Options panel, for the agent `key` ('' text removes it). */
function heldLine(key, text) {
    let p = document.getElementById('composer-waiting-held');
    if (!text) { p?.remove(); return; }
    const d = document.getElementById('composer-waiting-detail');
    if (!d) return;
    if (!p) { p = document.createElement('p'); p.id = 'composer-waiting-held'; p.className = 'composer-waiting-why'; p.setAttribute('role', 'status'); const t = document.getElementById('composer-waiting-title'); if (t && d.contains(t)) t.after(p); else d.prepend(p); } // under the module's title (task #24022)
    p.dataset.agent = key;
    if (p.textContent !== text) p.textContent = text;
}

/** Each row of the open agent: its own held line or none; Sent when its wait's unread count reaches 0; a fall short of 0 is progress, and the wait goes on. */
watchRows(row => {
    const key = keyOf(row), w = waits.get(key), n = waitingCount(row);
    const p = document.getElementById('composer-waiting-held');
    if (p && p.dataset.agent !== key) p.remove(); // another agent's line never stays on this one
    if (!w) return;
    if (n === 0) { clearTimeout(w.timer); waits.delete(key); heldLine(key, ''); showToast(SENT); return; }
    if (n < w.left) showToast(partial(w.total - n, n));
    w.left = n;
    if (w.held) heldLine(key, HELD);
});

export async function sendNow() {
    const s = state.currentSession;
    if (!s || busy) return;
    busy = true;
    try {
        const resp = await serverFetch(currentServer(), `/api/sessions/live/${encodeURIComponent(s.name)}/waiting/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agent_type: s.agent_type, session_id: s.session_id }),
        });
        if (!resp.ok) { showToast(await responseErrorText(resp, currentServer(), `Not sent (HTTP ${resp.status}).`)); return; }
        const r = await resp.json();
        showToast(sendNowToast(r));
        if (!(r && r.sent)) return;
        const key = keyOf(s), old = waits.get(key);
        if (old) clearTimeout(old.timer);
        heldLine(key, '');
        const left = waitingCount((state.liveSessions || []).find(x => keyOf(x) === key)) || 1;
        const w = { left, total: left, held: false };
        w.timer = setTimeout(() => {
            if (waits.get(key) !== w) return;
            w.held = true;
            if (keyOf(state.currentSession) !== key) return; // said when that agent is open again
            heldLine(key, HELD);
            showToast(HELD, true);
        }, sendConfirm.ms);
        waits.set(key, w);
    } catch (e) {
        showToast('Not sent: ' + (e && e.message ? e.message : 'the server did not answer.'));
    } finally { busy = false; }
}
