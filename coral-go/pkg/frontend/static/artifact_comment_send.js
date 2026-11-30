/* Send to agent on an artifact comment (#6357, #6456): the owner picks one comment, then the agents on its board to ask, 1 to 10, and Coral posts one board message to each, from the owner, with the comment quoted as
 * untrusted text. This draws the picker that opens inside the comment's card (in the comments panel's own style) and what came of the ask; artifact_comments.js owns the state and the requests. Everything shown is text.
 * On the computer itself, and through Coral Hub for its owner when the Hub's account says comment_send (#14549, the route is Launch-tier owner-only, #11354). An agent that is asleep or not running cannot be picked (the server refuses it too); one already asked into this thread says so; the agent's reply is a reply in the thread. */

export const MAX_AGENTS = 10;
/** The one agent offered on a file of an agent on no team (#18105): the server finds its uploader. */
export const NO_TEAM_AGENT = 'the agent that uploaded this file';
/** The most characters of a comment an agent is sent (the computer's own cap, sendCommentCap): the owner reads all of it, the agent the first this many (#14549). */
export const SEND_COMMENT_CAP = 700;

// What the server's answer for one agent says to the person.
const RESULT_WORDS = {
    sent: 'Asked',
    already_asked: 'Already asked',
    already_sent: 'This edit was already sent',
    asleep: 'Asleep: wake it first',
    unavailable: 'Not running',
    not_on_board: 'Not on this board',
    paused: 'The board is paused',
    queued: "Busy: it gets this when it is free",
    failed: 'Could not be asked: try again',
};
export const resultWords = (r) => RESULT_WORDS[r.state] || r.reason || 'Not asked';

/** Where an agent's ask stands (#14129, the Operator: 'tell me when the agent has read the message'): replied (it answered in the thread), read (the server saw the agent's OWN read call return the thread or the message that delivered the comment: read_at, with its time; an older server's 'seen' alone is read without a time) or sent. Never 'unread': an absent read_at is unknown. */
export const askState = k => (k.queued ? 'queued' : k.replies > 0 ? 'replied' : (k.readAt || k.seen) ? 'read' : 'sent'); // queued: the agent is busy, the comment is held until it is free (#14860); it comes first: a held comment is unread whatever the agent said before (task #22931, it showed "replied" for a reply that had not arrived)

/** What an agent with an open ask into this thread is called in the picker: asked, how many times it has replied, whether it has seen the thread and whether it was reminded. */
export const askedWords = (k) => (k.replies > 0 ? `Already asked, ${k.replies} repl${k.replies === 1 ? 'y' : 'ies'} so far` : 'Already asked') + (k.seen ? `, seen by ${k.agent}` : '') + (k.nudged ? ', reminded' : ''); // seen: the agent read the thread; nudged: Coral typed it ONE reminder (#11722)

import { el } from './dom_el.js';
import { keyLabel } from './server_base.js';

/** The team as a person knows it: its name, or "this team" while only its internal id (b-...) is known (#12112: the panel said "b-e7toicgto5"). */
export const teamWords = board => { const name = keyLabel(board); return /^b-[a-z0-9]{6,}$/i.test(name) ? 'this team' : name; };

/** Whether an agent of the board's status list can be asked now, and why not: asleep and not running cannot (the server refuses them as well). */
function askableState(a) {
    const av = String(a.availability || '');
    if (av === 'sleeping') return { can: false, why: 'Asleep: wake it first' };
    if (av === 'offline' || av === 'unavailable') return { can: false, why: 'Not running' };
    return { can: true, why: '' };
}

/** Why the picker is empty (#13687), in plain words: which computer was asked, how many agents it listed, and how many of those cannot be named (no role on the team, or a terminal). The computer argument is its name, or empty for this computer. */
export function emptyWords(computer, listed, shown) {
    const where = computer ? `the computer ${computer}` : 'this computer';
    if (!listed) return `No agent on this board can be asked: ${where} lists no agent on it.`;
    const dropped = listed - shown;
    return `No agent on this board can be asked: ${where} lists ${listed} agent${listed === 1 ? '' : 's'}, ${dropped} without a role on the team or a terminal.`;
}

/** The agents of the board that can be named in a send: the status list's agents that have a role (the name the board knows them by) and are not terminals; ordered as listed. */
export function pickableAgents(list) {
    const out = [];
    for (const a of list || []) {
        const role = String(a.role || '').trim();
        if (!role || a.agent_type === 'terminal') continue;
        out.push({ role, name: String(a.name || role), type: String(a.agent_type || ''), ...askableState(a) });
    }
    return out;
}

/** The agents a long list leads with (#19807): the one that made the artifact, then the Orchestrator, each once; empty when neither is on the list (then every agent is shown, as before). `maker` is a role. */
export const frontAgents = (agents, maker) => [agents.find(a => maker && a.role.toLowerCase() === String(maker).toLowerCase()), agents.find(a => /^orchestrator$/i.test(a.role))].filter((a, i, all) => a && all.indexOf(a) === i);

/**
 * The block under a comment's actions. `x`: { board, agents: array | null (loading) | 'error', picked: Set of roles, asked: Map role(lowercase) -> text, results: array | null, busy, error, onToggle(role), onCancel(), onSend(), front: the maker's role, restOpen, onRest(open) }.
 * Returns the element; the caller puts it in the card and keeps focus where it was.
 */
export function buildSendBlock(x) {
    const box = el('div', 'ac-ask'); box.setAttribute('role', 'group');
    const title = el('p', 'ac-ask-title', x.title || (x.count > 1 ? `Send ${x.count} open comments to agents on ${teamWords(x.board)}, in time order` : `Send this comment to agents on ${teamWords(x.board)}`)); title.id = `ac-ask-title-${x.id}`;
    box.setAttribute('aria-labelledby', title.id);
    box.append(title);
    box.append(el('p', 'ac-ask-note', x.note || 'Each agent you pick gets this comment as a message. They answer in this thread.'));
    if (x.long) box.append(el('p', 'ac-ask-note ac-ask-long', `Only the first ${SEND_COMMENT_CAP} characters are sent to the agent.`));
    if (x.agents === null) { box.append(el('p', 'ac-ask-note', 'Looking for the agents on this board…')); }
    else if (x.agents === 'error') { box.append(el('p', 'ac-error', 'The agents of this board could not be read.')); }
    else if (!x.agents.length) { box.append(el('p', 'ac-ask-note', x.empty || 'No agent on this board can be asked.')); }
    else {
        const list = el('ul', 'ac-ask-list'), rest = el('ul', 'ac-ask-list'), front = frontAgents(x.agents, x.front), hidden = [];
        let n = 0;
        const full = x.picked.size >= MAX_AGENTS;
        for (const a of x.agents) {
            const li = el('li', 'ac-ask-agent');
            const label = el('label', 'ac-ask-label');
            const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = a.role;
            const asked = x.asked.get(a.role.toLowerCase());
            cb.checked = x.picked.has(a.role);
            // Not pickable (asleep, not running, already asked, answered, busy, the cap): aria-disabled and still focusable, so a keyboard and a screen reader reach the box and read WHY (aria-describedby),
            // and a click or Space does nothing (a disabled box is skipped by Tab and says nothing of its reason).
            const off = !a.can || !!asked || !!x.results || x.busy || (full && !cb.checked);
            if (off) cb.setAttribute('aria-disabled', 'true');
            cb.addEventListener('click', (e) => { if (off) e.preventDefault(); });
            cb.addEventListener('change', () => { if (!off) x.onToggle(a.role); });
            label.append(cb, el('span', 'ac-ask-name', a.role));
            if (a.name && a.name.toLowerCase() !== a.role.toLowerCase()) label.append(el('span', 'ac-ask-sub', a.name));
            li.append(label);
            const into = !front.length || front.includes(a) ? list : rest; if (into === rest) hidden.push(a.role);
            const res = x.results && x.results.find(r => r.agent.toLowerCase() === a.role.toLowerCase());
            const why = res ? resultWords(res) : (asked || (!a.can ? a.why : ''));
            if (why) {
                const s = el('span', 'ac-ask-state' + (res && (res.state === 'sent' || res.state === 'queued') ? ' ac-ask-sent' : ''), why); s.id = `ac-ask-why-${x.id}-${n++}`;
                li.append(s); li.dataset.state = res ? res.state : (asked ? 'asked' : 'unavailable');
                cb.setAttribute('aria-describedby', s.id);
            } else if (off && full && !x.results) cb.setAttribute('aria-describedby', `ac-ask-cap-${x.id}`);
            into.append(li);
        }
        box.append(list);
        if (hidden.length) { // the rest of the team (#19807): shut behind one line, open when one of them is ticked or answered
            const d = el('details', 'ac-ask-rest'); d.append(el('summary', '', `More agents (${hidden.length})`), rest);
            d.open = !!x.restOpen || hidden.some(r => x.picked.has(r) || (x.results && x.results.some(q => q.agent.toLowerCase() === r.toLowerCase())));
            d.addEventListener('toggle', () => x.onRest?.(d.open)); box.append(d);
        }
        if (full && !x.results) { const cap = el('p', 'ac-ask-note', `Up to ${MAX_AGENTS} agents at a time.`); cap.id = `ac-ask-cap-${x.id}`; box.append(cap); }
    }
    if (!x.results && x.onNow && box.querySelector('input[type="checkbox"]')) { // "Now" (#14860): a comment waits for a busy agent (mid-turn or with a task); this one waits only for the end of its turn, never typed mid-turn
        const nowLabel = el('label', 'ac-ask-now'); const nowBox = document.createElement('input'); nowBox.type = 'checkbox'; nowBox.checked = !!x.now; nowBox.disabled = !!x.busy;
        nowBox.addEventListener('change', () => x.onNow(nowBox.checked));
        nowLabel.append(nowBox, el('span', '', 'Deliver now, even if the agent has a task (it still waits for the end of its turn)'));
        box.append(nowLabel);
    }
    const err = el('p', 'ac-error', x.error || ''); err.setAttribute('role', 'alert'); err.hidden = !x.error; box.append(err);
    const row = el('div', 'ac-composer-row');
    const cancel = el('button', 'btn ac-cancel', x.results ? 'Close' : 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', x.onCancel);
    row.append(cancel);
    if (!x.results) {
        const n = x.picked.size;
        const send = el('button', 'btn btn-primary ac-ask-go', n > 1 ? `Send to ${n} agents` : 'Send to agent'); send.type = 'button';
        send.disabled = n === 0 || x.busy;
        send.addEventListener('click', x.onSend);
        row.append(send);
    }
    box.append(row);
    return box;
}
