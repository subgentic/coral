/* Chat's picture upload state transitions load only when a picture is added. The original
 * session is retained through upload/retry; the renderer never chooses its destination. */
import { state } from './state.js';
import { showToast } from './utils.js';
import { artifactErrorText, prepareImage } from './image_attach.js';
import { uploadAndInsertImage as queueUpload, postImage, getPendingAttachments, uploadDrafts, renderAttachments } from './image_composer.js';

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const IMAGE_NAME_RE = /\.(png|jpe?g|gif|webp|bmp|tiff|svg|heic|heif|heics|avif)$/i;

export async function uploadPickedFiles(files, session = state.currentSession) {
    for (const file of files) {
        if (/^image\//i.test(file.type || '') || IMAGE_NAME_RE.test(file.name || '')) {
            const prepared = await prepareImage(file);
            if (prepared.error) { showToast(prepared.error, true); continue; }
            await queueUpload(prepared.file, session);
            continue;
        }
        if (file.size > MAX_FILE_BYTES) { showToast('That file is over 20 MB.', true); continue; }
        await queueUpload(file, session, { isFile: true });
    }
}

export async function uploadAndInsertImage(file, session = state.currentSession, { isFile = false } = {}) {
    const targetSession = session || state.currentSession;
    const sid = targetSession?.session_id;
    if (!sid) return false;

    const drafts = uploadDrafts.get(sid) || []; uploadDrafts.set(sid, drafts);
    let previewUrl = '';
    if (!isFile) {
        try { previewUrl = URL.createObjectURL(file); } catch { /* Retry preview creation after the upload; it must not prevent transport. */ }
    }
    const draft = { name: file.name || (isFile ? 'File' : 'Picture'), file, previewUrl, isFile, state: 'uploading' }; drafts.push(draft);
    if (state.currentSession?.session_id === sid) renderAttachments(targetSession);
    const uploadPromise = (async () => {
        const result = await postImage(file, targetSession, () => retryDraft(draft, targetSession));
        if (!drafts.includes(draft)) return false;
        if (!result) { draft.state = 'failed'; return false; }
        drafts.splice(drafts.indexOf(draft), 1); if (!drafts.length) uploadDrafts.delete(sid);

        // The file is on the agent's server: it is attached first, so a page that then fails to draw it still sends it.
        const treatAsFile = isFile || result.kind === 'file';
        let list;
        try {
            const preview = treatAsFile ? '' : (draft.previewUrl || URL.createObjectURL(file));
            if (treatAsFile && draft.previewUrl) URL.revokeObjectURL(draft.previewUrl);
            list = getPendingAttachments(targetSession);
            list.push({
                path: result.path,
                filename: result.filename,
                previewUrl: preview,
                isFile: treatAsFile,
                artifact: result.artifact || null, // the image as an artifact (#5284); null with artifact_error saying why
            });
        } catch (e) {
            console.error("File uploaded but could not be attached:", e);
            showToast(treatAsFile ? "File uploaded but not attached. Try again." : "Image uploaded but not attached. Try again.", true, 10000, { action: { label: "Retry", onClick: () => queueUpload(file, targetSession, { isFile: treatAsFile }) } });
            return false;
        }
        try {
            if (state.currentSession?.session_id === sid) {
                renderAttachments(targetSession);
                document.getElementById("command-input")?.focus();
            }
            // The chip says what was attached (a toast per file covered Send on a phone, #6160): a screen reader is told in a hidden status line; only a copy that could not be shared is a toast, as it is news the chip does not carry.
            const status = document.getElementById("image-attach-status");
            const noun = list.some(a => a.isFile) ? 'files' : 'images';
            if (status) status.textContent = list.length === 1 ? `Attached ${result.filename}` : `${list.length} ${noun} attached`;
            if (result.artifact_error) showToast(`Attached ${result.filename}, not shared: ${artifactErrorText(result)}`, true);
        } catch (e) {
            console.error("Attachment could not be shown:", e);
            showToast(treatAsFile ? "File attached; the preview is not shown, it will still be sent." : "Image attached; the preview is not shown, it will still be sent.", true);
        }
        return true;
    })();

    try {
        return await uploadPromise;
    } catch { draft.state = 'failed'; return false;
    } finally {
        if (state.currentSession?.session_id === sid) renderAttachments(targetSession);
    }
}

export function retryDraft(draft, session) {
    const drafts = uploadDrafts.get(session.session_id) || [];
    const i = drafts.indexOf(draft); if (i < 0 || draft.state !== 'failed') return;
    drafts.splice(i, 1); if (draft.previewUrl) URL.revokeObjectURL(draft.previewUrl); if (!drafts.length) uploadDrafts.delete(session.session_id);
    return queueUpload(draft.file, session, { isFile: !!draft.isFile });
}

