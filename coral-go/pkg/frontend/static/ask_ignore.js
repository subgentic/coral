/* Dismiss on a question to the Operator (#11552, the approved action set): the question leaves Needs you with nothing said to the agent that asked, and a toast offers Undo. Closing a question is the board's own route
 * (POST .../asks/<id>/close) with a fixed note, which is shown with the ask; Undo is the same route with undo:true (the Operator's alone: the asker and every other token are refused). A `wait --operator` has no ask row
 * and no close route, so only an ask is ignorable. Lazy: the Inbox loads it on the first Dismiss. */
import { showToast, announceNotice } from './notifications.js';
import { refreshOperatorAsks, forgetAsk } from './operator_asks.js';
import { markHidden } from './visible_marks.js';
import { serverFetch } from './server_base.js';
import { importOnce } from './import_once.js';

const NOTE = 'Dismissed by the operator';

async function close(a, body) {
    if (a.kind === 'agent') { // a single agent's question (#18668): its own route; the agent is told it was dismissed
        const r = await serverFetch(a.server, `/api/agent-asks/${encodeURIComponent(a.id)}/dismiss`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body.undo ? { undo: true } : body.answered ? { answered_in_chat: true } : {}) });
        if (r.ok) return;
        let b = null; try { b = await r.json(); } catch { /* not JSON */ }
        const { plainReason } = await importOnce('./refusal_words.js');
        throw new Error(plainReason(b, r.status, `Could not save (HTTP ${r.status}).`));
    }
    const { answered: _answeredInChat, ...teamBody } = body; // a team's question has no "answered in chat": its close body stays {note} / {undo}, as before #19355 (#19396)
    const r = await serverFetch(a.server, `/api/board/${encodeURIComponent(a.board)}/asks/${encodeURIComponent(a.id)}/close`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(teamBody) });
    if (r.ok) return;
    let b = null, code = ''; try { b = await r.json(); code = b.code || b.error || ''; } catch { /* not JSON */ }
    const { plainReason } = await importOnce('./refusal_words.js');
    throw Object.assign(new Error(plainReason(b, r.status, `Could not save (HTTP ${r.status}).`)), { code });
}

/** Close the question quietly. `who` is the asker as it is drawn (hidden characters written out). Resolves when the route answered; rejects with its words. */
export async function ignoreAsk(a, who, answered = false) { // answered: a single agent's question the Operator answered in its chat (#19355): closed, the agent told nothing
    const h = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: h })); // the table on screen when the Dismiss began: only it gets the one unheld redraw (#14373)
    await close(a, { note: NOTE, answered });
    forgetAsk(a); // confirmed closed: do not keep the row while the background read is pending
    document.dispatchEvent(new CustomEvent('coral:action-result', { detail: h }));
    // Reconcile any read that began before the accepted close, retaining immediate removal.
    Promise.resolve(refreshOperatorAsks(true)).then(() => { document.dispatchEvent(new CustomEvent('coral:action-result', { detail: h })); }); // the list has been read again: its one redraw for this action is not held under a resting pointer (#14373)
    const flat = markHidden(String(a.text || ''), { strict: true }).replace(/\s+/g, ' ').trim(), what = flat ? `"${flat.length > 48 ? flat.slice(0, 47).trimEnd() + '\u2026' : flat}" from ${who}` : `the question of ${who}`; // which one, since nine ignores said the same line nine times (#12112)
    await new Promise(r => setTimeout(r, 0)); // the row has gone and the page may paint before the toast is placed: placing it reads some twenty boxes, a layout the row's leaving waited on, over 100 ms on a slow machine (task #24771)
    showToast(`${answered ? 'Marked answered in chat' : 'Dismissed'} ${what}`, false, undefined, { action: { label: 'Undo', onClick: () => close(a, { undo: true }).then(() => { refreshOperatorAsks(true); announceNotice(`The question of ${who} is back in Needs you.`); }).catch(e => showToast(e.message, true)) } });
    announceNotice(`${answered ? 'Marked answered in chat' : 'Dismissed'} ${what}. Undo is in the notice.`);
}

/** The bulk Dismiss of a phone's selection (#11671): the same close route and Undo, with one toast for the whole selection (said by the caller). */
export const closeAsk = a => close(a, { note: NOTE });
export const reopenAsk = (a, { unanswer = false } = {}) => close(a, { undo: true, ...(unanswer ? { unanswer: true } : {}) }).then(() => refreshOperatorAsks(true));
export { refreshOperatorAsks };

/** Retire an exact duplicate after its source question was answered successfully. */
export const closeAnsweredAsk = (a, id) => close(a, { note: `Same question answered on message #${id}` });

/** Server-linked asks are already answered together. Exact-text fallback sources still need explicit retirement. */
export async function finishAnsweredDuplicates(a) {
    for (const other of a.duplicates || []) {
        if (a.key && a.key === other.key) { forgetAsk(other); continue; }
        try { await closeAnsweredAsk(other, a.id); forgetAsk(other); }
        catch { showToast('Reply sent. A duplicate question could not be closed; it remains in Needs you.', true); }
    }
}
