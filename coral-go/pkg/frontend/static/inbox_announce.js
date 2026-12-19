/* The Inbox's screen-reader announcement of who has just started waiting (#4926), moved out of inbox_tab.js so the start path stays the same size (#22675); inbox_tab.js loads it with the first count. */
import { needsYou, askedRow } from './asked_before_restart.js';
import { state } from './state.js';
import { sessionServer } from './server_base.js';
import { resolveSessionIdentity, sessionStateInfo } from './session_state.js';
import { askOf } from './inbox_tab.js';
/** What a Needs you row says an agent waits for, in one string: the state's words, then the agent's own ask when it has one (the same words as the row's two lines, so the announcement never differs from the row). */
const needsWords = s => { const why = sessionStateInfo(s).label, ask = askOf(s); return ask && ask !== why ? `${why}. ${ask}` : why; };
let _announced = null; // the agents that were waiting at the last look (null before the first)
let _said = new Set(); // the agents the live line names now: it is emptied once none of them waits (a line left after the team finished read as a question still open, task #27975)
const waitingKey = s => `${sessionServer(s)}|${s.session_id}`;
/** A screen reader hears who has just started waiting, once each (#4926): "<agent> needs you: <why>" in a polite live region of the Inbox. Only an agent that was not waiting at the last look is new, so a redraw of
 *  the list, a refresh of the same agents, or the page loading with agents already waiting says nothing. It speaks only while the Inbox is on screen: elsewhere the toast ("needs input") and the tab's badge
 *  carry it, and a second voice for the same agent would only repeat it. The look is kept up while the Inbox is not shown, so what waited meanwhile is in the list but not announced when it is opened. */
export function announceNewlyWaiting(tab) {
    const rows = (state.liveSessions || []).filter(needsYou).map(askedRow);
    const now = new Set(rows.map(waitingKey));
    const before = _announced;
    _announced = now;
    if (!before) return;
    const live = document.getElementById('inbox-live');
    if (live && _said.size && ![..._said].some(k => now.has(k))) { live.replaceChildren(); _said = new Set(); }
    const shown = live && tab.classList.contains('active') && !document.getElementById('inbox-local')?.hidden;
    const fresh = rows.filter(s => !before.has(waitingKey(s)));
    if (!shown || !fresh.length) return;
    const span = document.createElement('span'); // a new node each time: the same words for the same agent waiting again are said again
    span.textContent = fresh.map(s => `${resolveSessionIdentity(s)} needs you: ${needsWords(s)}`).join('. ');
    live.replaceChildren(span); _said = new Set(fresh.map(waitingKey));
}
