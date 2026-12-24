/* Images in the question card's answer box (#11386): a person can paste an image into "Or type your own answer" (or press Add image) to direct the agent. It goes up the way the message box's images do (postImage, one uploader:
 * POST /api/upload, the same limits and type checks, the same failures in words), shows as a chip with a remove button inside the card, and is sent WITH the typed text as the answer: the image's artifact link and the one
 * hint to fetch it first (attachmentsLead, exactly what the message box types), then the text. The card's images are its own: they never join the message box's strip, and they go when the answer is sent. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { showToast } from './utils.js';
import { serverFetch, sessionServer } from './server_base.js';
import { promptOptionsBySession, pendingToolBySession, setPrompt, syncNeedsInputCard, announcePrompt } from './needs_input_card.js';
import { blockedReason } from './hub_access.js';
import { prepareImage } from './image_attach.js';
import { postImage } from './image_composer.js';
import { attachmentsLead } from './shared_images.js';
import { registerUnsavedWork } from './update_banner.js';
const { drawPublisherTrust } = await importOnce('./codex_publisher_trust.js');

const { drawPictureTray } = await importOnce('./picture_tray.js');
const { drawOnlyReject } = await importOnce('./only_reject_card.js');
const bySession = new Map(); // session_id -> { list: [{ path, filename, artifact, previewUrl }], uploading: n }
const slot = sid => { let s = bySession.get(sid); if (!s) { s = { list: [], uploading: 0 }; bySession.set(sid, s); } return s; };

// An image on its way into an answer is unsent work, as typed text is (update_banner.js).
registerUnsavedWork(() => [...bySession.values()].some(s => s.list.length > 0 || s.uploading > 0));

/** The parts an answer starts with for this agent's card images (their links, then the one hint), [] with none. */
export const answerLead = sid => attachmentsLead(slot(sid).list.filter(it => it.state !== 'failed' && it.state !== 'uploading'));
export const cardImagesUploading = sid => slot(sid).uploading > 0 || slot(sid).list.some(it => it.state === 'failed');

/** The images are sent (or the card is gone): drop them and their thumbnails. */
export function clearCardImages(sid) {
    const s = bySession.get(sid); if (!s) return;
    for (const a of s.list) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    bySession.delete(sid);
    for (const card of document.querySelectorAll('#live-history-messages .chat-needs-input')) drawCardImages(card, sid);
}

/** Draw the chips of this agent's card images in every answer box of `card` (the card is drawn again whenever the terminal's screen changes: the chips are kept apart and drawn back). */
// A permission request Coral did not read in full (#15501): the card offers no answer of any kind, not even No, and none of the half it read drawn as if it were the request.
// It lives here, loaded with the card's image strip, so the start path holds none of it (#15665; a card with a note loads this file). The server decides (unreadable); a request
// read whole that only hides a character keeps its No (#15140) and is left as drawn.
function unreadableCard(card, sid) {
    const pt = pendingToolBySession.get(sid);
    const po = promptOptionsBySession.get(sid);
    if (!((pt && pt.input && pt.input.unreadable === true) || (po && po.po && po.po.unreadable === true))) return;
    card.querySelectorAll(".cni-answer,.cni-options,.cni-standing,.cni-target,.cni-patterns,.cni-hint,.cni-context-text:not(.cni-note),.cni-review,.cni-text-form,.cni-submit").forEach(n => n.remove());
    const q = card.querySelector(".cni-question");
    if (q) q.textContent = "Coral could not read this request in full";
    const open = card.querySelector('[data-on-click="terminal-view-open"]');
    if (open) open.className = "btn btn-primary";
}

export function drawCardImages(card, sid) {
    drawPublisherTrust(card, promptOptionsBySession.get(sid)?.po);
    unreadableCard(card, sid);
    drawOnlyReject(card, pendingToolBySession.get(sid), promptOptionsBySession.get(sid)); // Reject and Open terminal together, the note in a calm box (task #25811)
    checkAgain(card, sid);
    const s = slot(sid);
    for (const form of card.querySelectorAll('.cni-text-form')) {
        const row = form.querySelector('.cni-attach'); if (!row) continue;
        const busy = s.uploading > 0;
        row.hidden = s.list.length === 0 && !busy;
        drawPictureTray(row, s.list, { removeClass: 'cni-attach-remove',
            remove: i => { const gone = s.list.splice(i, 1)[0]; if (gone) URL.revokeObjectURL(gone.previewUrl); drawCardImages(card, sid); },
            retry: i => { const it = s.list[i]; if (it?.state !== 'failed') return; s.list.splice(i, 1); URL.revokeObjectURL(it.previewUrl); attach([it.file], form, it.session); },
        });
    }
}

const cardOf = el => el.closest('.chat-needs-input') || el;

/** Put images into the answer box of `form`: each is checked and made smaller like the message box's, then uploaded one at a time. */
async function attach(files, form, session = state.currentSession) {
    if (!session || session.type !== 'live') return;
    const why = blockedReason(sessionServer(session), 'launch'); // an upload writes a file on the agent's computer: the same tier as the message box's
    if (why) { showToast(why, true); return; }
    const sid = session.session_id, s = slot(sid);
    for (const file of files) {
        const prepared = await prepareImage(file);
        if (prepared.error) { showToast(prepared.error, true); continue; }
        const draft = { file: prepared.file, session, name: file.name || 'Picture', previewUrl: URL.createObjectURL(prepared.file), state: 'uploading' }; s.list.push(draft);
        s.uploading++; drawCardImages(cardOf(form), sid);
        let result = null;
        try { result = await postImage(prepared.file, session, () => {}); } catch { /* shown in the tray */ } finally { s.uploading--; }
        if (!s.list.includes(draft) || bySession.get(sid) !== s) continue;
        Object.assign(draft, result ? { path: result.path, filename: result.filename, artifact: result.artifact || null, state: 'ready' } : { state: 'failed' });
        drawCardImages(cardOf(form), sid);
    }
}

const formOf = e => (e.target instanceof Element ? e.target.closest('#live-history-messages .cni-text-form') : null);

document.addEventListener('paste', e => {
    const form = formOf(e); if (!form) return;
    const files = [...(e.clipboardData?.items || [])].filter(i => i.type.startsWith('image/')).map(i => i.getAsFile()).filter(Boolean); // taken now: the clipboard's items are not valid after the event
    if (!files.length) return; // text pastes as text
    e.preventDefault();
    attach(files, form);
});

document.addEventListener('dragover', e => { const form = formOf(e); if (form && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', e => { const form = formOf(e); if (!form) return; const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/')); if (!files.length) return; e.preventDefault(); e.stopPropagation(); attach(files, form); });

document.addEventListener('click', e => {
    const add = e.target instanceof Element ? e.target.closest('#live-history-messages .cni-attach-btn') : null;
    if (add) { const input = add.closest('.cni-text-form')?.querySelector('.cni-attach-input'); if (input) input.click(); return; }

});

document.addEventListener('change', e => {
    const input = e.target instanceof Element ? e.target.closest('#live-history-messages .cni-attach-input') : null;
    if (!input) return;
    const files = [...(input.files || [])]; input.value = ''; // taken before the input is cleared, so the same photo can be chosen again
    if (files.length) attach(files, input.closest('.cni-text-form'));
});

/** Check again on a chat card that has no choices because the terminal's options were not read (#15090/#15137, Beta walk 2 finding 4: one agent's card stayed "Answer in the terminal" with no Yes while the others'
 * had theirs). Added here, when the card is drawn, so the start graph has none of it: it reads the chat route once more; the options found become the card's choices (the same Yes and No, exit as every other agent's
 * card), none found and the card stays and says so. */
function checkAgain(card, sid) {
    const hint = card.querySelector('.cni-hint');
    if (!hint || hint.textContent !== 'Answer in the terminal' || card.querySelector('.cni-reread')) return;
    const session = (state.liveSessions || []).find(x => x.session_id === sid), container = card.parentElement;
    if (!session || !container) return;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'cni-link cni-reread'; b.textContent = 'Check again';
    const read = async () => {
        try {
            const resp = await serverFetch(sessionServer(session), `/api/sessions/live/${encodeURIComponent(session.name)}/chat?${new URLSearchParams({ after: '0', limit: '1', session_id: sid, agent_type: session.agent_type || '' })}`);
            const po = resp.ok ? (await resp.json().catch(() => null) || {}).prompt_options : null;
            if (po && (po.options || []).length) { setPrompt(sid, po); return true; }
        } catch { /* nothing was read */ }
        return false;
    };
    b.addEventListener('click', async () => {
        b.disabled = true; b.textContent = 'Checking\u2026';
        const found = await read();
        syncNeedsInputCard(container, session);
        announcePrompt(found ? 'The question is shown again.' : 'Still nothing to answer here. Use the terminal.');
        b.disabled = false; b.textContent = 'Check again';
    });
    // The choices are usually on the terminal a moment after the card: read for them now rather than at the chat's next poll, once per card (#27521).
    if (card.dataset.looked !== card.dataset.key) (async () => {
        card.dataset.looked = card.dataset.key;
        for (const wait of [0, 300, 700]) {
            await new Promise(r => setTimeout(r, wait));
            if (!card.isConnected || promptOptionsBySession.get(sid)?.options.length) return;
            if (await read()) return syncNeedsInputCard(container, session);
        }
    })();
    hint.after(b);
}
