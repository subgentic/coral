const { reviewInboxAction, paintInboxAction } = await importOnce('./inbox_action_feedback.js');
/* The Operator's review of an artifact a team tagged "for review" (#136584, #136588), in the artifact viewer: Approve (the row leaves Needs you, the uploading agent is told) and Request changes (a comment
 * on the whole document, sent to the uploader through the comments' own Send to agent, and the file remains visible, uncounted, while it is the agent's turn; its next version returns for review). The state is read from the team's artifact list (its tags and,
 * once decided, the time); the buttons show only for a pending one; through Coral Hub the owner has both: the change-request send is the owner's too (#11354). */
import { reasonOf } from './request_json.js';
import { boardFetch, identityKey, decisionNeedsPerson, isCloud, commentWritesOn, serverFetch, splitKey } from './server_base.js';
import { showToast, announceNotice } from './notifications.js';
import { markHidden } from './visible_marks.js';
import { isPhoneLayout } from './phone_layout.js';
import { importOnce } from './import_once.js';
const { isTutorialGuide } = await importOnce('./tutorial_guide.js');
import { browserSession } from './safe_storage.js';
import { storeKey } from './local_store.js';
const P = await importOnce('./people.js'); // who decided, on a Coral with more than one person (task #25368)

// Independent lazy dependencies load together on first use.
const [reviewDrafts, { showConfirmModal }, { createComment, sendComment }, { resultWords }, { createFieldPictures, mountFieldPictures, savedWords }, imgs] = await Promise.all([
    importOnce('./artifact_review_drafts_api.js'),
    importOnce('./confirm_dialog.js'),
    importOnce('./artifact_comments_api.js'),
    importOnce('./artifact_comment_send.js'),
    importOnce('./field_pictures.js'),
    importOnce('./artifact_comment_images.js')
]);
const { leaveTextBox } = await importOnce('./escape_layer.js');
const HEX = /(?:sha256:|coral:\/\/artifacts\/)?([a-f0-9]{64})$/i;
const rowHex = a => HEX.exec(a.uri || a.digest || a.id || '')?.[1]?.toLowerCase() || '';

/** The review's state is read in this long, then the viewer says it could not be read (task #26584: a phone sat on 'Review: Loading…' with no Approve, for good). */
export const REVIEW_STATE_SECONDS = 12;
const withinSeconds = (promise, seconds) => new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error('The review did not answer.')), seconds * 1000); promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); }); });

// A first Operator share has no series yet. Its first board edit can create one.
export const standaloneShare = row => row?.uploaded_by === 'owner' && !row.version && !row.versions && !row.series_id;

export async function openingReview(team, hex) {
    const { reviewOfTeam } = await importOnce('./inbox_reviews.js');
    return reviewOfTeam(team, hex, { anyState: true });
}

/** The team's row for the artifact and the state of its review: pending, changes, approved or reviewed (the old Mark reviewed); null when it was never for review. */
export async function reviewStateOf(team, hex, { fresh = false, opening, onPending } = {}) {
    const row = await (opening || openingReview(team, hex));
    if (!row) return null;
    const tags = row.tags || [];
    if (!['approved', 'for review', 'reviewed'].some(t => tags.includes(t))) return null;
    const state = tags.includes('approved') ? 'approved' : tags.includes('for review') ? (tags.includes('changes requested') ? 'changes' : 'pending') : 'reviewed';
    // The shared row can gain a read tag while versions load. Keep the opening
    // wording for this view and use the new marker on the next open (#27498).
    const pendingText = isTutorialGuide(row) ? 'Getting started guide' : tags.includes('read') ? 'Read, waiting for your decision' : 'Waiting for your review';
    if (state === 'pending') onPending?.(pendingText);
    return { row, state, pendingText, at: row.review?.at || '', newer: standaloneShare(row) ? null : await (await importOnce('./artifact_version_list.js')).newerOf(team, hex, { fresh }) };
}

/** Ask the uploader to put an older version back as the newest (#15285): the words go to them as a change request on the newest version; the series keeps one entry per set of bytes, so the agent does the upload. */
export async function askToRestore(team, row, version) {
    const out = await decide(team, row, 'changes', undefined, undefined, false, `Please go back to v${version.n} of ${shown(row.name)} (coral://artifacts/${version.hex}) and send its content again as the next version.`);
    importOnce('./inbox_reviews.js').then(m => { m.reviewsChangedOnServer(); return m.refreshReviews(true); }).catch(() => {});
    return out;
}

const timeWords = at => { const t = Date.parse(at); return Number.isNaN(t) ? '' : new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };

const NOTE_MAX = 500; // characters of the comment that goes with Approve (#11888)
const CHANGE_WORDS_MAX = 500; // runes of the words sent with Request changes
async function decide(team, row, decision, reason, note, quiet = false, words = '', olderVersion = false, pictures = {}, onSending = null) {
    let payload = { decision, ...pictures, ...(reason ? { reason } : {}), ...(note ? { note } : {}), ...(quiet ? { quiet: true } : {}), ...(words ? { text: words } : {}), ...(olderVersion ? { older_version: true } : {}) };
    const hex = rowHex(row), context = splitKey(team);
    const key = storeKey('coral-review-decision:' + JSON.stringify([team, hex]));
    if (!quiet && ['approve', 'changes'].includes(decision) && hex) {
        if (browserSession.get(storeKey('coral-review-send:' + JSON.stringify([context.server || '', context.name || '', hex])))) throw new Error('A comment send is awaiting confirmation. Retry Send comments before making a review decision.');
        let saved = null;
        try { saved = JSON.parse(browserSession.get(key) || 'null'); } catch { /* no pending decision */ }
        if (saved?.send_drafts?.request_id) {
            if (JSON.stringify({ ...saved, send_drafts: undefined }) !== JSON.stringify({ ...payload, send_drafts: undefined })) throw new Error('An earlier decision is not confirmed. Retry that same decision and words before changing it.');
            payload = saved;
        } else {
            let drafts;
            try { drafts = await reviewDrafts.readDrafts(hex, context.server, context.name); }
            catch (e) { if (e.code !== 'drafts_not_supported') throw e; }
            if (drafts?.drafts_supported && drafts.count > 0) {
                if (!drafts.can_send) throw new Error('These draft comments cannot be sent here. Your decision and drafts are unchanged.');
                const verb = decision === 'approve' ? 'Approve' : 'Request changes';
                const to = reviewDrafts.reviewRecipientLabel(drafts.targets);
                const countWords = drafts.count === 1 ? 'Send 1 draft comment' : `Send all ${drafts.count} draft comments`;
                const confirmed = await new Promise(resolve => showConfirmModal(`${verb} with draft comments?`, `${countWords} to ${to} with this decision as one review message. Going back keeps your drafts.`, () => resolve(true), () => resolve(false), { label: `${verb} and send comments`, cancelLabel: 'Back to review', danger: false }));
                if (!confirmed) throw new Error('Decision cancelled. Your draft comments stay saved.');
                payload.send_drafts = { request_id: crypto.randomUUID(), revision: drafts.revision };
                browserSession.set(key, JSON.stringify(payload));
            }
        }
    }
    onSending?.();
    const r = await boardFetch(team, `/artifacts/${encodeURIComponent(row.id)}/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
        if (reviewDrafts.reviewRefused(body.code)) browserSession.remove(key);
        const { plainReason } = await importOnce('./refusal_words.js'); const error = new Error(plainReason(body, r.status, `Could not save the review (HTTP ${r.status}).`)); error.status = r.status; error.code = body.code; throw error;
    }
    if (payload.send_drafts) {
        // A replay is the stored send answer, rather than the first decision's wrapper.
        if (body.replayed === true && body.request_id === payload.send_drafts.request_id && ['sent', 'queued'].includes(body.status)) body.batch = { ...body };
        if (!body.batch || !['sent', 'queued'].includes(body.batch.status)) throw new Error('The decision delivery was not confirmed. Retry the same decision to check it.');
        browserSession.remove(key);
        // The combined route already published the decision text. Never take the
        // legacy request-changes fallback and create a second comment/message.
        body.text_kept = true;
        if (body.batch.status === 'queued') { body.delivered = false; body.queued = body.to || body.batch.results?.map(result => result.agent).filter(Boolean).join(', ') || 'the agent'; }
    }
    const routed = body.batch?.results?.filter(r => ['sent', 'already_asked', 'queued'].includes(r.state)).map(r => r.agent).filter(Boolean);
    if (routed?.length) { body.to = [...new Set(routed)].join(', '); if (body.batch.status === 'queued') body.queued = body.to; }
    return body;
}

/** Approving or denying a version settles the ones before it quietly (no review or message): locally their 'for review' tag comes off; through the Hub automatic superseded settlement keeps the restricted tags route out of it. Resolves { settled, failed }. */
async function decisionEarlier(m, row, older = m.earlierVersions(row)) {
    if (!row.series_id && Number(row.earlier_versions) > older.length) return m.legacyEarlierVersions(row);
    if (!row.series_id || !Number.isSafeInteger(row.version) || row.version <= older.length + 1) return older;
    // earlier_digests is capped at 50. Expand only on a decision, and never
    // settle a version uploaded after the one the person actually reviewed.
    const hex = row.hex || rowHex(row), response = await serverFetch(splitKey(row.team).server, `/api/artifacts/series/${encodeURIComponent(row.series_id)}/versions`);
    if (!response.ok) throw new Error('Earlier versions could not be read.');
    const versions = await response.json();
    if (!Array.isArray(versions)) throw new Error('Earlier versions could not be read.');
    const found = new Map(older.map(a => [a.hex, a]));
    for (const v of versions) if (Number.isSafeInteger(v.version) && v.version < row.version && /^[a-f0-9]{64}$/.test(v.digest || '') && v.digest !== hex && !found.has(v.digest)) found.set(v.digest, { ...row, id: v.digest, hex: v.digest, version: v.version, reviewKey: `${row.team}:${v.digest}`, earlier: undefined, earlier_digests: undefined });
    return [...found.values()];
}

async function settleEarlierVersions(m, row, onCleared = () => {}, older = undefined) {
    let settled = 0, failed = 0;
    let earlier;
    try { earlier = await decisionEarlier(m, row, older); }
    catch (e) { return { settled: 0, failed: 1, ...(e?.message ? { reason: e.message } : {}) }; }
    for (const e of earlier) {
        try {
            const current = await m.currentTags(e);
            if (current !== null) {
                if (isCloud()) {
                    // Automatic settlement is superseded, not an Operator dismissal.
                    // The server omits the Inbox action event for quiet cleanup.
                    await decide(e.team, e, 'ignore', undefined, undefined, true);
                } else {
                    const r = await boardFetch(e.team, `/artifacts/${encodeURIComponent(e.id)}/tags`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: current.filter(t => t !== 'for review') }) });
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                }
            }
            settled++; onCleared(e);
        } catch (e) { if (isCloud() && e.status === 404) continue; if (e.status === 409 && e.code === 'not_for_review') settled++; else failed++; }
    }
    return { settled, failed };
}

/** Approve a review row of Needs you (or the viewer). The row leaves as the decision is sent, after any question about draft comments (task #26937); `onSending` runs then, so a window can close with it. A refusal puts the row
 *  back, says so in a toast with Open, and throws (error.said: it was said). Resolves the server's answer ({delivered, to, reason}); out.earlier resolves when the versions before it are settled, after the row has gone. */
export async function approveRow(team, row, note = '', pictures = {}, { onSending = null } = {}) { // note (#11888): one short comment that goes to the agent in the approval's one notice; the approval is final
    const feedback = reviewInboxAction(row, `Approving: ${row.name}…`);
    let back = null, out, m, asOwn;
    const sending = () => { asOwn(() => { back = m.hideReview(row); }); onSending?.(); };
    try {
        [m, { asOwn }] = await Promise.all([importOnce('./inbox_reviews.js'), importOnce('./leave_at_once.js')]);
        out = await decide(team, row, 'approve', undefined, String(note || '').replace(/\s+/g, ' ').trim(), false, '', false, pictures, sending);
    } catch (error) {
        if (back) {
            asOwn(back); error.said = true;
            const at = splitKey(team), hex = rowHex(row);
            showToast(`${shown(row.name || 'The file')} was not approved: ${error.message || 'try again'}`, true, undefined, hex ? { action: { label: 'Open', onClick: () => importOnce('./artifact_viewer.js').then(v => v.openArtifactViewer(hex, { server: at.server, board: at.name, filename: row.name })) } } : {});
        }
        feedback.fail(error); throw error;
    }
    document.dispatchEvent(new CustomEvent('coral:review-approved', { detail: { team, id: row.id, at: out.review?.at || new Date().toISOString() } })); // an open viewer of this file says Approved at once, whoever approved it (the Inbox row, the viewer, a note)
    const older = m.earlierVersions(row), cleared = [];
    asOwn(() => m.settleReview(row, []));
    feedback.done();
    out.earlier = settleEarlierVersions(m, row, e => cleared.push(e), older).then(async done => { // the versions before the approved one are settled with it (#11533), after its row has gone
        if (cleared.length) m.settleReview(row, cleared);
        back(); if (done.failed) await m.refreshReviews(true); return done;
    }).catch(e => { back(); return { settled: 0, failed: 1, ...(e?.message ? { reason: e.message } : {}) }; });
    quietEarlier(out);
    return out;
}

const shown = name => markHidden(name, { strict: true }); // the uploader's file name is an agent's text: hidden characters are written out wherever it is drawn or spoken (Security's SHOULD, #11552)
// An action of the person's names the table it started in and, when the server has accepted it and the list is read again, asks that table (only) for one redraw that is not held under a resting pointer (#14373): the table on screen at the START is captured, so a slow answer that arrives after the person went elsewhere releases nothing there.
const begin = () => { const h = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: h })); return h; };
const finish = h => document.dispatchEvent(new CustomEvent('coral:action-result', { detail: h }));
const settled = (row, h) => importOnce('./inbox_reviews.js').then(m => { m.settleReview(row); }).catch(() => {}).then(() => finish(h));
const fromWords = out => (out.delivered && out.asleep ? `${out.to || 'The agent'} is asleep: it will see this when it wakes.` : out.delivered ? `${out.to || 'The agent'} was told.` : out.reason === 'no_uploader' ? 'No agent is recorded for it, so nobody was told.' : '');
/** Earlier versions a decision could not read or clear are left as they are, unsaid: the decision stands, the next decision or a reload settles them (Operator via coral-hub, task #25886: "it's confusing"). A console line keeps a trace. Returns no words. */
const quietEarlier = out => { if (typeof out?.earlier?.then === 'function') { out.earlier.then(earlier => quietEarlier({ earlier })); return ''; } if (out?.earlier?.failed) console.debug('review: earlier versions left as they are:', out.earlier.reason || `${out.earlier.failed} not cleared`); return ''; };

/** Deny a review row (#11552): a final no, the agent is told it was declined, with the reason if there is one. Resolves the server's answer. */
/** What a row action does to the file's other versions (#11937): a row stands for the whole file (the newest, with the older ones as "earlier versions"), so the action goes to every version, not only the newest: otherwise the version
 *  before it comes up as the row. `run(version)` is the same decision for one older version; resolves { done, failed }. */
async function onEarlier(row, run, decision) {
    const m = await importOnce('./inbox_reviews.js').catch(() => null);
    let done = 0, failed = 0;
    if (m) { let earlier; try { earlier = await decisionEarlier(m, row); } catch (e) { return { done: 0, failed: 1, ...(e?.message ? { reason: e.message } : {}) }; } for (const e of earlier) { try { if (await m.currentTags(e) !== null) await run(e); if (decision) m.applyReviewDecision(e, decision); done++; } catch { failed++; } } }
    return { done, failed };
}

/** Deny, Dismiss and Save leave the list as they are sent, as Approve does (task #26937): the row and its count go at once, and a refusal puts them back (task #28607, the Operator: "a bit slow in clearing out the Needs you"). */
const leaveNow = row => Promise.all([importOnce('./inbox_reviews.js'), importOnce('./leave_at_once.js')]).then(([m, { asOwn }]) => { let back; asOwn(() => { back = m.hideReview(row); }); return () => asOwn(back); }, () => () => {});
export async function denyRow(team, row, reason, pictures = {}) { const h = begin(), feedback = reviewInboxAction(row, `Denying: ${row.name}…`), back = await leaveNow(row);
    let out; try { out = await decide(team, row, 'deny', reason, undefined, false, '', false, pictures); } catch (error) { back(); feedback.fail(error); throw error; }
    const m = await importOnce('./inbox_reviews.js').catch(() => null);
    if (m) out.earlier = await settleEarlierVersions(m, row).catch(e => ({ settled: 0, failed: 1, ...(e?.message ? { reason: e.message } : {}) })); // the older versions leave Needs you with it, quietly: the agent is told once, about the newest
    await settled(row, h); back(); feedback.done(); return out;
}
/** Dismiss a review row: out of Needs you with no verdict and nobody told; the file stays where it is. Unignore puts it back as it was. */
export async function ignoreRow(team, row) { const h = begin(), feedback = reviewInboxAction(row, `Dismissing: ${row.name}…`), back = await leaveNow(row); try { const out = await decide(team, row, 'ignore'); out.earlier = await onEarlier(row, e => decide(e.team, e, 'ignore', undefined, undefined, false, '', true), 'ignore'); await importOnce('./inbox_reviews.js').then(m => m.applyReviewDecision(row, 'ignore')); back(); finish(h); feedback.done(); return out; } catch (error) { back(); feedback.fail(error); throw error; } }
export async function unignoreRow(team, row) { const h = begin(); const out = await decide(team, row, 'unignore'); await importOnce('./inbox_reviews.js').then(m => m.applyReviewDecision(row, 'unignore')); finish(h); return out; }

/** Save for later (#11641): out of Needs you and its counts, kept in Saved with its decisions; nobody is told. Move to Needs you (unsave) puts it back as it was. */
export async function saveRow(team, row) { const h = begin(), feedback = reviewInboxAction(row, `Saving for later: ${row.name}…`), back = await leaveNow(row); try { const out = await decide(team, row, 'save'); out.earlier = await onEarlier(row, e => decide(e.team, e, 'save', undefined, undefined, false, '', true), 'save'); await importOnce('./inbox_reviews.js').then(m => m.applyReviewDecision(row, 'save')); back(); finish(h); feedback.done(); return out; } catch (error) { back(); feedback.fail(error); throw error; } }
export async function unsaveRow(team, row) { const h = begin(); const out = await decide(team, row, 'unsave'); out.earlier = await onEarlier(row, e => decide(e.team, e, 'unsave', undefined, undefined, false, '', true), 'unsave'); await importOnce('./inbox_reviews.js').then(m => m.applyReviewDecision(row, 'unsave')); finish(h); return out; }
/** A Needs you row's notice, one at a time (#22175): the next takes the place of the one before it (needs_toast.js, lazy). */
const sayOne = (words, opts) => importOnce('./needs_toast.js').then(m => m.needsToast(words, false, undefined, opts), () => showToast(words, false, undefined, opts));
export function saySaved(team, row, out) {
    const words = `Saved for later: ${shown(row.name)}.${quietEarlier(out)}`;
    sayOne(words, { action: { label: 'Undo', onClick: () => unsaveRow(team, row).then(() => announceNotice(`${shown(row.name)} is back in Needs you.`)).catch(e => showToast(`Undo did not work: ${e.message}`, true)) } });
    announceNotice(`${words} Undo is in the notice.`);
}

/** Say what an Dismiss did: a toast with Undo (30 s, the notices' rule for a toast with an action) and the same words read out politely. */
export function sayIgnored(team, row, out) {
    const words = `Dismissed: ${shown(row.name)}.${quietEarlier(out)}`;
    sayOne(words, { action: { label: 'Undo', onClick: () => unignoreRow(team, row).then(() => announceNotice(`${shown(row.name)} is back in Needs you.`)).catch(e => showToast(`Undo did not work: ${e.message}`, true)) } });
    announceNotice(`${words} Undo is in the notice.`);
}
export function sayDenied(name, out) { showToast(savedWords(out, `Denied ${shown(name)}. ${fromWords(out)}${quietEarlier(out)}`.trim()), !!out.pictures_not_saved); }

/** The Deny dialog: "Deny this?" with an optional reason (500 characters); the agent is told it was declined. Red text, never a red fill. onDone runs after the deny went through. */
export function openDenyDialog(team, row, onDone, { refuse = false } = {}) { // refuse: the viewer's Refuse button (#15284): the same final no, worded as a plan's refusal, and the toast says Sent to <agent>
    const dlg = document.createElement('dialog');
    dlg.className = 'modal-content dlg-form inbox-deny-dialog'; dlg.setAttribute('aria-labelledby', 'inbox-deny-title');
    const title = document.createElement('h2'); title.id = 'inbox-deny-title'; title.textContent = `${refuse ? 'Refuse' : 'Deny'} ${shown(row.name)}?`;
    const sub = document.createElement('p'); sub.textContent = refuse ? 'This is a final no: the agent is told to stop this and not send it again, in any wording. To ask for a smaller or different one, use Request changes instead.' : 'This is a final no: the agent is told it was denied and should not send it again, in any wording. To ask for a new version, use Changes instead.';
    const label = document.createElement('label'); label.textContent = 'Reason (optional, the agent sees it)';
    const box = document.createElement('textarea'); box.className = 'field'; box.rows = 3; box.maxLength = 500; label.append(box);
    const err = document.createElement('p'); err.className = 'inbox-ask-error'; err.setAttribute('role', 'alert');
    const row2 = document.createElement('div'); row2.className = 'inbox-ask-buttons';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn inbox-deny-confirm'; go.textContent = refuse ? 'Refuse' : 'Deny';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn'; cancel.textContent = 'Cancel';
    row2.append(go, cancel); dlg.append(title, sub, label, err, row2);
    const pictures = mountFieldPictures(box, { project: team, field: 'reason' });
    const finish = () => { pictures.destroy(); dlg.close(); dlg.remove(); };
    cancel.addEventListener('click', finish);
    dlg.addEventListener('cancel', e => { e.preventDefault(); finish(); });
    go.addEventListener('click', async () => {
        err.textContent = ''; go.disabled = true;
        try { const out = await denyRow(team, row, box.value.replace(/\s+/g, ' ').trim(), pictures.payload()); finish(); if (refuse && !out.pictures_not_saved) { showToast(`Refused ${shown(row.name)}. ${out.delivered ? `Sent to ${out.to}.${out.asleep ? ' It is asleep: it will see this when it wakes.' : ''}` : fromWords(out)}`.trim()); announceNotice(`Refused ${shown(row.name)}.`); } else { sayDenied(row.name, out); announceNotice(`Denied ${shown(row.name)}.`); } onDone?.(); }
        catch (e) { err.textContent = e.message || 'Not saved.'; go.disabled = false; box.focus(); }
    });
    document.body.append(dlg); dlg.showModal(); box.focus();
    return dlg;
}

/** The Approve with a note dialog (#11888): a file that is almost right is approved with one short comment (500 characters) and not shown again; the agent is told, with the note, and no further review is expected.
 *  onDone runs with the server's answer after the approval went through. */
export function openApproveNoteDialog(team, row, onDone) {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal-content dlg-form inbox-approve-note-dialog'; dlg.setAttribute('aria-labelledby', 'inbox-approve-note-title');
    const title = document.createElement('h2'); title.id = 'inbox-approve-note-title'; title.textContent = `Approve ${shown(row.name)} with a note`;
    const sub = document.createElement('p'); sub.textContent = 'It is approved and leaves Needs you for good. The agent is told, with your note, and does not send it back for another review.';
    const label = document.createElement('label'); label.textContent = 'Note (the agent sees it)';
    const box = document.createElement('textarea'); box.className = 'field'; box.rows = 3; box.maxLength = 500; label.append(box);
    const err = document.createElement('p'); err.className = 'inbox-ask-error'; err.setAttribute('role', 'alert');
    const buttons = document.createElement('div'); buttons.className = 'inbox-ask-buttons';
    const go = document.createElement('button'); go.type = 'button'; go.className = 'btn btn-primary inbox-approve-note-confirm'; go.textContent = 'Approve';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn'; cancel.textContent = 'Cancel';
    buttons.append(go, cancel); dlg.append(title, sub, label, err, buttons);
    const pictures = mountFieldPictures(box, { project: team, field: 'note' });
    const finish = () => { pictures.destroy(); dlg.close(); dlg.remove(); };
    cancel.addEventListener('click', finish);
    dlg.addEventListener('cancel', e => { e.preventDefault(); finish(); });
    go.addEventListener('click', async () => {
        err.textContent = ''; go.disabled = true;
        try { const out = await approveRow(team, row, box.value, pictures.payload()); finish(); sayApproved(row.name, out); announceNotice(`Approved ${shown(row.name)}.`); onDone?.(out); }
        catch (e) { err.textContent = e.message || 'Not saved.'; go.disabled = false; box.focus(); }
    });
    document.body.append(dlg); dlg.showModal(); box.focus();
    return dlg;
}

/** Say what an approval did, in a toast. */
export function sayApproved(rawName, out) {
    if (out.pictures_not_saved) { showToast(savedWords(out, ''), true); return; }
    const name = shown(rawName);
    if (out.delivered && out.asleep) showToast(`Approved. ${out.to || 'The agent'} is asleep: it will see this when it wakes.`);
    else if (out.delivered) showToast(`Approved. ${out.to || 'The agent'} was told.`); // a delivery with no recorded name says 'The agent' (#18778)
    else if (out.reason === 'no_uploader') showToast(`Approved ${name}. No agent is recorded for it, so nobody was told.`);
    else showToast(`Approved ${name}.`);
}

const written = new Map(); // a file (fileKey) -> the words of its What should change? box, kept when the file closes or another opens (task #26952)

/** The review bar of the viewer `d`: attachReview(d, { reload }) returns { open(hex, opts), close() }. */
export function attachReview(d, { reload, slots = {}, onApproved = null, closeWindow = null, approveLabel = '', inline = false, reviewTargets = null }) {
    const mark = (n, on) => { if (d.layoutMark) d.layoutMark(n, on); else if (n.startsWith('data-')) { if (on) d.setAttribute(n, n === 'data-review-pending' ? '1' : ''); else d.removeAttribute(n); } else d.classList.toggle(n, !!on); }; // a shape mark: the viewer holds it while the window opens (task #26939)
    const lifetime = new (d.ownerDocument.defaultView?.AbortController || AbortController)();
    const find = selector => slots[selector] || d.querySelector(selector);
    const bar = document.createElement('div');
    bar.className = 'artifact-review'; bar.hidden = true;
    bar.innerHTML = `<form class="artifact-review-form" hidden>
            <label for="artifact-review-text">What should change?</label>
            <textarea id="artifact-review-text" rows="3" maxlength="2000" placeholder="A change request, or a comment with your approval."></textarea>
            <span class="artifact-review-error" role="alert"></span>
            <p class="artifact-review-pending" role="status" hidden></p>
            <button type="button" class="btn artifact-review-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Send request</button>
            <button type="button" class="btn artifact-review-approve-note">Approve with comment</button>
        </form>`;
    find('.artifact-viewer-header').after(bar); // the change-request form, under the header (not a box inside its row, which squeezed the name to 'RE…', walk 3 N21)
    // the review's controls are on the viewer's one header row (#12223): its status beside the version chip, Approve and Request changes at the right, Approve with a note in the ⋯ menu
    const mk = (tag, cls, text, attrs = {}) => { const e = document.createElement(tag); e.className = cls; if (text) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (tag === 'button') e.type = 'button'; return e; };
    const stateEl = mk('span', 'chip artifact-review-state', '', { role: 'status' }), approve = mk('button', 'btn btn-primary artifact-review-approve', 'Approve'), changes = mk('button', 'btn artifact-review-changes', 'Request changes', { 'aria-expanded': 'false' }), refuse = mk('button', 'btn artifact-review-refuse', 'Refuse', { title: 'A final no: the agent is told to stop this and not send it again' });
    const newest = mk('button', 'btn btn-primary artifact-review-newest', ''); newest.hidden = true; let newerHex = '';
    // "3 earlier versions" in the header (#22258): the version list, with Open and Restore, was only on the old row; the v19 row has no link, so the viewer carries it
    const earlier = mk('button', 'inbox-review-earlier default-notice-link artifact-review-earlier', '', { title: 'See every version of this file' }); earlier.hidden = true;
    const earlierCount = r => Math.max((r.earlier || []).length, Number(r.earlier_versions) || 0, (Number(r.version) || 1) - 1);
    const drawEarlier = r => { const n = r ? earlierCount(r) : 0; earlier.hidden = !n; earlier.textContent = n ? `${n} earlier version${n === 1 ? '' : 's'}` : ''; };
    const paintEarlier = async s => { // the series' own count comes from the Needs-you row of this file, which holds the older versions; the stored row alone may not
        earlierRow = s ? s.row : null; const draw = () => drawEarlier(earlierRow); draw(); if (!s) return;
        try { const m = await importOnce('./inbox_reviews.js'), hex = s.row.hex || rowHex(s.row), q = m.reviewItems().find(a => a.hex === hex); if (cur === s && q) { earlierRow = { ...s.row, earlier: q.earlier, version: q.version || s.row.version, earlier_versions: Math.max(Number(s.row.earlier_versions) || 0, (q.earlier || []).length) }; draw(); } } catch { /* the stored row's own count stands */ }
    };
    let earlierRow = null;
    earlier.addEventListener('click', async () => {
        const s = cur; if (!s) return; const r = earlierRow || s.row, board = splitKey(r.team).name, server = s.server ?? splitKey(r.team).server;
        try {
            const [list] = await Promise.all([importOnce('./artifact_version_list.js')]);
            await list.openVersionList({ anchor: earlier, hex: r.hex || rowHex(r), server, board, name: r.name, current: r, earlier: r.earlier || [],
                open: v => importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(v.hex, { server, filename: r.name, board })),
                restore: r.produced_by ? v => askToRestore(r.team, r, v) : null });
        } catch { showToast('The versions could not be listed', true); }
    });
    // The older version says so across the top of the viewer, above the content, in the warning colour, with the way to the newest in it (#18767): a small grey pill in the header was not noticed.
    const banner = mk('div', 'artifact-newer-banner notice notice-warn notice-bar', '', { role: 'status' }), bannerText = mk('span', 'artifact-newer-banner-text', ''); banner.hidden = true; banner.append(bannerText, newest);
    const paintBanner = () => { const v = cur && cur.newer && cur.newer.n, n = d.dataset.shownVersion; banner.hidden = !newerHex; if (newerHex) bannerText.textContent = `You're looking at ${n ? `v${n}, ` : ''}an older version. v${v} is the newest.`; }; newest.addEventListener('click', () => { if (newerHex) reload(newerHex); }); // an older file opens the newest in one click (#15329)
    const approveNote = mk('button', 'menu-item artifact-review-note', 'Approve with a note', { role: 'menuitem' });
    const refuseItem = mk('button', 'menu-item artifact-review-refuse-item', 'Refuse', { role: 'menuitem', title: 'A final no: the agent is told to stop this and not send it again' }); refuseItem.addEventListener('click', () => refuse.click()); // a computer with a decision waiting keeps the header on one line: Refuse is an item of the menu (#20241)
    const waitItem = mk('button', 'menu-item artifact-review-wait', 'Wait for agent', { role: 'menuitem', title: 'Move this file to Waiting on an agent. It comes back to you when the agent sends a new version or replies. Nobody is told.' }); // #20240, the Operator: a button that moves the row over there; no automatic move on send
    // Dismiss (task #27991, the Operator: "I don't always want things to go to the agent"): out of Needs you with no verdict, no comment and no message; Undo is in the toast (the same silent write as the row's Dismiss, ignoreRow).
    const guideDismiss = mk('button', 'btn artifact-guide-dismiss', 'Dismiss');
    guideDismiss.hidden = true;
    const dismissItem = mk('button', 'menu-item artifact-review-dismiss', 'Dismiss', { role: 'menuitem', title: 'Take this out of Needs you. The agent is not told.' }); dismissItem.hidden = true;
    // Send for review / Remove from review (#13152): the Operator's own way to put this file in Needs you, or take it out, in the ⋯ menu (artifact_send_review.js)
    const sendItem = mk('button', 'menu-item artifact-review-send', 'Send for review', { role: 'menuitem' }); sendItem.hidden = true;
    (find('.artifact-viewer-menu') || bar).prepend(sendItem);
    let sendCtx = null, dismissable = false; // dismissable: the file waits on the person, where Dismiss is the one silent item (Remove from review stays for a file that does not wait on them)
     // { team, hex, server, filename, inReview } of the open file
    const syncSendItem = () => { sendItem.hidden = !sendCtx || decisionNeedsPerson(sendCtx.server) || dismissable; if (sendCtx) sendItem.textContent = sendCtx.inReview ? 'Remove from review' : 'Send for review'; };
    const slotted = !!find('.artifact-viewer-chips'); // the controls are on the header row; without it (a bare viewer) they stay in this bar
    stateEl.hidden = approve.hidden = changes.hidden = approveNote.hidden = refuse.hidden = refuseItem.hidden = waitItem.hidden = true;
    const byEl = mk('span', 'artifact-review-by'); byEl.hidden = true; let byToken = 0;
    const paintBy = async s => { // the person who decided, beside the state (mock part 4): read from the who-did-it store, drawn only when it names one
        const my = ++byToken; byEl.replaceChildren(); byEl.hidden = true;
        if (!s || !['approved', 'changes', 'denied'].includes(s.state)) return;
        const hex = s.row.hex || rowHex(s.row), sp = splitKey(s.row.team);
        await P.loadPeople(false, sp.server);
        if (!P.people(sp.server).shared) return;
        const got = await P.actorsOf('artifact_decision', [hex], { board: sp.name, server: sp.server }), p = got.has(hex) ? P.personOf(got.get(hex), sp.server) : null;
        if (my === byToken && p) { byEl.append(P.bylineNode(p, { card: false })); byEl.hidden = false; }
    };
    (find('.artifact-viewer-chips') || bar).append(stateEl, byEl, earlier); (find('.artifact-viewer-main') ? find('.artifact-viewer-main').before(banner) : bar.append(banner)); (find('.artifact-viewer-actions') || bar).append(approve, changes, refuse, guideDismiss); (find('.artifact-viewer-menu') || bar).prepend(approveNote, refuseItem, dismissItem, waitItem);
    if (inline) { const text = bar.querySelector('textarea'), label = bar.querySelector('label'); text.id = `goal-review-text-${crypto.randomUUID()}`; label.htmlFor = text.id; }
    const $ = s => s === '#artifact-review-text' ? bar.querySelector('textarea') : bar.querySelector(s);
    const form = $('.artifact-review-form'), text = $('#artifact-review-text'), error = $('.artifact-review-error');
    // Keep confirmed legacy writes while this form is open: an explicit delivery
    // retry must address the same comment without recording the decision again.
    // Both are bound to THE FILE they were made for (#14263, QA Reviewer 2's surviving mutants on #14187): another file opened in this form never reuses this one's recorded decision or its comment, whatever else is or is not cleared on open.
    const fileKey = x => JSON.stringify([x.team, x.server || '', x.hex]);
    let legacyDecision = null, legacyComment = null;
    /** The words typed for this file wait for it to open again. */
    const holdWords = () => {
        if (carriedDraft) openForm(false);
        if (cur && text.value.trim()) written.set(fileKey(cur), text.value);
    };
    const keepWords = () => { holdWords(); text.value = ''; }; // the box is empty for the next file
    let draftWarned = false; // Approve found an unsent comment and said so (#16399)
    let cur = null, gen = 0, sending = false, done = false, inProgress = false, progressTimer = null;
    const progress = $('.artifact-review-pending');
    const clearProgress = () => { clearTimeout(progressTimer); progressTimer = null; inProgress = false; progress.hidden = true; };
    const submitBtn = form.querySelector('button[type=submit]');
    const approveWith = form.querySelector('.artifact-review-approve-note');
    let tray = imgs.createImageTray({ upload: () => Promise.reject(new Error('Open a file before adding pictures.')) });
    const pictureHost = document.createElement('div'); pictureHost.className = 'review-pictures';
    const syncSend = () => { submitBtn.disabled = approveWith.disabled = sending || inProgress || tray.busy() || tray.failed(); approveWith.disabled = approveWith.disabled || !!d.dataset.contentPending; }; // Send waits for a picture still going up, and for a failed one to be removed
    error.before(pictureHost);
    const decisionPictures = field => { const p = tray.payload?.() || {}; return p.images ? { ...p, images: { [field]: p.images.text } } : p; };
    const paintApprove = () => {
        const n = d.dataset.shownVersion, newer = d.dataset.newerVersion;
        if (d.dataset.vcOlder && isPhoneLayout()) { approve.textContent = 'Approve'; return; } // an older version: the short word fits the 44 px control; the notice above says why it is off (task #23425)
        approve.textContent = cur && cur.newer ? 'Approve this older version' : `${newer && n ? `Approve v${n}` : 'Approve'}${cur && cur.state === 'changes' ? ' anyway' : ''}${newer ? ` (v${newer} is newer)` : ''}`;
        if (approveLabel && cur && !cur.newer && cur.state === 'pending') approve.textContent = approveLabel;
        approve.title = '';
    };
    d.addEventListener('av-version', () => { if (cur) { paintApprove(); paintBanner(); } }, { signal: lifetime.signal }); // another version shown: update its approval wording
    let deciding = false;
    const syncHold = () => { const older = !!d.dataset.vcOlder; guideDismiss.disabled = approve.disabled = approveNote.disabled = deciding || !!d.dataset.contentPending || older; changes.disabled = refuse.disabled = older; changes.title = refuse.title = older ? 'Review decisions apply to the latest version.' : ''; if (older) approve.title = 'Review decisions apply to the latest version.'; }; // the new version's content has not rendered: the old text must not sit under 'Approve v2' (#15636)
    d.addEventListener('av-hold', () => { syncHold(); paintApprove(); }, { signal: lifetime.signal }); // an older version is shown in the version picker: its decisions are off (task #23425)
    d.addEventListener('av-content', () => { syncHold(); syncSend(); }, { signal: lifetime.signal }); // the form's own Approve (approveWith, #15545) waits for the new content too
    const show = (s) => {
        const hadFocus = d.contains(document.activeElement), focused = document.activeElement;
        cur = s; draftWarned = false;
        mark('data-document-review', !!s); d.dispatchEvent(new Event('av-review-layout'));
        form.querySelector('label').textContent = 'What should change?'; // Delivery names the actual routed recipient after sending; the uploader can differ.
        const waiting = !!s && (s.state === 'pending' || s.state === 'changes');
        const actionable = waiting && !decisionNeedsPerson(s.server);
        const guide = actionable && isTutorialGuide(s.row);
        guideDismiss.hidden = !guide;
        const pending = actionable && !guide; // a remote of a self-hosted hub: the decision is made on that machine's own dashboard (#11372)
        bar.hidden = !s;
        approve.hidden = changes.hidden = approveNote.hidden = refuse.hidden = refuseItem.hidden = !pending;
        waitItem.hidden = !pending || s.state !== 'pending'; // a file already waiting on the agent has nothing to move
        dismissItem.hidden = !pending; dismissable = actionable; syncSendItem();
        mark('data-review-pending', pending); // the header's one-line rules read it (#20241) // the comment box says where approving is (#15128)
        for (const h of d.querySelectorAll('.ac-hint')) { h.hidden = !pending; const t = h.parentNode.querySelector('textarea'); if (t) { const how = t.dataset.sendhint || ''; if (pending || how) t.setAttribute('aria-describedby', pending ? `${h.id} ${how}`.trim() : how); else t.removeAttribute('aria-describedby'); } } // a box that is open follows the file's state, not the state it was drawn in
        syncHold();
        paintApprove(); // changes were asked for: Approve is still the Operator's, and says it approves this version as it is; with a newer version in the series it names the one it approves (#15197)
        if (!pending) form.hidden = true;
        d.toggleAttribute('data-review-form-open', !form.hidden);
        bar.hidden = !s || (slotted && form.hidden); // on the header row the strip under it is the change-request form: there only while it is open
        if (!d.hidden && (document.activeElement === document.body || (hadFocus && (!focused.isConnected || focused.closest('[hidden]'))))) d.querySelector('.artifact-viewer-close')?.focus({ preventScroll: true });
        stateEl.textContent = !s ? '' : s.newer && s.state !== 'approved' ? (s.state === 'changes' ? 'Changes were asked for on this one.' : '') : s.state === 'approved' && s.newer ? `Approved${s.at ? ' ' + timeWords(s.at) : ''}.` : s.state === 'approved' ? `Approved${s.at ? ' ' + timeWords(s.at) : ''}` : s.state === 'reviewed' ? 'Reviewed' : s.state === 'denied' ? 'Refused' : s.state === 'changes' ? `Changes requested${s.row.produced_by ? `: waiting for a new version from ${shown(s.row.produced_by)}` : ''}. Approving now approves this version as it is.` : s.pendingText;
        paintEarlier(s);
        paintBy(s);
        stateEl.hidden = !stateEl.textContent; stateEl.title = waiting && !actionable ? 'Approve through this hub is not set up for this computer yet: open it in Settings > Computers.' : stateEl.textContent; // no status, no chip; the whole words when the row cuts it
        newerHex = s && s.newer ? s.newer.hex : ''; newest.hidden = !newerHex; if (newerHex) newest.textContent = `Open v${s.newer.n}`; paintBanner();
    };
    let carriedDraft = null;
    const openForm = (on) => {
        if (on && isTutorialGuide(cur?.row)) return;
        if (on && form.hidden) {
            const source = d.querySelector('.ac-composer:has(.ac-whole-label) .ac-input');
            if (source?.value.trim() && !text.value.trim()) { carriedDraft = source; text.value = source.value; }
            const targets = reviewDrafts.formatReviewTargets(reviewTargets?.());
            form.querySelector('label').textContent = targets.length ? `What should change? Send to ${targets.join(', ')}.` : 'What should change?';
        }
        if (!on && carriedDraft) { carriedDraft.value = text.value; carriedDraft.dispatchEvent(new Event('input', { bubbles: true })); carriedDraft = null; text.value = ''; }
        form.hidden = !on; d.toggleAttribute('data-review-form-open', on); /* a phone's sticky bar hides while the form is open: its three buttons are the only actions (#20736) */ bar.hidden = !cur || (slotted && !on); changes.setAttribute('aria-expanded', String(on)); if (on) { error.textContent = ''; text.focus(); } };
    changes.addEventListener('click', () => openForm(form.hidden));
    waitItem.addEventListener('click', async () => {
        if (!cur || deciding) return;
        deciding = true; syncHold();
        try { await decide(cur.team, cur.row, 'changes'); showToast(`Waiting for ${cur.row.produced_by ? shown(cur.row.produced_by) : 'the agent'}. This file comes back to you when it sends a new version or replies.`); show({ ...cur, state: 'changes', at: new Date().toISOString() }); }
        catch (e) { showToast(e.message, true); } finally { deciding = false; syncHold(); }
    });
    const dismiss = async () => {
        if (!cur || deciding) return;
        const was = cur; deciding = true; syncHold();
        try { const out = await ignoreRow(was.team, was.row); sayIgnored(was.team, was.row, out); d.querySelector('.artifact-viewer-close')?.click(); } // the file left Needs you: the viewer goes with it, and the toast offers Undo
        catch (e) { showToast(e.message, true); } finally { deciding = false; syncHold(); }
    };
    dismissItem.addEventListener('click', dismiss);
    guideDismiss.addEventListener('click', dismiss);
    refuse.addEventListener('click', () => { if (cur) openDenyDialog(cur.team, cur.row, () => show({ ...cur, state: 'denied', at: new Date().toISOString() }), { refuse: true }); });
    $('.artifact-review-cancel').addEventListener('click', () => { openForm(false); text.value = ''; changes.focus(); });
    text.addEventListener('keydown', e => leaveTextBox(e, form, !!text.value.trim()));
    document.addEventListener('coral:review-approved', e => { if (cur && cur.team === e.detail.team && cur.row.id === e.detail.id && cur.state !== 'approved') show({ ...cur, state: 'approved', at: e.detail.at }); }, { signal: lifetime.signal });
    // The file may be settled while its viewer is open (a link opens from the rows the Inbox has, up to a scan old; #13128): when the Inbox's list is read again and no longer holds the pending file, the file's own state
    // is read once more and the viewer says what it is now (Approved, no Approve button), instead of leaving a decision that the server would only refuse.
    // Cost (#17835): every reviews-changed with a pending or changes-requested viewer open does this fresh read, one request for the file's row and series, two when it is no longer waiting. The event fires when the
    // Inbox's reviews change, not on a timer of this viewer's own, so a quiet Inbox costs nothing; a viewer in any other state returns first and reads nothing.
    document.addEventListener('coral:reviews-changed', async e => {
        const was = cur, g = gen;
        if (e.detail?.openedVersion) return; // updating the last viewed version cannot settle a review
        const accepted = e.detail?.decisionChanged;
        if (accepted && was && accepted.team === was.team && accepted.hex === was.hex && accepted.decision === 'changes') return; // this viewer owns the accepted write and refreshes its comments once
        if (!was || (was.state !== 'pending' && was.state !== 'changes')) return;
        // Opening marks this file read. That write alone does not change its review
        // or series; a changed decision still takes the fresh-read path below.
        const read = e.detail?.readChanged;
        const decisionTags = tags => JSON.stringify((tags || []).filter(t => t !== 'read').sort());
        // A refreshed page often just echoes the read marker. Only trust an exact match
        // in that new page. Missing, replaced or settled files still need a fresh lookup.
        if (e.detail?.published && !accepted) {
            const { reviewItems } = await importOnce('./inbox_reviews.js');
            if (g !== gen || cur !== was) return;
            const row = reviewItems().find(a => a.team === was.team && a.hex === was.hex);
            if (row && row.series_id === was.row.series_id && row.version === was.row.version && row.versions === was.row.versions &&
                row.review?.at === was.row.review?.at && decisionTags(row.tags) === decisionTags(was.row.tags)) return;
        }
        const readState = read?.tags?.includes('approved') ? 'approved' : read?.tags?.includes('for review') ? (read.tags.includes('changes requested') ? 'changes' : 'pending') : 'reviewed';
        if (read?.team === was.team && read.hex === was.hex && readState === was.state && decisionTags(read.tags) === decisionTags(was.row.tags)) return;
        try {
            const s = await reviewStateOf(was.team, was.hex, { fresh: true }); // read again: a newer version may have arrived, and the file may be settled or no longer waiting (#17460, walk 69 M4: Approve stayed live on v1 after v2 came)
            if (g !== gen || cur !== was) return;
            const next = s || { ...was, state: 'reviewed', newer: standaloneShare(was.row) ? null : await (await importOnce('./artifact_version_list.js')).newerOf(was.team, was.hex, { fresh: true }) }; // no longer waiting for review: no Approve, and the newer version offered
            if (next.state !== was.state || (next.newer?.hex || '') !== (was.newer?.hex || '')) show({ ...next, team: was.team, hex: was.hex, server: was.server, name: was.name });
        } catch { /* the viewer keeps what it shows; a decision the server refuses says so */ }
    }, { signal: lifetime.signal });
    approve.addEventListener('click', async () => {
        if (!cur || deciding || d.dataset.contentPending || isTutorialGuide(cur.row)) return;
        const was = cur, generation = gen;
        const unsent = [...d.querySelectorAll('.ac-composer .ac-input')].find(t => t.value.trim()); // a comment typed and not sent: Approve says so once, and a second press approves without it (#16399)
        if (unsent && d.querySelector('.ac-review-drafts')) { showToast('Save or cancel the comment you are writing before approving this review.', true); unsent.focus(); return; }
        if (unsent && !draftWarned) { draftWarned = true; showToast('Your comment is not sent yet. Send it first, or press Approve again to approve without it.', true); unsent.focus(); return; }
        draftWarned = false; // Approve approves: no question about the open threads, which stay as they are (task #23920, the Operator)
        deciding = true; syncHold();
        await paintInboxAction(); // Paint the disabled decision before a fast accepted response replaces it.
        const mine = () => generation === gen && cur?.hex === was.hex;
        try { // the window closes as the approval is sent (task #26937); with words typed and not sent it waits for the server's yes, so a refusal cannot lose them
            const out = await approveRow(was.team, was.row, '', {}, { onSending: () => { if (!unsent && mine()) closeWindow?.(); } }); sayApproved(was.row.name || 'the artifact', out);
            if (!mine()) return;
            if (closeWindow) { closeWindow(); return; }
            show({ ...cur, state: 'approved', at: out.review?.at || new Date().toISOString() }); onApproved?.(was.row);
        } catch (e) { if (!e.said) showToast(e.message, true); } finally { deciding = false; syncHold(); }
    });
    sendItem.addEventListener('click', async () => {
        const c = sendCtx; if (!c) return;
        try {
            const m = await importOnce('./artifact_send_review.js');
            if (c.inReview) { await m.removeFromReview(c.team, c.hex); showToast('Removed from review'); }
            else { const q = await m.askReviewQuestion({ count: 1, name: c.filename }); if (q === null) return; await m.sendForReview(c.team, c.hex, q); showToast('Sent for review: it is in Needs you'); }
            importOnce('./inbox_reviews.js').then(x => { x.reviewsChangedOnServer(); return x.refreshReviews(true); }).catch(() => {});
            reload();
        } catch (e) { showToast(e.message, true); }
    });
    approveNote.addEventListener('click', () => { if (cur) openForm(true); }); // the ⋯ item opens the same one place: the comment box with Approve beside Request changes (#15545)
    approveWith.addEventListener('click', async () => {
        if (!cur || sending || inProgress) return;
        const note = text.value.replace(/\s+/g, ' ').trim(), was = cur, generation = gen;
        if ([...note].length > NOTE_MAX) { error.textContent = `Keep the comment to ${NOTE_MAX} characters: it is ${[...note].length}. Your words are still here.`; return; }
        try { tray.assertReady?.(); } catch (e) { error.textContent = e.message; return; }
        sending = true; syncSend(); error.textContent = '';
        try {
            const out = await approveRow(was.team, was.row, note, decisionPictures('note'));
            written.delete(fileKey(was));
            if (generation !== gen || cur?.hex !== was.hex) return;
            sayApproved(was.row.name || 'the artifact', out); announceNotice(`Approved ${shown(was.row.name || 'the artifact')}.`);
            text.value = ''; tray.clear(); openForm(false); if (closeWindow) { closeWindow(); return; } show({ ...was, state: 'approved', at: out.review?.at || new Date().toISOString() });
        } catch (e) { error.textContent = e.message || 'Not saved.'; } finally { sending = false; syncSend(); }
    });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (sending || inProgress) return;
        try { tray.assertReady?.(); } catch (e) { error.textContent = e.message; return; }
        const body = text.value.trim();
        if (!body || !cur) { error.textContent = 'Say what should change.'; return; }
        if ([...body].length > CHANGE_WORDS_MAX) { error.textContent = `Keep it to ${CHANGE_WORDS_MAX} characters: it is ${[...body].length}. Your words are still here.`; return; } // the Hub takes 1 to 500 characters of text for Request changes (coral-hub, #14797); the computer's own cap is 8 KB. Never cut a person's words: say so
        const was = cur, g = gen, current = () => g === gen && cur?.team === was.team && cur?.hex === was.hex;
        const feedback = reviewInboxAction(was.row, `Requesting changes: ${was.row.name}…`);
        clearProgress(); sending = true; syncSend(); text.readOnly = true; error.textContent = '';
        await paintInboxAction(); // Keep the pressed submit visible for a frame before the decision can settle.
        let recorded = false, kept = false, older = false;
        const wordsAreSaved = () => { if (written.get(fileKey(was))?.trim() === body) written.delete(fileKey(was)); }; // said before the returns for a closed window: sent words are not a draft when the file opens again (task #26952)
        try {
            const who = was.row.produced_by, images = tray.hexes();
            let out = null, decided = false;
            if (legacyDecision === fileKey(was)) { out = {}; decided = true; recorded = true; }
            else if (images.length) {
                out = await decide(was.team, was.row, 'changes', undefined, undefined, false, body, false, decisionPictures('text')); decided = true; recorded = true; if (out.text_kept === true) wordsAreSaved();
                if (!current()) return;
                if (out.pictures_not_saved) { showToast(savedWords(out, ''), true); text.value = ''; tray.clear(); done = true; openForm(false); show({ ...was, state: 'changes' }); reload(); return; }
                if (out.text_kept !== true) throw new Error('The computer did not confirm that your words and pictures were kept. Your draft is still here.');
            } else if (!images.length) {
                try { out = await decide(was.team, was.row, 'changes', undefined, undefined, false, body); decided = true; recorded = true; if (out?.text_kept === true) wordsAreSaved(); }
                catch (err) { if (err.status !== 400 || err.code !== 'images_not_in_this_slice') throw err; }
                if (!current()) return;
                if (out && Object.hasOwn(out, 'text_kept') && out.text_kept !== true) throw new Error('The computer did not confirm that your words were kept. Your draft is still here.');
            }
            kept = out?.text_kept === true; older = decided && !Object.hasOwn(out || {}, 'text_kept');
            if (older) legacyDecision = fileKey(was);
            // Through the Hub with its comment writes closed (the account's comment_writes is not true, #14549), a comment and a send can only come back not_found: the decision already sent with the words is the whole request (#14797).
            const hubNoComments = isCloud() && !commentWritesOn() && decided && !images.length;
            if (!out?.text_kept && !hubNoComments) {
                // Pictures retain their existing comment route. An older computer
                // already applied the decision but ignored text: do not decide twice.
                if (!who) throw new Error('No agent is recorded for this artifact, so there is nobody to ask: use a comment.');
                const commentKey = JSON.stringify([fileKey(was), body, images, who]); // the file, the words, the pictures and who: any one changing is a new comment
                const c = legacyComment?.key === commentKey ? legacyComment : await createComment(was.hex, was.server, { body: `Changes requested: ${body}`, anchor: { whole: true }, board: was.name, images });
                if (c.id > 0) wordsAreSaved();
                if (!current()) return;
                if (!Number.isSafeInteger(c.id) || c.id <= 0) throw new Error('The comment was not confirmed.');
                legacyComment = { key: commentKey, id: c.id };
                kept = true;
                const sent = await sendComment(was.hex, was.server, c.id, [who]);
                if (!current()) return;
                const r = sent.results[0];
                if (!sent.ok || !r || (r.state !== 'sent' && r.state !== 'already_asked')) throw Object.assign(new Error(r ? `${who}: ${resultWords(r)}. The request is in the comments.` : (await reasonOf(sent, 'The agent could not be asked.'))), { status: sent.status });
                if (!decided) await decide(was.team, was.row, 'changes');
                out = { delivered: true, to: r.agent || who };
            }
            if (!current()) return;
            await importOnce('./inbox_reviews.js').then(m => m.applyReviewDecision(was.row, 'changes'));
            const recipient = shown(out.to || 'The agent');
            const reason = { no_uploader: 'no agent is recorded for this artifact', board_paused: 'the board is paused', rate_limited: 'the sending limit was reached', not_owner: 'only the owner can send this', redaction_unavailable: 'the words could not be checked', failed: 'delivery failed' }[out.reason] || String(out.reason || 'delivery was not confirmed').replaceAll('_', ' ');
            const notice = out.delivered ? `${recipient} was asked.` : out.queued ? `Queued for ${shown(out.queued)}, delivers when it's free.` : out.reason === 'already_sent' ? `${recipient} was already told.` : `${recipient} was not told: ${reason}.`;
            showToast(hubNoComments ? (out.text_kept === true ? 'Changes requested. Your words are on the file.' : 'Changes requested. Your words were not added to the thread: this Hub does not carry comments yet, so the agent was not told.') : `Changes requested. ${!out.delivered && !out.queued && kept ? 'Your words are in the thread. ' : ''}${notice}`);
            text.value = ''; tray.clear(); done = true; openForm(false); show({ ...was, state: 'changes' }); changes.focus({ preventScroll: true }); reload();
        } catch (err) {
            feedback.fail(err);
            if (!current()) return;
            if (err.status === 409 && err.code === 'already_in_progress') {
                inProgress = true; progress.hidden = false;
                progress.textContent = 'Still sending. Your words are kept here while the status is checked.';
                // One read, never an automatic resend: the earlier delivery may
                // still fail and undo its comment and decision.
                progressTimer = setTimeout(async () => {
                    try {
                        if (!current()) return;
                        const latest = await reviewStateOf(was.team, was.hex);
                        if (current() && latest) show({ ...latest, team: was.team, hex: was.hex, server: was.server, name: was.name });
                    } catch { /* keep the draft and allow an explicit retry */ }
                    finally {
                        if (current()) { inProgress = false; progressTimer = null; text.readOnly = false; syncSend(); progress.textContent = 'Sending is not yet confirmed. Your words are kept here; you can retry.'; }
                    }
                }, 1000);
            } else if (older && recorded) {
                const refused = err.status >= 400 && err.status < 500;
                const words = kept ? (refused ? 'Your words are in the thread, but the agent could not be told.' : 'Your words are in the thread, but delivery to the agent was not confirmed.') : refused ? 'Your words were not sent to the thread; your draft is kept.' : 'Your words were not confirmed in the thread; your draft is kept.';
                error.textContent = `The decision was recorded. ${words}`;
            } else error.textContent = err.message;
        } finally { feedback.done(); if (current()) { sending = false; syncSend(); text.readOnly = inProgress; } }
    });
    return {
        async open(hex, opts = {}) {
            keepWords();
            legacyDecision = null; legacyComment = null;
            const g = ++gen; tray.clear(); clearProgress(); sending = false; text.readOnly = false; syncSend(); show(null); sendCtx = null; syncSendItem(); if (!opts.switched) done = false;
            let guessed = !!opts.review && !decisionNeedsPerson(opts.server); // a Needs-you row: its status line is there from the first frame (task #26939), and the answer replaces it
            if (guessed) { stateEl.textContent = 'Waiting for your review'; stateEl.hidden = false; drawEarlier(typeof opts.review === 'object' ? opts.review : null); } // and its earlier versions, as the row counts them
            const unguess = () => { if (guessed && g === gen && !cur) { stateEl.textContent = ''; stateEl.hidden = true; drawEarlier(null); } };
            const settled = () => d.dispatchEvent(new CustomEvent('av-review')); // the review's state is known: the version picker follows a review that waits on the person (task #23425); not on the quiet clear above, which would hide it on each version switch
            if (!opts.board || opts.sourceNamed === false) { unguess(); settled(); return; }
            const team = identityKey(opts.server, opts.board);
            let s = null;
            let failed = false;
            // The scoped row confirms a pending review before the version check finishes.
            // Show only its status here. Actions still need the current version (#27485).
            const onPending = pendingText => {
                if (g !== gen || failed || decisionNeedsPerson(opts.server)) return;
                guessed = true;
                stateEl.textContent = pendingText;
                stateEl.hidden = false;
            };
            try { s = await withinSeconds(reviewStateOf(team, hex, { opening: opts.opening, onPending }), REVIEW_STATE_SECONDS); } catch { s = null; failed = true; } // a read that fails or never answers is not 'not for review': the viewer says so, with Retry (task #26584)
            if (g !== gen) return;
            if (failed) { unguess(); settled(); return { failed: true }; }
            sendCtx = { team, hex, server: opts.server, filename: opts.filename || '', inReview: !!s && (s.state === 'pending' || s.state === 'changes') }; syncSendItem();
            if (!s) { unguess(); settled(); return; }
            tray.destroy();
            tray = createFieldPictures({ project: team, field: 'text', onChange: syncSend });
            pictureHost.replaceChildren(tray.node); tray.attach(pictureHost.parentElement, text);
            show({ ...s, team, hex, server: opts.server, name: opts.board }); settled();
            const words = !approve.hidden && written.get(fileKey(cur));
            if (words) { written.delete(fileKey(cur)); text.value = words; openForm(true); }
            else if (opts.requestChanges && !opts.switched && !done && (s.state === 'pending' || s.state === 'changes')) openForm(true); // not on the reload after a send: the form stays closed
        },
        destroy() { lifetime.abort(); gen++; clearProgress(); tray.destroy(); cur = null; },
        keepWords,
        close() { holdWords(); legacyDecision = null; legacyComment = null; gen++; clearProgress(); show(null); sendCtx = null; syncSendItem(); form.hidden = true; tray.clear(); },
    };
}
