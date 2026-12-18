/* The board's composer: Reply and posting (moved out of message_board.js, #8399; no behaviour change). */
import { importOnce } from './import_once.js';
import { blockedReason } from './hub_access.js';
import { splitKey, boardFetch } from './server_base.js';
import { showToast, OPERATOR_ID } from './utils.js';
import { isOutcomeUnknown, OUTCOME_UNKNOWN_LINE } from './outcome_unknown.js';
import { bs } from './board_state.js';
const { mountFieldPictures, savedWords } = await importOnce('./field_pictures.js');
const { createFileIcon } = await importOnce('./file_icons.js');
let pictures, pictureProject;
export function mountBoardPictures(project) {
    const input = document.getElementById('mb-post-input');
    if (!input || (pictureProject === project && pictures?.node.isConnected)) return;
    if (pictures) { pictures.destroy(); pictures.node.replaceWith(input); pictures.picker?.remove(); }
    pictureProject = project;
    pictures = mountFieldPictures(input, { project, scope: 'chat', field: 'content' });
    const add = pictures.node.querySelector('.ac-add-image');
    const label = document.createElement('span'); label.textContent = add.textContent;
    add.replaceChildren(createFileIcon('image.png', false, false, 'image/png'), label);
    const picker = add.closest('.ac-picker'), card = input.closest('.mb-post-card'), send = card?.querySelector('.mb-post-send-btn');
    if (send) { card.insertBefore(picker, send); pictures.picker = picker; } // every view (Chat and Table): the picture icon sits on the text's row, between the text and Send, not on a row of its own (task #23098)
    const syncHint = () => { pictures.node.querySelector('.ac-images-hint').hidden = pictures.items().length === 0; };
    pictures.listen(syncHint); syncHint(); // board composer only: keep the full placeholder, reveal privacy words with the first picture
}
const { setReplyStrip } = await importOnce('./board_reply_strip.js'); // a part of the board page's group
const { _pollNewMessages, showPostedMessage } = await importOnce('./board_poll.js'); // a part of the board page's group: loaded with it

export function postEvent(event) {
    if (event.type === 'input') {
        const hint = document.getElementById('mb-post-hint'); if (hint) hint.textContent = '';
    } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); postBoardMessage(); }
}

/** Reply: "@Sender " goes at the start of the composer's text and the focus to it; a "Replying to" strip shows the message, and the post carries reply_to while the strip is there. */
export function replyToMessage(id, name) {
    const input = document.getElementById('mb-post-input');
    if (!input) return;
    const prefix = `@${name} `;
    if (!input.value.toLowerCase().startsWith(prefix.toLowerCase())) input.value = prefix + input.value;
    bs._replyTo = { id: Number(id), name };
    const parent = bs._allMessages.find(m => Number(m.id) === Number(id));
    setReplyStrip(input, { ...bs._replyTo, text: parent?.content }, () => { bs._replyTo = null; });
    input.dispatchEvent(new Event('input', { bubbles: true })); // the growing box follows the text
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
}

export async function postBoardMessage() {
    if (!bs.currentProject) return;
    const blocked = blockedReason(splitKey(bs.currentProject).server, 'interact');
    if (blocked) { showToast(blocked, true); return; }
    const project = bs.currentProject;
    const input = document.getElementById('mb-post-input');
    const content = input.value.trim(), sentPictures = pictures;
    const hint = document.getElementById('mb-post-hint');
    if (hint) hint.textContent = content ? '' : 'Write a message first.';
    if (!content && !pictures?.hexes().length) { input.focus(); return; }

    try {
        const resp = await boardFetch(project, `/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subscriber_id: OPERATOR_ID, as: 'Operator', content, ...sentPictures?.payload(), ...(bs._replyTo ? { reply_to: bs._replyTo.id } : {}) }),
        });
        if (!resp.ok) {
            // The draft stays; say why, in the server's words when it gives them (a per-sender rate
            // limit's "too many messages…; retry in 20s", #3435).
            const text = await resp.text().catch(() => '');
            let reason = '';
            let unknown = false;
            try { const b = JSON.parse(text); if (b && typeof b.error === 'string') reason = b.error; unknown = isOutcomeUnknown(resp.status, b, resp.url); } catch { /* not JSON */ }
            console.error('Post failed:', resp.status, text);
            showToast(unknown ? OUTCOME_UNKNOWN_LINE : reason ? `Not posted: ${reason}` : `Not posted (HTTP ${resp.status}).`, true);
            return;
        }
        const sent = await resp.json().catch(() => null);
        // Draw the saved row first, without another network round trip, and let it paint before the clean-up:
        // clearing the box (its input listeners) and placing the toast cost a frame each on a slow phone.
        const list = () => document.getElementById('mb-messages');
        const toLatest = () => { const l = list(); if (l) l.scrollTop = l.classList.contains('mb-table') ? 0 : l.scrollHeight; }; // the person's own message is the newest, and in view (#10088)
        const drawn = bs.currentProject === project && input.isConnected && showPostedMessage(project, sent);
        if (drawn) { toLatest(); await new Promise(r => setTimeout(r, 0)); } // a timer, not scheduler.yield: the row paints before the next step (as ask_ignore.js)
        // A late receipt still clears its unchanged words in the shared composer,
        // while a newer draft or another team's picture tray stays untouched.
        if (input.value.trim() === content) {
            input.value = '';
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        if (pictures === sentPictures) sentPictures?.clear();
        if (bs.currentProject === project) { bs._replyTo = null; setReplyStrip(input, null); }
        const resting = sent && Array.isArray(sent.asleep) ? sent.asleep.map(a => (a && typeof a.note === 'string' ? a.note : '')).filter(Boolean) : [];
        showToast(savedWords(sent, resting.length ? resting.slice(0, 3).join(' ') + (resting.length > 3 ? ` (and ${resting.length - 3} more)` : '') : 'Sent'), !!sent?.pictures_not_saved); // a send is always answered: the server's words for a recipient that will read it later, else 'Sent' (#15287)
        if (drawn || bs.currentProject !== project || !input.isConnected) return;
        await _pollNewMessages(); // no saved row in the answer (or the board was still loading): read it
        toLatest();
    } catch (e) {
        console.error('Failed to post message:', e); showToast(e.message || 'Message not sent. Your draft is still here.', true);
    }
}
