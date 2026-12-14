/* A PDF in the file preview, and the state of a file it cannot show (task #26424). Lazy: loaded with the first PDF or binary file a preview opens.
 * A PDF's pages are drawn by the browser's own PDF viewer in a frame of Coral's page, from the raw preview route: application/pdf inline, nothing loads and no script runs in it, and only
 * Coral's own page may frame it (routes/sessions_files_content.go writeRawPDF). Where the browser has no PDF viewer (most phones, some WebViews), or the file is read through Coral Hub or
 * from another computer (their proxy sends a PDF as a download, never inline), the pane says so and offers Download instead of a frame. A binary file of any other kind says it cannot be
 * previewed, with Download: never its bytes as text. */
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
import { currentServer, isCloud, isLocalServer } from './server_base.js';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

function say(frame, text, filepath) {
    const box = el('div', 'pdf-pane-note');
    box.append(el('p', '', text));
    if (filepath) {
        const b = el('button', 'btn btn-small pdf-pane-download', 'Download');
        b.type = 'button';
        b.setAttribute('aria-label', `Download ${filepath.split('/').pop()}`);
        b.addEventListener('click', () => importOnce('./file_download.js').then(m => m.downloadFile(filepath)));
        box.append(b);
    }
    frame.replaceChildren(box);
}

/** The pages of a PDF in container: one pane for a preview, Before and After for a diff. panes: [{ label?, url, missing, download? }]; framed: the bytes come straight from this computer's
 *  own server, so its browser can draw them inline. current: still the tab on screen. */
export async function renderPdfPanes(container, panes, { filepath, framed, current = () => true }) {
    await loadStyles('pdf_panes.css');
    if (!current()) return;
    const wrap = el('div', 'pane-stack pdf-panes' + (panes.length > 1 ? ' pdf-panes-compare' : ''));
    const name = filepath.split('/').pop();
    for (const pane of panes) {
        const fig = el('figure', 'pdf-pane');
        if (pane.label) fig.append(el('div', 'image-pane-label', pane.label));
        const frame = el('div', 'pane-frame pdf-pane-frame');
        fig.append(frame);
        wrap.append(fig);
        if (!framed) { say(frame, 'A PDF read through Coral Hub or from another computer is not opened here. Download it to read it.', pane.download && filepath); continue; }
        if (navigator.pdfViewerEnabled === false) { say(frame, 'This browser has no PDF viewer, so the pages are not shown here. Download the PDF to read it.', pane.download && filepath); continue; }
        say(frame, 'Loading…');
        draw(frame, pane, name, filepath, current);
    }
    container.replaceChildren(wrap);
}

async function draw(frame, pane, name, filepath, current) {
    // Asked first, the body left unread: a file new since the base, or named .pdf but not one, says so instead of a frame holding an error.
    const ask = new AbortController();
    let status = 0;
    try { status = (await fetch(pane.url, { cache: 'no-store', signal: ask.signal })).status; } catch { /* status 0: could not be read */ }
    ask.abort();
    if (!current()) return;
    if (status !== 200) {
        say(frame, status === 404 ? pane.missing : status === 400 ? 'This file is named .pdf but is not a PDF, so it is not shown.' : 'The PDF could not be loaded.', status === 400 && pane.download && filepath);
        return;
    }
    const f = el('iframe', 'pdf-pane-doc');
    f.title = pane.label ? `${pane.label}: ${name}` : name;
    f.referrerPolicy = 'no-referrer';
    f.src = pane.url;
    frame.replaceChildren(f);
}

/** A binary file the preview cannot show (not an image, media or a PDF): said in words, with Download. */
/** The preview tab's PDF (preview_pane.js hands it over whole, so the start path stays as it was): After alone, or Before and After in Diff. fileUrl is the pane's own raw-route builder. */
export function renderPdfTab(container, tab, fileUrl, current, toolbar) {
    if (tab.mode === 'edit') { tab.mode = 'preview'; toolbar(tab); } // a PDF is not edited as text (a tab left in Edit shows its pages)
    document.querySelectorAll('#preview-toolbar :is([data-mode="edit"], [data-action="save"])').forEach(b => b.remove()); // and offers no Edit or Save: every draw of its tab ends here, just after the toolbar's
    const t = Date.now(), raw = (endpoint, label, missing, download) => ({ label, url: fileUrl(endpoint, tab.filepath, { raw: 1, t }), missing, download });
    const panes = tab.mode === 'diff' ? [raw('file-original', 'Before', 'New file'), raw('file-content', 'After', 'Deleted', true)] : [raw('file-content', undefined, 'File not found', true)];
    return renderPdfPanes(container, panes, { filepath: tab.filepath, framed: !isCloud() && isLocalServer(currentServer()), current });
}

