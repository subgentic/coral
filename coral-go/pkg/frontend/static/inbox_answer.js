const { beginInboxAction } = await importOnce('./inbox_action_feedback.js');
/* Answering from the Inbox (#10400, Beta tester #10394): a Needs you row for an agent that asks a question or for a permission carries the card's own choices (Yes, No, Red, Blue ...) as buttons, so a person answers
 * where they found it. The choices are read the way the chat reads them (the chat reply's prompt_options for that agent) and answered through the same route as the chat card (POST .../answer-prompt: the server re-reads the
 * terminal and sends the digit only if the option is still on screen under that label). A question the card cannot answer by one choice (a multi-select, a review step, a text answer, many choices) has no buttons: Open
 * stays for the full card. The labels are the CLI's own words, set as text.
 * A request that can only be rejected (cut, or holding a hidden character, or not text: the reply's only_reject, on prompt_options or on the pending tool, #11399) has no Allow on a row: only the No form of the card's
 * answers is a button, and the row says so; the server refuses an Allow for it too.
 * A row never grants more than this one time (#10400, Security): the choices that say "don't ask again", "always", "allow all", "this session", "switch to ..." are left to Open. The click re-reads the card and
 * sends only when it is still the ask the row was drawn for (the ask_id the chat reply carries, checked again by the server); otherwise the row is drawn again and says so. A viewer through the Hub has no buttons. */
import { serverFetch, sessionServer } from './server_base.js';
const { recognizedArrowApproval } = await importOnce('./inbox_approval_menu.js');
import { showToast } from './utils.js';
import { blockedReason, hubBlocked } from './hub_access.js';
import { resolveSessionIdentity } from './session_state.js';
import { waitIgnored, markAnswered, answeredHere } from './asked_before_restart.js';
import { updateInboxTab } from './inbox_tab.js';
import { openAgent } from './agent_live.js';
import { importOnce } from './import_once.js';
const { numbered } = await importOnce('./goal_task_words.js');
import { loadStyles } from './lazy_styles.js';
// The Inbox's sheets, in the order they were added before the Inbox group (task #26710): the group evaluates its members before inbox_sidebar.js's own body, so without this the member sheets (needs_ledger.css...) came before
// the ones the body loads (needs_actions.css...) and rules of the same weight swapped winners (the Answer button across the row, the artifact icon colours, the phone's Waiting tabs). Not awaited one by one: the links are added in this order, all at once. loadStyles loads a sheet once.
const INBOX_SHEET_ORDER = ['filter_menu.css', 'needs_actions.css', 'inbox_review_groups.css', 'inbox_folders.css', 'inbox_bar.css', 'needs_rows_compact.css', 'empty_state_card.css', 'inbox_agent_group.css', 'needs_phone.css', 'inbox_footer.css', 'data_table_goals.css', 'view_list.css', 'agent_copy_button.css', 'phone_detail_chrome.css', 'detail_more.css', 'artifact-comments.css', 'list_row_modes.css', 'team_tasks.css', 'people.css', 'pictures.css', 'goal_close.css', 'goal_page.css', 'team_startup_waits.css', 'thread_story.css', 'activity_kind_menu.css', 'needs_ledger.css', 'theme_pictures.css', 'goal_decisions.css', 'goal_ledger.css', 'goal_toolbar.css', 'fold_all_button.css', 'inbox_answer.css', 'needs_toast.css', 'inbox_proposals.css'];
await Promise.all(INBOX_SHEET_ORDER.map(name => loadStyles(name)));
await loadStyles('inbox_answer.css'); // the step line's rules (#11981) are a sheet of their own: not in the start's stylesheet, and here before any step is drawn
const { canDismissWait, dismissButton, dismissWait, canRemoveWait, removeWait, REMOVE_WAIT_LINE, keepNeighbour } = await importOnce('./dismiss_wait.js'); // a lazy module loads the others it needs through importOnce, so a failed load is retried
const { shortWait, WAIT_LIMIT_MS } = await importOnce('./waiting_text.js');
const mk = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, ...(text ? { textContent: text } : {}) });
importOnce('./inbox_row_keys.js'); // the arrow keys between the rows of Needs you (#17226)

const MAX_CHOICES = 4;
// Choices that last past this one answer, or change how the agent runs: never a button on a list row (each CLI's own words: Claude's "Yes, and don't ask again for ..." and "Yes, allow all edits during this session", Codex's "Yes, and don't ask again", Antigravity's "always allow").
const LASTING = /don.?t ask|install|always|never|allow all|all edits|session|conversation|switch to|persist|remember|from now on|auto mode|accept edits/i; // 'never' ("never show again", "never ask again") is a lasting setting too (#14728: Codex's rate-limit notice drew its "Keep current model (never show again)" as a button)
// A permission's choice is a button only when the WHOLE label (a trailing key hint like "(y)" and final punctuation dropped) is one of these one-time forms, and nothing else (Security Reviewer, #10462): Yes, Allow or Approve,
// optionally "once", "this once", "proceed", "continue", Antigravity's "run command"; No, Deny or Reject, optionally "cancel" or Codex's "and tell <CLI> what to do differently". Everything else, including every phrasing that
// lasts ("never ask again", "forever", "trust this workspace", "for the rest of this task") and every one that names a place, is left to Open.
const ONE_TIME = /^(?:(?:yes|allow|approve)(?:,? (?:once|this once|proceed|continue|run command))?|(?:no|deny|reject)(?:,? (?:cancel|exit|skip|and tell \w+ what to do differently))?)$/i;
const PERMISSION_WORDS = /^(yes|allow|approve)\b/i, SCOPE = /project|director|folder|repositor|\ball\b|\bfrom\b|\/|~/i;
const KEY_HINT = /\s*\((?:[a-z]|esc|enter|tab|shift\+tab|ctrl\+[a-z])\)$/i; // only a key in brackets is a hint: any other bracket ("(always)", "(all projects)") stays in the label, so the full match fails
// The answers of a request that can only be rejected: the No form of each CLI's words (the server accepts only these, 409 only_reject, for the rest).
const REJECT_FORM = /^(?:no|deny|reject|cancel)\b/i;
/** What a row says of a request Coral did not read in full (#15501): no answer is drawn, not even No; the terminal is the way on. A request read whole that only hides a character keeps its No (#15140). */
const UNREAD_ROW = 'Coral could not read this request in full. Answer it in the agent\u2019s terminal.';
// A CLI's own word that means nothing to a new person, said plainly on the button (walk 5 item 3, task #23400): Codex's folder trust offers "Back to Agent Command Center", which leaves the folder untrusted.
// Only the drawn words change: the label sent and checked against the screen stays the CLI's own (the hover shows it).
const PLAIN_LABELS = new Map([['back to agent command center', "Don't trust"]]);
const plainLabel = label => PLAIN_LABELS.get(String(label || '').trim().toLowerCase()) || label;
const wholeLabel = label => label.trim().replace(KEY_HINT, '').replace(/[.!\s]+$/, '');
const plainlyOneTime = (label, permission) => permission ? ONE_TIME.test(wholeLabel(label)) : !LASTING.test(label) && !SCOPE.test(label); // a question card's own choices (Red, Blue) pass the words that mark a lasting or wide one
const answering = new Set(), answered = new Set(), changedWarnings = new Set();
export { answeredHere }; // the answered wait is kept with needsYou (asked_before_restart.js), so every Needs you count drops it at once (task #28607)
const changedQuestion = () => { for (const old of changedWarnings) old.remove(); changedWarnings.clear(); const toast = showToast('That question changed; look at it again.', true, 4000); changedWarnings.add(toast); };
const read = new Map(); // server:session:waiting_since -> the choices, read once per ask
// A read that found no choices is read again a few times (task #25087): an agent's hook says "Wants to know: Pick a color" a moment before its terminal draws the menu, and a row that read in
// that moment kept "no choices" for as long as the agent waited (no buttons at 1280, while the phone, read later, had Red and Blue). Once choices are found, or after the last try, it stops.
const REREAD_MS = [1000, 2000, 4000, 8000, 16000];
const rereads = new Map(), rereadDue = new Set(), cellsOf = new Map(); // askKey -> the tries made; the asks with a try waiting; askKey -> the cells drawn for it (a redraw makes a new one)
const stepClean = t => String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim(); // the dialog's own words, as one clean line, uncut
const stepCut = t => (t.length > 80 ? `${t.slice(0, 79)}…` : t); // what is drawn: a cut field says so

// Claude's (#14110) and Antigravity's (#28085) folder-trust menus are the named lasting folder grants a row may answer (Security): the server says so (trust_offer: the menu is that agent's exact two options,
// the person's own dashboard, a folder Coral may trust) and names the folder it read from the screen (trust_folder, plus canonical trust_folder_resolved); this side checks the same exact labels/order again,
// draws the folder as plain text and asks once more before Yes. Without the offer (a Hub viewer, a folder Coral may not trust, a screen without a folder line) only No is a button and the rest is left to Open.
const TRUST_NO = 'no, exit', TRUST_YES = 'i trust this folder', TRUST_AGY_YES = 'yes, i trust this folder', TRUST_AGY_QUESTION = 'Do you trust the contents of this project?';
const trustMenu = (po, agentType = '') => {
    const o = po && po.options;
    if (!po || !po.unnumbered || po.multi || !Array.isArray(o) || o.length !== 2) return null;
    const isAgy = agentType === 'agy';
    if (agentType && agentType !== 'claude' && !isAgy) return null;
    const no = isAgy ? o[1] : o[0], yes = isAgy ? o[0] : o[1];
    const clean = x => String(x && x.label || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (isAgy) {
        if (clean(yes) !== TRUST_AGY_YES || clean(no) !== TRUST_NO || stepClean(po.question) !== TRUST_AGY_QUESTION) return null;
    } else {
        const said = x => clean(x).replace(/^yes,\s*/, '');
        if (clean(no) !== TRUST_NO || said(yes) !== TRUST_YES || !/^yes,/i.test(String(yes && yes.label || '').trim())) return null;
    }
    if (!Number.isInteger(Number(no.n)) || !Number.isInteger(Number(yes.n))) return null;
    const folder = typeof po.trust_folder === 'string' ? po.trust_folder : '';
    const resolved = typeof po.trust_folder_resolved === 'string' ? po.trust_folder_resolved : '';
    const offered = po.trust_offer === true && folder && stepClean(folder) === folder; // a folder with a hidden or control character is never offered
    return {
        no, yes, why: stepClean(po.trust_why).slice(0, 160),
        folder: offered ? folder : '',
        resolved: offered && resolved && stepClean(resolved) === resolved ? resolved : '',
    };
};

// Codex's "Approaching rate limits" notice (#14774, #14728 part (a); Security's conditions): the second lasting choice a row may answer, a named exception found by structure. The server says so (rate_limit_offer, with the
// model it read from the screen's own first option, to the person's own dashboard only); this side checks the same three labels again, draws the model as plain text and asks once more before choice 1 (it changes the
// model the agent runs with) and choice 3 (it stops the reminder for good). Without the offer (a Hub viewer, another menu) the generic rule stands: only Keep current model is a button.
const RL_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,63}$/;
const rateLimitMenu = po => {
    const o = po && po.options, offer = po && po.rate_limit_offer;
    if (!po || po.unnumbered || po.multi || !offer || typeof offer.model !== 'string' || !RL_MODEL.test(offer.model) || !Array.isArray(o) || o.length !== 3) return null;
    const said = x => String(x && x.label || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!o.every((x, i) => Number(x.n) === i + 1)) return null;
    if (!said(o[0]).startsWith(`switch to ${offer.model.toLowerCase()}`) || said(o[1]) !== 'keep current model' || !said(o[2]).startsWith('keep current model (never show again)')) return null;
    return { model: offer.model, switchTo: o[0], keep: o[1], never: o[2] };
};

// Claude's "Claude wants to use your browser" menu (#14151): the server reads it by structure (browser_menu: the title, then exactly these three rows in this order, one marked, no numbers, no footer). The row takes ONE of
// them: "Not now" (Claude goes on without browser tools; nothing is installed, nothing is remembered). "Install extension" opens the person's Chrome and "Don't ask again" is lasting, so neither is a button: the row says so.
// This side checks the same three labels again, so a menu that is not exactly this one gets no button.
const BROWSER_LABELS = ['install extension', 'not now', "don't ask again"];
const browserMenu = po => {
    const o = po && po.options;
    if (!po || po.browser_menu !== true || !po.unnumbered || po.multi || !Array.isArray(o) || o.length !== 3) return null;
    if (!o.every((x, i) => String(x && x.label || '').trim().toLowerCase() === BROWSER_LABELS[i] && Number.isInteger(Number(x.n)))) return null;
    return { notNow: o[1] };
};
const BROWSER_NOTE = 'Not now: Claude goes on without browser tools; nothing is installed. Dismiss only hides this notice; Claude keeps waiting. To install the extension, or to stop being asked, open the agent.';

/** The card's one-time choices and the ask they belong to: { ask, picks, onlyReject } ({ ask: '', picks: [] } when the card cannot be answered by one choice). onlyReject: the request can only be rejected, and picks are then only the No form. */
async function readAsk(s) {
    const params = new URLSearchParams({ after: '0', limit: '1', session_id: s.session_id, agent_type: s.agent_type || '' });
    const resp = await serverFetch(sessionServer(s), `/api/sessions/live/${encodeURIComponent(s.name)}/chat?${params}`);
    if (!resp.ok) return { ask: '', picks: [], onlyReject: false };
    const reply = await resp.json().catch(() => null) || {};
    const po = reply.prompt_options;
    const onlyReject = !!(po && po.only_reject) || !!(reply.pending && reply.pending.input && reply.pending.input.only_reject === true);
    const unreadable = !!(po && po.unreadable) || !!(reply.pending && reply.pending.input && reply.pending.input.unreadable === true);
    const hookNote = stepClean(po && po.hook_note).slice(0, 600);
    const none = { ask: '', picks: [], onlyReject, unreadable, hookNote };
    if (unreadable) return none; // not read in full: no answer of any kind on a row, and none of the request drawn as if it were the request (#15501)
    if (!po || po.multi) return none;
    // Codex's "Review hooks" opens its hooks browser, a screen only a person at the terminal can drive and leave: the server refuses it from a row (409 hooks_review_in_terminal, task #23578), so the row never offers it
    // and says where it is done (task #28021: a lone agent's row had it as a button that was always refused).
    const REVIEW_HOOKS = /^review hooks\b/i, reviewHooks = s.agent_type === 'codex' && (po.options || []).some(o => REVIEW_HOOKS.test(String(o.label || '').trim()));
    const hooksWhy = picks => !reviewHooks ? '' : picks.some(o => /^trust all\b/i.test(String(o.label || '').trim())) ? 'To review the hooks one by one, open the agent.' : 'To review or trust the hooks, open the agent.';
    if ((po.review || []).length) { // the last step of a multi-question dialog, "Ready to submit your answers?": the row can take it, since a Submit sends only what the person already chose (#11981)
        const submit = (po.options || []).find(o => (o.action || 'select') === 'select' && /^submit\b/i.test(String(o.label || '')) && Number.isInteger(Number(o.n)));
        const full = po.review.map(r => `${stepClean(r.question)}: ${stepClean(r.answer)}`).join(' · '), drawn = po.review.map(r => `${stepCut(stepClean(r.question))}: ${stepCut(stepClean(r.answer))}`).join(' · ');
        const lines = ['Submit these answers?', ...po.review.map(r => `${stepCut(stepClean(r.question))}: ${stepCut(stepClean(r.answer))}`)];
        return submit && !onlyReject ? { ask: String(po.ask_id || ''), picks: [submit], onlyReject, step: `Submit these answers? ${drawn}`, stepFull: `Submit these answers? ${full}`, lines } : none; // exactly what the screen shows now, every question with its answer: the click compares the UNCUT text, a field cut for drawing wears an ellipsis and the hover is the whole line (#11997, Security)
    }
    const browser = browserMenu(po);
    if (browser) return { ask: String(po.ask_id || ''), picks: [browser.notNow], onlyReject, browser: true, question: '' }; // only Not now is a button; Install and Don't ask again are left to Open, and the row says so
    const trust = trustMenu(po, s.agent_type);
    if (trust) return trust.folder ? { ask: String(po.ask_id || ''), picks: [trust.no, trust.yes], onlyReject, trust: { folder: trust.folder, resolved: trust.resolved, yes: trust.yes } } : { ask: String(po.ask_id || ''), picks: [trust.no], onlyReject, held: true, trustWhy: trust.why }; // No only, and the row says the rest is left to Open
    const rl = rateLimitMenu(po);
    if (rl) return { ask: String(po.ask_id || ''), picks: [rl.switchTo, rl.keep, rl.never], onlyReject, rateLimit: rl };
    if (s.waiting_kind === 'dialog' && !po.unnumbered && !onlyReject) { // an agent at a terminal dialog its hooks never reported (Codex's "Hooks need review", #19864): the Operator asked for the menu's own options as buttons, in its order, none made the default and none chosen for the person; each press is the server's answer-prompt, which re-reads the screen first
        const all = (po.options || []).filter(o => (o.action || 'select') === 'select' && o.label && Number.isInteger(Number(o.n))), own = all.filter(o => !reviewHooks || !REVIEW_HOOKS.test(String(o.label).trim()));
        if (own.length >= 1 && own.length <= MAX_CHOICES && all.length === (po.options || []).length) return { ask: String(po.ask_id || ''), picks: own, onlyReject, held: own.length < all.length, hooksWhy: hooksWhy(own), question: stepClean(po.question).slice(0, 120), hookNote: stepClean(po.hook_note).slice(0, 400) }; // hook_note (#21209): the server says whose hooks Codex's review is not about; plain text
    }
    if (po.unnumbered && !recognizedArrowApproval(s, { ...po, only_reject: onlyReject, unreadable })) return none; // Unknown arrow menus stay in Open agent; recognized tool approvals retain only the one-time choices filtered below.
    const permission = (po.options || []).some(o => PERMISSION_WORDS.test(String(o.label || ''))); // a permission card: only a plain Yes or No is a button; a question's own choices (Red, Blue) are
    const picks = (po.options || []).filter(o => (o.action || 'select') === 'select' && o.label && Number.isInteger(Number(o.n)) && plainlyOneTime(String(o.label), permission) && (!onlyReject || REJECT_FORM.test(wholeLabel(String(o.label)))) && !(reviewHooks && REVIEW_HOOKS.test(String(o.label).trim())));
    // A question's choice the filter holds back (a lasting one, or one with a word like "Switch to", "from", "all") is left to Open as before, and the row says so: a partial list must not read as the whole list (the Mobile
    // Beta Tester's phone check, #11981).
    const selectable = (po.options || []).filter(o => (o.action || 'select') === 'select' && o.label && Number.isInteger(Number(o.n)));
    const held = !permission && !onlyReject && picks.length < selectable.length;
    const target = permission && typeof po.target === 'string' ? po.target : ''; // what the permission wants to run, as the server read it whole (#14173)
    // The row draws ALL of it, wrapped, and a Yes is a button only while the drawn block is not clipped (measured after layout and on resize, in fill): a request the row cannot show whole is refused or opened in the agent, never allowed blind (#14173, UI Reviewer and Security).
    const autoBlockAt = permission && typeof po.auto_block_at === 'string' ? po.auto_block_at : ''; // when Claude Code's own timer blocks the request by itself (#15140)
    const targetNote = permission && typeof po.target_note === 'string' ? stepClean(po.target_note).slice(0, 240) : '';
    const tool = permission && typeof po.title === 'string' ? (stepClean(po.title).match(/^(bash|shell|sh|zsh|powershell|pwsh|cmd|terminal) command$/i) || [])[1] || '' : ''; // the agent's own name for the tool ('Bash command'): the row's title echoes only a fixed list of shell words; any other name an MCP tool or a prompt chose is 'a command' (#20001, Security)
    return picks.length >= 1 && picks.length <= MAX_CHOICES ? { ask: String(po.ask_id || ''), picks, onlyReject, held, hooksWhy: hooksWhy(picks), hookNote, question: stepClean(po.question).slice(0, 120), target, targetNote, autoBlockAt, tool } : { ...none, target, targetNote, autoBlockAt, tool };
}

/** The agent's whole question for a row's Show all (#14637): what the chat card says, as one clean line, up to 4096 characters; '' when the read is refused or the agent asks nothing now. Read on the click only. */
export async function readWholeQuestion(s) {
    const params = new URLSearchParams({ after: '0', limit: '1', session_id: s.session_id, agent_type: s.agent_type || '' });
    const resp = await serverFetch(sessionServer(s), `/api/sessions/live/${encodeURIComponent(s.name)}/chat?${params}`);
    if (!resp.ok) return '';
    const reply = await resp.json().catch(() => null) || {};
    const q = stepClean(reply.prompt_options && reply.prompt_options.question);
    return q.length > 4096 ? `${q.slice(0, 4096)}\u2026` : q;
}

/** Fresh server-authorized Claude folder menu; the group also pins the recorded folder. */
export async function readTrustAsk(s) {
    if (sessionServer(s) !== 'local' || blockedReason('local', 'interact')) return null;
    const r = await readAsk(s);
    return r.ask && (r.trust || typeof r.trustWhy === 'string') ? r : null;
}

// A wait with no start time (a start-up prompt: Claude's folder trust, then its Claude in Chrome menu, #669) is one ask per question: the server's waiting_summary is the question on screen, so a
// new screen is a new key and is read anew. Keyed by the agent alone, the trust menu's choices stayed on the row under the Chrome menu's words.
const askKey = s => `${sessionServer(s)}:${s.session_id}:${s.waiting_since || ''}${s.waiting_since ? '' : `:${s.waiting_kind || ''}:${s.waiting_summary || ''}`}`;

async function answer(s, o, ask, cell, step = '', trustFolder = '', rateLimitModel = '') { // step: the whole review text the row was drawn for ('' for a step with no review)
    const answerKey = `${askKey(s)}:${ask}`;
    if (answering.has(answerKey) || answered.has(answerKey)) return;
    answering.add(answerKey);
    cell._sig = null; lastRead.delete(`${sessionServer(s)}:${s.session_id}`); // the choices drawn again after this click come from a new reading, never the old one
    const buttons = [...cell.querySelectorAll('button')];
    const had = cell.contains(document.activeElement), neighbour = had ? keepNeighbour(cell) : null; // the keyboard is on a choice: it must still be on something when the cell is drawn again or says Answered (#10560)
    const keep = () => { if (!had) return; const c = cell.querySelector(`.inbox-answer[data-n="${Number(o.n)}"]`) || cell.querySelector('.inbox-answer'); (cell.closest('.nl-row') || cell.closest('tr'))?.querySelector('.dt-primary, .agent-name, .nl-file-open')?.focus({ preventScroll: true }); c?.focus({ preventScroll: true }); }; // the row's Open first: a ledger row shows its choices only while it has the focus (#22291)
    const feedback = beginInboxAction(cell.closest('.nl-row,tr'), `Sending: ${plainLabel(o.label)}…`, { leave: false });
    buttons.forEach(b => { b.disabled = true; });
    const began = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began })); // the table on screen when the Answer began: it is the one redrawn when this row leaves (#14408)
    try {
        if (await hubBlocked(s)) { buttons.forEach(b => { b.disabled = false; }); return; } // a viewer: the reason is said
        const now = await readAsk(s); // the card is read again at the click: a row can be stale
        if (!ask || now.ask !== ask || (step && now.stepFull !== step) || !now.picks.some(p => Number(p.n) === Number(o.n) && p.label === o.label) || (trustFolder && (!now.trust || now.trust.folder !== trustFolder)) || (rateLimitModel && (!now.rateLimit || now.rateLimit.model !== rateLimitModel))) { // a lasting rate-limit choice is sent only while the screen still offers that model // a Yes for a folder is sent only while the screen still names that folder // a Submit is sent only while the screen still shows the same review step with the same answers (#11981, Security)
            read.delete(askKey(s));
            fill(s, cell).then(keep);
            changedQuestion();
            return;
        }
        const resp = await serverFetch(sessionServer(s), `/api/sessions/live/${encodeURIComponent(s.name)}/answer-prompt`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: s.session_id, agent_type: s.agent_type || '', n: Number(o.n), label: o.label, text: '', ask_id: ask, ...(trustFolder ? { trust_folder: trustFolder } : {}), ...(rateLimitModel ? { rate_limit_model: rateLimitModel } : {}) }),
        });
        if (resp.status === 409) { // told apart by the server's code, never its words (#10516)
            const why = await resp.json().catch(() => ({}));
            if (why.code === 'trust_changed') { read.delete(askKey(s)); fill(s, cell).then(keep); showToast('The folder to trust changed or cannot be trusted from here. Open the agent to answer it.', true); return; } // the server refused the Yes: nothing was sent
            if (why.code === 'rate_limit_changed') { read.delete(askKey(s)); fill(s, cell).then(keep); showToast('The rate-limit notice changed or cannot be answered from here. Open the agent to answer it.', true); return; } // the server refused: nothing was sent
            if (why.code === 'browser_choice') { read.delete(askKey(s)); fill(s, cell).then(keep); showToast('Only Not now can be answered from here. Open the agent to answer the rest.', true); return; } // the server takes only Not now for this prompt: nothing was sent
            if (why.code === 'ask_changed') { read.delete(askKey(s)); fill(s, cell).then(keep); changedQuestion(); return; } // the server saw another ask than the one drawn
            if (why.code === 'answer_sent_prompt_open') { // the key went and the prompt had not cleared: the agent may still be waiting, so the row stays in Needs you (the feed removes it when the agent stops waiting) and says so
                read.delete(askKey(s));
                const next = await readAsk(s).catch(() => null); // a multi-question dialog moves to its next question or to "Ready to submit": that screen's choices are drawn, so the dialog is answered from here to its end (#11981)
                if (next && next.picks.length && next.ask && next.ask !== ask) { read.set(askKey(s), Promise.resolve({ ...next, later: true })); fill(s, cell).then(keep); return; }
                cell.replaceChildren(Object.assign(document.createElement('span'), { className: 'inbox-answered', textContent: `Sent: ${plainLabel(o.label)}. Still waiting: check the agent.` }));
                showToast(`Sent ${o.label} to ${resolveSessionIdentity(s)}, but its question is still open. It stays in Needs you until the agent moves on.`, true, 10000); // said, not only drawn in the row (Beta Tester 3 walk)
                return;
            }
            throw new Error(why.error || 'HTTP 409'); // nothing was sent (the selection did not move, Submit was not reached): the buttons stay, and the person is told
        }
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        answered.add(answerKey); if (answered.size > 100) answered.delete(answered.values().next().value);
        for (const toast of changedWarnings) toast.remove(); changedWarnings.clear();
        read.delete(askKey(s));
        feedback.done(); // restore the row's Open before moving keyboard focus to it
        markAnswered(s); updateInboxTab(); // out of Needs you and its badge in this frame, not at the next read of the agents (task #28607)
        cell.replaceChildren(Object.assign(document.createElement('span'), { className: 'inbox-answered', textContent: `Answered: ${plainLabel(o.label)}` }));
        if (had) (cell.closest('.nl-row') || cell.closest('tr'))?.querySelector('.dt-primary, .agent-name, .nl-file-open')?.focus({ preventScroll: true }); // the choices are gone: the keyboard stays in the row, on its Open
        showToast(`Answered: ${plainLabel(o.label)} for ${resolveSessionIdentity(s)}`, false, 4000); // said once by the page's live region: nothing else says it
        document.dispatchEvent(new CustomEvent('coral:inbox-answered', { detail: { session_id: s.session_id, server: sessionServer(s), began, said: `Answered: ${plainLabel(o.label)} for ${resolveSessionIdentity(s)}.` } })); // the list says it too when the row has gone (#10720)
        neighbour?.(); // the row has gone: the keyboard goes to the row beside it (as Dismiss does, #17226)
    } catch (error) {
        feedback.fail(error);
        buttons.forEach(b => { b.disabled = false; });
        // the way to answer it is a button, not a place to go looking for (#10399): Open agent shows that agent's own card
        showToast('Could not send the answer from here. Open the agent to answer it there.', true, 10000, { action: { label: 'Open agent', onClick: () => { window.switchNavTab?.('agents'); Promise.resolve(window.selectLiveSession?.(s.name, s.agent_type, s.session_id, sessionServer(s))).then(() => window.showChatView?.()); } } });
    } finally { feedback.done(); answering.delete(answerKey); }
}

/** Yes for a folder asks once more on the row, with the folder as plain text (#14110, #28085): a lasting grant is never one click. Cancel draws the choices again; nothing is sent until the second press. */
function confirmTrust(s, o, ask, cell, trust) {
    const who = resolveSessionIdentity(s), cli = s.agent_type === 'agy' ? 'Antigravity' : 'Claude';
    cell.replaceChildren();
    const q = document.createElement('span'); q.className = 'inbox-trust-note inbox-trust-confirm'; q.setAttribute('role', 'group'); q.setAttribute('aria-label', `Trust this folder for ${who}?`);
    const path = document.createElement('code'); path.className = 'inbox-trust-path'; path.textContent = trust.folder;
    q.append('Trust ', path, ` for ${cli}, for every agent that starts there?`);
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn btn-small inbox-answer inbox-trust-go'; go.textContent = 'Trust this folder';
    go.dataset.session = s.session_id; go.dataset.n = String(Number(o.n)); go.setAttribute('aria-label', `Trust ${trust.folder} for ${cli}, for ${who}`);
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn btn-small inbox-trust-cancel'; cancel.textContent = 'Cancel';
    go.addEventListener('click', e => { e.stopPropagation(); answer(s, o, ask, cell, '', trust.folder); });
    cancel.addEventListener('click', e => { e.stopPropagation(); fill(s, cell).then(() => cell.querySelector('.inbox-answer')?.focus({ preventScroll: true })); });
    for (const b of [go, cancel]) b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
    cell.append(q, go, cancel);
    cancel.focus({ preventScroll: true }); // the safe choice has the keyboard; Enter does not trust by accident
}

// The second question before a rate-limit notice's lasting choices (#14774): choice 1 names the model it switches to, choice 3 says in plain words that it stops the reminder for good. Cancel has the keyboard.
function confirmRateLimit(s, o, ask, cell, rl) {
    const who = resolveSessionIdentity(s), never = o === rl.never;
    cell.replaceChildren();
    const q = document.createElement('span'); q.className = 'inbox-trust-note inbox-trust-confirm inbox-rate-limit-confirm'; q.setAttribute('role', 'group'); q.setAttribute('aria-label', never ? `Stop the reminder for ${who}?` : `Switch ${who} to ${rl.model}?`);
    if (never) q.append('This stops the reminder for good.');
    else { const m = document.createElement('code'); m.className = 'inbox-trust-path'; m.textContent = rl.model; q.append('Switch this agent to ', m, '? It changes the model the agent runs with.'); }
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn btn-small inbox-answer inbox-trust-go'; go.textContent = never ? 'Never show again' : `Switch to ${rl.model}`;
    go.dataset.session = s.session_id; go.dataset.n = String(Number(o.n)); go.setAttribute('aria-label', never ? `Never show again: stops the rate-limit reminder for ${who}` : `Switch to ${rl.model}: ${who}`); // starts with the words on the button, so "click Never show again" finds it (WCAG 2.5.3, UI Accessibility on #14774)
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn btn-small inbox-trust-cancel'; cancel.textContent = 'Cancel';
    go.addEventListener('click', e => { e.stopPropagation(); answer(s, o, ask, cell, '', '', rl.model); });
    cancel.addEventListener('click', e => { e.stopPropagation(); fill(s, cell).then(() => cell.querySelector('.inbox-answer')?.focus({ preventScroll: true })); });
    for (const b of [go, cancel]) b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
    cell.append(q, go, cancel);
    cancel.focus({ preventScroll: true }); // the safe choice has the keyboard; Enter does not confirm by accident
}

// A Yes on a permission row ignores clicks for ARM_MS after it is drawn or shown (#14302, Security's INFO on #14173): a row that arrives under a click, or a Yes that a measured block has just turned on, must not be approved by
// the click that was already on its way. The pointer leaving and entering the button again is a deliberate return: it arms the button at once.
const ARM_MS = 400;
const armedAsks = new Map(); // ask key -> { at: when its Yes is armed (0: armed by a deliberate return), seen: when a drawing last showed it }: kept per ask, so a Yes drawn again for the same ask (Needs you redraws often) stays armed (#14302)
const ASK_FORGET_MS = 30 * 60000;
function armYes(b, reshown = false) {
    const key = b._armKey, now = Date.now();
    for (const [k, e] of armedAsks) if (e.seen < now - ASK_FORGET_MS) armedAsks.delete(k); // an ask no drawing has shown for half an hour has left the list; armed time never decides this
    let e = key ? armedAsks.get(key) : null;
    if (!e) { e = { at: now + ARM_MS, seen: now }; if (key) armedAsks.set(key, e); }
    e.seen = now;
    if (reshown) e.at = now + ARM_MS; // the command gate turned a hidden Yes back on: armed again from this moment (Security)
    b._armEntry = e;
    if (Date.now() < e.at) b.classList.add('inbox-arming'); else b.classList.remove('inbox-arming');
    if (!b._armHooks) {
        b._armHooks = true;
        let left = false;
        b.addEventListener('pointerleave', () => { left = true; });
        b.addEventListener('pointerenter', () => { if (left) { b._armEntry.at = 0; b.classList.remove('inbox-arming'); } }); // the pointer left and came back: a deliberate return arms it at once, and the ask stays armed across redraws
    }
    setTimeout(() => { if (Date.now() >= b._armEntry.at) b.classList.remove('inbox-arming'); }, Math.max(0, e.at - Date.now()) + 30);
}
const stillArming = b => !!b._armEntry && Date.now() < b._armEntry.at;

const lastRead = new Map(); // `server:session` -> { r, about }: the last question read for that agent and the row's words it was read under: a row drawn again for a new reading of the same question shows these choices until the new one is in, so its Yes is never gone in between (#15309)
/** Draws the choices into the cell once they are read (again after a question changed). */
function fill(s, cell, withDismiss = true, primaryOpen = false) {
    const key = askKey(s), who = `${sessionServer(s)}:${s.session_id}`;
    const fresh = read.has(key);
    const about = String(s.waiting_summary || '');
    if (!fresh) read.set(key, readAsk(s).catch(() => ({ ask: '', picks: [], onlyReject: false, unreadable: false })).then(r => { lastRead.set(who, { r, about }); return r; }));
    const before = fresh ? null : lastRead.get(who), stale = before && before.about === about ? before.r : null; // only the same question's choices stand in: another question's are never drawn under its words (#669)
    const paint = r => { const sig = key + JSON.stringify(r); if (cell._sig === sig && cell._sigEl?.parentNode === cell) return; draw(r); cell._sig = sig; cell._sigEl = cell.firstChild; }; // the same reading for the same card leaves the choices as they are: a press on a Yes is not lost to a drawing under it (#15309)
    const draw = ({ ask, picks, onlyReject, unreadable, held, trustWhy, hooksWhy, hookNote, step, stepFull, question, later, lines, trust, rateLimit, browser, target, targetNote, autoBlockAt, tool }) => {
        cell._cmdObserver?.disconnect(); cell._cmdObserver = null; // the earlier block's observer goes with the block (#14173)
        cell.replaceChildren();
        if (hookNote) { const n = document.createElement('span'); n.className = 'inbox-answer-step inbox-hook-note'; n.textContent = hookNote; cell.append(n); } // Codex's hook review: whose hooks these are not, and where they likely come from (#21209)
        const said = norm => String(norm || '').replace(/[?:\s]+$/, ''); // 'Pick a color:' is the row's 'Pick a color' (#19962)
        const words = step || (question && !(cell.dataset.omitCommandQuestion === 'true' && question.trim() === 'Run the command?') && (later || !said(s.waiting_summary).includes(said(question))) ? question : ''); // the question is named when the row's own words do not carry it (a later step's never does)
        if (lines && lines.length) { const t = document.createElement('span'); t.className = 'inbox-answer-step'; if (stepFull && stepFull !== words) t.title = stepFull; lines.forEach(l => { const ln = document.createElement('span'); ln.className = 'inbox-answer-step-line'; ln.textContent = l.length > 240 ? `${l.slice(0, 239)}…` : l; t.append(ln, ' '); }); cell.append(t); } else if (words) { const t = document.createElement('span'); t.className = 'inbox-answer-step'; t.textContent = words.length > 240 ? `${words.slice(0, 239)}…` : words; if (stepFull && stepFull !== words) t.title = stepFull; else if (words.length > 240) t.title = words; cell.append(t); } // text only; a cut line (a field or the whole) says so and keeps the uncut text as its hover; the review's lines have a space between them: one run of words for a screen reader
        { const title = cell.closest('tr')?.querySelector('td[data-key="agent"] > .inbox-row-words:not(.inbox-row-command)'); // the row's own title says what the card is about, in the DOM (#19941): the agent's 'Claude needs your permission' says nothing; not 'bash': a Codex shell or an MCP tool has a command too
            if (title) { if (title.dataset.was === undefined && /needs your permission/i.test(title.textContent)) title.dataset.was = title.textContent; if (title.dataset.was !== undefined) title.textContent = target && target.trim() ? `Wants to run ${tool ? `${/^[aeiou]/i.test(tool) ? 'an' : 'a'} ${tool.toLowerCase()}` : 'a'} command` : title.dataset.was; }
            const snip = cell.closest('tr')?.querySelector('.dt-mail-snippet'); if (snip) { if (snip.dataset.was === undefined && /needs your permission/i.test(snip.textContent)) snip.dataset.was = snip.textContent; if (snip.dataset.was !== undefined) snip.textContent = target && target.trim() ? `Wants to run ${tool ? `${/^[aeiou]/i.test(tool) ? 'an' : 'a'} ${tool.toLowerCase()}` : 'a'} command` : snip.dataset.was; } } // the phone's row says the same words as the desktop's card (#20066)
        const yesButtons = [];
        let gate = null;
        if (target && target.trim()) { // the command on the row, all of it wrapped in a code block (3 lines, 4 on a phone), then Claude's own line under it, then what Yes allows (#14173)
            const block = document.createElement('pre'); block.className = 'inbox-cmd-block'; block.textContent = target.trim();
            block.setAttribute('aria-label', 'What it wants to run'); block.tabIndex = 0; // a keyboard can reach a block that scrolls
            if (cell.closest('.inbox-v4-footer')) { // v4: keep real metadata outside the command text, in its header (#20203)
                const head = cell._footerCommandMeta ||= document.createElement('div'); head.className = 'inbox-command-meta';
                if (!head.childNodes.length) {
                    const tr = cell.closest('tr'), context = document.createElement('span'), runtime = document.createElement('span');
                    context.className = 'inbox-command-context'; runtime.className = 'inbox-command-runtime';
                    for (const key of ['goal', 'task']) { const source = tr?.querySelector(`td[data-key="${key}"]`); if (source?.textContent.trim()) { context.append(...source.childNodes); source.hidden = true; } }
                    const cli = tr?.querySelector('td[data-key="cli"]');
                    if (cli) { runtime.append(...cli.childNodes); const dir = runtime.querySelector('.inbox-meta-dir'); if (dir) dir.before(document.createTextNode(' · ')); cli.hidden = true; }
                    head.append(context, runtime);
                }
                cell.append(head);
                const phoneWords = cell.closest('tr')?.querySelector('.inbox-whole-name');
                if (phoneWords && /needs your permission/i.test(phoneWords.textContent)) phoneWords.textContent = 'Wants to run a command';
            }
            cell.append(block);
            if (targetNote) { const nt = document.createElement('span'); nt.className = 'inbox-cmd-note'; nt.textContent = targetNote; cell.append(nt); }
            const yes = document.createElement('span'); yes.className = 'inbox-trust-note inbox-yes-note'; cell.append(yes);
            const more = document.createElement('button'); more.type = 'button'; more.className = 'btn btn-quiet btn-small inbox-cmd-more'; more.textContent = 'Show all to allow'; more.hidden = true; more.setAttribute('aria-label', 'Show all of the command'); cell.insertBefore(more, yes);
            let open = false, reached = false;
            const laidOut = () => block.getClientRects().length > 0;
            const clipped = () => !(laidOut() && block.scrollHeight <= block.clientHeight + 1); // not laid out is not shown: fail closed
            const atEnd = () => laidOut() && block.scrollTop + block.clientHeight >= block.scrollHeight - 2;
            const allowed = () => !clipped() || (open && reached); // Yes only for a command shown whole, or one the person has scrolled to the end of
            const apply = () => {
                const c = clipped();
                if (open && atEnd()) reached = true;
                more.hidden = open || !c;
                const ok = allowed();
                yesButtons.forEach(b => { if (ok && b.hidden) { armYes(b, !!b._shownBefore); b._shownBefore = true; } b.hidden = !ok; }); // a Yes turned on for the first time in this drawing is armed as its ask is; one the gate turns off and on again is armed again from now
                yes.hidden = onlyReject || !picks.length || ok; /* mock v3: a permission row has no helper line once Yes is allowed (#20146) */
                yes.textContent = ok ? '' : open ? 'Read the whole command to allow it: scroll to the end of it.' : 'Read the whole command to allow it: press Show all. Or open the agent.';
            };
            more.addEventListener('click', e => { e.stopPropagation(); open = true; block.classList.add('is-open'); apply(); block.focus({ preventScroll: true }); });
            block.addEventListener('scroll', apply, { passive: true });
            if (typeof ResizeObserver === 'function') { for (const o of cmdObservers) if (!o.block.isConnected) { o.ro.disconnect(); cmdObservers.delete(o); } /* a folded row's block is not drawn (task #28842): it reports no size change when it leaves the page, so a later block sweeps its observer away */ const ro = new ResizeObserver(() => { if (!block.isConnected) { ro.disconnect(); cmdObservers.delete(live); return; } apply(); }), live = { ro, block }; cmdObservers.add(live); ro.observe(block); cell._cmdObserver = ro; } // one observer per drawn block: it goes when the cell is drawn again (below) or the block leaves the page
            gate = { clipped: () => !allowed(), apply };
        }
        if (browser) { const note = document.createElement('span'); note.className = 'inbox-trust-note inbox-browser-note'; note.textContent = BROWSER_NOTE; cell.append(note); } // what the one button does, and why the other two are not buttons (#14151)
        if (trust) { // the folder, plain text, and what Yes does, before any choice (#14110, #28085)
            const note = document.createElement('span'); note.className = 'inbox-trust-note';
            const path = document.createElement('code'); path.className = 'inbox-trust-path'; path.textContent = trust.folder;
            const cli = s.agent_type === 'agy' ? 'Antigravity' : 'Claude';
            note.append('Folder: ', path, `. Yes adds this folder to ${cli}\u2019s own trust list.`);
            cell.append(note);
        }
        const shown = picks.length > 3 ? picks.slice(0, 2) : picks; // N5 (#19247): more than three choices: the first two, then More choices, which opens the agent
        for (const [i, o] of shown.entries()) { // the folder-trust menu lists No first: its way forward (Yes, or Review and trust when Yes is not offered here) is the primary button and No the secondary one (task #27949)
            const b = document.createElement('button');
            b.type = 'button'; b.className = trust && o === trust.yes ? 'btn btn-small btn-primary inbox-answer inbox-forward' : (trust || typeof trustWhy === 'string') && i === 0 ? 'btn btn-small inbox-answer inbox-trust-no' : 'btn btn-small inbox-answer'; b.textContent = plainLabel(o.label).length > 500 ? `${o.label.slice(0, 499).trimEnd()}\u2026` : plainLabel(o.label); b.title = o.label; // the whole label is the title and the name; only after 500 characters is the words cut (#14574)
            b.dataset.session = s.session_id; b.dataset.n = String(Number(o.n)); // what finds this choice again after a redraw keeps the keyboard on it (sidebar_groups.js)
            b.setAttribute('aria-label', `Answer ${plainLabel(o.label)} for ${resolveSessionIdentity(s)}`);
            const isYes = gateOpt => !REJECT_FORM.test(wholeLabel(String(gateOpt.label)));
            if (typeof gate === 'object' && gate && isYes(o)) { yesButtons.push(b); b.hidden = true; b.title = `${o.label}: lets it run this once`; } // hidden until measured: a Yes is never drawn before the block is known to be whole
            const permissionYes = s.waiting_kind === 'permission' && isYes(o); if (permissionYes) b._armKey = `${sessionServer(s)}:${s.session_id}:${s.waiting_since || ''}:${ask}:${o.label}`; if (permissionYes && !(gate && yesButtons.includes(b))) armYes(b); // a Yes of a permission is armed 400 ms after it is drawn (a gated one, when it is turned on)
            b.addEventListener('click', e => { e.stopPropagation(); if (permissionYes && stillArming(b)) return; if (gate && yesButtons.includes(b) && gate.clipped()) { gate.apply(); return; } if (trust && o === trust.yes) confirmTrust(s, o, ask, cell, trust); else if (rateLimit && (o === rateLimit.switchTo || o === rateLimit.never)) confirmRateLimit(s, o, ask, cell, rateLimit); else answer(s, o, ask, cell, stepFull || ''); });
            b.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
            cell.append(b);
        }
        if (shown !== picks) { const m = document.createElement('button'); m.type = 'button'; m.className = 'btn btn-small inbox-more-choices'; m.textContent = 'More choices'; m.setAttribute('aria-label', `More choices: open ${resolveSessionIdentity(s)} to see all ${picks.length}`); m.addEventListener('click', e => { e.stopPropagation(); openAgent(s); }); m.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }); cell.append(m); }
        gate?.apply();
        if (held) { const more = document.createElement('span'); more.className = 'inbox-only-reject'; more.textContent = trustWhy ? `Folder trust is unavailable here. ${trustWhy} Open the agent to review it.` : hooksWhy || 'More choices: open the agent.'; cell.append(more);
            if (typeof trustWhy === 'string') { const r = document.createElement('button'); r.type = 'button'; r.className = 'btn btn-small btn-primary inbox-review-trust inbox-forward'; r.textContent = 'Review and trust'; r.setAttribute('aria-label', `Review and trust the folder of ${resolveSessionIdentity(s)}`); // the full card in a dialog over the Inbox, with Yes, I trust this folder (#15090; the row keeps #14110's rule)
                r.addEventListener('click', e => { e.stopPropagation(); importOnce('./inbox_agent_card.js').then(m => (m.canOpenCard(s) ? m.openAgentCard(s) : openAgent(s))); });
                r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }); cell.append(r); } } // some of the question's choices are left to Open: said, so these do not read as all of them
        if (onlyReject) { // said in words, set as text: the full request is under Open; with the time Claude Code's own timer blocks it, and one tap to the agent
            const note = document.createElement('span');
            note.className = unreadable ? 'inbox-only-reject inbox-unread' : 'inbox-only-reject';
            const t = autoBlockAt ? new Date(autoBlockAt) : null, at = t && !Number.isNaN(t.getTime()) ? t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
            note.textContent = unreadable ? UNREAD_ROW : `It can only be rejected here. Open the agent to read it${at ? `; Claude Code blocks it on its own at ${at}` : ''}.`;
            const o = document.createElement('button'); o.type = 'button'; o.className = unreadable && primaryOpen ? 'btn btn-primary btn-small inbox-open-agent' : 'btn btn-small inbox-open-agent'; o.textContent = 'Open agent';
            o.setAttribute('aria-label', `Open ${resolveSessionIdentity(s)} to ${unreadable ? 'answer' : 'read the request'}`);
            o.addEventListener('click', e => { e.stopPropagation(); openAgent(s); });
            o.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
            cell.append(note, o);
        }
        if (!picks.length && !held && !onlyReject) { // nothing here can be answered (Claude's 'Is this a project you trust?' is such a prompt): the way on is the agent's own chat, one click away; nothing is typed for the person (#12346)
            const o = document.createElement('button'); o.type = 'button'; o.className = 'btn btn-small inbox-open-agent'; o.textContent = 'Open agent';
            o.setAttribute('aria-label', `Open ${resolveSessionIdentity(s)} to answer`);
            o.addEventListener('click', e => { e.stopPropagation(); openAgent(s); });
            o.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
            cell.append(o);
        }
        if (withDismiss && canDismissWait(s, s.waiting_kind)) { // a wait that is no longer true can be cleared here, on this computer only (#11352)
            const d = dismissButton('btn btn-small inbox-dismiss', s);
            d.setAttribute('aria-label', `Dismiss the wait of ${resolveSessionIdentity(s)}`);
            d.addEventListener('click', e => { e.stopPropagation(); dismissWait(s, d); });
            d.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
            cell.append(d);
        }
    };
    if (stale && stale.picks.length) Promise.resolve(stale).then(paint); // the earlier choices stand until the new reading is in
    const reading = read.get(key);
    cell._fill = [s, withDismiss, primaryOpen]; (cellsOf.get(key) || cellsOf.set(key, new Set()).get(key)).add(cell);
    return reading.then(r => { paint(r); readAgainIfNone(key, reading, r); });
}
/** No choices yet, and none ruled out (a screen not read in full is never guessed at): read the ask again after a while, while it is still the same ask (task #25087). */
function readAgainIfNone(key, reading, r) {
    const tries = rereads.get(key) || 0;
    if (r.picks.length || r.unreadable) { rereads.delete(key); cellsOf.delete(key); return; }
    if (tries >= REREAD_MS.length) { cellsOf.delete(key); return; } // the count stays: this ask is not read again (a question with no menu, a multi-select)
    if (rereadDue.has(key)) return;
    rereadDue.add(key);
    setTimeout(() => {
        rereadDue.delete(key);
        if (read.get(key) !== reading) return; // read again meanwhile (an answer, a changed question)
        const cells = [...(cellsOf.get(key) || [])].filter(c => c.isConnected && c._sigEl && c.firstChild === c._sigEl && String(c._sig || '').startsWith(key)); cellsOf.set(key, new Set(cells)); // only a cell that still shows this reading: not one answered since, or drawn again another way
        read.delete(key); rereads.set(key, tries + 1);
        if (!cells.length) { cellsOf.delete(key); return; } // not on screen: its next draw reads it
        for (const c of cells) fill(c._fill[0], c, c._fill[1], c._fill[2]); // the first reads, the others share that reading
    }, REREAD_MS[tries]);
}

/** Whether a Needs you row offers its agent's answers at all: not a review or a run, not a viewer through the Hub, not a sign-in. */
const askable = s => !(s.review || s.autorun || !s.agent_type || !s.session_id || s.waiting_kind === 'login');
const answerable = s => askable(s) && !blockedReason(sessionServer(s), 'interact');
/** A question the person could answer but for the Hub's access to that computer (View only): the reason, so a row with no buttons says why (#15010). */
const viewOnlyWhy = s => (askable(s) ? blockedReason(sessionServer(s), 'interact') : '');

/** The actions of a phone Needs you row's ⋯ menu (#137104): the Dismiss of a wait that is no longer true, offered by the rule the desktop row's button follows. */
export function rowActions(s) {
    if (s.waiting_for_input && waitIgnored(s)) return canRemoveWait(s) ? [{ label: 'Remove from Needs you', title: REMOVE_WAIT_LINE, help: REMOVE_WAIT_LINE, run: b => removeWait(s, b) }] : [];
    if (!canDismissWait(s, s.waiting_kind)) return []; // every waiting agent's row has one, a sign-in's too (#11946)
    return [{ label: 'Dismiss', title: 'Clear this if the agent is not waiting. Nothing is sent to the agent.', run: b => dismissWait(s, b) }];
}

/** The Answer cell of a Needs you row: empty for a review or a run, for a viewer through the Hub, otherwise the one-time choices once they are read. `dismiss: false` leaves the Dismiss to the row's ⋯ menu (a phone's). */
const cmdObservers = new Set(); // the command blocks' size observers still on, swept when their block has left the page
export function answerCell(s, { dismiss = true, primaryOpen = false, omitCommandQuestion = false } = {}) {
    if (s.waiting_for_input && waitIgnored(s) && !s.sleeping && !s.archived) {
        const cell = document.createElement('span'); cell.className = 'inbox-answers';
        const button = document.createElement('button'); button.type = 'button'; button.className = 'btn btn-small inbox-open-agent'; button.textContent = 'Open agent';
        button.setAttribute('aria-label', `Open ${resolveSessionIdentity(s)} to answer in its terminal`);
        button.addEventListener('click', e => { e.stopPropagation(); openAgent(s); });
        button.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
        cell.append(button);
        if (dismiss && canRemoveWait(s)) {
            const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn btn-small btn-quiet inbox-remove-wait';
            remove.textContent = 'Remove from Needs you'; remove.title = REMOVE_WAIT_LINE;
            remove.addEventListener('click', event => { event.stopPropagation(); removeWait(s, remove); });
            const help = document.createElement('span'); help.className = 'inbox-remove-wait-help'; help.textContent = REMOVE_WAIT_LINE;
            cell.append(remove, help);
        }
        return cell;
    }
    if (!answerable(s)) { // a sign-in, or a viewer through the Hub: no answers, but the row can still be hidden (#11946); a viewer is told why there are no buttons (#15010)
        const why = viewOnlyWhy(s), canHide = dismiss && canDismissWait(s, s.waiting_kind);
        if (!why && !canHide) return '';
        const only = document.createElement('span'); only.className = 'inbox-answers';
        if (why) { const note = document.createElement('span'); note.className = 'inbox-trust-note inbox-answer-why'; note.textContent = 'View only through Coral Hub'; note.title = why; only.append(note); }
        if (canHide) {
            const d = dismissButton('btn btn-small inbox-dismiss', s);
            d.setAttribute('aria-label', `Dismiss the wait of ${resolveSessionIdentity(s)}`);
            d.addEventListener('click', e => { e.stopPropagation(); dismissWait(s, d); });
            d.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
            only.append(d);
        }
        return only;
    }
    const cell = document.createElement('span');
    cell.className = 'inbox-answers';
    if (omitCommandQuestion) cell.dataset.omitCommandQuestion = 'true';
    fill(s, cell, dismiss, primaryOpen);
    return cell;
}

/** An agent's choices stay left and its common action stays right. The Inbox renders a sole Dismiss directly (#20203); this module keeps the answer transport unchanged. */
export function promptCell(s, answer, more, name, phone) {
    const acts = rowActions(s);
    if (!acts.length || acts[0].label !== 'Dismiss') return answer(s); // a phone has its own ⋯; Remove from Needs you (an ignored wait) stays a button
    const cell = answer(s, { dismiss: false }), box = mk('span', 'inbox-answers-with-more'); box.append(...(cell ? [cell] : []), more(acts, name(s))); // beside the answers, not in them: they are drawn again when the choices are read
    return box;
}
export const promptCanSelect = s => !!(!(s.review || s.autorun || s.proposal || s.goalDone || s.skillReview || s.operatorAsk || s.welcome) && s.agent_type && s.waiting_for_input && canDismissWait(s, s.waiting_kind));
export const promptDismiss = s => dismissWait(s, null);

/** N7 (#17451): the wait is grey and short ("2 h"); the amber triangle only past the limit (a day), and the words say so too (never colour alone). */
export function waitingCell(s, hidden, byAgent) {
    const t = hidden ? '' : shortWait(s.waiting_since); if (!t) return t;
    const late = Date.now() - Date.parse(s.waiting_since) >= (byAgent ? 36e5 : WAIT_LIMIT_MS), /* Waiting on an agent: the mock flags an hour (3 h, 1 d) and not 25 min (#20147) */ span = mk('span', late ? 'inbox-age inbox-age-late' : 'inbox-age');
    span.append(...(late ? [mk('span', 'material-icons inbox-age-flag', 'warning')] : []), mk('span', 'inbox-age-t', t), mk('span', 'sr-only', late ? ' waiting, late' : ' waiting'));
    if (late) span.firstChild.setAttribute('aria-hidden', 'true');
    const words = span.querySelector('.inbox-age-t'); words.dataset.waitSince = s.waiting_since; words.dataset.waitForm = 'short'; // kept up to date in place (task #26717)
    return span;
}

/** N3 (#19247): a row's goal and task as ONE grey line under its text: two links, the goal first, each opening in the Inbox. `link` and `go` come from the list, so this file never imports it. */
export function goalTaskLine(s, link, go, team) {
    const g = s.goal && s.goal.id && s.goal.title ? s.goal : null, t = s.task && s.task.id ? s.task : null;
    if (!team || (!g && !t)) return null;
    const box = mk('span', 'inbox-goal-task');
    if (g) { const l = numbered(link('', () => go({ view: 'inbox-goals', sub: 'goals', id: team, item: Number(g.id) })), 'goal', g.id, g.title); l.dataset.goalId = String(g.id); box.append(l); }
    if (g && t) box.append(mk('span', 'inbox-goal-task-sep', ' \u00b7 '));
    if (t) { const l = numbered(link('', () => go({ view: 'inbox-tasks', sub: 'tasks', id: team, item: t.id })), 'task', t.id, t.title, team); l.dataset.taskId = String(t.id); box.append(l); }
    return box;
}
