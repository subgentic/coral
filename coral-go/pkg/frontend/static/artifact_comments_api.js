/* The comments routes of an artifact (#5182), the only place the UI talks to /api/artifacts/{id}/comments, so the server's shape is read in one spot. Every call resolves the parsed answer or throws
 * an Error whose message is the server's reason (a 403 says why) and whose .status is the HTTP status (requestJson, request_json.js). `server` routes the call to a registered remote like the artifact itself. */
import { serverUrl, isCloud, commentWritesOn, commentSendOn } from './server_base.js';

import { requestJson } from './request_json.js';
import { importOnce } from './import_once.js';

const base = (hex, server) => serverUrl(`/api/artifacts/${hex}/comments`, server);

/** What the panel draws from one comment: the server's fields under the names the UI uses. `can` is what this viewer may do to it (the server decides again on every write; the UI only hides what would be refused). */
function normalizeComment(c) {
    const can = c.can || {}, who = c.author || {};
    return {
        deliveries: Array.isArray(c.deliveries) ? c.deliveries.map(d => ({ agent: String(d.agent || ''), readAt: String(d.read_at || ''), queued: !!d.queued, reason: String(d.reason || '') })) : [],
        picturesNotSaved: !!c.pictures_not_saved,
        atS: typeof c.at_s === 'number' && Number.isFinite(c.at_s) ? c.at_s : null, endS: typeof c.end_s === 'number' && Number.isFinite(c.end_s) ? c.end_s : null,
        id: c.id, parentId: c.parent_id == null ? null : c.parent_id, anchor: c.anchor || { whole: true }, body: String(c.body == null ? '' : c.body),
        authorId: who.subject || '', authorName: who.name || '', authorKind: who.kind || '',
        createdAt: c.created_at || '', editedAt: c.edited_at || '', resolved: !!c.resolved_at, resolvedBy: c.resolved_by ? (c.resolved_by.subject || '') : '', deleted: !!c.deleted, mine: !!c.mine, sentTo: String(c.sent_to || ''), queuedFor: String(c.queued_for || ''), notDelivered: String(c.not_delivered || ''), // why the owner's comment reached no agent when it should have (#15034), on the answer to its creation only
         // sentTo: the agents the owner's new comment or reply was sent to on its own (#12203), on the answer to its creation only
       
        can: { reply: !!can.reply, edit: !!can.edit, delete: !!can.delete, resolve: !!can.resolve },
        asks: Array.isArray(c.asks) ? c.asks.map(k => ({ agent: String(k.agent || ''), open: !!k.open, replies: Math.max(0, Number(k.replies) || 0), seen: !!k.seen, limitReached: !!k.limit_reached, readAt: typeof k.read_at === 'string' ? k.read_at : '', nudged: !!k.nudged, queued: !!k.queued })) : [], // the agents asked into this thread, on the owner's list only (#6462)
        // the artifact (version) the comment was written on, and, read with series=1 for a later version, where its text stands in the version on show: found, ambiguous, gone or unchecked (#6459)
        images: Array.isArray(c.images) ? c.images.map(i => ({ hex: String((i && i.hex) || ''), name: String((i && i.name) || ''), contentType: String((i && i.content_type) || '') })).filter(i => /^[0-9a-f]{64}$/.test(i.hex)) : [], // the pictures the comment carries, in the order they were sent (#11651)
        artifactId: c.artifact_id || '', version: c.version == null ? null : c.version, fromVersion: c.from_version == null ? null : c.from_version, carried: c.carried || '',
    };
}

const boardQuery = (board) => (board ? `&board=${encodeURIComponent(board)}` : '');

/** { comments, locked, canComment, canLock, reason, limits }: every comment of the artifact (the panel filters by state itself). `you` is what the server says of the viewer. */
export async function listComments(hex, server, board, series = false) {
    const d = await requestJson('GET', `${base(hex, server)}?state=all${boardQuery(board)}${series ? '&series=1' : ''}`);
    const you = d.you || {};
    const out = { comments: (d.comments || []).map(normalizeComment), locked: !!d.locked, canComment: !!you.can_comment, canLock: !!you.can_lock, reason: you.reason || '', limits: d.limits || {}, lockScope: d.lock_scope || '', lockBoard: d.lock_board || '' };
    // Through Coral Hub the comments can be read and not written: writing, replying, resolving and the lock are not routed from there (pkg/tunnel/routes.go). Offering the controls would end in a refused request, so the panel says where to write instead (#6245).
    if (isCloud() && commentWritesOn() && !commentSendOn()) out.canLock = false; // writes are routed, the lock and the send to an agent are not said to be: not drawn (#14549)
    if (isCloud() && !commentWritesOn()) { // the Hub does not say it routes writes: read only, as before. When it does, the computer's own answer (can_comment, can, can_lock) is used as it is (#14549)
        out.canComment = false; out.canLock = false; out.reason = 'Comments can be added on the computer itself.';
        for (const c of out.comments) c.can = { reply: false, edit: false, delete: false, resolve: false };
    }
    // Who wrote each person's comment (task #25368): the key from the who-did-it store, never a name. Only on a Coral with more than one person, and only a person's own (an agent's is the agent's).
    const owners = out.comments.filter(c => c.authorKind === 'owner' && !c.deleted);
    if (owners.length && !isCloud()) {
        const P = await importOnce('./people.js');
        await P.loadPeople(false, server);
        if (P.people(server).shared) { const got = await P.actorsOf('artifact_comment', owners.map(c => String(c.id)), { server }); for (const c of owners) c.personKey = got.get(String(c.id)) || ''; }
    }
    return out;
}

/** Make a comment: a thread on an anchor ({quote, prefix, suffix, start_line, end_line} or {whole: true}), or a reply to parentId (a reply has no anchor). */
export const createComment = (hex, server, { body, anchor, parentId, board, images, atS, endS }) => requestJson('POST', base(hex, server),
    { body, ...(atS != null ? { at_s: atS, ...(endS != null ? { end_s: endS } : {}), notify_agent: false } : {}), ...(parentId != null ? { parent_id: parentId } : { anchor }), ...(board ? { board } : {}), ...(images && images.length ? { images } : {}) }).then(normalizeComment);

/** The picture types a comment takes, and the most it carries (the server decides again: png, jpeg, webp and four pictures). */
export const COMMENT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
export const COMMENT_IMAGE_MAX = 4;

/** Store one picture for a comment (#11651): the raw file as the body; the server keeps it as an artifact on the artifact's team and answers { hex, name, content_type, size }. `versionOf` is the hex of a picture this person
 *  just uploaded, when this one is its marked-up version (a second version of the same artifact); `board` names the team when several hold the artifact. A refusal throws an Error with the server's reason. */
export async function uploadCommentImage(hex, server, blob, versionOf, board) {
    const goal = /^goal:([A-Za-z0-9][A-Za-z0-9_.-]{0,63}):[1-9][0-9]*$/.exec(hex); // a goal's comment (#11955): the picture is stored with the team's goal pictures, as the New goal form's are
    const diff = /^diff:([A-Za-z0-9][A-Za-z0-9_.-]{0,63}):[A-Za-z0-9][A-Za-z0-9_-]{5,63}:[0-9a-f]{16}$/.exec(hex); // so is a comment on an agent's diff (#12536)
    if (goal || diff) { hex = null; board = (goal || diff)[1]; }
    const q = [versionOf ? `version_of=${encodeURIComponent(versionOf)}` : '', board ? `board=${encodeURIComponent(board)}` : ''].filter(Boolean).join('&'); // board: the team the comment is on, when several teams hold the file
    const url = hex === null ? `/api/board/${encodeURIComponent(board)}/goal-images${versionOf ? `?version_of=${encodeURIComponent(versionOf)}` : ''}` : `/api/artifacts/${hex}/comment-images${q ? '?' + q : ''}`;
    const resp = await fetch(serverUrl(url, server), { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob });
    let d = {};
    try { d = await resp.json(); } catch { /* an answer that is not JSON has no reason */ }
    if (!resp.ok || !/^[0-9a-f]{64}$/.test(String(d.hex || ''))) { const e = new Error((d && typeof d.error === 'string' && d.error) || `The picture was not stored (HTTP ${resp.status}).`); e.status = resp.status; throw e; }
    return { hex: d.hex, name: String(d.name || ''), contentType: String(d.content_type || blob.type), size: Number(d.size) || blob.size };
}

/** Where a picture of a comment is drawn from. */
export const commentImageUrl = (imageHex, server) => serverUrl(`/api/artifacts/${imageHex}?v=2`, server);
export const editComment = (hex, server, id, body, pictures = {}) => requestJson('PATCH', `${base(hex, server)}/${id}`, { body, ...pictures }).then(normalizeComment);
export const deleteComment = (hex, server, id) => requestJson('DELETE', `${base(hex, server)}/${id}`);
export const resolveComment = (hex, server, id) => requestJson('POST', `${base(hex, server)}/${id}/resolve`, {}).then(normalizeComment);
export const reopenComment = (hex, server, id) => requestJson('POST', `${base(hex, server)}/${id}/reopen`, {}).then(normalizeComment);
/** The owner's lock: this artifact's comments read only for everyone (reads stay open). */
export const setLocked = (hex, server, locked) => requestJson(locked ? 'PUT' : 'DELETE', `${base(hex, server)}/lock`, { scope: 'artifact' });

/** What the panel says where Send to agent would be when the Hub does not forward it (#19854): the Hub forwards the send only for an account it has switched on (comment_send, #14549), so on a phone the button used to be missing with no word why. */
export const SEND_NOT_THROUGH_HUB = "Send to agent isn't available through Coral Hub yet.";
/** True on a Coral Hub page that routes comment writes but not Send to agent: the panel says so under an open comment instead of showing nothing. */
export const hubSendOff = () => isCloud() && commentWritesOn() && !commentSendOn();

/** Send to agent (#6357, #6456): ask 1 to 10 agents of the comment's board into its thread; the server posts one board message to each from the owner. `agents` are the names the board knows them by (their roles).
 *  Resolves { ok, status, results: [{agent, state, reason}], error }: a 409 with results (nobody was asked) is an answer to show, not a throw. Through Coral Hub it is the owner's alone and only when the Hub forwards it (the account's comment_send); a refusal there is said in words (SEND_NOT_THROUGH_HUB), not as an HTTP code. */
export async function sendComment(hex, server, id, agents, now = false, bundle = null) {
    const resp = await fetch(`${base(hex, server)}/${id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agents, ...(now ? { now: true } : {}), ...(bundle ? { bundle: true, last: !!bundle.last } : {}) }) }); // bundle (#20240): one of several comments sent together, the last one delivers them all as one message
    let data = {};
    try { data = await resp.json(); } catch { /* an answer that is not JSON has no results */ }
    const results = Array.isArray(data.results) ? data.results.map(r => ({ agent: String(r.agent || ''), state: String(r.state || ''), reason: String(r.reason || '') })) : [];
    const refusedByHub = isCloud() && !resp.ok && !results.length && (resp.status === 404 || resp.status === 405 || resp.status === 501 || (resp.status === 403 && typeof data.error !== 'string'));
    return { ok: resp.ok && !!data.ok, status: resp.status, results, messages: Number(data.messages) || 0, error: refusedByHub ? SEND_NOT_THROUGH_HUB : typeof data.error === 'string' ? data.error : (resp.ok ? '' : `HTTP ${resp.status}`) };
}

/** What the drawer says of a lock (#14549): a lock that covers a whole board says so (every file of the board), one on this file says that; the owner is told they can unlock it, anyone else that it is read only. */
export function lockedWords(d, subject) {
    if (d.lockScope === 'board') return `Comments are locked on every file of ${d.lockBoard || 'this board'}: read only. It is a board-wide lock, so it is changed on the computer itself, not from one file.`;
    return d.canLock ? `Comments are locked: nobody can add comments to this ${subject}. You can unlock it any time.` : 'Comments are locked: read only.';
}
