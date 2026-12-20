import { state } from './state.js';
import { responseUpdateError } from './server_base.js';
/* Questions to the Operator in their Needs you (#11417). An agent asks the Operator with `coral-board post --ask "@Operator ..."` or `coral-board wait --operator "..."`; neither was in the Inbox, which is
 * built from the live list, so the person did not see what they were asked. GET /api/operator-asks lists both for every board (the whole question as text); a row of Needs you says who asks and the question
 * on one line, and opens whole in a dialog with a Reply box. The reply is the board post the dashboard already makes (POST /api/board/{board}/messages as the Operator, with the asker's @name, and reply_to
 * for an ask): it answers the ask, ends a wait, and tells the asker by the post itself. The text is the agent's, so it is written out through markHidden (strict) before it is drawn, then cut. */
import { markHidden } from './visible_marks.js';
import { readOutcome } from './needs_incomplete.js';
import { isHiddenAsk, prepareAskReviews } from './ask_filter.js';
import { importOnce } from './import_once.js';
import { showToast } from './notifications.js';
import { isCloud, isLocalServer, serverFetch, LOCAL_SERVER, normServer, decisionNeedsPerson } from './server_base.js';
import { inboxSources, ownerOnlyAt } from './inbox_servers.js';

const FRESH_MS = 15000, LINE_MAX = 140;
let asks = [], pending = null, lastRead = 0, reads = 0;
const gone = new Map(); // askKey -> Infinity while its answer is on its way, else the last read begun before it was answered: that read cannot bring it back (task #26937)
const loading = new Set(), settled = new Set();
/** Computers whose first question read has not settled; later reads retain known counts. */
export const operatorAskLoading = () => [...loading];
/** Every computer asked so far has answered its first question read (true or false, a failure counts): what Needs you paints from, so reads that can wait wait for it (task #27886). */
export const operatorAsksSettled = () => settled.size > 0 && loading.size === 0;
const listeners = new Set();
/** The open questions, oldest first (without one that only links a file for review). */
export const operatorAsks = () => {
    const groups = new Map();
    for (const a of asks.filter(a => gone.get(askKey(a)) !== Infinity && !isHiddenAsk(a))) {
        const key = keyOf(a), existing = groups.get(key);
        if (existing) existing.duplicates.push(a);
        else groups.set(key, { ...a, duplicates: [] });
    }
    return [...groups.values()];
};
// Each read's questions are new objects that are not changed after it: a question's key is made once, not on every call (a redraw calls operatorAsks several times; 230 questions
// were 14 ms of keys a new question, task #27563).
const dupKeys = new WeakMap(), keyOf = a => dupKeys.get(a) ?? dupKeys.set(a, duplicateKey(a)).get(a);
// Exact whitespace-normalized words only; never infer identity from prose or a shared goal alone.
const duplicateKey = a => a.kind === 'ask' && Number.isSafeInteger(a.key) && a.key > 0 ? JSON.stringify(['linked', normServer(a.server), a.board, a.key]) : a.kind !== 'ask' || a.cut || !String(a.text || '').trim() ? askKey(a) : JSON.stringify([
    normServer(a.server), a.board, a.goal_id || 0, a.task_id || 0,
    String(a.text).replace(/\s+/g, ' ').trim(),
    (a.buttons || []).map(b => [b.label, b.action, b.arg || '', b.state]),
]);
/** Called after a read that changed the list. Returns the way to stop. */
export const onOperatorAsksChanged = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const fire = () => { for (const f of listeners) f(); };

/** The words without their Markdown marks, for a plain-text preview (a row's lines, #12152): emphasis, code, headings, quotes, bullets, links and images become their words; nothing else is touched. */
export function plainMarkdown(text) {
    return String(text == null ? '' : text).split('\n').map(l => l
        .replace(/^\s*```.*$/, '').replace(/^\s{0,3}#{1,6}\s+/, '').replace(/^\s*>\s?/, '').replace(/^\s*[-*+]\s+/, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1').replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2').replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
        .replace(/(^|[\s(])\*(?=\S)(.+?)(?<=\S)\*(?=[\s).,;:!?]|$)/g, '$1$2').replace(/(^|[\s(])_(?=\S)(.+?)(?<=\S)_(?=[\s).,;:!?]|$)/g, '$1$2')).join('\n');
}
/** A row only previews: the text is cut to this many characters BEFORE the Markdown marks are dropped (that pass is quadratic on adversarial text: 20 KB took 250 ms a row, #12152), and the marks are written after. */
const PREVIEW_IN = 500;
const previewText = a => markHidden(String((a && a.text) == null ? '' : a.text).slice(0, PREVIEW_IN), { strict: true });
/** White space collapsed WITHIN a line, the lines themselves kept (empty ones dropped): a numbered ask ("1. ... 2. ...", one step to a line) is read one step to a line in its row (#16659); the row's CSS is white-space: pre-line. */
const byLines = text => String(text).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
/** A question as one line of a row: hidden characters written out, Markdown marks dropped, white space collapsed, cut after marking so a mark is never split. */
export function askLine(a) {
    const one = plainMarkdown(previewText(a)).replace(/\s+/g, ' ').trim();
    return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1).trimEnd()}…` : one;
}
/** A question as a row says it (#14574, Beta run 3): all of the preview (the first PREVIEW_IN characters, Markdown marks dropped, white space collapsed) so the row wraps it and an inbox-only person reads it where it stands; a question longer than the preview ends in an ellipsis, and Answer opens it whole. */
export function askFull(a) {
    const one = byLines(plainMarkdown(previewText(a)));
    return (String((a && a.text) == null ? '' : a.text).length > PREVIEW_IN ? `${one.trimEnd()}\u2026` : one) + duplicateSources(a);
}
/** The whole question, hidden characters written out, line breaks kept. */
export const askWhole = a => markHidden(a && a.text, { strict: true });
/** Whether the row's preview leaves words out: the question runs past the preview (#14617). */
export const askIsLong = a => String((a && a.text) == null ? '' : a.text).length > PREVIEW_IN || /^```[^\n]*\n/m.test(String(a?.text || ''));
/** The question as an opened row says it (#14617): ALL the words the Operator's list carries (up to 4096 characters), white space collapsed as the preview's is; a question the server itself cut says so after it. */
export function askOpened(a, { code = false } = {}) {
    const one = code ? askWhole(a) : listsOf(byLines(withoutOperator(plainMarkdown(askWhole(a)))));
    return (a && a.cut ? `${one} \u2026 (cut: the board has the rest)` : one) + duplicateSources(a);
}
/** A stable id of one question among the rows. */
export const askKey = a => `operator-ask:${a.server && !isLocalServer(a.server) ? `${a.server}/` : ''}${a.board}:${a.kind}:${a.id}`; // two computers can each have a team of one name and a question of one number

let dialogWarmed = false;
/** The answer box loads on the first Answer click, with its modules and styles: 80-130 ms on a slow machine, in front of the first frame (task #28365). Once a question waits, load it at idle so the click finds it ready. */
function warmAnswerBox() {
    if (dialogWarmed) return;
    dialogWarmed = true;
    const go = () => importOnce('./operator_ask_dialog.js').catch(() => { dialogWarmed = false; });
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 2000 }); else setTimeout(go, 1000);
}
/** Read the list (at most once in 15 s unless forced; one read at a time). Safe to call after every live update. */
export function refreshOperatorAsks(force = false) {
    if (pending) return force ? pending.then(() => refreshOperatorAsks(true)) : pending; // a forced read is not dropped: it runs when the one on its way ends, which may have started before the change that asked (task #24342: it came back with the answered question)
    if (!force && state.inboxFresh('asks', lastRead, FRESH_MS)) return null;
    // Every computer the page reads (this one, and each registered computer that is online through the Hub; through the Hub itself only those): a bare /api path through the Hub is the Hub's own, which has no questions (#12612, coral-hub #156454).
    // A row from another computer carries that computer's id, so the dialog and the row know it is not this one's; a computer that cannot be read keeps the rows it had.
    const sources = inboxSources();
    if (!sources.length && isCloud()) {
        // A cold Hub may render Needs before its linked-computer list arrives. There is no local questions route on the Hub; clear any old local gap and let the next list refresh retry.
        readOutcome('questions', LOCAL_SERVER, true);
        lastRead = 0; // the next list refresh retries at once (the Hub inventory is pending, not a failed question read)
        return null;
    }
    const asked = sources.length ? sources : [LOCAL_SERVER];
    lastRead = Date.now();
    // One computer's read: a list only when the answer was a 200 with an array (an empty one too: nothing is waiting there); anything else (refused, no route, a failure, a body that is not a list) is null, which keeps the rows
    // that were drawn and tells the Inbox it is not everything (#13841). The warning is cleared only after the body was checked.
    const readAsks = async server => {
        try {
            const r = await serverFetch(server === LOCAL_SERVER ? undefined : server, '/api/operator-asks', { signal: AbortSignal.timeout(15000) });
            if (!r.ok) { readOutcome('questions', server, false, (r.status === 401 || r.status === 403) && r, (await responseUpdateError(r, server))?.message || ''); return r.status === 401 || r.status === 403 ? [] : null; } // access taken away (401, 403): none drawn, and the note says so; anything else keeps the rows
            const rows = await r.json();
            if (!Array.isArray(rows)) { readOutcome('questions', server, false); return null; }
            readOutcome('questions', server, true);
            return rows.map(a => (server === LOCAL_SERVER || !a || typeof a !== 'object' ? a : { ...a, server }));
        } catch { readOutcome('questions', server, false); return null; }
    };
    const read = ++reads;
    // Publish a settled computer immediately; another computer must not hold its questions or loading notice behind a shared barrier.
    asked.forEach(server => { if (!settled.has(server)) loading.add(server); });
    asks = asks.filter(a => asked.includes(a.server || LOCAL_SERVER));
    pending = Promise.all(asked.map(async server => {
        const rows = await readAsks(server);
        try {
            if (rows === null) { state.inboxFailed?.('asks'); return; }
            const next = rows.filter(a => a && typeof a.board === 'string' && typeof a.asker === 'string' && Number.isFinite(Number(a.id)));
            await prepareAskReviews(next);
            if (next.length) warmAnswerBox();
            asks = [...asks.filter(a => (a.server || LOCAL_SERVER) !== server), ...next.filter(a => !(gone.get(askKey(a)) >= read && gone.get(askKey(a)) < Infinity))];
        } finally { settled.add(server); loading.delete(server); fire(); }
    })).finally(() => { pending = null; }).then(fire).catch(() => {});
    fire();
    return pending;
}

/** Recheck already loaded asks when the bounded review window first arrives. */
export async function refreshReviewAskVisibility() { await prepareAskReviews(asks); fire(); }

/** Post the reply as the Operator. An ask uses its dedicated dashboard answer route; either way the asker is @named so the board tells it. Rejects with the server's words when the post is refused. */
export async function replyToAsk(a, text) { return (await importOnce('./leave_at_once.js')).sendReply(a, text); }

// ── Buttons an agent put on a question (#11445, #11643) ─────────────────────────────────────────────────
// The agent DECLARES up to three buttons; nothing runs until the Operator clicks one here. The label is the agent's text, so it is drawn with textContent after markHidden (strict), and the ACTION is named in
// our own words in its accessible name and tooltip, so a label like "Cancel" cannot hide that it wakes an agent. A click claims the button on the server, which answers with the STORED action: the page runs only that, never anything it
// holds itself. A reply is run by the server (posted as the Operator, said to be a click, the question closed); open and wake run here through the routes the dashboard already uses, then the page settles.

/** Whether the question came from another computer, or the page is the Hub's. A button of such a question is claimed and settled through the Hub, which serves those two routes for the computer's live OWNER only (#14396, coral-hub batch-125):
 *  POST /api/board/<team>/asks/<id>/buttons/<id>/claim (an empty body or {}) and .../settle ({outcome: done|failed}), no query, for reply, open:new-agent, open:task, open:artifact and wake; a grantee is refused. (Before that, #11757 and Security's INFO on #11643:
 *  the routes were not served through Coral Hub, so a button there only failed.) */
export const fromAnotherComputer = a => isCloud() || (!!a && typeof a.server === 'string' && a.server !== '' && !isLocalServer(a.server));

const refusedByOwner = new Set(); // computers that answered a claim owner_only: this person is not their owner (#14396)
/** Remember that `server` refuses this person's button clicks as a grantee's, so the next dialog does not offer them. */
export const noteButtonsOwnerOnly = server => { refusedByOwner.add(normServer(server)); };
/** The buttons the dialog offers for `a`: all it declared, where this person may use them. A question of another computer (or the Hub's page) has them only for the computer's owner: not where the hub cannot sign the person's
 *  decision (decisionNeedsPerson), not where a grantee was already refused (the artifacts read or an owner_only answer to a click). */
export const buttonsOffered = a => (fromAnotherComputer(a) && (decisionNeedsPerson(a.server) || ownerOnlyAt(normServer(a.server)) || refusedByOwner.has(normServer(a.server)))) ? [] : buttonsOf(a);

/** The buttons of a question that can still be used: only a question (not a wait) has them, and a used one is gone. */
export const buttonsOf = a => (a && a.kind === 'agent' ? (Array.isArray(a.options) ? a.options.filter(o => typeof o === 'string' && o.trim()).slice(0, 3).map((label, i) => ({ id: i + 1, label, action: 'reply', state: 'pending' })) : []) : a && a.kind === 'ask' && Array.isArray(a.buttons) ? a.buttons.filter(b => b && b.state === 'pending' && Number.isFinite(Number(b.id)) && typeof b.label === 'string' && typeof b.action === 'string') : []);

/** Only an explicit, complete Yes/No reply declaration gets Approve/Deny (#13735).
 * No inspection of question prose, synonyms, punctuation, hidden text or extra actions. */
export const yesNoButtons = a => {
    const buttons = buttonsOf(a);
    return buttons.length === 2 && buttons.every(b => /^reply$/.test(b.action) && !b.arg) && buttons.some(b => b.label === 'Yes') && buttons.some(b => b.label === 'No');
};

const buttonUrl = (a, b, verb) => `/api/board/${encodeURIComponent(a.board)}/asks/${encodeURIComponent(a.id)}/buttons/${encodeURIComponent(b.id)}/${verb}`;
async function buttonCall(a, b, verb, body) {
    const resp = await serverFetch(a.server, buttonUrl(a, b, verb), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    if (!resp.ok) throw await (await importOnce('./refusal_words.js')).refusedError(resp);
    return await resp.json().catch(() => null) || {}; // no body: {}
}
/** Claim the button: the server answers with its stored action, argument and label. */
export const claimButton = (a, b) => buttonCall(a, b, 'claim');
/** Tell the server what became of an open or wake the page ran: done closes the question, failed gives the button back. */
export const settleButton = (a, b, outcome) => buttonCall(a, b, 'settle', { outcome });

/** Wake the member the button names: a sleeping agent of this Coral, through the route the dashboard's own Wake uses. The member is found on the question's own board (its subscriber, whose session name is
 * "<cli>-<session id>"), never by name alone across teams. Rejects in words when there is nothing to wake. */
export async function wakeMember(a, name) { return (await importOnce('./operator_ask_wake.js')).wakeMember(a, name); }

/** The question's words without the address: "@Operator" at the start, or said again where a point begins, is the dialog's own audience (#16680). */
export const withoutOperator = text => text.replace(/(^|[\s(])@Operator\b[:,]?\s*/gi, '$1').trim();

/** A question written on one line with its steps inline ("... console: 1. Open it. 2. Generate a token. 3. Save it.") is set out as a list: a blank line before the first step and each step on its own line. Only when the
 * numbers run 1, 2, ... in order (so "version 2.5" or a date is left alone) and the text has no line breaks of its own to go by. */
export function listsOf(text) {
    if (/\n/.test(text)) return text;
    const find = (label, out = [], from = 0) => { for (let n = 0, m; (m = new RegExp(`(?:^|[\\s(])\\(?${label(n)}[.)]\\s+(?=\\S)`).exec(text.slice(from))); n++) { out.push(from + m.index + m[0].length - m[0].trimStart().length); from += m.index + m[0].length; } return out; };
    const marks = [find(n => n + 1), find(n => String.fromCharCode(65 + n))].find(m => m.length > 1);
    if (!marks) return text;
    const parts = [text.slice(0, marks[0]).trimEnd(), ...marks.map((at, i) => text.slice(at, marks[i + 1]).trim())];
    return parts[0] ? `${parts[0]}\n\n${parts.slice(1).join('\n')}` : parts.slice(1).join('\n');
}

/** The goal and the task a question was asked about (#12194, #12164): [{ kind, id, title }], the goal first; empty when the asker named neither. */
export function askSubjects(a) {
    const out = [];
    if (a && Number(a.goal_id) > 0) out.push({ kind: 'goal', id: Number(a.goal_id), title: markHidden(a.goal_title || '', { strict: true }) });
    if (a && Number(a.task_id) > 0) out.push({ kind: 'task', id: Number(a.task_id), title: markHidden(a.task_title || '', { strict: true }) });
    return out;
}
/** The question whole, with a Reply box: a modal dialog (focus kept inside it, Escape closes it). */
/** Load the reply/action UI only when the person opens a question. Resolves to its dialog. */
export async function openAskDialog(a, onDone, runners = {}) {
    try { return (await importOnce('./operator_ask_dialog.js')).openAskDialog(a, onDone, runners); }
    catch (e) { showToast('The reply could not be opened. Try again.', true); throw e; }
}
/** Take a question (and its duplicates) out of the list while its answer is sent; the returned function puts back what was not answered. */
export function hideAsk(a) {
    const keys = [a, ...(a.duplicates || [])].map(askKey);
    for (const k of keys) gone.set(k, Infinity);
    fire();
    return () => { for (const k of keys) if (gone.get(k) === Infinity) gone.delete(k); fire(); };
}
/** The question as last read, also while its answer is on its way. */
export const askNow = a => asks.find(x => askKey(x) === askKey(a));
/** Remove one answered/dismissed ask from the shared list, then notify its readers. */
export function forgetAsk(a) { gone.set(askKey(a), reads); asks = asks.filter(x => askKey(x) !== askKey(a)); fire(); }

/** Caution from the linked task’s recorded state; unlinked and older questions are never guessed from prose. */
export function questionContextNote(a) {
    const reason = { task_completed: 'The linked task is finished.', task_reassigned: 'The linked task has a different assignee.' }[a?.may_no_longer_apply];
    return reason ? `May no longer apply. ${reason} The asker can close this question.` : '';
}

const duplicateSources = a => a?.duplicates?.length ? `\nAlso asked by ${a.duplicates.map(x => markHidden(x.asker || 'Agent', { strict: true })).join(', ')}.` : '';
