/* Bottom preview pane — tabbed file/artifact viewer below the terminal/chat area */

import './phone_layout.js';
import { state } from './state.js';
import { registerUnsavedWork } from './update_banner.js';
import { escapeHtml, escapeAttr, showToast, copyText, isImagePath, isMediaPath, renderImagePanes, renderMediaPanes, renderMarkdownStrict, highlightCodeIn, keepFragmentsInside } from './utils.js';
import { getLangFromPath } from './cm_util.js';
import { loadCodeMirror, showVendorLoading, showVendorLoadError } from './vendor_loader.js';
import './draggable.js';
import './xterm_renderer.js';
import { toggleStarFile, isFileStarred } from './changed_files.js';
import { resolveArtifactSource, manifestDownload } from './artifact_address.js'; // the renderer, artifact_preview.js, loads when the first artifact is drawn (#17351)
import { serverUrl, currentServer, isCloud } from './server_base.js';
import { fetchImageSrc } from './image_source.js';
import { wireDownloads } from './artifact_download.js';
import { retryOnce } from './overload.js';
import { agentName, apiQs } from './agent_file_api.js';
import './dialog_focus.js';
import './overlay_history.js';
import './safe_storage.js';
import { importOnce } from './import_once.js';
import { createPreviewLayout } from './preview_layout.js';
import { createPreviewEditor } from './preview_editor.js';
import { _fileName, _renderContentView } from './preview_content.js';
import { visibleName } from './artifact_names.js';

const ICON_MAP = {
    javascript: '{ }', typescript: '{ }', jsx: '{ }', tsx: '{ }',
    json: '{ }', css: '⬡', html: '◇', markdown: '¶',
    python: '⌘', go: '⌘', rust: '⌘', java: '⌘', c: '⌘', cpp: '⌘',
    sql: '⊞', yaml: '≡', toml: '≡', xml: '◇', svg: '◇',
    shell: '$', bash: '$', zsh: '$', dockerfile: '▣',
};

function _fileIcon(tab) {
    if (tab.kind === 'task') return '☑';
    if (tab.kind === 'artifact') return '❖';
    if (tab.kind === 'chat-image') return '▣';
    return ICON_MAP[getLangFromPath(tab.filepath)] || '◻';
}

function _tabTitle(tab) {
    if (tab.kind === 'task') return tab.title || `Task ${tab.taskId}`;
    if (tab.kind === 'artifact') return visibleName(tab.options.filename) || tab.title || 'Artifact'; // the uploader's text (Security on #220)
    if (tab.kind === 'chat-image') return tab.filepath; // the image's label (its name in the chat)
    return _fileName(tab.filepath);
}

function _fileUrl(endpoint, filepath, extra) {
    const qs = apiQs(filepath);
    if (extra) for (const [k, v] of Object.entries(extra)) qs.set(k, v);
    return serverUrl(`/api/sessions/live/${encodeURIComponent(agentName())}/${endpoint}?${qs}`, currentServer());
}

// Tab: { id, kind: 'file'|'artifact', filepath, line, mode: 'preview'|'edit'|'diff',
//        content, savedContent, originalContent, hasDiff, canDiff, renderGen,
//        pinned, options?, title?, abort? }
// Unpinned tabs are previews: at most one exists, and the next plain open replaces it.
// A tab is pinned by double-clicking it, opening the same file twice, or editing it.
let _tabs = [];
let _activeId = null;
let _seq = 0;
let _sessionKey = null;   // agent whose tabs are showing
const _stash = new Map(); // session key -> { tabs, activeId } for agents in the background
let _lastOpenedPath = '';

const layout = createPreviewLayout({ getTabs: () => _tabs, isChatArtifact: () => _activeTab()?.fromChat, isTaskPreview: () => _activeTab()?.kind === 'task', getLastOpenedPath: () => _lastOpenedPath, onReturn: () => { const tab = _activeTab(), close = tab?.onPreviewClose; if (tab) tab.onPreviewClose = null; close?.(); }, _onToolbarClick });
const { _setMaximised, _setPhoneFull, _placePane, _showPane, _isMobile } = layout;
const { _destroyEditor, _captureEditor, _mountEditor, _mountDiff } = createPreviewEditor({ _activeTab, _isDirty, _renderTabs, _fileUrl, _setBody });

export function initPreviewPane() { layout.initPreviewPane(); }

function _hidePane() {
    _comments?.close(); // no tab, no comments (#5311)
    document.getElementById('preview-toolbar')?._reviewClose?.();
    _placePane();
    _keepAddress();
}

/** The address names the open file or artifact (#15253): a reload or a copied link reopens it. The lazy open_link.js writes it. */
function _keepAddress() { importOnce('./open_link.js').then(m => m.keep(_activeTab())).catch(() => {}); }

function _activeTab() {
    return _tabs.find(t => t.id === _activeId) || null;
}

function _isDirty(tab) {
    return tab.kind === 'file' && tab.content !== null && tab.savedContent !== null && tab.content !== tab.savedContent;
}

// A reload after a server update waits for unsaved file edits (update_banner.js, #3751).
registerUnsavedWork(() => _tabs.some(_isDirty));

/* ── Tab bar ───────────────────────────────────────────────── */

function _renderTabs() {
    const bar = document.getElementById('preview-tabs');
    if (!bar) return;

    let html = '';
    for (const tab of _tabs) {
        const active = tab.id === _activeId ? ' active' : '';
        const title = tab.kind === 'artifact' ? (visibleName(tab.options.filename) || tab.filepath) : tab.filepath;
        const preview = tab.pinned ? '' : ' preview';
        html += `<div class="preview-tab${active}${preview}" data-tab-id="${escapeAttr(tab.id)}" title="${tab.pinned ? '' : 'Preview — double-click to pin'}">
            <span class="preview-tab-icon">${_fileIcon(tab)}</span>
            <span class="preview-tab-name" title="${escapeAttr(title)}">${escapeHtml(_tabTitle(tab))}${_isDirty(tab) ? ' •' : ''}</span>
            ${tab.pinned ? '' : `<button class="preview-tab-keep" data-tab-id="${escapeAttr(tab.id)}" aria-label="Pin tab: ${escapeAttr(_tabTitle(tab))}" aria-describedby="preview-keep-note-${escapeAttr(tab.id)}" title="Pin tab"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 2 4 4-2.5 1.5-1 3-2-2L4 13l-1-1 4.5-4.5-2-2 3-1Z"/></svg></button><span class="sr-only" id="preview-keep-note-${escapeAttr(tab.id)}">This tab is shown in italics because it is a preview: the next one you open replaces it, unless you pin it.</span>`}
            <button class="preview-tab-close ic-close" aria-label="Close ${escapeAttr(_tabTitle(tab))}" data-tab-id="${escapeAttr(tab.id)}" title="Close"></button>
        </div>`;
    }
    bar.innerHTML = html;
    layout.revealActiveTab(); // a task title can arrive after the pane was placed (#8941)

    bar.querySelectorAll('.preview-tab').forEach(el => {
        el.addEventListener('click', (e) => {
            if (!e.target.closest('.preview-tab-close, .preview-tab-keep')) switchTab(el.dataset.tabId);
        });
        el.addEventListener('dblclick', (e) => {
            if (!e.target.closest('.preview-tab-close, .preview-tab-keep')) _pin(_tabs.find(t => t.id === el.dataset.tabId));
        });
    });
    bar.querySelectorAll('.preview-tab-keep').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation();
        const tab = _tabs.find(t => t.id === btn.dataset.tabId);
        _pin(tab);
        bar.querySelector(`.preview-tab-close[data-tab-id="${CSS.escape(btn.dataset.tabId)}"]`)?.focus(); // the keep button is gone once the tab is kept: the focus stays in the tab
    }));
    bar.querySelectorAll('.preview-tab-close').forEach(btn => {
        btn.addEventListener('keydown', e => {
            if (e.key === 'Escape' && _tabs.find(t => t.id === btn.dataset.tabId)?.kind === 'task') { e.preventDefault(); e.stopPropagation(); closeTab(btn.dataset.tabId); }
        });
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeTab(btn.dataset.tabId);
        });
    });
}

/* ── Toolbar ───────────────────────────────────────────────── */

function _modeBtn(mode, icon, title, tab) {
    return `<button class="inline-preview-mode-btn${tab.mode === mode ? ' active' : ''}" data-action="mode" data-mode="${escapeAttr(mode)}" title="${escapeAttr(title)}" aria-label="${escapeAttr(title)}"><span class="material-icons" aria-hidden="true">${icon}</span></button>`;
}


function _renderToolbar(tab) {
    const bar = document.getElementById('preview-toolbar');
    if (!bar) return;
    bar._artifactSharing?.reset();
    if (tab?.kind !== 'artifact') bar._reviewClose?.();
    if (!tab) { bar.innerHTML = ''; return; }
    if (tab.kind === 'task' || tab.mount) { bar.replaceChildren(); return; }
    if (tab.kind === 'artifact') {
        for (const node of [...bar.children]) if (node.dataset.tabId !== String(tab.id)) node.remove();
        importOnce('./artifact_toolbar.js', 'the file actions').then(m => { if (_activeTab() === tab) m.renderArtifactToolbar(bar, tab, wireDownloads, () => closeTab(tab.id)); }).catch(e => console.error('[coral] artifact toolbar', e));
        return;
    }

    if (tab.kind === 'chat-image') { // an image the chat showed (#5028): its name, nothing to edit or star
        const unshare = tab.unshare ? `<div class="inline-preview-actions"><button type="button" class="inline-preview-mode-btn preview-unshare-btn" data-action="unshare" aria-label="Remove shared copy of ${escapeAttr(tab.filepath)}" title="Remove shared copy"><span class="material-icons" aria-hidden="true">delete</span></button></div>` : '';
        bar.innerHTML = `<span class="preview-toolbar-path" title="${escapeAttr(tab.filepath)}">${escapeHtml(tab.filepath)}</span>${unshare}`;
        return;
    }

    const starred = isFileStarred(tab.filepath);
    const binary = isImagePath(tab.filepath) || isMediaPath(tab.filepath);
    const buttons = [
        `<button class="btn btn-quiet btn-icon btn-xs inline-preview-mode-btn file-star-btn${starred ? ' starred' : ''}" data-action="star" title="${starred ? 'Unstar' : 'Star'}">${starred ? '★' : '☆'}</button>`,
        tab.canDiff ? _modeBtn('diff', 'difference', 'Diff', tab) : '',
        _modeBtn('preview', 'visibility', 'Preview', tab),
        binary ? '' : _modeBtn('edit', 'edit', 'Edit', tab),
        !binary && tab.mode === 'edit' ? `<button class="inline-preview-save" data-action="save">Save</button>` : '',
        // Copy text (task #27554): the file's whole raw text, its source; none for a picture, media, a PDF or a binary file
        binary || tab.binary || /\.pdf$/i.test(tab.filepath) ? '' : `<button class="btn btn-quiet btn-icon btn-xs inline-preview-mode-btn preview-copy-text" data-action="copy-text" aria-label="Copy text" title="Copy text"><span class="material-icons" aria-hidden="true">content_copy</span></button>`,
        // Share (task #24297, the approved mock): Dropbox, the file manager, Copy path, Copy artifact URL (the link icon, #10269) and Download (#17632) are its menu, filled by preview_file_share.js
        `<button class="btn btn-quiet btn-icon btn-xs inline-preview-mode-btn" data-action="share-menu" title="Share" aria-haspopup="menu" aria-expanded="false" aria-controls="preview-file-share-menu"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10V2.5M5.5 5 8 2.5 10.5 5M4 7.5V13h8V7.5"/></svg></button>`,
    ].join('');
    bar.innerHTML = `<span class="preview-toolbar-path" title="${escapeAttr(tab.filepath)}">${escapeHtml(tab.filepath)}</span>
        <div class="inline-preview-actions">${buttons}</div>`;
}

function _onToolbarClick(e) {
    const btn = e.target.closest('[data-action]');
    const tab = _activeTab();
    if (!btn || !tab) return;
    if (btn.dataset.action === 'mode') setMode(tab, btn.dataset.mode);
    else if (btn.dataset.action === 'star') {
        toggleStarFile(tab.filepath);
        _renderToolbar(tab);
    } else if (btn.dataset.action === 'unshare') tab.unshare?.(() => closeTab(tab.id));
    else if (btn.dataset.action === 'save') saveTab(tab, btn);
    else if (btn.dataset.action === 'copy-text') { // the text the tab holds (the editor keeps it as it goes) is copied in the press; a file too large to preview is read whole first
        const t = tab.content, copy = typeof t === 'string' ? copyText(t) : importOnce('./preview_file_share.js').then(m => m.fileText(tab)).then(copyText);
        importOnce('./copied_note.js').then(m => m.showCopied(btn, copy));
    }
    else if (btn.dataset.action === 'share-menu') { e.stopPropagation(); importOnce('./preview_file_share.js').then(m => m.toggleShareMenu(btn, tab)); } // a click elsewhere closes a menu: this one is not elsewhere
}

/* ── Open / switch / close ─────────────────────────────────── */

function _pin(tab) {
    if (!tab || tab.pinned) return;
    tab.pinned = true;
    _renderTabs();
}

/** Add a tab, replacing the current preview (unpinned) tab in place if there is one. */
function _addTab(tab) {
    const i = _tabs.findIndex(t => !t.pinned);
    if (i === -1) { _tabs.push(tab); return; }
    _disposeTab(_tabs[i]);
    _tabs[i] = tab;
}

function _newTab(props) {
    return {
        id: 'ptab-' + (++_seq), kind: 'file', filepath: '', line: 0, mode: 'preview',
        content: null, savedContent: null, originalContent: null, hasDiff: false,
        canDiff: false, renderGen: 0, pinned: false, ...props,
    };
}

function _activate(tab) {
    ++_seq; // invalidate a delayed artifact open when navigation changes
    _lastOpenedPath = tab.kind === 'file' ? tab.filepath : '';
    _captureEditor();
    _activeId = tab.id;
    _renderTabs();
    _showPane();
    if (_isMobile()) _setPhoneFull(true); // a phone's viewer is a screen of its own with Back, not a third of the list's screen (#7652)
    _render(tab);
    _keepAddress();
}

/**
 * Open a repository file in a tab.
 * opts.mode: initial mode ('preview' | 'edit' | 'diff').
 * opts.diff: file comes from the changed-files list, so the Diff mode is offered.
 */
export function openPreviewTab(filepath, line, opts = {}) {
    if (!state.currentSession || state.currentSession.type !== 'live') return;
    if (!filepath) return;

    const mode = opts.mode || (opts.diff ? 'diff' : 'preview');
    let tab = _tabs.find(t => t.kind === 'file' && t.filepath === filepath);
    if (tab) {
        _pin(tab); // opening a preview a second time keeps it
        tab.line = line || 0;
        if (opts.diff) tab.canDiff = true;
        // Unsaved edits win over whatever is on disk; otherwise re-read the file.
        if (!_isDirty(tab)) { tab.content = null; tab.originalContent = null; }
        tab.mode = mode;
    } else {
        // Opening straight into the editor is an intent to work on the file.
        tab = _newTab({ filepath, line: line || 0, mode, canDiff: !!opts.diff, pinned: mode === 'edit' });
        _addTab(tab);
    }
    if (typeof opts.onClose === 'function') tab.onPreviewClose = opts.onClose;
    if (tab.mode === 'diff' && !tab.canDiff) tab.mode = 'preview';
    _activate(tab);
}

export function openMountedTab(filepath, mount, onPreviewClose) {
    const tab = _newTab({ kind: 'mounted', filepath, mount, onPreviewClose });
    _addTab(tab); _activate(tab);
}

/** Open a chat chip's image (its thumbnail was clicked, #5028, #5032) in a tab: `label` is the chip's name, `path` the server-relative route that serves the image
 *  (the session's attachment, or an upload), `server` the one it is on. */
export function openChatImageTab(label, path, server, unshare = null) {
    if (!label || !path) return;
    let tab = _tabs.find(t => t.kind === 'chat-image' && t.path === path && t.server === server);
    if (tab) _pin(tab); else { tab = _newTab({ kind: 'chat-image', filepath: label, path, server }); _addTab(tab); }
    tab.unshare = unshare; // the remove-shared-copy action of an image pasted in the dashboard, or null
    _activate(tab);
}

/** The row list can keep its current file marked when new rows arrive. */
export function isArtifactPreview(uri, server) {
    const tab = _activeTab();
    return tab?.kind === 'artifact' && tab.filepath === uri && (tab.options.server || 'local') === (server || 'local');
}

/** Open a Coral artifact (coral:// URI, team artifact or linked URL) in a tab. */
export function openArtifactTab(uri, options = {}) {
    // Artifacts open from a selected team too, with no agent selected.
    if (!state.selectedTeam && (!state.currentSession || state.currentSession.type !== 'live')) return;
    if (!resolveArtifactSource(uri, options)) return;
    const key = options.contentURL || options.externalURL || uri;
    let tab = _tabs.find(t => t.kind === 'artifact' && t.artifactKey === key);
    if (tab) {
        _pin(tab);
    } else {
        tab = _newTab({ kind: 'artifact', filepath: uri, options, artifactKey: key });
        _addTab(tab);
    }
    tab.fromChat = !!options.fromChat;
    tab.opener = options.opener || document.activeElement;
    _activate(tab);
}

/** Board tasks share the artifact pane's tabs, placement, split and phone Back. */
export function openTaskPreview(project, taskId, title, onClose) {
    if (!state.currentSession || state.currentSession.type !== 'live') return;
    let tab = _tabs.find(t => t.kind === 'task' && t.project === project && t.taskId === taskId);
    if (!tab) { tab = _newTab({ kind: 'task', project, taskId, title, filepath: title, onClose }); _addTab(tab); }
    else { tab.onClose = onClose; }
    layout.showBottom();
    _activate(tab);
}

function switchTab(tabId) {
    const tab = _tabs.find(t => t.id === tabId);
    if (!tab || tab.id === _activeId) return;
    _activate(tab);
}

function _disposeTab(tab, { keyboard = false } = {}) {
    ++_seq; // a closed/replaced tab cannot reopen when its toolbar load finishes
    tab.abort?.abort();
    tab.abort = null;
    if (tab.kind === 'task') { tab.onClose?.({ keyboard }); tab.onClose = null; }
    tab.renderGen++;
}

// A tab with unsaved edits asks first, in the confirm dialog; the tab is looked up again once
// answered, since tabs can change while the dialog is open.
function closeTab(tabId) {
    const tab = _tabs.find(t => t.id === tabId);
    if (!tab) return;
    if (_isDirty(tab)) {
        window.showConfirmModal('Discard changes', `Discard unsaved changes to ${_fileName(tab.filepath)}?`, () => _closeTabNow(tabId), undefined, { label: 'Discard changes', danger: true });
        return;
    }
    _closeTabNow(tabId);
}

function _closeTabNow(tabId) {
    const idx = _tabs.findIndex(t => t.id === tabId);
    if (idx === -1) return;
    const tab = _tabs[idx], onPreviewClose = tab.onPreviewClose; tab.onPreviewClose = null;
    const keyboard = (() => { const a = document.activeElement; try { return !!a && a !== document.body && a.matches(':focus-visible'); } catch { return false; } })(); // a keyboard close: the focus ring is on what was focused (read before the task page is cleared)
    if (tab.id === _activeId) { _destroyEditor(); _clearTaskPreview(); }
    _disposeTab(tab, { keyboard });
    _tabs.splice(idx, 1);

    if (_tabs.length === 0) {
        _activeId = null;
        _renderTabs();
        _renderToolbar(null);
        _body()?.replaceChildren(); // drop frames/media so nothing keeps running in the hidden pane
        _hidePane();
        onPreviewClose?.();
        return;
    }

    if (_activeId === tabId) {
        const next = _tabs[Math.min(idx, _tabs.length - 1)];
        _activeId = next.id;
        _renderTabs();
        _render(next);
    } else {
        _renderTabs();
    }
    onPreviewClose?.();
}

/** Close the preview pane's tab for this artifact hex, if one is open: the full viewer takes over (#16737). */
export function closeArtifactTab(hex) {
    const uri = `coral://artifacts/${hex}`;
    const tab = _tabs.find(t => t.kind === 'artifact' && (t.artifactKey === uri || t.filepath === uri));
    if (tab) _closeTabNow(tab.id);
}

export function closeAllTabs() {
    _clearTaskPreview();
    _destroyEditor();
    _tabs.forEach(_disposeTab);
    _tabs = [];
    _activeId = null;
    _renderTabs();
    _renderToolbar(null);
    _body()?.replaceChildren();
    _hidePane();
}

/* ── Rendering ─────────────────────────────────────────────── */

function _body() {
    return document.getElementById('preview-body');
}

function _setBody(html) {
    const body = _body();
    if (body) body.innerHTML = html;
}

// The comments of a Coral artifact on show in the pane (#5311): the viewer's own component (artifact_comments.js), one instance for the pane, opened for the artifact tab that is showing and closed for
// any other tab, or none. Beside the document when the pane is 720 px wide or more (maximised, or a column), a bottom sheet over it below that, as on a phone.
const SHEET_BELOW = 720; // px: the same number as the container query in artifact-comments.css
const ARTIFACT_URI = /^coral:\/\/artifacts\/([0-9a-f]{64})$/;
let _comments = null;
async function _commentsApi() {
    if (_comments) return _comments;
    const { attachComments } = await importOnce('./artifact_comments.js');
    const pane = document.getElementById('preview-pane'), main = document.getElementById('preview-main'), body = _body();
    if (_comments || !pane || !main || !body) return _comments;
    return (_comments = attachComments(pane, body, main, { toggleHost: true, observe: main, sheet: () => main.clientWidth < SHEET_BELOW, shown: () => pane.style.display !== 'none' }));
}

function _clearTaskPreview() { const body = _body(); body?._taskPreviewDispose?.(); if (body) body._taskPreviewDispose = null; }

async function _render(tab) {
    const body = _body();
    if (!body) return;
    _clearTaskPreview();
    _destroyEditor();
    const gen = ++tab.renderGen;
    const current = () => _activeId === tab.id && tab.renderGen === gen;
    _renderToolbar(tab);
    const hex = tab.kind === 'artifact' ? (ARTIFACT_URI.exec(tab.filepath || '') || [])[1] : '';
    if (!hex) _comments?.close(); // this tab has no comments (a file, an image, a linked page)

    if (tab.kind === 'task' || tab.mount) {
        const mount = tab.mount || (await importOnce('./task_preview.js')).mountTaskTab;
        await mount(body, tab, { current, close: () => closeTab(tab.id), tabs: _renderTabs });
        return;
    }

    if (tab.kind === 'artifact') {
        tab.abort?.abort();
        tab.abort = new AbortController();
        let comments = null;
        if (hex) {
            try {
                comments = await _commentsApi();
                const { commentBoard } = await importOnce('./artifact_comments.js');
                if (comments && current()) {
                    comments.open(hex, tab.options && tab.options.server, commentBoard(tab.options));
                    comments.toggle.dataset.tabId = String(tab.id);
                    document.getElementById('preview-toolbar')?.append(comments.toggle);
                } else comments = null;
            } catch (e) { comments = null; console.error('[coral] comments', e); } // the document is shown without them
        }
        if (hex && tab.options && tab.options.tagging) { // the file's tags in the head (#8594): chips with an x and Add tag, as in the team page's sheet
            try { const { tagEditor, reviewWords } = await importOnce('./artifact_tags.js'); if (current()) { const bar = document.getElementById('preview-toolbar'); const words = reviewWords(tab.options.tagging.tags, tab.options.tagging.review); if (words && bar) { const line = document.createElement('span'); line.className = 'artifact-review-line'; line.dataset.tabId = String(tab.id); line.setAttribute('role', 'status'); line.textContent = words; bar.append(line); } const editor = tagEditor({ ...tab.options.tagging, hex }); editor.dataset.tabId = String(tab.id); bar?.append(editor); } } catch (e) { console.error('[coral] tags', e); }
        }
        const { linkArtifactRefsIn } = await importOnce('./artifact_refs.js'); // a coral://artifacts/<hex> in a Markdown file is a link that opens that file, on the file's own computer (#12386, as the viewer's: #12361, #12373)
        const { renderArtifact } = await importOnce('./artifact_preview.js');
        if (!current()) return;
        // As the single-artifact viewer (task #27320): an HTML file offers Run scripts under the #14730 rules, and a file not drawn as text (a frame, a picture, a video) takes whole-document comments (renderArtifact's ctx.comments).
        await renderArtifact(body, tab.filepath, { ...tab.options, scripts: true }, {
            signal: tab.abort.signal, comments,
            isStale: () => !current(),
            // An artifact is a file an agent wrote: its Markdown uses the strict renderer (raw HTML shown as text, #3540).
            renderContent: (el, content, path, server) => {
                if (getLangFromPath(path) === 'markdown') {
                    el.innerHTML = `<div class="prose preview-pane-markdown">${renderMarkdownStrict(content)}</div>`;
                    highlightCodeIn(el);
                    keepFragmentsInside(el);
                    linkArtifactRefsIn(el, { asWritten: true, server });
                    if (el.querySelector('pre')) importOnce('./chat_code_blocks.js').then(m => {
                        if (current()) m.addCodeCopyButtons(el, '.preview-pane-markdown pre');
                    });
                } else _renderContentView(el, content, path, 0, false, { formatJSON: false }); // renderArtifact owns JSON formatting; raw report/manifest views keep their source.
            },
            openEntry: (entry, server) => openArtifactTab(entry.uri, { server, fromChat: tab.fromChat, board: tab.options?.board, filename: entry.name, mediaType: entry.media_type }),
            typeResolved: ({ filename }) => {
                if (!current() || tab.options.filename || !visibleName(filename)) return;
                tab.options = { ...tab.options, filename };
                _renderTabs(); // typeKnown redraws the toolbar with this name
            },
            setMeta: ({ title }) => { tab.title = title; _renderTabs(); },
            // the kind is known: the toolbar's Download is its one file for a manifest, none for several (#9925), the artifact's own link otherwise; before this there is none (#9941)
            typeKnown: (entries) => { tab.manifestDownload = entries ? (manifestDownload(entries, tab.options?.server) || false) : null; _renderToolbar(tab); },
        });
        return;
    }

    if (tab.kind === 'chat-image') {
        const url = serverUrl(tab.path, tab.server);
        const missing = 'Image not found';
        renderImagePanes(body, [isCloud() ? { load: () => fetchImageSrc(url, { name: tab.filepath }), missing } : { url, missing }]);
        return;
    }

    if (/\.pdf$/i.test(tab.filepath)) return (await importOnce('./pdf_panes.js')).renderPdfTab(body, tab, _fileUrl, current, _renderToolbar);
    const binaryKind = isImagePath(tab.filepath) ? 'image' : isMediaPath(tab.filepath) ? 'media' : null;
    if (binaryKind) {
        const render = binaryKind === 'image' ? renderImagePanes : renderMediaPanes;
        // Through the hub the URL must not carry a cache-buster (the machine's route table does not know `t`), so
        // there the bytes are fetched with cache: 'no-store' and shown from a blob:/data: URL (image_source.js).
        const cloud = isCloud();
        const t = Date.now(); // the file may have changed since the last look
        const pane = (label, endpoint, missing) => {
            const url = _fileUrl(endpoint, tab.filepath, cloud ? { raw: 1 } : { raw: 1, t });
            return cloud && binaryKind === 'image'
                ? { label, load: () => fetchImageSrc(url, { name: tab.filepath }), missing }
                : { label, url, missing };
        };
        if (tab.mode === 'diff') {
            render(body, [pane('Before', 'file-original', 'New file'), pane('After', 'file-content', 'Deleted')]);
        } else {
            render(body, [pane(undefined, 'file-content', binaryKind === 'image' ? 'Image not found' : 'Media not found')]);
        }
        return;
    }

    if (tab.content === null) {
        _setBody('<div class="preview-pane-loading">Loading…</div>');
        if (!agentName()) return;
        try {
            const resp = await retryOnce(() => fetch(_fileUrl('file-content', tab.filepath)));
            const data = await resp.json();
            if (!current()) return;
            if (data.error) { if (data.binary) { tab.binary = true; _renderToolbar(tab); } _setBody(`<div class="preview-pane-error">${escapeHtml(data.error)}</div>`); return; }
            tab.content = data.content || '';
            tab.savedContent = tab.content;
        } catch {
            if (current()) _setBody('<div class="preview-pane-error">Failed to load file</div>');
            return;
        }
    }

    if (tab.mode === 'edit' || tab.mode === 'diff') {
        // CodeMirror loads on first use (#3083). A failed load shows Retry; the
        // tab's unsaved text stays on tab.content.
        if (!window.CoralCM) {
            _setBody('');
            const notice = showVendorLoading(body, 'the editor');
            try {
                await loadCodeMirror();
            } catch (e) {
                console.error('[coral]', e);
                notice.remove();
                if (current()) showVendorLoadError(body, 'The editor', () => { if (_activeId === tab.id) _render(tab); });
                return;
            }
            notice.remove();
            if (!current()) return;
        }
    }
    if (tab.mode === 'edit') {
        _mountEditor(tab, body);
    } else if (tab.mode === 'diff') {
        await _mountDiff(tab, body, current);
    } else {
        _renderContentView(body, tab.content, tab.filepath, tab.line, true);
    }
}

/* ── Modes & saving ────────────────────────────────────────── */

function setMode(tab, mode) {
    if (tab.mode === mode) return;
    if (mode === 'diff' && !tab.canDiff) return;
    _captureEditor();
    tab.mode = mode;
    if (mode === 'edit') tab.pinned = true;
    _renderTabs();
    _render(tab);
}

async function saveTab(tab, btn) {
    _captureEditor();
    if (!agentName() || tab.content === null) return;
    const content = tab.content;
    if (btn) { btn.textContent = 'Saving...'; btn.disabled = true; }
    try {
        const resp = await fetch(_fileUrl('file-content', tab.filepath), {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content }),
        });
        const data = await resp.json();
        if (data.error) {
            window.showAlertModal?.('Save Failed', `Error saving: ${data.error}`);
        } else {
            tab.savedContent = content; tab.diskText = null;
            _body()?.querySelector('.preview-disk-note')?.remove();
            _renderTabs();
            showToast('Saved');
        }
    } catch (e) {
        window.showAlertModal?.('Save Failed', `Failed to save: ${e.message}`);
    } finally {
        const saveBtn = document.querySelector('#preview-toolbar [data-action="save"]');
        if (saveBtn) { saveBtn.textContent = 'Save'; saveBtn.disabled = false; }
    }
}

/* ── The open files follow their file (#10334) ─────────────── */

// The Files list is read again on Refresh and when the agent's reply ends (changed_files.js); the open text files are read with it. A file with no unsaved edits shows its new text where the reader was
// (the scroll place is kept); one with unsaved edits keeps them and says the file changed, with a Reload that is the person's own click: an edit is never dropped, a file never overwritten silently.
let _following = false;
const FOLLOW_TABS_MAX = 8;
const _scrollerOf = body => [body, ...body.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 20 && getComputedStyle(e).overflowY !== 'visible') || body;

async function _showFresh(tab) {
    const before = _body();
    const top = before ? _scrollerOf(before).scrollTop : 0;
    await _render(tab);
    const body = _body();
    if (body && top) _scrollerOf(body).scrollTop = top;
}

function _diskNote(tab) { // the note loads when first shown (preview_disk_note.js, task #24310); still the active tab's when it has loaded
    importOnce('./preview_disk_note.js').then(m => { const body = _body(); if (body && tab.id === _activeId && tab.diskText != null) m.showDiskNote(body, () => { tab.content = tab.savedContent = tab.diskText; tab.diskText = null; tab.originalContent = null; _renderTabs(); _render(tab); }); }).catch(() => {});
}

/** Read the open text files again (called when the Files list was read). */
export async function refreshOpenFiles() {
    if (_following || !agentName()) return;
    const tabs = _tabs.filter(t => t.kind === 'file' && t.content !== null && !isImagePath(t.filepath) && !isMediaPath(t.filepath))
        .sort((a, b) => (b.id === _activeId) - (a.id === _activeId)).slice(0, FOLLOW_TABS_MAX); // the tab on screen first; a pile of open tabs costs at most this many reads per refresh
    if (!tabs.length) return;
    _following = true;
    try {
        _captureEditor(); // the editor's text is the tab's, so unsaved edits are seen as unsaved
        for (const tab of tabs) {
            let data;
            try { data = await (await fetch(_fileUrl('file-content', tab.filepath), { cache: 'no-store' })).json(); } catch { continue; }
            if (!data || data.error || typeof data.content !== 'string' || !_tabs.includes(tab) || data.content === tab.savedContent) continue;
            _captureEditor(); // anything typed while the read was out (the editor also keeps tab.content as it goes; this is the belt to that brace)
            if (_isDirty(tab)) { tab.diskText = data.content; _diskNote(tab); continue; }
            tab.content = tab.savedContent = data.content; tab.originalContent = null; tab.diskText = null;
            if (tab.id === _activeId) await _showFresh(tab);
        }
    } finally { _following = false; }
}

/**
 * Switch the pane to another agent's tabs. Each agent keeps its own tabs (and
 * unsaved edits); re-selecting the current agent leaves the pane untouched.
 */
export function setPreviewSession(key) {
    key = key || null;
    if (key === _sessionKey) return;
    _clearTaskPreview();
    _setMaximised(false); // another agent's page opens with its Chat
    _setPhoneFull(false);
    _captureEditor();
    _destroyEditor();
    _tabs.forEach(_disposeTab);
    if (_sessionKey !== null) _stash.set(_sessionKey, { tabs: _tabs, activeId: _activeId });
    const saved = key !== null ? _stash.get(key) : null;
    _tabs = saved ? saved.tabs : [];
    _activeId = saved && _tabs.some(t => t.id === saved.activeId) ? saved.activeId : (_tabs[0]?.id ?? null);
    _sessionKey = key;
    // Files may have changed while this agent was in the background.
    for (const t of _tabs) if (!_isDirty(t)) { t.content = null; t.originalContent = null; }
    _renderTabs();
    const active = _activeTab();
    _renderToolbar(active);
    const body = _body();
    if (body) body.innerHTML = '';
    _placePane();
    if (active) _render(active);
}
