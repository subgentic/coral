// The preview pane's artifact-only toolbar is lazy, like its renderer (#23712).
import { resolveArtifactSource } from './artifact_address.js';
import { serverUrl, splitKey } from './server_base.js';
import { state } from './state.js';
import { visibleName } from './artifact_names.js';
import { escapeHtml, escapeAttr, copyText } from './utils.js';
import { importOnce, loadedModule } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const { closeEscapeLayer } = await importOnce('./escape_layer.js');
const { artifactSharing } = await importOnce('./artifact_sharing.js');

/** Copy text's copy (task #27554): a text already held goes on the clipboard in the press itself (Safari keeps the click only until the first wait); a promised one when it comes. */
const pressCopy = get => { try { const t = get(); return typeof t === 'string' ? copyText(t) : Promise.resolve(t).then(copyText); } catch (e) { return Promise.reject(e); } };
const wiredEscape = new WeakSet();
let _previewReviewSeq = 0;

function ensurePreviewReview(pane) {
    if (pane._previewReview) return pane._previewReview;
    const main = document.getElementById('preview-main');
    if (!main) return null;
    loadStyles('artifact-comments.css');
    const strip = document.createElement('div');
    strip.className = 'preview-review-strip';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Review decision');
    strip.hidden = true;
    const chips = document.createElement('div');
    chips.className = 'preview-review-chips';
    const actions = document.createElement('div');
    actions.className = 'preview-review-actions';
    const menu = document.createElement('div');
    menu.hidden = true;
    strip.append(chips, actions, menu);
    main.before(strip);
    pane.addEventListener('av-review-layout', () => { strip.hidden = !pane.hasAttribute('data-document-review'); });
    const handle = { api: null, loading: null, strip, openNext: null };
    pane._previewReview = handle;
    const closeReview = () => {
        ++_previewReviewSeq;
        pane._previewReviewKey = '';
        handle.api?.close();
        strip.hidden = true;
    };
    pane._previewReviewClose = closeReview;
    const tb = document.getElementById('preview-toolbar');
    if (tb) tb._reviewClose = closeReview;
    return handle;
}

async function openPreviewReview(pane, tab, hex, src) {
    let board = tab.options?.board || state.currentSession?.board_project || '';
    let server = src.server;
    if (!board && state.selectedTeam) { const sp = splitKey(state.selectedTeam); board = sp.name; if (!server) server = sp.server; }
    if (board && pane._previewReviewKey === `${tab.id}:${hex}:${board}:${server || ''}`) return;
    const seq = ++_previewReviewSeq;
    if (!board) {
        try {
            const ir = await importOnce('./inbox_reviews.js');
            const found = ir.reviewItems().find(a => a.hex === hex);
            if (found?.team) { const sp = splitKey(found.team); board = sp.name; if (!server) server = sp.server; }
        } catch { /* no team review context */ }
    }
    if (!board) board = '~no-team';
    if (seq !== _previewReviewSeq) return;
    const revKey = `${tab.id}:${hex}:${board}:${server || ''}`;
    if (pane._previewReviewKey === revKey) return;
    pane._previewReviewKey = revKey;
    const handle = ensurePreviewReview(pane);
    if (!handle) return;
    handle.openNext = nextHex => {
        importOnce('./preview_pane.js').then(m => m.openArtifactTab(`coral://artifacts/${nextHex}`, { ...tab.options, filename: undefined, fromChat: tab.fromChat, server, board })).catch(() => {});
    };
    if (!handle.api) {
        handle.loading ||= importOnce('./artifact_review.js').then(m => {
            if (handle.api) return handle.api;
            const main = document.getElementById('preview-main');
            handle.api = m.attachReview(pane, {
                inline: true,
                slots: {
                    '.artifact-viewer-header': handle.strip,
                    '.artifact-viewer-actions': handle.strip.querySelector('.preview-review-actions'),
                    '.artifact-viewer-chips': handle.strip.querySelector('.preview-review-chips'),
                    '.artifact-viewer-menu': handle.strip.querySelector('[hidden]'),
                    '.artifact-viewer-main': main,
                    '.artifact-viewer-close': document.getElementById('preview-full-back'),
                },
                reload: nextHex => { if (nextHex && nextHex !== hex) handle.openNext(nextHex); else handle.api?.open(hex, { server, board, filename: tab.options?.filename, switched: true }); },
            });
            return handle.api;
        });
        await handle.loading;
    }
    if (seq !== _previewReviewSeq || pane._previewReviewKey !== revKey) return;
    handle.api.open(hex, { server, board, filename: tab.options?.filename || '' });
}
export function renderArtifactToolbar(bar, tab, wireDownloads, close) {
    const pane = document.getElementById('preview-pane');
    if (pane && close) {
        tab.onPreviewClose = tab.options.onClose || (() => { const el = tab.opener; if (el?.isConnected) { if (el.tabIndex < 0) el.tabIndex = -1; el.focus({ preventScroll: true }); } });
        pane.onArtifactEscape = e => {
            if (e.key !== 'Escape') return false;
            if (document.querySelector('.preview-tab.active')?.dataset.tabId !== String(tab.id) || !pane.getClientRects().length || e.target.closest?.('.xterm')) return false;
            return closeEscapeLayer(e, pane, () => {
                // Chat has no artifact list to return to. Keep the tab and its layout.
                if (tab.fromChat) {
                    const comments = pane.querySelector('.ac-toggle[aria-expanded="true"]');
                    comments?.click();
                    comments?.focus({ preventScroll: true });
                    return;
                }
                // Restore an expanded preview first; its docked file stays for the next Escape.
                if (pane.classList.contains('preview-phone-full') || pane.closest('.live-body')?.classList.contains('preview-maximised')) {
                    const toggle = document.getElementById('preview-max-btn');
                    toggle?.click(); toggle?.focus({ preventScroll: true });
                } else close();
            });
        };
        if (!wiredEscape.has(pane)) {
            pane.addEventListener('keydown', e => pane.onArtifactEscape?.(e));
            wiredEscape.add(pane);
        }
    }

    const src = resolveArtifactSource(tab.filepath, tab.options);
    // The managed-artifact url is server-relative; point it at the viewed server (the hub path) for the link/download.
    const dlUrl = src ? (src.externalURL ? src.url : serverUrl(src.url, src.server)) : '';
    // A manifest (a JSON list of files): Download is its one file by its own name, not the .json (#9925); with several files the toolbar has none (each row has its own).
    const mf = tab.manifestDownload; // undefined: the kind is not known yet (no link: a manifest's own would save its .json, #9941); false: a manifest of several files; null: any other artifact; an object: the manifest's one file
    const dlHref = mf ? mf.url : dlUrl, dlName = mf ? mf.name : visibleName(tab.options.filename);
    const link = src && (src.externalURL || mf !== undefined) && mf !== false
        ? `<a class="team-artifacts-action" href="${escapeAttr(dlHref)}" ${src.externalURL ? 'target="_blank" rel="noopener noreferrer"' : `download="${escapeAttr(dlName)}" data-artifact-download="${escapeAttr(dlHref)}" data-artifact-name="${escapeAttr(dlName)}"`}>${src.externalURL ? 'Open link' : 'Download'}</a>`
        : '';
    const kept = [...bar.children].filter(n => (n.classList.contains('ac-toggle') || n.classList.contains('artifact-review-line') || n.classList.contains('artifact-tags')) && n.dataset.tabId === String(tab.id)); // the Comments toggle, the review line and the tag editor of THIS tab, appended after the first draw (_render): a redraw (the kind became known, #9941) must not drop them, and another tab's are not carried over (two tabs showed both tabs' tag editors)
    const shownName = visibleName(tab.options.filename);
    // Copy text (task #27554): a text file's whole raw text, once the renderer has said it is one (typeKnown, after the text, draws this toolbar again)
    // whether the file is text is kept apart from its text, so an empty text file ('') still offers Copy text (UI Reviewer)
    const body = document.getElementById('preview-body'), texts = body && loadedModule('./artifact_preview.js')?.rawTextOf, text = () => texts.get(body);
    const copy = texts?.has(body) ? '<button type="button" class="btn btn-icon artifact-copy-text" aria-label="Copy text" title="Copy text"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 15V6a2 2 0 012-2h8"/></svg></button>' : '';
    bar._artifactSharing?.reset();
    bar.innerHTML = `<span class="preview-toolbar-path" title="${escapeAttr(shownName || tab.filepath)}">${escapeHtml(shownName || 'Artifact preview')}</span>
        <div class="inline-preview-actions">${copy}${link}</div>`;
    bar.querySelector('.artifact-copy-text')?.addEventListener('click', e => { const btn = e.currentTarget, copy = pressCopy(() => text()()); importOnce('./copied_note.js').then(m => m.showCopied(btn, copy)); });
    bar.append(...kept);
    wireDownloads(bar);
    const hex = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i.exec(tab.filepath || '')?.[1];
    if (src && !src.externalURL && (hex || link)) {
        bar._artifactSharing = artifactSharing(bar, { preview: true });
        bar._artifactSharing.open(hex, { ...tab.options, server: src.server });
        if (pane && hex) openPreviewReview(pane, tab, hex, src).catch(() => {});
        else bar._reviewClose?.();
    } else {
        bar._reviewClose?.();
    }
}
