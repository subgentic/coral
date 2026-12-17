/* Inline diffs in the Files panel (#11350, the operator: "an inline expand for diffs ... a reviewer can expand all of their files and see an entire change"). A changed file's row can open its diff right under
 * it, read-only, collapsed to the changed hunks with the same colours and highlighting as the preview pane's Diff; the panel's Expand all stacks every file's diff in the list's order, so the whole change reads
 * top to bottom. The preview pane is untouched: a click on the row still opens it. A binary file says so and points at the preview; a very long file is cut off and its diff is read on request, never at once. */
import { serverUrl, currentServer } from './server_base.js';
import { agentName, apiQs } from './agent_file_api.js';
import { retryOnce } from './overload.js';
import { importOnce } from './import_once.js';
import { isImagePath, isMediaPath } from './utils.js';
import { loadCodeMirror } from './vendor_loader.js';
import { getCm, getLangExtension, getLangFromPath, diffMergeView, plainWholeLineMarks, cmHost, cmTheme } from './cm_util.js';

/** A file longer than this many lines is not diffed until the person asks: a stack of big diffs must not stall the panel. */
export const BIG_LINES = 4000;
const reads = new Map(); // `${path}|${signature}` -> the two texts, so a redraw of the list does not read them again
const views = new WeakMap(); // slot -> the editor mounted in it

const url = (endpoint, filepath, context) => {
    const qs = context ? new URLSearchParams({ filepath, session_id: context.session.session_id, worktree: 'follow' }) : apiQs(filepath);
    return serverUrl(`/api/sessions/live/${encodeURIComponent(context ? context.session.name : agentName())}/${endpoint}?${qs}`, context ? context.server : currentServer());
};
const lines = text => (text ? text.split('\n').length : 0);

function note(slot, text, tone) {
    const p = document.createElement('p');
    p.className = `file-diff-note${tone ? ` file-diff-${tone}` : ''}`;
    p.textContent = text;
    slot.replaceChildren(p);
    return p;
}

async function readTexts(file, context) {
    const key = `${context?.mode || ''}|${context?.server || currentServer()}|${context?.session.session_id || apiQs('')}|${file.filepath}|${file.status}|${file.additions || 0}|${file.deletions || 0}`;
    if (reads.has(key)) return reads.get(key);
    let binary = false; // a side the server says is binary is not text (task #26424)
    const get = async endpoint => { const resp = await retryOnce(() => fetch(url(endpoint, file.filepath, context))); const data = await resp.json(); binary ||= !!data.binary; return data.error ? '' : (data.content || ''); };
    const [original, content] = await Promise.all([get('file-original'), get('file-content')]);
    if (reads.size > 200) reads.clear();
    const both = { original, content, binary };
    reads.set(key, both);
    return both;
}

function drop(slot) {
    if (slot.querySelector('.diff-comments')) importOnce('./diff_comments.js').then(m => m.detachDiffComments(slot)).catch(() => {});
    const view = views.get(slot);
    if (view) { try { view.destroy(); } catch { /* already gone */ } views.delete(slot); }
}

async function mount(slot, file, { original, content }, drawing, context) {
    const current = () => slot.dataset.drawing === drawing && !slot.hidden;
    if (!window.CoralCM) await loadCodeMirror();
    if (!current()) return; // closed or replaced while the editor loaded
    const cm = getCm();
    if (!cm) throw new Error('no editor');
    const body = document.createElement('div');
    body.className = 'file-diff-body';
    slot.replaceChildren(body);
    const host = cmHost(body);
    const mergeExt = diffMergeView(cm, original, content, { collapseUnchanged: { margin: 3, minSize: 4 } });
    const extensions = [
        cm.basicSetup, ...cmTheme(cm), cm.EditorView.lineWrapping,
        cm.EditorView.editable.of(false), cm.EditorState.readOnly.of(true),
        cm.EditorView.theme({ '.cm-scroller': { overflow: 'visible' } }), // the editor takes the height of its hunks: the panel scrolls, not a box inside it
        // collapsed to the changed hunks, as the preview's diff is: the unchanged lines between them are one click each
        mergeExt,
    ];
    const langExt = getLangExtension(cm, getLangFromPath(file.filepath));
    if (langExt) extensions.push(langExt);
    const view = new cm.EditorView({ state: cm.EditorState.create({ doc: content, extensions }), parent: host });
    views.set(slot, view);
    plainWholeLineMarks(view);
    importOnce('./diff_comments.js').then(m => { if (current() && views.get(slot) === view) return m.attachDiffComments(slot, file, view, { original, content }, compareBase(file), m.mergeFields(mergeExt), context); }).catch(() => {}); // comments on these lines (#12536); the diff reads fine without them
}

/** The state the diff was made on, for a comment's anchor: the file's status and counts. */
const compareBase = file => `${file.status || 'changed'} +${file.additions || 0} -${file.deletions || 0}`;

/** Draws the file's diff into its slot (a block under its row), or what stands in for it. force: a long file's diff the person asked for. */
export async function showFileDiff(slot, file, force = false, context = null) {
    if (!slot || !file) return;
    slot.hidden = false;
    if (slot.dataset.shown === `${file.filepath}|${file.status}|${file.additions || 0}|${file.deletions || 0}|${force ? 1 : 0}` && (slot.contains(views.get(slot)?.dom ?? null) || slot.querySelector('.file-diff-note'))) return; // drawn already, and the file has not moved: its editor still in the slot (a list redraw that emptied the slot keeps the slot's own data-shown since task #27039: drawn again, task #27345)
    drop(slot);
    if (isImagePath(file.filepath) || isMediaPath(file.filepath) || /\.pdf$/i.test(file.filepath)) { note(slot, 'A binary file has no text diff. Open it to see it before and after.'); slot.dataset.shown = `${file.filepath}|${file.status}|${file.additions || 0}|${file.deletions || 0}|${force ? 1 : 0}`; return; }
    note(slot, 'Loading the changes…');
    const drawing = String(Date.now() + Math.random()); // a slot hidden, or redrawn for another file, while the texts are read is not written to
    slot.dataset.drawing = drawing;
    try {
        const texts = await readTexts(file, context);
        if (slot.dataset.drawing !== drawing || slot.hidden) return;
        if (texts.binary) note(slot, 'A binary file has no text diff.');
        else if (texts.original === texts.content) { note(slot, 'No changes to show.'); }
        else if (!force && Math.max(lines(texts.original), lines(texts.content)) > BIG_LINES) {
            const p = note(slot, `A long file (${Math.max(lines(texts.original), lines(texts.content)).toLocaleString()} lines): its diff is not drawn until you ask. `);
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'btn btn-small file-diff-more'; b.textContent = 'Show the diff';
            b.addEventListener('click', () => showFileDiff(slot, file, true, context));
            p.append(b);
        } else await mount(slot, file, texts, drawing, context);
        if (slot.dataset.drawing !== drawing || slot.hidden) return;
        slot.dataset.shown = `${file.filepath}|${file.status}|${file.additions || 0}|${file.deletions || 0}|${force ? 1 : 0}`;
    } catch {
        if (slot.dataset.drawing === drawing) note(slot, 'Could not load the changes. Open the file to see it.', 'error');
    }
}

/** Closes the slot: its editor is destroyed and nothing is kept in it. */
export function hideFileDiff(slot) {
    if (!slot) return;
    slot.dataset.drawing = '';
    slot.dataset.shown = '';
    drop(slot);
    slot.replaceChildren();
    slot.hidden = true;
}
