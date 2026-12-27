/* The person's own answer leaves the list at once (task #26937): the row goes when the answer is sent, not when the server, its cleanup or a list read is done. A refused answer puts it back. Lazy: loaded with the first answer. */
import { hideAsk, forgetAsk, claimButton, noteButtonsOwnerOnly, refreshOperatorAsks } from './operator_asks.js';
import { OPERATOR_ID } from './utils.js';
import { serverFetch } from './server_base.js';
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

/* One submission id per draft (task #29712): a retry of the same words on the same question after an error or a lost response carries the same id, so the server returns the first reply instead of taking a second answer; other words are another draft. Cleared once sent. */
const submissionIds = new Map();
const newSubmissionId = () => (globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

/** replyToAsk of operator_asks.js: here so that posting a reply stays out of the start path. */
export async function sendReply(a, text) {
    const body = String(text || '').trim();
    if (!body) throw new Error('Write a reply first.');
    const content = `@${a.asker} ${body}`;
    const draft = a.kind === 'ask' ? `${a.server}|${a.board}|${+a.id}|${content}` : '';
    if (draft && !submissionIds.has(draft)) submissionIds.set(draft, newSubmissionId());
    const resp = await serverFetch(a.server, `/api/board/${encodeURIComponent(a.board)}/${a.kind === 'ask' ? `asks/${+a.id}/answer` : 'messages'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft ? { subscriber_id: OPERATOR_ID, as: 'Operator', content, submission_id: submissionIds.get(draft) } : { subscriber_id: OPERATOR_ID, as: 'Operator', content }),
    });
    if (!resp.ok) {
        let why = '';
        try { const b = await resp.json(); if (b && typeof b.error === 'string') why = b.error; } catch { /* not JSON */ }
        if (resp.status === 409) { submissionIds.delete(draft); refreshOperatorAsks(true); } // already answered (a double click, another tab) or closed: the row is stale, read the list again so it goes (task #29712)
        throw new Error(why ? `Not sent: ${why}` : `Not sent (HTTP ${resp.status}).`);
    }
    submissionIds.delete(draft); // sent: the next words are a new draft
    forgetAsk(a); // gone at once; the next read confirms it
    await closeAnsweredDuplicates(a);
    refreshOperatorAsks(true); // Reconcile reads begun before this accepted reply, after removing its row immediately.
}
