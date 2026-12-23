import { importOnce } from './import_once.js';
const { isFirstTeamChat } = await importOnce('./first_team_chat_state.js');
import { loadStyles } from './lazy_styles.js';
import { makeBubble } from './chat_bubbles.js';
import { appendContent } from './chat_content.js';
import { unwrapPastedContent } from './pasted_content.js';
import { appendCoralNotice, isCoralNudge } from './pending_messages.js';
import { renderMessage } from './chat_messages.js';
await loadStyles('chat_team_instructions.css');
// The notices Coral types as one fixed line (routes/typed_notices.go) and the person's lines after them are one user turn when the agent was busy (#19534, #28728; the same split as agent.SplitNudge): the notices, then
// their lines as their own turn. Each notice line is matched whole, so a notice with a body (a task with its description, a stop-hook block) is never taken apart.
// The sentence the nudge ends with when the newest unread message is from another board (background/notifier.go, #9054): Coral's, so it stays in the Coral reminder (task #28760; agent.crossBoardNudgeTail).
const CROSS_BOARD_TAIL = String.raw`(?: Message #\d+ is from another board; 'coral-board read' shows how to answer it\.)?`;
const DELIVERY_LINES = [
    new RegExp(String.raw`^You have (?:\d+ )?unread messages? on the message board\.(?: Run 'coral-board read' to see them\.` + CROSS_BOARD_TAIL + ')?$'),
    /^\[Task #\d+ completed by [^\]\r\n]+\] Outcome: [a-z]+\. Run 'coral-board task detail \d+' to see the message\.$/,
    new RegExp(String.raw`^\[Wait resolved\] [^\r\n]+ Run 'coral-board (?:read|task detail \d+)' to (?:see the message|review)\.` + CROSS_BOARD_TAIL + '$'), // the wait notice for a message from another board ends with the same sentence (task #28778)
    /^\[Task #\d+ (?:reminder|stalled)\] [^\r\n]+\.$/,
    /^\[Coral review pool\] A review is waiting\. [^\r\n]+$/,
];
const GLUED_NUDGE = new RegExp(String.raw`^(You have (?:\d+ )?unread messages? on the message board\. Run 'coral-board read' to see them\.` + CROSS_BOARD_TAIL + String.raw`)[ \t]*(\S.*)$`);
/** Puts the line break back between a leading nudge and the words typed right after it on the same line (#28737; the same as agent.unglueNudge). */
export function unglueNudge(text) {
    const lines = String(text || '').split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (!t || DELIVERY_LINES.some(re => re.test(t))) { out.push(lines[i]); continue; } // a whole notice first: the cross-board sentence is optional in GLUED_NUDGE (task #28760)
        const m = GLUED_NUDGE.exec(t);
        if (m) return out.concat([m[1]], unglueNudge(m[2]).split('\n'), lines.slice(i + 1)).join('\n');
        break;
    }
    return String(text || '');
}
/** The leading notice lines of a turn and the lines after them: { notices: 'a\nb', typed } or null when the turn is not notice lines followed by more text. */
export function splitDeliveryLines(text) {
    const lines = unglueNudge(String(text || '').trim()).split('\n'), notices = [];
    let i = 0;
    for (; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        if (!DELIVERY_LINES.some(re => re.test(line))) break;
        notices.push(line);
    }
    const typed = lines.slice(i).join('\n').trim();
    return notices.length && typed ? { notices: notices.join('\n'), typed } : null;
}
export function appendInstructions(msg, container) {
    const text = unwrapPastedContent(msg.content || '');
    // The first chat's steps before the greeting are hidden by chat_team_instructions.css (task #24499).
    document.getElementById('live-history-messages')?.classList.toggle('first-team-chat', isFirstTeamChat());
    // This first chat begins with the Orchestrator's greeting. Its launch prompt
    // and board bootstrap remain in the transcript, without becoming UI notes.
    if (isFirstTeamChat() && msg.type === 'user' && msg.coral_notice !== false &&
        (text.includes('You are the orchestrator of this team, and the person who launched it is new to Coral.') ||
         /You were automatically joined to message board/.test(text))) return true;
    const mixed = msg.type === 'user' && msg.coral_notice !== false && splitDeliveryLines(text);
    if (mixed && !isCoralNudge(mixed.typed)) { // the Coral reminder box holds only the notice lines; the person's own words are a bubble of their own below it (#28728)
        appendCoralNotice(container, mixed.notices, false);
        renderMessage({ ...msg, content: mixed.typed, coral_notice: false }, container);
        return true;
    }
    if (msg.type !== 'user' || msg.coral_notice === false ||
        !/You were automatically joined to message board "[^"\n]+"/.test(text) ||
        !text.includes('Use the coral-board CLI to communicate with your teammates:') ||
        !text.includes('Do NOT run coral-board join')) return false;
    const bubble = makeBubble('chat-note', '');
    const details = document.createElement('details'); details.className = 'chat-team-instructions';
    const summary = document.createElement('summary'); summary.textContent = 'Team instructions';
    const source = document.createElement('pre'); source.textContent = text;
    details.append(summary, source); bubble.append(details); appendContent(container, bubble);
    return true;
}
