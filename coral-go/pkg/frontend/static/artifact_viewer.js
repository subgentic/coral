const { captureRowReturn } = await importOnce('./row_focus_return.js');
/* The artifact viewer (#3540): a Coral artifact (coral://artifacts/<64 hex>) linked from a board
 * post, a chat or a team's artifacts opens here, in the dashboard, instead of a new tab, where
 * a Markdown file was only a download. One dialog for every view; the artifact is rendered by
 * the preview pane's renderArtifact (images, media, sandboxed HTML, a download for binaries),
 * and Markdown by the strict renderer (raw HTML shown as text, then the sanitizer). The
 * Download button keeps the original bytes one click away, through Coral Hub too. */
import { isPhoneLayout } from './phone_layout.js';
import { markHidden } from './visible_marks.js';
import { copyText, escapeHtml, renderMarkdownStrict, highlightCodeIn, keepFragmentsInside, fileIdOf, versionLineOf } from './utils.js';
import { serverUrl, artifactPath, isCloud, identityKey, contextServer, normServer, decisionNeedsPerson } from './server_base.js';
import { manifestDownload } from './artifact_address.js';

import { downloadArtifact, sanitizeDownloadName } from './artifact_download.js';
import { trapTab } from './dialog_focus.js';
import { visibleName } from './artifact_names.js';
import { importOnce, loadedModule } from './import_once.js';

import { pushOverlay, popOverlay } from './overlay_history.js';
import { setDialogHide } from './modal_chrome.js';
import { browserLocal } from './safe_storage.js';

import { loadStyles } from './lazy_styles.js';
import { state } from './state.js';
import { showToast } from './notifications.js';

// Asked for when used, not imported: this module loads lazily and may only import startup modules statically.

// Viewer-only requests begin together; no serial import/style waterfall on the first row click.
const [{ renderArtifact }, { linkArtifactRefsIn }, { resolveArtifactSource, loadArtifactInventory }, { readersAllowed, readersBlock }, { privateBlock }, { dropboxBlock }, { makeDetails }, { attachComments, commentBoard }, { attachVersions }, { attachFileNavigation }, { attachReview, openingReview, standaloneShare }, { attachVersionChanges }, { artifactSharing }, { wireMarkdownDownloads }] = await Promise.all([
    importOnce('./artifact_preview.js'),
    importOnce('./artifact_refs.js'),
    importOnce('./artifact_source.js'),
    importOnce('./artifact_readers.js'),
    importOnce('./artifact_private.js'),
    importOnce('./artifact_dropbox.js'),
    importOnce('./details_disclosure.js'),
    importOnce('./artifact_comments.js'),
    importOnce('./artifact_versions.js'),
    importOnce('./artifact_file_navigation.js'),
    importOnce('./artifact_review.js'),
    importOnce('./artifact_version_changes.js'),
    importOnce('./artifact_sharing.js'),
    importOnce('./artifact_markdown_download.js'),
    importOnce('./preview_find.js'),
    Promise.all([loadStyles('artifact-comments.css'), loadStyles('detail_more.css'), loadStyles('artifact_viewer_header.css'), loadStyles('artifact_sharing.css'), loadStyles('theme_pictures.css')])
]);

const { attachArtifactZoom } = await importOnce('./artifact_zoom.js');

const HEX_RE = /^[a-f0-9]{64}$/;
let _dialog = null;
let _onClose = null;
let _abort = null;
let _gen = 0;
let _openIntent = 0;
let _returnFocus = null;
let _comments = null;    // the comments panel of the viewer (#5182)
function paintSnapshot(dialog, at) {
    let note = dialog.querySelector('.artifact-viewer-snapshot');
    if (!note) {
        note = document.createElement('p'); note.className = 'artifact-viewer-snapshot'; note.setAttribute('role', 'note');
        const quiet = _details.button.hidden;
        _details.add(note);
        // The menu still opens Details; a snapshot alone adds no header control.
        if (quiet) _details.button.hidden = true;
    }
    const date = at ? new Date(at) : null;
    note.hidden = false;
    note.textContent = `Uploaded snapshot${date && Number.isFinite(date.getTime()) ? ' · ' + date.toLocaleString() : ''}. Source-file changes are not copied here.`;
}

let _versions = null;    // the version bar of the viewer (#6472)
let _fileNavigation = null;
let _meta = null, _from = null, _lineEl = null; // the description and the version line live in Details with the file keys help (#19771): the header is one row
let _vchg = null;        // the version picker and the changes view under the header (task #23425)
let _rawText = null;     // the shown file's whole raw text, as the renderer gives it (task #27554): Copy text
/** Copy text's copy (task #27554): a text already held goes on the clipboard in the press itself (Safari keeps the click only until the first wait); a promised one when it comes. */
const pressCopy = get => { try { const t = get(); return typeof t === 'string' ? copyText(t) : Promise.resolve(t).then(copyText); } catch (e) { return Promise.reject(e); } };
let _review = null;      // Approve and Request changes of a for-review artifact (#136584)
let _hex = '';           // the artifact on show and what it was opened with, for a version chosen from the bar
let _lastOpts = {};
let _line = null;       // the file id and version line the CURRENT open's caller gave, for the hex it was given for ({ hex, fileId, versionLine }). It is rebuilt from that open's own options on every open, so it cannot outlive its open or cross to another computer or team (those travel in the same options): an open that carries none has none. Shown only while its hex is the one shown (#14178)
let _barLine = null;    // the same for the version the bar shows, from the server's list: it replaces the caller's on a switch and after a save
let _lineChip = null;   // the line's chip in Details, made on the first line this open has
let _details = null;     // the Details button and its panel (the readers' row)
let _editor = null;
let _editAbort = null;
let _editCapability = null, _editOpening = false;
// Edit is a pencil icon (task #25549): its name, for a screen reader and on hover, says when the editor is opening.
const editName = (b, name) => { b.setAttribute('aria-label', name); b.title = name; };
let _sendCapability = null, _editSend = null, _sendOpening = false;
let _trail = [];         // the documents this one was reached from, newest last: { hex, opts, name, scroll } (#18208)
let _trailOverlay = 0;   // the trail's entry in overlay_history.js
let _restore = null;     // the scroll the document we came Back to had, put back once it is drawn
let _overlay = 0;        // its entry in overlay_history.js while it is open on a phone (#5219)

// Layout preferences are scoped by kind, not by artifact ID; browserLocal catches
// blocked/full storage (including an embedded Hub frame) and falls back to memory.
let _layoutType = null; // unresolved: never read or persist a generic preference while loading
function layoutType(opts) {
    const mime = String(opts.mediaType || '').split(';')[0].trim().toLowerCase();
    const ext = String(opts.filename || '').split('.').pop().toLowerCase();
    const hint = ({ html: 'text/html', htm: 'text/html', xhtml: 'text/html', md: 'text/markdown', markdown: 'text/markdown', mdown: 'text/markdown', txt: 'text/plain', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', gif: 'image/gif', webp: 'image/webp', csv: 'text/csv', json: 'application/json' })[ext];
    if (!mime || ['application/octet-stream', 'binary/octet-stream', 'application/x-download'].includes(mime)) return hint || null;
    if (mime === 'text/plain' && hint) return hint;
    return ({ 'text/x-markdown': 'text/markdown', 'application/xhtml+xml': 'text/html', 'image/jpg': 'image/jpeg' })[mime] || mime;
}
function setFullScreen(d, on, remember = false) {
    d.classList.toggle('av-fullscreen', on);
    const button = d.querySelector('.artifact-viewer-fullscreen');
    button.setAttribute('aria-pressed', String(on));
    button.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    button.title = on ? 'Exit full screen (Esc)' : 'Full screen';
    button.querySelector('path').setAttribute('d', on ? 'M4 10h6V4M10 10 3 3M20 14h-6v6M14 14l7 7' : 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7');
    const fsItem = d.querySelector('.artifact-viewer-fullscreen-item');
    if (fsItem) fsItem.textContent = on ? 'Exit full screen' : 'Full screen';
    if (remember && _layoutType) browserLocal.set('coral-artifact-fullscreen:' + _layoutType, String(on));
}
/* The window opens in its final shape (task #26939; the Operator saw "a bunch of different modals"): what the caller knows (a Needs-you review, the file's type) sets the marks that size and lay out
   the window before its first frame, and they hold while the readers (review, versions, comments, content) answer. Each answer is kept and applied once all have come in: a right guess never moves it. */
function setMark(d, name, on) { if (!name.startsWith('data-')) d.classList.toggle(name, !!on); else if (on) d.setAttribute(name, name === 'data-review-pending' ? '1' : ''); else d.removeAttribute(name); }
const hasMark = (d, name) => name.startsWith('data-') ? d.hasAttribute(name) : d.classList.contains(name);
function holdLayout(d, opts) {
    const type = layoutType(opts) || '', marks = [['is-image', /^image\//.test(type)], ['is-markdown', type === 'text/markdown'], ['has-preview-zoom', type === 'text/html']];
    if (opts.review) {
        const pending = !decisionNeedsPerson(opts.server), key = type ? 'coral-artifact-comments:' + type + '-review' : '';
        marks.push(['data-document-review', true], ['data-review-pending', pending], ['vc-on', pending], ['av-keep-wide', pending], ['av-draft-document', true], ['ac-on', isPhoneLayout() || !key || browserLocal.get(key) !== 'closed']);
    }
    d._held = null; for (const [n, on] of marks) setMark(d, n, on);
    d._held = new Map(marks); d.classList.add('av-holding'); d.dispatchEvent(new Event('av-layout'));
}
// Which reader answers each held mark. A hold that ends early (its deadline, or the person pressing Comments) applies only the answered readers' marks and keeps the guess for the rest:
// a reader still out has not said anything yet, and the window would fall back to a shape it is not (task #27032). That reader's answer then changes its mark once, live.
const MARK_READER = { 'is-image': 'content', 'is-markdown': 'content', 'has-preview-zoom': 'content', 'data-document-review': 'review', 'data-review-pending': 'review', 'vc-on': 'versions', 'av-keep-wide': 'versions', 'ac-on': 'comments', 'av-draft-document': 'comments' };
function releaseLayout(d, early = false) {
    const held = d._held, answered = d._answered || new Set(); d._held = null; d.classList.remove('av-holding');
    if (!held) return;
    const moved = [...held].filter(([n, on]) => hasMark(d, n) !== on && (!early || !MARK_READER[n] || answered.has(MARK_READER[n])));
    for (const [n, on] of moved) setMark(d, n, on);
    if (moved.length) d.dispatchEvent(new Event('av-layout'));
    if (moved.some(([n]) => n === 'data-document-review' || n === 'av-draft-document')) d.dispatchEvent(new Event('av-review-layout'));
}
/* A link inside the document opens the linked file as a step in this viewer (#18208): the document is kept on _trail with its scroll, 'Back to <name>' (and Escape, and the browser's Back) returns to it. */
const bodyScroller = d => d.querySelector('.artifact-viewer-body');
function showTrail(d) {
    const row = d.querySelector('.artifact-viewer-trail'), last = _trail[_trail.length - 1];
    row.hidden = !last;
    if (last) { const b = row.querySelector('.artifact-viewer-back'); b.textContent = `Back to ${last.name || 'the document'}`; b.setAttribute('aria-label', `Back to ${last.name || 'the document'}`); }
}
function backInViewer() {
    const last = _trail[_trail.length - 1];
    if (!last) return;
    openArtifactViewer(last.hex, { ...last.opts, trailBack: true, restoreScroll: last.scroll });
}
function leaveTrail() { _trail.length = 0; if (_trailOverlay) { const id = _trailOverlay; _trailOverlay = 0; popOverlay(id); } }
/* The history (overlay_history): the viewer has one entry (a phone's from the start, a computer's from its first step) and the trail one more above it, however many steps it holds. The browser's Back takes the trail's entry: it steps back and,
 * while the trail is not empty, takes a new one; the router never sees a Back that lands on its own page until the viewer itself closes. */
function trailPopped() {
    _trailOverlay = 0;
    if (!_trail.length) return;
    backInViewer();
    if (_trail.length && !_trailOverlay) _trailOverlay = pushOverlay(trailPopped);
}
function viewerPopped() { _overlay = 0; closeArtifactViewer({ popped: true }); }
function followLink(d, hex, opts) {
    const name = d.querySelector('.artifact-viewer-title-name')?.textContent || '';
    const entry = { hex: _hex, opts: _lastOpts, name, scroll: bodyScroller(d).scrollTop };
    openArtifactViewer(hex, { ...opts, keepTrail: true, trailFrom: entry });
}
/* Escape closes an open find bar, else cancels an edit, else steps Back in the link trail, else closes; full screen is left to its own button, so the saved choice is kept (#22085). */
function escapeViewer() {
    if (loadedModule('./preview_find.js')?.closeIfOpen(_dialog)) return;
    if (_editor) { _editor.cancel(); return; }
    if (_trail.length) backInViewer();
    else closeArtifactViewer();
}

/** A long Markdown file cut between top-level blocks into pieces, each with the file's link definitions: target 12,000 to 24,000 characters per draw. A single larger block stays intact. */
function markdownPieces(content) {
    if (typeof marked === 'undefined') return [content];
    const tokens = marked.lexer(content), pieces = [];
    const defs = Object.entries(tokens.links || {}).map(([name, l]) => `[${name}]: <${String(l.href).replace(/[<>]/g, encodeURIComponent)}>${l.title ? ` "${String(l.title).replace(/["\\]/g, '\\$&')}"` : ''}\n`).join(''); // the lexer keeps link definitions apart from the blocks, so each piece is given them
    let text = '';
    const max = 24000; // count block text separately: a long definition list must not force a render per paragraph
    const size = Math.min(max, Math.max(12000, content.length / 30));
    const piece = () => defs ? defs + '\n' + text : text; // the definitions first: after an unclosed code fence they would be code
    for (const t of tokens) {
        if (text && text.length + t.raw.length > max) { pieces.push(piece()); text = ''; }
        text += t.raw;
        if (text.length >= size) { pieces.push(piece()); text = ''; }
    }
    if (text) pieces.push(piece());
    return pieces;
}

/** Draw an artifact's text and, once all of it is there, anchor the comments to it (#27083). The promise settles then. */
function drawText(el, content, path, server) {
    const drawn = renderArtifactText(el, content, path, server), marks = () => Promise.resolve(_comments.docRendered(content, true)).catch(() => {});
    if (drawn) return drawn.then(all => { if (all) marks(); });
    marks();
    return Promise.resolve();
}

/** Render an artifact's text: Markdown through the strict renderer, anything else as plain text. A long Markdown file returns a promise: true once all of it is drawn. */
function renderArtifactText(el, content, path, server) {
    const md = /\.(?:md|markdown|mdown)$/i.test(path || ''); el.closest('.artifact-viewer')?.classList.toggle('is-markdown', md); // with the draw, so the dark fill comes with the text (task #26877)
    if (md) {
        const src = server ? hex => serverUrl(artifactPath(hex), normServer(server)) : null, render = text => renderMarkdownStrict(text, 'artifact', src);
        const pieces = content.length > 50000 && (content.match(/!\[/g) || []).length <= 24 ? markdownPieces(content) : [content]; // the picture cap counts one render, so a file past it is drawn whole
        el.innerHTML = `<div class="prose prose-doc preview-pane-markdown artifact-viewer-markdown">${render(pieces[0])}</div>`;
        const markdown = el.firstElementChild, opts = { server, board: _lastOpts.board };
        const origin = _lastOpts.sourceNamed && server === _lastOpts.server ? server : null;
        const finish = () => {
            wireMarkdownDownloads(markdown, origin);
            highlightCodeIn(el);
            if (el.querySelector('pre')) importOnce('./chat_code_blocks.js').then(m => m.addCodeCopyButtons(el, '.artifact-viewer-markdown pre')).catch(() => {}); // chat's Copy and Wrap, with chat's hover rule (task #26900)
            linkArtifactRefsIn(el, { asWritten: true, server });
            importOnce('./artifact_sibling_links.js').then(m => { if (markdown.isConnected) return m.linkSiblings(markdown, { ...opts, filename: path, open: (hex, filename) => openArtifactViewer(hex, { ...opts, filename }) }); });
            importOnce('./preview_find.js').catch(() => {});
            return true;
        };
        if (pieces.length === 1) return void finish();
        markdown.setAttribute('aria-busy', 'true');
        return (async () => { // one piece a task, so a long file does not freeze the page (#27083)
            for (const piece of pieces.slice(1)) {
                await new Promise(r => setTimeout(r));
                if (el.firstElementChild !== markdown) return false; // another file or view took the body
                markdown.insertAdjacentHTML('beforeend', render(piece));
            }
            markdown.removeAttribute('aria-busy');
            return finish();
        })();
    } else {
        el.innerHTML = `<pre class="preview-pane-code artifact-viewer-text"><code>${escapeHtml(content)}</code></pre>`;
    }
}

function _build() {
    const d = document.createElement('div');
    d.id = 'artifact-viewer';
    d.className = 'modal artifact-viewer';
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'true');
    d.setAttribute('aria-labelledby', 'artifact-viewer-title');
    d.hidden = true;
    d.innerHTML = `<div class="modal-content dlg-flow artifact-viewer-content">
        <div class="artifact-viewer-opening-status" role="status">Loading…</div>
        <div class="artifact-viewer-header">
            <div class="artifact-viewer-titlewrap"><h2 id="artifact-viewer-title" class="artifact-viewer-title"></h2></div>
            <span class="artifact-viewer-chips"></span>
            <span class="artifact-viewer-actions"><button type="button" class="btn artifact-viewer-markup" hidden>Mark up</button></span><button type="button" class="btn btn-icon artifact-viewer-edit" aria-label="Edit" title="Edit" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg></button>
            <button type="button" class="btn btn-icon artifact-viewer-copytext" aria-label="Copy text" title="Copy text" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 15V6a2 2 0 012-2h8"/></svg></button>
            <button type="button" class="btn btn-icon artifact-viewer-fullscreen" aria-label="Full screen" aria-pressed="false" title="Full screen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/></svg></button>
            <span class="artifact-viewer-morewrap">
                <button type="button" class="btn btn-icon artifact-viewer-more" aria-haspopup="menu" aria-expanded="false" aria-controls="artifact-viewer-menu" aria-label="More actions" title="More actions">\u22ef</button>
                <div class="menu artifact-viewer-menu" id="artifact-viewer-menu" role="menu" aria-label="More actions" hidden>
                    <button type="button" class="menu-item artifact-viewer-info-item" role="menuitem">Info</button>
                    <button type="button" class="menu-item artifact-viewer-share-item" role="menuitem" hidden>Share</button>
                    <button type="button" class="menu-item artifact-viewer-edit-item" role="menuitem" hidden>Edit</button>
                    <button type="button" class="menu-item artifact-viewer-markup-item" role="menuitem" hidden>Mark up</button>
                    <button type="button" class="menu-item artifact-viewer-copytext-item" role="menuitem" hidden>Copy text</button>
                    <button type="button" class="menu-item artifact-viewer-copyid-item" role="menuitem" title="The id that stays the same across versions" hidden>Copy file ID</button>
                    <button type="button" class="menu-item artifact-viewer-copy-id" role="menuitem" title="The id of this version only">Copy version ID</button>
                    <button type="button" class="menu-item artifact-viewer-agent-item" role="menuitem" title="Copies a line to paste to an agent: this file and where in the docs to read">Copy for an agent</button>
                    <button type="button" class="menu-item artifact-viewer-scripts-item" role="menuitem" hidden>Allow scripts</button>
                    <button type="button" class="menu-item artifact-viewer-fullscreen-item" role="menuitem">Full screen</button>
                    <a class="menu-item artifact-viewer-newtab" role="menuitem" target="_blank" rel="noopener noreferrer" hidden>Open in new tab</a>
                    <a class="menu-item artifact-viewer-download" role="menuitem" rel="noopener noreferrer" download>Download</a>
                </div>
            </span>
            <span class="artifact-viewer-closewrap"><button type="button" class="btn btn-icon btn-quiet artifact-viewer-close" aria-label="Close" title="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></span>
        </div>
        <div class="artifact-viewer-trail" hidden><button type="button" class="btn artifact-viewer-back"></button></div>
        <p class="artifact-viewer-source" role="note" hidden></p>
        <div class="artifact-viewer-readers" hidden></div>
        <p class="artifact-edit-send-note" role="status" hidden></p>
        <div class="artifact-viewer-main"><div class="artifact-viewer-body"></div></div>
        <div class="artifact-viewer-metadata-status"></div>
        <div class="modal-actions modal-footer artifact-viewer-foot"><button type="button" class="btn btn-primary artifact-edit-send-action" hidden>Send to agent</button></div>
    </div>`;
    _fileNavigation = attachFileNavigation(d, openArtifactViewer);
    d._sharing = artifactSharing(d);
    _details = makeDetails({ panel: d.querySelector('.artifact-viewer-readers'), remember: false, hide: true }); // closed on every open of the viewer: one open Details no longer fills the next file's screen (#12725)
    { const toggleFocus = _details.button.focus.bind(_details.button); _details.button.focus = o => { toggleFocus(o); if (document.activeElement !== _details.button) d.querySelector('.artifact-viewer-more')?.focus(o); }; } // closed on a phone the button is out of the header: Hide details hands the keyboard to ⋯, where Details is (#15033) // a phone's Details is an item of the ⋯ menu (the header has no room for the button, #15033)
    _details.button.classList.add('artifact-viewer-details', 'btn', 'btn-icon', 'btn-quiet');
    _details.button.setAttribute('aria-label', 'Details'); _details.button.title = 'Details';
    _details.button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg>';
    d.querySelector('.artifact-viewer-titlewrap').append(_details.button);
    d.querySelector('.artifact-viewer-actions').before(_fileNavigation.row);
    d.querySelector('.artifact-viewer-fullscreen').after(d.querySelector('.artifact-viewer-sharewrap')); // the header reads: review buttons, zoom, fit, Share, ⋯ | × (task #24683, the Operator: the menu goes right of Share); ⋯ stays where the markup has it, before the close
    d.querySelector('.artifact-viewer-sharewrap').before(d.querySelector('.artifact-viewer-edit')); // Edit sits right before Share (task #25475, the Operator): zoom, fit, Edit, Share, ⋯ | ×
    { // a phone: Info and Share are items of the ⋯ menu, not buttons in the header (task #26218, the approved phone header); Share's own menu opens from the same button, kept out of sight under the header
        const share = d.querySelector('.artifact-viewer-share-item'), wrap = d.querySelector('.artifact-viewer-sharewrap');
        d.querySelector('.artifact-viewer-info-item').addEventListener('click', () => _details.button.click());
        share.hidden = wrap.hidden; new MutationObserver(() => { share.hidden = wrap.hidden; }).observe(wrap, { attributes: true, attributeFilter: ['hidden'] });
        share.addEventListener('click', () => importOnce('./menu_button.js').then(m => setTimeout(() => m.toggleMenu(wrap.querySelector('.artifact-share-button')), 0))); // after this click has reached the document, whose outside-click would close it
    }
    _meta = document.createElement('div'); _meta.className = 'artifact-viewer-meta'; _from = document.createElement('span'); _from.className = 'artifact-viewer-from'; _from.hidden = true; _lineEl = document.createElement('p'); _lineEl.className = 'artifact-viewer-versionline'; _lineEl.hidden = true; _meta.append(_from, _lineEl, _fileNavigation.helpWrap);
     // Details is a button in the header row, beside ⋯: where a person looks to close it (#12725) header row (#12223)
    // the HTML preview's banner is said once; after that a "Sandboxed" chip in the header says it, and a tap shows or hides the banner (#12224)
    for (const sel of ['.artifact-viewer-copytext', '.artifact-viewer-copytext-item']) d.querySelector(sel).addEventListener('click', e => { // Copy text (task #27554): the file's whole raw text; a text already read is copied in the press itself
        const btn = e.currentTarget, copy = pressCopy(_rawText);
        importOnce('./copied_note.js').then(m => m.showCopied(btn, copy));
    });
    d.querySelector('.artifact-viewer-copyid-item').addEventListener('click', e => { const id = e.currentTarget.dataset.fileId; copyFileId({ file_id: id }, showToast); }); // the menu closes itself on a choice // Copy file ID: the id alone; a failed copy says so (#14178)
    const chip = document.createElement('button'); chip.type = 'button'; chip.className = 'menu-item artifact-viewer-sandbox'; chip.hidden = true; chip.setAttribute('role', 'menuitem'); chip.setAttribute('aria-expanded', 'false');
    chip.textContent = 'Sandboxed'; // words only: the icon font is a subset and has no shield
    d.querySelector('.artifact-viewer-scripts-item').after(chip); // an item of the ⋯ menu, not a chip on the bar (#20715, the Operator): an HTML file's header is the one bar a Markdown file has, same controls, same order
    const onChip = document.createElement('span'); onChip.className = 'chip artifact-viewer-scriptson'; onChip.hidden = true; onChip.textContent = 'Scripts on'; // while this version's scripts run (#14783); the bar under the header holds Turn off
    d.querySelector('.artifact-viewer-chips').append(onChip);
    d.querySelector('.artifact-viewer-scripts-item').addEventListener('click', () => { const body = d.querySelector('.artifact-viewer-body'); (body.querySelector('.artifact-scripts-off') || body.querySelector('.artifact-scripts-ask'))?.click(); }); // the same two buttons as the preview's own: one path, one confirmation
    chip.addEventListener('click', () => { const note = d.querySelector('.artifact-linked-notice'); if (!note) return; note.hidden = !note.hidden; chip.setAttribute('aria-expanded', String(!note.hidden)); });
    d.querySelector('.artifact-viewer-download').addEventListener('click', e => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') showToast('Download started. It is saved in your Downloads folder.'); }); // a plain download says nothing on its own (#17676, walk 79)
    d.querySelector('.artifact-viewer-fullscreen').addEventListener('click', () => setFullScreen(d, !d.classList.contains('av-fullscreen'), true));
    d.querySelector('.artifact-viewer-fullscreen-item').addEventListener('click', () => setFullScreen(d, !d.classList.contains('av-fullscreen'), true));
    const more = d.querySelector('.artifact-viewer-more'), menu = d.querySelector('.artifact-viewer-menu');
    more.addEventListener('click', async (e) => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(more); });
    d.querySelector('.artifact-viewer-agent-item').addEventListener('click', () => { const hex = _hex, name = d.querySelector('.artifact-viewer-title')?.firstChild?.textContent || ''; importOnce('./agent_copy_button.js').then(m => m.copyForAgent('artifact', `Artifact${name ? ` \u201c${name.trim()}\u201d` : ''}: coral://artifacts/${hex}`)).catch(() => showToast('Could not copy', true)); }); // the robot's line (#15063): the viewer's header has no room for one more icon, so it is in the menu
    d.querySelector('.artifact-viewer-copy-id').addEventListener('click', () => { const hex = _hex; importOnce('./artifact_clipboard.js').then(m => m.copyArtifactId(hex)).catch(() => showToast('Could not copy the version ID', true)); });
    menu.addEventListener('click', async () => { (await importOnce('./menu_button.js')).closeMenus(); }); // a choice closes the menu
    // Mark up (#12367, the operator: "I don't see any way to markup the image in the window"): for a picture, the comment composer's drawing tool opens on the file's own image, and Done starts a comment on the file with the marked copy attached; the file itself is not changed
    const markUp = async () => {
        const gen = _gen, img = d.querySelector('.artifact-viewer-body .image-panes img');
        const say = async (text) => (await importOnce('./notifications.js')).showToast(text, true);
        if (!img || !img.src) return;
        try {
            const blob = await (await fetch(img.src)).blob();
            if (!['image/png', 'image/jpeg', 'image/webp'].includes(String(blob.type).toLowerCase())) { say('Only PNG, JPEG and WebP pictures can be marked up.'); return; }
            const { openMarkup } = await importOnce('./image_markup.js');
            const out = await openMarkup(blob);
            if (!out || gen !== _gen || d.hidden) return; // Cancel, or Done with no marks, or the viewer moved on
            const base = (visibleName(_lastOpts.filename) || 'picture').replace(/\.[^.]*$/, '').replace(/[^\w .-]/g, '').trim() || 'picture';
            if (!(await _comments.composeWithPicture(out, `${base}-marked.png`))) say('You can read the comments on this file but not write them.');
        } catch { say('The markup editor could not be opened.'); }
    };
    d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => b.addEventListener('click', () => startMarkdownEdit(d)));
    d.querySelector('.artifact-edit-send-action').addEventListener('click', () => startEditSend(d));
    d.querySelector('.artifact-viewer-markup').addEventListener('click', markUp); d.querySelector('.artifact-viewer-markup-item').addEventListener('click', markUp);
    d.querySelector('.artifact-viewer-back').addEventListener('click', backInViewer);
    d.addEventListener('click', (e) => { if (e.target === d) closeArtifactViewer(); });
    d.querySelector('.artifact-viewer-close').addEventListener('click', closeArtifactViewer);
    // Opening reads stay quiet behind the dialog; deliberate review actions
    // may update the Inbox immediately, before this viewer closes.
    const releaseReadHold = () => { delete d.dataset.holdInboxRead; };
    d.addEventListener('click', releaseReadHold, true); d.addEventListener('keydown', releaseReadHold, true);
    // A Coral artifact linked inside the shown file opens here too (the strict renderer keeps
    // only web, mailto and coral://artifacts links, #3540).
    d.querySelector('.artifact-viewer-body').addEventListener('click', (e) => {
        const a = e.target.closest && e.target.closest('a.mb-artifact-ref[data-artifact], a[href^="coral://artifacts/"]');
        if (!a || e.defaultPrevented || e.button !== 0 || (!globalThis.__CORAL_APP__ && (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey))) return;
        const raw = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i.exec(a.getAttribute('href'));
        const hex = a.dataset.artifact || raw?.[1];
        if (!/^[a-f0-9]{64}$/i.test(hex || '')) return;
        e.preventDefault();
        // The file cannot choose another computer through a data attribute. The sanitized
        // document's own artifact links inherit the frozen source and attribution.
        followLink(d, hex.toLowerCase(), { server: _lastOpts.server, board: _lastOpts.board, sourceNamed: _lastOpts.sourceNamed, onClose: _lastOpts.onClose, filename: a.textContent.trim() });
    });
    setDialogHide(d, () => escapeViewer()); // modal_chrome's Escape (with the focus anywhere on the page) closes it through its own close, not by display:none, which left it open and every later open a no-op (#12290)
    d.addEventListener('keydown', (e) => {
        // Stop here: the page-wide Escape handler (modal_chrome) would also close a modal under the viewer.
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); escapeViewer(); }
        else if (e.key === 'Tab') trapTab(d, e);
    });
    keepFragmentsInside(d.querySelector('.artifact-viewer-body'));
    window.addEventListener('resize', () => { if (!d.hidden) syncTitleExpand(d); });
    // Mark up is for a picture, and for someone who can write a comment on it: a view-only viewer (through the Hub) or a locked file does not see it (#12394)
    let _isPicture = false, _canWrite = false;
    const syncMarkUp = () => { d.querySelector('.artifact-viewer-markup').hidden = d.querySelector('.artifact-viewer-markup-item').hidden = !(_isPicture && _canWrite); };
    d._markUp = { picture: on => { _isPicture = on; syncMarkUp(); }, write: on => { _canWrite = on; syncMarkUp(); } };
    d.layoutMark = (name, on) => { if (d._held?.has(name)) d._held.set(name, !!on); else setMark(d, name, on); }; // how the readers set a shape mark: while the window opens, an answer waits for the others (holdLayout)
    for (const type of ['pointerdown', 'click', 'keydown']) d.addEventListener(type, e => { if (d._held && e.target.closest?.('.ac-toggle, .ac-resizer')) releaseLayout(d, true); }, true); // the person reaching for Comments or the column's handle ends the hold at once, before the press acts (task #27032)
    _comments = attachComments(d, d.querySelector('.artifact-viewer-body'), d.querySelector('.artifact-viewer-main'), { inlineWhole: true, shown: () => !d.hidden && !_editor, hint: () => 'To approve, use Approve on the file: writing here does not approve it.', hintOn: () => !!d.dataset.reviewPending, readOnly: () => _lastOpts.sourceNamed === false, uploader: () => _lastOpts.uploader, onCanWrite: ok => d._markUp.write(ok), preferenceKey: () => _layoutType ? 'coral-artifact-comments:' + _layoutType : null });
    attachArtifactZoom(d);
    _versions = attachVersions(d, {
        aka: (was, now) => { const t = d.querySelector('.artifact-viewer-title'); t.querySelector('.artifact-viewer-aka')?.remove(); const words = [was && `was ${was}`, now && `now ${now}`].filter(Boolean).join(' · '); if (words) t.append(Object.assign(document.createElement('span'), { className: 'artifact-viewer-aka', textContent: ` · ${words}` })); },
        version: n => { const t = d.querySelector('.artifact-viewer-title'); t.querySelector('.artifact-viewer-version')?.remove(); if (n > 1) t.append(Object.assign(document.createElement('span'), { className: 'artifact-viewer-version', textContent: ` · version ${n}` })); }, // Coral numbers the versions: the name is the agent's (#11865)
        body: () => d.querySelector('.artifact-viewer-body'),
        show: (row) => openArtifactViewer(row.digest, { ..._lastOpts, filename: row.name || _lastOpts.filename, mediaType: row.media_type, createdAt: row.at, switched: true }),
        reload: () => openArtifactViewer(_hex, { ..._lastOpts, switched: false }),
        wantLatest: () => { const w = !!_lastOpts.openLatest; if (w) _lastOpts = { ..._lastOpts, openLatest: false }; return w; }, // a Needs you row opens the NEWEST version of its file, once (#15197: a row opened v1 though v2 existed)
        line: (row) => { _barLine = row && row.file_id && row.version_line ? { hex: row.digest, fileId: row.file_id, versionLine: row.version_line } : null; if (_dialog) { paintLine(_dialog); paintSnapshot(_dialog, row?.at || _lastOpts.createdAt); } },
        sheetOpen: () => _comments.sheetOpen(),
        setSheet: (open) => _comments.setSheet(open),
    });
    _vchg = attachVersionChanges(d, { rows: () => _versions.rows(), hex: () => _hex, server: () => _lastOpts.server, name: () => _lastOpts.filename, mediaType: () => _lastOpts.mediaType, body: () => d.querySelector('.artifact-viewer-body'), show: row => openArtifactViewer(row.digest, { ..._lastOpts, filename: row.name || _lastOpts.filename, mediaType: row.media_type, createdAt: row.at, switched: true }), reload: () => openArtifactViewer(_hex, { ..._lastOpts, switched: true }) });
    _review = attachReview(d, { closeWindow: () => closeArtifactViewer({ confirmed: true }), reviewTargets: () => _comments?.reviewTargets(), reload: hex => openArtifactViewer(hex || _hex, { ..._lastOpts, createdAt: hex && hex !== _hex ? '' : _lastOpts.createdAt, switched: true }) });
    // On a phone Request changes and Approve sit in the bottom bar, and Comments sits by the ⋯ button (two thin rows above the file, #12226); on a computer they are on the header row
    const phone = matchMedia('(max-width: 768px)'), dock = () => {
        const q = x => d.querySelector(x), foot = q('.artifact-viewer-foot'), actions = q('.artifact-viewer-actions'), chips = q('.artifact-viewer-chips');
        const guideDismiss = q('.artifact-guide-dismiss'), approve = q('.artifact-review-approve'), changes = q('.artifact-review-changes'), toggle = q('.ac-toggle');
        if (phone.matches) { foot.prepend(...[changes, approve, guideDismiss].filter(Boolean)); if (toggle) { if (d.hasAttribute('data-document-review') && d.classList.contains('av-draft-document')) q('.artifact-viewer-sharewrap').after(toggle); else q('.artifact-viewer-header').insertBefore(toggle, q('.artifact-viewer-edit')); } } // Comments before Edit and Share: Edit stays right of Comments and left of Share, Share and ⋯ side by side (tasks #24683, #25475); a document review draws its message icon right of Share, so Tab meets it there too (task #26961)
        else { if (toggle) q('.artifact-viewer-sharewrap').after(toggle); actions.append(...[changes, approve, guideDismiss].filter(Boolean)); }
    };
    dock(); phone.addEventListener('change', dock); d.addEventListener('av-review-layout', dock);
    // Back or Forward changes the page under the viewer (#3532 routes): close it with the page.
    window.addEventListener('popstate', () => { if (!_overlay) closeArtifactViewer(); }); // on a phone the viewer has its own history entry (overlay_history.js)
    document.body.appendChild(d);
    return d;
}

/** The sandboxed HTML preview's banner: shown the first time, then the ⋯ menu's Sandboxed item says it (its tooltip is the explanation, a choice shows or hides the banner). */
/** The "Scripts on" chip and the ⋯ menu's Allow scripts / Turn off scripts follow what the preview shows (#14783): scripts running (the bar), or offered (the button), or neither (any other file). */
function syncScripts(d, body) {
    const running = !!body.querySelector('.artifact-scripts-bar'), offered = !!body.querySelector('.artifact-scripts-ask');
    d.querySelector('.artifact-viewer-scriptson').hidden = !running;
    const item = d.querySelector('.artifact-viewer-scripts-item');
    item.hidden = !running && !offered;
    item.textContent = running ? 'Turn off scripts' : 'Allow scripts';
}
function syncSandbox(d, body) {
    const note = body.querySelector('.artifact-linked-notice'), chip = d.querySelector('.artifact-viewer-sandbox');
    chip.hidden = !note;
    if (!note) return;
    if (note.dataset.sandboxSynced) return; // said once per banner: the first show would otherwise hide its own banner on the second call
    note.dataset.sandboxSynced = '1';
    note.id = 'artifact-sandbox-note'; chip.setAttribute('aria-controls', note.id); chip.title = note.textContent;
    const seen = browserLocal.get('coral-sandbox-note') === '1';
    note.hidden = seen; chip.setAttribute('aria-expanded', String(!seen));
    if (!seen) browserLocal.set('coral-sandbox-note', '1');
}

function stopEditSend() { _editSend?.close(); _editSend = null; _sendOpening = false; }
async function offerEditSend(d, hex, opts, gen) {
    const signal = _abort?.signal;
    try {
        const [api, contextApi] = await Promise.all([importOnce('./artifact_edit_send_api.js'), importOnce('./artifact_markdown_api.js')]);
        if (gen !== _gen || d.hidden) return;
        const context = contextApi.editContext(opts.server, opts.board, hex);
        const capability = await api.editSendCapability(context, { signal });
        if (gen !== _gen || d.hidden) return;
        _sendCapability = capability && opts.sourceNamed ? { context, capability } : null;
        d.querySelector('.artifact-edit-send-action').hidden = !_sendCapability;
        const note = d.querySelector('.artifact-edit-send-note');
        if (_sendCapability) { note.textContent = `Your edit is saved (v${capability.base_version} → v${capability.version}). Sending to an agent is a separate step.`; note.hidden = false; }
    } catch { /* older or unauthorized server: no Send action */ }
}
async function startEditSend(d) {
    const granted = _sendCapability; if (!granted || _editor || _editOpening || _editSend || _sendOpening) return;
    const gen = _gen, button = d.querySelector('.artifact-edit-send-action'); _sendOpening = true; button.disabled = true;
    d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => { b.disabled = true; });
    try {
        const module = await importOnce('./artifact_edit_send.js'); if (gen !== _gen || d.hidden || _editor) return;
        _editSend = module.openEditSend({ context: granted.context, filename: _lastOpts.filename,
            onClose: () => { if (gen !== _gen) return; _editSend = null; button.disabled = false; d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => { b.disabled = false; }); if (!d.hidden) button.focus(); },
            onSent: () => { if (gen !== _gen) return; d.querySelector('.artifact-edit-send-note').textContent = 'This edit has been sent. Agents can reply in its comment thread.'; importOnce('./artifacts_feed.js').then(m => m.invalidateArtifacts(granted.context.key)).catch(() => {}); },
            onThread: id => { if (gen === _gen && !d.hidden) _comments.showThread(id); },
        });
    } catch (error) { if (gen !== _gen) return; const note = d.querySelector('.artifact-edit-send-note'); note.hidden = false; note.textContent = error.message || 'The recipient picker could not be opened.'; }
    finally { if (gen === _gen) { _sendOpening = false; if (!_editSend) { button.disabled = false; d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => { b.disabled = false; }); } } }
}

function stopMarkdownEdit() {
    _editAbort?.abort(); _editAbort = null; _editOpening = false; _editor?.destroy(); _editor = null;
}
async function offerMarkdownEdit(d, hex, opts, gen) {
    const button = d.querySelector('.artifact-viewer-edit'), item = d.querySelector('.artifact-viewer-edit-item'); button.hidden = item.hidden = true;
    try {
        const api = await importOnce('./artifact_markdown_api.js');
        const context = api.editContext(opts.server, opts.board, hex);
        const capability = await api.editCapability(context, { signal: _abort?.signal });
        if (gen !== _gen || d.hidden || _editor) return;
        _editCapability = capability && opts.sourceNamed ? { context, capability } : null; button.hidden = item.hidden = !_editCapability;
    } catch { /* no owner capability, no Edit button */ }
}
async function startMarkdownEdit(d) {
    const granted = _editCapability; if (!granted || _editor || _editOpening || _editSend || _sendOpening) return;
    const commentDraft = d.querySelector('.ac-composer:not([data-idle-whole])');
    if (commentDraft) { _comments.setSheet(true); commentDraft.querySelector('textarea')?.focus(); importOnce('./notifications.js').then(n => n.showToast('Send or cancel your comment before editing this document.', true)).catch(() => {}); return; }
    const gen = _gen, button = d.querySelector('.artifact-viewer-edit'); _editOpening = true; d.querySelector('.artifact-edit-send-action').disabled = true;
    d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => { b.disabled = true; }); editName(button, 'Opening editor…'); _editAbort?.abort(); _editAbort = new AbortController();
    try {
        const api = await importOnce('./artifact_markdown_api.js');
        const source = await api.readEditSource(granted.context, { signal: _editAbort.signal });
        const module = await importOnce('./artifact_markdown_editor.js');
        if (gen !== _gen || d.hidden) return;
        const commentsWereOpen = _comments.sheetOpen(); _comments.setSheet(false);
        const restore = (base = granted.context.hex) => { stopMarkdownEdit(); if (gen === _gen && !d.hidden) { if (base !== granted.context.hex) openArtifactViewer(base, { ..._lastOpts, createdAt: '', switched: false }); else { const preview = source.replace(/^\ufeff/, ''); drawText(d.querySelector('.artifact-viewer-body'), preview, 'artifact.md', granted.context.server); } _comments.setSheet(commentsWereOpen); } };
        _editor = module.createMarkdownEditor({ body: d.querySelector('.artifact-viewer-body'), footer: d.querySelector('.artifact-viewer-foot'), dialog: d, context: granted.context, source,
            onExit: restore,
            onSaved: saved => { if (gen !== _gen) return; importOnce('./artifacts_feed.js').then(m => m.invalidateArtifacts(granted.context.key, { previous: granted.context.hex, digest: saved.digest })).catch(() => {}); openArtifactViewer(saved.digest, { ..._lastOpts, filename: saved.name || _lastOpts.filename, createdAt: saved.created_at || saved.at || '', switched: false, editSaved: true }); },
        });
    } catch (error) {
        if (gen !== _gen || error.name === 'AbortError') return;
        const note = document.createElement('p'); note.className = 'field-error'; note.setAttribute('role', 'alert'); note.textContent = error.message || 'The editor could not be opened.'; d.querySelector('.artifact-viewer-body').prepend(note);
    } finally { if (gen === _gen) { _editOpening = false; d.querySelector('.artifact-edit-send-action').disabled = !!_editSend || _sendOpening; d.querySelectorAll('.artifact-viewer-edit,.artifact-viewer-edit-item').forEach(b => { b.disabled = false; }); editName(button, 'Edit'); } }
}

function captureBoard(opts) {
    return { ...opts, board: Object.hasOwn(opts, 'board') ? opts.board : normServer(contextServer()) === opts.server ? (commentBoard(opts) || '') : '' };
}
function openAfterInventory(hex, opts, intent) {
    let timer;
    const cancel = () => { if (intent === _openIntent) _openIntent++; };
    window.addEventListener('popstate', cancel);
    document.addEventListener('coral:route-changed', cancel);
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The computer list is still loading. Please try opening the file again.')), 10000); }); // bounded startup wait; never polls or probes an unknown computer
    showToast('Loading computers before opening the file…');
    Promise.race([loadArtifactInventory(), timeout]).then(() => {
        if (intent !== _openIntent) return;
        if (openArtifactViewer(hex, opts) === false) opts.onClose?.();
    }).catch(error => { if (intent === _openIntent) { showToast(error.message, true); opts.onClose?.(); } }).finally(() => { clearTimeout(timer); window.removeEventListener('popstate', cancel); document.removeEventListener('coral:route-changed', cancel); });
}
/** The file id and version line of the version SHOWN now: the bar's, from the server's list of versions, else the one a caller gave for exactly this hex; never a line that belongs to another version (#14178). */
function shownLine() {
    if (_barLine && _barLine.hex === _hex) return _barLine;
    // a caller's line is for the hex it was given for: a version switch or a save spreads the options onto ANOTHER hex (the line stays with the first)
    if (_line && _line.hex === _hex) return _line;
    return null;
}
/** The description, the version line and the file keys help sit in Details, which exists while one of them has something to say (#19771). */
function syncMeta() {
    const any = !_from.hidden || !_lineEl.hidden || _fileNavigation.shown;
    if (any) { if (_meta.parentNode !== _details.panel) _details.add(_meta); } else if (_meta.parentNode === _details.panel) _details.remove(_meta);
}
/** Draw the version line in the header and in Details (with its Copy file ID button), or clear both when the shown version has none. */
function paintLine(d) {
    const L = shownLine();
    const text = L ? versionLineOf({ file_id: L.fileId, version_line: L.versionLine }) : ''; // hidden characters of the name are written out by versionLineOf
    const head = _lineEl;
    head.textContent = text; head.hidden = !text; syncMeta(); // the file id is in Details, not here (#15142); no tooltip repeating the text (title_repeats_census)
    const copyItem = d.querySelector('.artifact-viewer-copyid-item'); // Copy file ID is always reachable from the ⋯ menu: a file id and line never add a Details button of their own (#14178: it joined row one on a phone)
    copyItem.hidden = !text; copyItem.dataset.fileId = text ? L.fileId : '';
    if (!text) { if (_lineChip) _lineChip.hidden = true; return; }
    if (!_lineChip) {
        const chip = document.createElement('span'); chip.className = 'chip detail-chip artifact-viewer-fileid';
        const label = document.createElement('span'); label.className = 'artifact-viewer-fileid-text';
        const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'dt-link detail-chip-link'; copy.textContent = 'Copy file ID';
        copy.addEventListener('click', () => { copyFileId({ file_id: chip.dataset.fileId }, showToast); });
        chip.append(label, ' ', copy);
        const wrap = document.createElement('div'); wrap.className = 'detail-chips'; wrap.append(chip);
        if (_details.button.hidden) _details.panel.append(wrap); // nothing else is in Details: the chip waits in the closed panel, and shows if something else (a goal, a task, who can read) makes the button appear
        else _details.add(wrap);
        _lineChip = chip;
    }
    _lineChip.dataset.fileId = L.fileId; _lineChip.firstChild.textContent = markHidden(L.versionLine.slice(0, 300), { strict: true }); _lineChip.hidden = false;
}
/** Open the artifact `hex` (64 lowercase hex). opts: { server, filename, mediaType }. */
/** The viewer's name when it is cut: a button that opens it whole, only while it is cut or open (#13979). */
function focusViewerClose(d, gen) {
    if (gen === _gen && !d.hidden && !d.contains(document.activeElement)) d.querySelector('.artifact-viewer-close').focus({ preventScroll: true });
}

function syncTitleExpand(d) {
    const t = d.querySelector('.artifact-viewer-title'), n = t.querySelector('.artifact-viewer-title-name');
    if (!n) return;
    if (!n._wired) {
        n._wired = true;
        const flip = () => { const on = !t.classList.contains('is-open'); t.classList.toggle('is-open', on); n.setAttribute('aria-expanded', String(on)); };
        n.addEventListener('click', () => { if (n.getAttribute('role') === 'button') flip(); });
        n.addEventListener('keydown', e => { if (n.getAttribute('role') === 'button' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); flip(); } });
    }
    if (!d._titleSizeObserver) {
        d._titleSizeObserver = new ResizeObserver(() => updateTitleExpand(d));
        d._titleSizeObserver.observe(t);
        d._titleSizeObserver.observe(n);
    }
    // Re-observing requests delivery after layout, even when new words fit the same box.
    d._titleSizeObserver.unobserve(n);
    d._titleSizeObserver.observe(n);
}

function updateTitleExpand(d) {
    if (d.hidden) return;
    if (d._focusCloseGen === _gen) {
        delete d._focusCloseGen;
        if (!d.contains(document.activeElement)) d.querySelector('.artifact-viewer-close').focus({ preventScroll: true });
    }
    const t = d.querySelector('.artifact-viewer-title'), n = t.querySelector('.artifact-viewer-title-name');
    if (!n) return;
    // The phone target clips its own text; the heading can fit while the name still overflows.
    const cut = t.classList.contains('is-open') || t.scrollWidth > t.clientWidth + 1 || n.scrollWidth > n.clientWidth + 1;
    if (cut) { n.tabIndex = 0; n.setAttribute('role', 'button'); n.setAttribute('aria-expanded', String(t.classList.contains('is-open'))); n.setAttribute('aria-label', n.textContent); }
    else { n.removeAttribute('tabindex'); n.removeAttribute('role'); n.removeAttribute('aria-expanded'); n.removeAttribute('aria-label'); }
}

/** The body holds the version being opened, not the one before it (#15636): while its content is on the way the dialog says so (data-content-pending), the review bar holds Approve and the version bar does not count the file as opened. */
function setContentPending(d, on) { d.dataset.contentPending = on ? '1' : ''; d.dispatchEvent(new CustomEvent('av-content')); }

export function openArtifactViewer(hex, opts = {}) {
    const intent = ++_openIntent;
    hex = String(hex || '').toLowerCase();
    if (!HEX_RE.test(hex)) return false;
    try { opts = resolveArtifactSource(opts); }
    catch (error) {
        if (error.code === 'artifact_inventory_pending') { openAfterInventory(hex, captureBoard(error.source), intent); return true; }
        showToast(error.message, true); return false;
    }
    // Also capture the team now: an async reply or a later version must not borrow
    // whichever team the person selects while this viewer remains open.
    opts = captureBoard(opts);
    if (_editor?.beforeLeave(() => openArtifactViewer(hex, opts))) return false;
    if (_editSend?.beforeLeave()) return false;
    stopEditSend(); stopMarkdownEdit();
    const d = _dialog || (_dialog = _build());
    if (d.hidden) _returnFocus = captureRowReturn();
    d.style.display = ''; // display-ok: clears an inline display:none an older page-wide Escape set; the viewer shows and hides with `hidden`
    _abort?.abort();
    _abort = new AbortController();
    const gen = ++_gen;
    if (opts.trailFrom) { // a step into a linked file: the document stays on the trail, and the browser's Back is the way back on a computer too
        const e = opts.trailFrom; _trail.push(e);
        if (!_overlay) _overlay = pushOverlay(viewerPopped); // a computer's viewer has no history entry of its own: the browser's Back must land on one of ours, not on the router's page
        if (!_trailOverlay) _trailOverlay = pushOverlay(trailPopped);
    } else if (opts.trailBack) { _trail.pop(); if (!_trail.length && _trailOverlay) { const id = _trailOverlay; _trailOverlay = 0; popOverlay(id); } }
    else if (!opts.keepTrail) leaveTrail();
    _restore = opts.trailBack ? opts.restoreScroll : null;
    opts = { ...opts, trailFrom: undefined, trailBack: undefined, restoreScroll: undefined, keepTrail: _trail.length > 0 || undefined };
    showTrail(d);
    opts = { ...opts, lineHex: opts.lineHex || hex }; // the hex a caller's file id and line were given for: a version switch or a save spreads these opts onto ANOTHER hex, and the line must stay with its own (#14178)
    _hex = hex; _lastOpts = opts;
    _fileNavigation(opts);
    _barLine = null; // before the bar is opened below: it may draw at once and tell the version it shows, and that line must survive the rest of this open
    _sendCapability = null; const sendButton = d.querySelector('.artifact-edit-send-action'); sendButton.hidden = true; sendButton.disabled = false; const sendNote = d.querySelector('.artifact-edit-send-note'); sendNote.hidden = !opts.editSaved; sendNote.textContent = opts.editSaved ? 'Saved as a new version. Nothing was sent to an agent automatically.' : '';
    _rawText = null; d.querySelector('.artifact-viewer-copytext').hidden = d.querySelector('.artifact-viewer-copytext-item').hidden = true; // until the renderer says the file is text
    _editCapability = null; const editButton = d.querySelector('.artifact-viewer-edit'); editButton.hidden = true; d.querySelector('.artifact-viewer-edit-item').hidden = true; d.querySelector('.artifact-viewer-edit-item').disabled = false; editButton.disabled = false; editName(editButton, 'Edit');
    _layoutType = null;
    holdLayout(d, opts); // before the readers below clear what the last file had
    { const type = layoutType(opts); setFullScreen(d, !!type && browserLocal.get('coral-artifact-fullscreen:' + type) === 'true'); } // the type's remembered full screen from the first frame; typeResolved confirms it
    d.querySelector('.artifact-viewer-fullscreen').disabled = true;
    // renderArtifact owns the read marker; opening must not start it twice.
    const url = serverUrl(artifactPath(hex), opts.server);
    const title = d.querySelector('.artifact-viewer-title');
    title.textContent = visibleName(opts.filename) || 'Artifact'; // the uploader's text, without what hides or reorders it (Security on #220)
    // A long name is cut with an ellipsis (#13979): the heading keeps its text; a name that is cut holds a button (focusable, aria-expanded, Enter, Space, a tap or a click) that shows it whole. A name that fits has no extra Tab stop.
    const nameEl = document.createElement('span'); nameEl.className = 'artifact-viewer-title-name'; nameEl.textContent = title.textContent; title.replaceChildren(nameEl); title.title = nameEl.textContent; title.classList.remove('is-open');
    const fromLine = _from; fromLine.textContent = visibleName(opts.from) || ''; fromLine.hidden = !fromLine.textContent; d.querySelector('.artifact-viewer-sandbox').hidden = true; d._markUp.picture(false); d._markUp.write(false); // who uploaded a file opened for review (#11456), as text
    const sourceNote = d.querySelector('.artifact-viewer-source'); sourceNote.hidden = !!opts.sourceNamed; sourceNote.textContent = '';
    if (!opts.sourceNamed) { const computer = (state.servers || []).find(s => s.id === opts.server), name = opts.server === 'local' ? 'this computer' : (computer?.label || computer?.name || opts.server); sourceNote.textContent = `Viewing from ${markHidden(name, { strict: true })}. Source inferred; read only.`; }
    const dl = d.querySelector('.artifact-viewer-download');
    const newTab = d.querySelector('.artifact-viewer-newtab');
    newTab.hidden = true; newTab.removeAttribute('href');
    const sharingReady = d._sharing.open(hex, opts);
    d.layoutMark('is-image', false);
    dl.href = url;
    dl.hidden = false; // a manifest may have hidden it (below): this artifact is not that one
    // No address until the artifact's kind is known (#9941): a manifest's own link would save its .json, and an early click on this one would. typeKnown (below) gives it its address.
    dl.removeAttribute('href'); dl.setAttribute('aria-disabled', 'true');
    // An empty download attribute keeps the stored file's own name (Content-Disposition), not the link's label.
    dl.setAttribute('download', '');
    // Through Coral Hub a link can't navigate to /api/remote/...: the bytes are fetched and saved (artifact_download.js).
    dl.onclick = isCloud() ? (e) => { e.preventDefault(); if (dl.getAttribute('aria-disabled') === 'true') return; downloadArtifact(url, sanitizeDownloadName(opts.filename || 'artifact')).catch(err => { title.textContent = err.message; }); } : null;
    const body = d.querySelector('.artifact-viewer-body');
    const wasOpen = !d.hidden, prepareOpening = !wasOpen;
    if (!wasOpen || !opts.switched) d.dataset.holdInboxRead = '1';
    // An existing version toolbar keeps its focus during File/Changes or version
    // switches. Only a new opening needs the hidden preparation stage.
    d.querySelectorAll('.av-toolbar-placeholder').forEach(el => el.remove());
    d.querySelectorAll('[data-toolbar-wait], [data-toolbar-slot]').forEach(el => { el.removeAttribute('data-toolbar-wait'); el.removeAttribute('data-toolbar-slot'); });
    d.classList.toggle('av-opening', prepareOpening); d.classList.toggle('av-toolbar-pending', prepareOpening); d.classList.remove('av-opening-wait'); d.setAttribute('aria-busy', 'true');
    let toolbarPrepared;
    const toolbarReady = new Promise(resolve => { toolbarPrepared = resolve; });
    const waiting = setTimeout(() => { toolbarPrepared(); if (prepareOpening && gen === _gen && !d.hidden) { d.classList.add('av-opening-wait'); focusViewerClose(d, gen); } }, 150);
    body.replaceChildren(Object.assign(document.createElement('div'), { className: 'inline-preview-loading', textContent: 'Loading...' })); // the title, the version and the review target are the new version's: the old text does not stay under them while the new bytes arrive (#15636)
    setContentPending(d, true);
    if (d._sandboxObserver) d._sandboxObserver.disconnect();
    d._sandboxObserver = new MutationObserver(() => { if (body.querySelector('.artifact-linked-notice:not([data-sandbox-synced])')) syncSandbox(d, body); });
    d._sandboxObserver.observe(body, { childList: true, subtree: true }); // the banner and the header's Sandboxed chip appear together, not when the whole render ends: before, a slow render showed the banner (or flashed it for a viewer who had seen it) with no chip (#14988)
    if (!d._sandboxRedraw) { d._sandboxRedraw = true; body.addEventListener('coral-preview-redrawn', () => { syncSandbox(d, body); syncScripts(d, body); }); } // scripts turned on or off (#14730) change which banner is there
    if (typeof opts.onClose === 'function') _onClose = opts.onClose;
    else if (!wasOpen) _onClose = null;
    d.hidden = false;
    importOnce('./preview_pane.js').then(m => { if (m.closeArtifactTab) m.closeArtifactTab(hex); }).catch(() => {}); // one view: the preview pane's tab for the same artifact closes when the full viewer opens (#16737)
    syncTitleExpand(d);
    if (!wasOpen && isPhoneLayout()) document.querySelectorAll('#toast-host > .toast:not(.error):not(.has-action)').forEach(t => t.remove()); // a plain toast was announced and sat over the viewer's header and versions at the top of a phone (#11621)
    if (!wasOpen) importOnce('./overlay_hold.js').catch(() => {}); // a page write right after the viewer gives its entry back ("Open the computer") waits for that Back (task #25903)
    if (!wasOpen && !_overlay) _overlay = pushOverlay(viewerPopped); // Back closes it (above a phone's preview full screen, under its comments sheet), on a computer too: Back is one step, not the viewer and the page under it (task #25903)
    _review.keepWords(); // first: words carried from the comment box into What should change? go back to it
    const commentsReady = _comments.open(hex, opts.server, opts.board, true, /^(text\/|image\/)/.test(layoutType(opts) || '')); // true: the comments of earlier versions of a series too (the server answers the plain list for an artifact in none)
    // Only this open shares a row. A switch, retry or later decision reads its own team again.
    const opening = opts.board && opts.sourceNamed ? openingReview(identityKey(opts.server, opts.board), hex) : null;
    const standalone = Promise.resolve(opening).then(standaloneShare, () => false);
    const versionsReady = _versions.open(hex, opts.server, { switched: !!opts.switched, board: opts.board || '', standalone });
    const reviewReady = _review.open(hex, { ...opts, opening });
    // Use the opening's existing 150 ms preparation window to settle toolbar
    // controls before revealing fast content. Slow metadata never holds the file.
    Promise.allSettled([commentsReady, versionsReady, reviewReady, sharingReady]).then(toolbarPrepared);
    // "Who can read this", for the Operator (the owner through Coral Hub): drawn only when the machine answers it; anyone else sees nothing.
    _details.clear();
    paintSnapshot(d, opts.createdAt);
    // The goal and the task the file serves, behind Details as chips in one wrapped row (#12725; #12025, #11751): the goal's chip is the link back to it (one click closes the viewer and opens the goal's page); the viewer's header is one line
    const chips = document.createElement('div'); chips.className = 'detail-chips';
    if (opts.goal && opts.goalId && opts.goalTeam) {
        const wrap = document.createElement('span'); wrap.className = 'artifact-viewer-goal chip detail-chip';
        const link = document.createElement('button'); link.type = 'button'; link.className = 'dt-link detail-chip-link';
        link.textContent = markHidden(opts.goal, { strict: true }); wrap.title = link.textContent;
        const team = String(opts.goalTeam), goalId = String(opts.goalId);
        link.addEventListener('click', () => {
          const leave = async () => {
            // a phone's viewer has its own history entry: closing it goes Back, and that lands after the click: the goal's page is opened once it has, or the Back would undo it
            const settled = _overlay ? new Promise(res => { window.addEventListener('popstate', () => res(), { once: true }); setTimeout(res, 600); }) : Promise.resolve();
            closeArtifactViewer({ confirmed: true }); await settled;
            importOnce('./nav.js').then(n => n.go({ view: 'inbox-goals', sub: 'goals', id: team, item: goalId })).catch(() => {});
          };
          if (!_editor?.beforeLeave(leave)) leave();
        });
        wrap.append('Goal: ', link); chips.append(wrap);
    } else if (opts.goal) { const g = document.createElement('span'); g.className = 'chip detail-chip'; g.textContent = `Goal: ${markHidden(opts.goal, { strict: true })}`; g.title = g.textContent; chips.append(g); }
    if (opts.task) { const t = document.createElement('span'); t.className = 'chip detail-chip'; t.textContent = `Task: ${markHidden(opts.task, { strict: true })}`; t.title = t.textContent; chips.append(t); }
    if (chips.children.length) _details.add(chips);
    _lineChip = null;
    // Every open sets the line afresh: a caller's valid id and line (bound to its hex, computer and team), else NONE. An earlier open's line never survives into one that carries none (the same digest from another team, a plain reopen).
    _line = !opts.openLatest && fileIdOf({ file_id: opts.fileId }) && opts.versionLine ? { hex: opts.lineHex, fileId: opts.fileId, versionLine: opts.versionLine } : null; // openLatest: the caller's line is for the row's version, not the newest; the bar will set _barLine with the shown version's line (#16737)
    paintLine(d); syncMeta();
    const readersReady = readersAllowed(hex, opts.server).then(ok => { if (ok && gen === _gen && !d.hidden) { _details.add(readersBlock(hex, opts.server, _details)); if (opts.sourceNamed) _details.add(privateBlock(hex, opts.server, _details)); _details.add(dropboxBlock(hex, opts.server, _details)); } }).catch(() => {});
    // Focus moves once the prepared document and toolbar are visible.

    const scrollBack = _restore; _restore = null; // the scroll of the document we came Back to
    let textDrawn = null; // settles when a long file's last piece is drawn
    let textShown = false; // the strict text view drew it: comments can point into it. Anything else (a frame, a picture, a PDF, a table, a video, a download) takes whole-document comments (#11444).
    const contentReady = Promise.resolve(renderArtifact(body, `coral://artifacts/${hex}`, { server: opts.server, board: opts.board, sourceNamed: opts.sourceNamed, filename: opts.filename, mediaType: opts.mediaType, scripts: true, quietLoading: true }, {
        signal: _abort.signal, opening, standalone,
        isStale: () => gen !== _gen || d.hidden,
        opened: async () => { if (opts.sourceNamed && !await standalone && gen === _gen && !d.hidden) importOnce('./inbox_reviews.js').then(m => m.recordOpenedVersion(hex, { server: opts.server, board: opts.board })).catch(() => {}); },
        typeResolved: metadata => {
            if (gen !== _gen || d.hidden) return;
            _layoutType = layoutType(metadata) || layoutType(opts) || 'application/octet-stream';
            setFullScreen(d, browserLocal.get('coral-artifact-fullscreen:' + _layoutType) === 'true');
            d.querySelector('.artifact-viewer-fullscreen').disabled = false;
        },
        renderContent: (el, content, path, server) => {
            textShown = true;
            textDrawn = drawText(el, content, path, server);
            if (!/\.(?:md|markdown|mdown)$/i.test(path || '')) return;
            Promise.resolve(opening).catch(() => null).then(row => {
                if (gen !== _gen || d.hidden) return;
                // An unversioned team share can start its first series with Edit.
                // Older computers omit the hint and still decide through /edit.
                return Promise.allSettled([
                    !row?.no_board_edit && offerMarkdownEdit(d, hex, opts, gen),
                    !standaloneShare(row) && offerEditSend(d, hex, opts, gen),
                ]);
            });
        },
        resetContent: () => { textShown = false; _comments.docWhole(); },
        openEntry: (entry) => {
            const m = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i.exec(entry.uri || '');
            if (m && _dialog) followLink(_dialog, m[1], { server: opts.server, board: opts.board, sourceNamed: opts.sourceNamed, onClose: opts.onClose, filename: entry.name, mediaType: entry.media_type });
        },
        setMeta: ({ title: t, filename }) => {
            if (gen !== _gen) return;
            if (t || filename) title.textContent = t || filename;
        },
        textKnown: get => { if (gen !== _gen) return; _rawText = get; d.querySelector('.artifact-viewer-copytext').hidden = d.querySelector('.artifact-viewer-copytext-item').hidden = false; }, // a text file: Copy text (task #27554)
        typeKnown: (entries) => { // the kind is known: Download gets its address (#9941)
            if (gen !== _gen) return;
            dl.removeAttribute('aria-disabled');
            if (!entries && !isCloud()) { newTab.href = url + '&open=1'; newTab.hidden = false; } // on Coral Hub the bytes are saved, not opened (above)
            if (!entries) return void (dl.href = url); // any other artifact: its own bytes, under the stored name
            // a manifest: Download saves its file, not the JSON list (#9925); with several files there is none here (each row has its own)
            const target = manifestDownload(entries, opts.server);
            if (!target) { dl.hidden = true; return; }
            dl.href = target.url; dl.setAttribute('download', target.name);
            dl.onclick = isCloud() ? (e) => { e.preventDefault(); if (dl.getAttribute('aria-disabled') === 'true') return; downloadArtifact(target.url, sanitizeDownloadName(target.name)).catch(err => { title.textContent = err.message; }); } : null;
        },
    })).then(async () => { if (gen !== _gen) return; syncSandbox(d, body); syncScripts(d, body); d.layoutMark('is-image', !!body.querySelector('.image-panes')); d.layoutMark('is-markdown', !!body.querySelector('.artifact-viewer-markdown')); d._markUp.picture(!!body.querySelector('.image-panes')); if (!textShown) await _comments.docWhole(); if (gen !== _gen) return; if (scrollBack == null) return; const scroller = bodyScroller(d), was = scroller.scrollTop; await textDrawn; if (gen === _gen && scroller.scrollTop === was) scroller.scrollTop = scrollBack; }).catch(() => {}); // the content is on screen (or could not be drawn): Approve and the opened count go on (#15636) // a picture opens taller (css), not as a strip of its own height
    // Fast opens still paint the complete toolbar together. A stalled input gets
    // three seconds, then a disabled slot; its late result replaces that slot.
    const slots = [
        [versionsReady, '.av-bar', 'Versions'],
        [reviewReady, '.artifact-viewer-actions', 'Review'],
        [sharingReady, '.artifact-viewer-sharewrap', 'Share'],
    ].map(([ready, selector, label]) => {
        const el = d.querySelector(selector), slot = { el, label, settled: false };
        Promise.resolve(ready).catch(() => {}).then(() => {
            slot.settled = true;
            if (gen !== _gen) return;
            el?.removeAttribute('data-toolbar-wait');
            el?.removeAttribute('data-toolbar-slot');
            slot.placeholder?.remove();
        });
        return slot;
    });
    const revealToolbar = () => { if (gen === _gen && !d.hidden) d.classList.remove('av-toolbar-pending'); };
    const toolbarDeadline = setTimeout(() => {
        if (gen !== _gen || d.hidden || !prepareOpening) return;
        for (const slot of slots) {
            if (slot.settled || !slot.el) continue;
            const { el, label } = slot;
            el.setAttribute('data-toolbar-wait', label);
            const knownVersions = label === 'Versions' && (opts.knownVersions || opts.review?.version > 1 || opts.review?.earlier_versions > 0 || opts.review?.earlier?.length);
            el.setAttribute('data-toolbar-slot', knownVersions ? 'known-versions' : label);
            const placeholder = document.createElement('button');
            placeholder.type = 'button'; placeholder.className = 'btn av-toolbar-placeholder';
            placeholder.disabled = true; placeholder.textContent = label === 'Share' ? '↥' : label;
            if (label === 'Share') placeholder.classList.add('btn-icon');
            placeholder.setAttribute('aria-label', label + ': Loading');
            el.append(placeholder); slot.placeholder = placeholder;
        }
        revealToolbar();
    }, 3000);
    const answered = d._answered = new Set();
    for (const [reader, ready] of [['content', contentReady], ['review', reviewReady], ['versions', versionsReady], ['comments', commentsReady]]) Promise.resolve(ready).finally(() => { if (gen === _gen) answered.add(reader); }).catch(() => {});
    const holdDeadline = setTimeout(() => { if (gen === _gen && !d.hidden) releaseLayout(d, true); }, 8000); // a reader that stalls (sharing, versions on a slow computer) does not keep the held layout for good (task #27032): released before the review read gives up (12 s); a slow link that still answers settles well inside it, so its shape changes once
    Promise.allSettled([contentReady, commentsReady, versionsReady, reviewReady, sharingReady]).then(() => {
        clearTimeout(toolbarDeadline); clearTimeout(holdDeadline); revealToolbar();
        if (gen === _gen) releaseLayout(d); // every reader has answered: a mark the guess got wrong changes once, here
    });
    // Metadata may arrive after the document. Its requests must not hold the file blank.
    const metadataStatus = d.querySelector('.artifact-viewer-metadata-status');
    metadataStatus.replaceChildren(); metadataStatus.classList.remove('is-failed');
    const progress = document.createElement('span'); progress.className = 'sr-only'; progress.setAttribute('aria-live', 'polite'); metadataStatus.append(progress);
    const metadataReady = [];
    for (const [label, ready] of [['Comments', commentsReady], ['Versions', versionsReady], ['Review', reviewReady], ['Sharing', sharingReady], ['Readers', readersReady]]) {
        const status = document.createElement('span'); status.textContent = `${label}: Loading…`; metadataStatus.append(status);
        metadataReady.push(Promise.resolve(ready).catch(() => ({ failed: true })).then(result => {
            if (gen !== _gen) return;
            if (label === 'Review' && result && result.failed) { // the review could not be read: Approve is not shown, so say it, and give the way to try again (task #26584)
                const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn artifact-review-retry'; retry.textContent = 'Retry';
                status.textContent = 'Review: could not be loaded. '; status.append(retry); status.setAttribute('role', 'status'); metadataStatus.classList.add('is-failed'); // a lasting line gets its own room: only the passing Loading lines sit over the document (task #27032)
                retry.addEventListener('click', () => { if (gen === _gen && !d.hidden) openArtifactViewer(hex, opts); });
            } else status.remove();
        }));
    }
    // Individual visual labels settle independently; one live message avoids
    // announcing every combination of those labels as five requests finish.
    contentReady.finally(() => requestAnimationFrame(() => {
        if (gen === _gen && progress.isConnected && !d.hidden) progress.textContent = 'Loading file details.';
    }));
    Promise.allSettled(metadataReady).then(() => { if (gen === _gen) progress.remove(); });
    contentReady.then(async () => {
        if (prepareOpening) await toolbarReady;
        if (gen !== _gen || d.hidden) return;
        const error = body.querySelector('.inline-preview-error');
        if (error) {
            const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn'; retry.textContent = 'Retry';
            retry.addEventListener('click', () => { if (gen === _gen && !d.hidden) openArtifactViewer(hex, opts); });
            error.append(' ', retry);
        }
        clearTimeout(waiting);
        if (gen !== _gen || d.hidden) return;
        setContentPending(d, false);
        d.classList.remove('av-opening', 'av-opening-wait'); d.removeAttribute('aria-busy');
        syncTitleExpand(d);
        if (!wasOpen || !d.contains(document.activeElement)) focusViewerClose(d, gen);
    });
    return true;
}

 function closeArtifactViewer(opts = {}) {
    _openIntent++;
    if (!_dialog || _dialog.hidden) return;
    const active = _editor || _editSend || _comments;
    if (active && !opts.confirmed) {
        const confirmed = { ...opts, confirmed: true };
        if (active.beforeLeave(() => closeArtifactViewer(confirmed))) {
            if (opts.popped) { _overlay = pushOverlay(() => closeArtifactViewer({ popped: true })); confirmed.popped = false; }
            return;
        }
    }
    _dialog._sharing.reset();
    loadedModule('./preview_find.js')?.closeIfOpen(_dialog);
    stopEditSend(); stopMarkdownEdit();
    leaveTrail(); showTrail(_dialog);
    releaseLayout(_dialog); // closed while opening: the readers' own clears below apply as they always did
    _versions?.close();
    _vchg?.close();
    _review?.close();
    _comments?.close(); // the sheet (above it) goes first, so Back's order and ours agree
    if (_overlay) { const id = _overlay; _overlay = 0; if (!opts || !opts.popped) popOverlay(id); }
    _abort?.abort();
    _abort = null;
    _gen++;
    _dialog.hidden = true;
    _dialog.classList.remove('av-opening', 'av-opening-wait', 'av-toolbar-pending'); _dialog.removeAttribute('aria-busy'); delete _dialog.dataset.holdInboxRead;
    _comments?.close();
    if (_dialog._sandboxObserver) { _dialog._sandboxObserver.disconnect(); _dialog._sandboxObserver = null; }
    if (_dialog.querySelector('.artifact-patch')) importOnce('./artifact_patch.js').then(m => m.dropPatch()).catch(() => {}); // a patch's editors (#26349)
    _dialog.querySelector('.artifact-viewer-body').replaceChildren(); // stop media, drop frames
    const back = _returnFocus;
    _returnFocus = null;
    const closed = _onClose; _onClose = null;
    if (closed) closed();
    back?.();
    document.dispatchEvent(new CustomEvent('coral:artifact-viewer-closed'));
}

export function copyFileId(it, toast) { // Copy file ID (#14178): off the start path (task #25544). A lazy module may import only startup modules (import_hygiene), and an importOnce before the copy would lose Safari's click over http, so team_artifacts_page.js has its own copy.
    const id = fileIdOf(it);
    if (!id) return Promise.resolve(false);
    const say = (t, bad) => { try { toast?.(t, bad); } catch { /* the toast is a courtesy */ } };
    const failed = () => { say('The file ID could not be copied', true); return false; };
    return copyText(id).then(ok => { if (!ok) return failed(); say('File ID copied'); return true; });
}
