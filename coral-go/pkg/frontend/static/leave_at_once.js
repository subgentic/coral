/* The person's own answer leaves the list at once (task #26937): the row goes when the answer is sent, not when the server, its cleanup or a list read is done. A refused answer puts it back. Lazy: loaded with the first answer. */
import { hideAsk, forgetAsk, claimButton, noteButtonsOwnerOnly, refreshOperatorAsks } from './operator_asks.js';
import { OPERATOR_ID } from './utils.js';
import { serverFetch, normServer } from './server_base.js';
import { importOnce } from './import_once.js';
import { showToast } from './notifications.js';
import { markHidden } from './visible_marks.js';

/** Only after an answer succeeded: retire matching source asks with an explicit note, never another approval. Failed closes remain visible on refresh. */
async function closeAnsweredDuplicates(a) { return (await importOnce('./ask_ignore.js')).finishAnsweredDuplicates(a); }

/** Run `change` as the person's own action: the table on screen redraws once, not held under a resting pointer (sidebar_groups.js). */
export function asOwn(change) {
    const began = { table: null };
    document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
    change();
    document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began }));
}

/** Take the question out of the list while `send` runs. Accepted: it is forgotten, and its duplicates are closed after it. Refused: it is back, and the error is thrown. `accepted(result)` false: nothing was answered, it is back. duplicates false: `send` closes them itself (replyToAsk). */
export async function answerAsk(a, send, { accepted = () => true, duplicates = true } = {}) {
    let back; asOwn(() => { back = hideAsk(a); });
    try {
        const got = await send();
        if (!accepted(got)) { asOwn(back); return got; }
        clearUncertainDelivery(a);
        asOwn(() => forgetAsk(a));
        (duplicates ? closeAnsweredDuplicates(a) : Promise.resolve()).catch(() => {}).finally(back); // one that could not be closed is a row again, and says so
        return got;
    } catch (e) { asOwn(back); throw e; }
}

/** A reply button pressed on the question's row. Resolves true when it was sent. */
export async function answerFromRow(a, b, who) {
    try {
        const got = await answerAsk(a, () => claimButton(a, b), { accepted: g => /^reply$/.test(g.action) });
        if (!/^reply$/.test(got.action)) return false;
        showToast(`Sent: ${markHidden(got.label, { strict: true })} to ${who}`); return true;
    } catch (e) {
        if (e?.code === 'owner_only') { noteButtonsOwnerOnly(a.server); showToast('Only this computer’s owner can use these buttons. Write a reply instead.', true); }
        else showToast(`Not sent to ${who}: ${e?.message || 'try again'}`, true);
        return false;
    }
}

/* One submission id per draft (task #29712), plus per-ask uncertain delivery and round tracking (tasks #29725, #29731):
 * - Every POST /asks/{id}/answer sends expected_round (0 when ask.round is absent) alongside submission_id.
 * - A retry of the exact same text + attachments after an uncertain delivery (network error, timeout, 408, 5xx excluding 501) reuses both the exact submission_id and the original expected_round.
 * - If the user edits text or attachments after an uncertain delivery, reconcile the ask against GET /api/operator-asks first:
 *   - Closed/answered -> fail closed with terminal 409 already_answered (no duplicate POST, no auto-post).
 *   - Open in a newer round (liveAsk.round > originalRound) -> retain original round, do NOT write into the newer round, and throw newer_round_open requiring explicit user confirmation.
 *   - Still open in the same round -> clear the prior uncertain attempt and mint a fresh submission_id for that round.
 * - Cleared once settled (200, confirmed terminal 409, explicit round advance, or dialog close after confirmed settlement). */
const TERMINAL_CONFLICT_CODES = new Set(['already_answered', 'ask_closed', 'not_open', 'stale_round']);
const isUncertainStatus = status => status === 408 || (status >= 500 && status !== 501);
const askIdKey = a => a && a.kind === 'ask' ? `${normServer(a.server)}|${a.board}|${+a.id}` : '';
const askRound = a => {
    const r = a?.round;
    return typeof r === 'number' && Number.isSafeInteger(r) && r >= 0 ? r : 0;
};
const submissionIds = new Map();
const uncertainDeliveries = new Map(); // askIdKey -> { submissionId, content, round }
const newSubmissionId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

/** Whether an error confirms this ask round is already answered or closed (no repeat answer possible for this round). */
export const isTerminalAskConflict = e => !!(e && (e.terminal === true || TERMINAL_CONFLICT_CODES.has(e.code)));

function clearAskDeliveryState(askKey) {
    if (!askKey) return;
    uncertainDeliveries.delete(askKey);
    const prefix = `${askKey}|`;
    for (const k of submissionIds.keys()) if (k.startsWith(prefix)) submissionIds.delete(k);
}

/** Clear cached uncertain delivery / submission ids for `a` once its round has settled. */
export function clearUncertainDelivery(a) { clearAskDeliveryState(askIdKey(a)); }

/** Advance `a` to an explicitly confirmed newer round, clearing the prior round's uncertain delivery state so the next send mints a fresh submission_id for `nextRound`. */
export function confirmAskNewRound(a, nextRound) {
    const round = typeof nextRound === 'number' && Number.isSafeInteger(nextRound) && nextRound >= 0 ? nextRound : 0;
    clearAskDeliveryState(askIdKey(a));
    if (a && typeof a === 'object') a.round = round;
    return round;
}

/** Reconcile against the computer's open-ask list before sending an edited draft after an uncertain delivery. */
async function reconcileAskOpen(a) {
    let resp;
    try {
        resp = await serverFetch(a.server, '/api/operator-asks', { signal: AbortSignal.timeout(15000) });
    } catch {
        return { ok: false };
    }
    if (!resp.ok) return { ok: false };
    let rows;
    try { rows = await resp.json(); } catch { return { ok: false }; }
    if (!Array.isArray(rows)) return { ok: false };
    const live = rows.find(row => row && row.kind === 'ask' && row.board === a.board && Number(row.id) === Number(a.id));
    if (!live) return { ok: true, open: false };
    return { ok: true, open: true, round: askRound(live), ask: live };
}

/** replyToAsk of operator_asks.js: here so that posting a reply stays out of the start path. */
export async function sendReply(a, text) {
    const body = String(text || '').trim();
    if (!body) throw new Error('Write a reply first.');
    const content = `@${a.asker} ${body}`;
    const askKey = askIdKey(a);
    const uncertain = askKey ? uncertainDeliveries.get(askKey) : null;
    let expectedRound = uncertain ? uncertain.round : askRound(a);
    if (uncertain && uncertain.content !== content) {
        const check = await reconcileAskOpen(a);
        if (!check.ok) {
            throw Object.assign(
                new Error('Could not check whether your earlier reply went through. Your draft and attachments are kept — try again once connected.'),
                { code: 'reconcile_failed' }
            );
        }
        if (!check.open) {
            clearAskDeliveryState(askKey);
            forgetAsk(a);
            refreshOperatorAsks(true);
            throw Object.assign(
                new Error('This question was already answered (your earlier reply may have gone through). Your draft and attachments are kept here — copy them or post a follow-up in the team board.'),
                { status: 409, code: 'already_answered', reconciled: true, terminal: true }
            );
        }
        if (check.round > uncertain.round) {
            refreshOperatorAsks(true);
            throw Object.assign(
                new Error('This question was reopened after your earlier reply attempt. Your draft and attachments are kept — confirm below to send this as a fresh answer to the new round.'),
                {
                    status: 409,
                    code: 'newer_round_open',
                    reconciled: true,
                    terminal: false,
                    requiresConfirmation: true,
                    originalRound: uncertain.round,
                    liveRound: check.round,
                    liveAsk: check.ask,
                }
            );
        }
        clearAskDeliveryState(askKey); // Confirmed still open in the same round: drop the prior uncertain attempt and mint a fresh submission_id.
        expectedRound = uncertain.round;
    }
    const draft = askKey ? `${askKey}|${expectedRound}|${content}` : '';
    if (draft && !submissionIds.has(draft)) {
        let id = newSubmissionId();
        if (uncertain && id === uncertain.submissionId) id = newSubmissionId();
        submissionIds.set(draft, id);
    }
    const submissionId = draft ? submissionIds.get(draft) : '';
    let resp;
    try {
        resp = await serverFetch(a.server, `/api/board/${encodeURIComponent(a.board)}/${a.kind === 'ask' ? `asks/${+a.id}/answer` : 'messages'}`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(draft ? { subscriber_id: OPERATOR_ID, as: 'Operator', content, submission_id: submissionId, expected_round: expectedRound } : { subscriber_id: OPERATOR_ID, as: 'Operator', content }),
        });
    } catch (cause) {
        if (askKey) uncertainDeliveries.set(askKey, { submissionId, content, round: expectedRound });
        throw Object.assign(
            new Error('Not sent: could not reach the computer. Your draft and attachments are kept — try again.'),
            { uncertain: true, cause }
        );
    }
    if (!resp.ok) {
        let why = '', code = '';
        try {
            const b = await resp.json();
            if (b && typeof b.error === 'string') why = b.error;
            if (b && typeof b.code === 'string') code = b.code;
        } catch { /* not JSON */ }
        if (askKey && isUncertainStatus(resp.status)) {
            uncertainDeliveries.set(askKey, { submissionId, content, round: expectedRound });
        } else if (resp.status === 409) {
            const terminal = TERMINAL_CONFLICT_CODES.has(code);
            if (terminal) {
                clearAskDeliveryState(askKey);
                forgetAsk(a);
            } else {
                submissionIds.delete(draft);
                if (askKey) uncertainDeliveries.delete(askKey);
            }
            refreshOperatorAsks(true); // already answered (a double click, another tab) or closed: the row is stale, read the list again so it goes (task #29712)
            throw Object.assign(
                new Error(why ? `Not sent: ${why}` : `Not sent (HTTP ${resp.status}).`),
                { status: resp.status, code, terminal }
            );
        } else if (draft && (!askKey || !uncertainDeliveries.has(askKey))) {
            submissionIds.delete(draft); // confirmed non-409 4xx: nothing persisted
        }
        throw Object.assign(
            new Error(why ? `Not sent: ${why}` : `Not sent (HTTP ${resp.status}).`),
            { status: resp.status, code, uncertain: isUncertainStatus(resp.status) }
        );
    }
    clearAskDeliveryState(askKey); // sent: clear any uncertain state and submission ids for this ask
    forgetAsk(a); // gone at once; the next read confirms it
    await closeAnsweredDuplicates(a);
    refreshOperatorAsks(true); // Reconcile reads begun before this accepted reply, after removing its row immediately.
}
