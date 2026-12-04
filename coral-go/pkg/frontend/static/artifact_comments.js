import { plural } from './format.js';
/* Comments in the artifact viewer (#5182, phase 1): a side panel (a bottom sheet on a phone) of the artifact's threads, highlights of what each is about, a Comment button by a text selection,
 * a composer, and the actions the server says this viewer may use. Everything shown is text (textContent, never HTML). The server is the gate: a control the viewer cannot use is hidden, a write
 * it refuses shows the server's one-line reason. Where a comment sits is artifact_anchor.js; the routes are artifact_comments_api.js. */
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
import { importOnce } from './import_once.js';
const { buildAnchor } = await importOnce('./artifact_anchor.js');
const api = await importOnce('./artifact_comments_api.js');
const bidi = await importOnce('./bidi_marks.js').catch(() => null); // another person's text: their bidirectional controls are shown, not applied (#14113, #14241); if the module cannot load the text is drawn unmarked rather than the drawer failing
const markBidi = bidi ? bidi.markBidi : el => el, bidiWritten = bidi ? bidi.bidiWritten : t => String(t == null ? '' : t), bidiStripped = bidi ? bidi.bidiStripped : t => String(t == null ? '' : t);
const AREA_WORDS = 'An area of the picture'; // a comment on an area of a picture has no quote (#622 step 4)
const nameOf = c => c.authorName || c.authorId || 'unknown', nameSaid = c => bidiWritten(nameOf(c)); // nameSaid: for a label or a tooltip, where a mark cannot be drawn
const { linkArtifactRefsIn } = await importOnce('./artifact_refs.js'); // a coral://artifacts/<hex> in a comment is a link (#11416)
const { createAsk } = await importOnce('./artifact_comment_ask.js');
await loadStyles('artifact_passage.css'); // the focus of the document and of a passage chosen by keyboard (#15173): not in the start CSS (page_weight)
const { createComposer } = await importOnce('./artifact_comment_composer.js');
const { createDraftReview } = await importOnce('./artifact_review_drafts.js');
const { showConfirmModal } = await importOnce('./confirm_dialog.js');
const { draftPanel } = await importOnce('./artifact_review_drafts_panel.js');
const { createHighlights } = await importOnce('./artifact_comment_highlights.js');
import { showToast } from './utils.js';
const { commentIcon } = await importOnce('./artifact_comment_actions.js');
import { scrollBehavior } from './motion.js';
const { agentLink, linkAvatar } = await importOnce('./agent_link.js'); // lazy, like the rest of the thread (#12168)
import { pushOverlay, popOverlay } from './overlay_history.js';
import { state } from './state.js';
import { boardKeyName, sessionTeamKey, contextServer, boardTeamKey, LOCAL_SERVER } from './server_base.js';
import { browserLocal } from './safe_storage.js';
import { storeKey } from './local_store.js';
import { boardOfPage } from './dock_page.js';
import { el } from './dom_el.js';
import { pollEvery } from './overload.js';
await loadStyles('artifact-comments.css'); // the panel's rules: not at start (page_weight)
await loadStyles('pictures.css'); // the picture rules load with this module, before anything draws (page_weight: not at start)

const EARLIER_KEY = 'coral-artifact-comments-earlier'; // 'show' or 'hide' the comments made on older versions while the latest is open (#13606): hidden by default, kept per account
const AC_WIDTH_KEY = 'coral-artifact-comments-width', AC_DEFAULT_W = 340, AC_MIN_W = 260, AC_MAX_W = 640; // the comments column's width, kept per viewer (#15030)
const OPEN_KEY = 'coral-artifact-comments-open'; // default for the docked preview; the viewer supplies a key for each file type

/** The team the artifact is opened from, as the bare board name the comments routes take: the team's page (where a board opens, #8129), or the open agent's own team; none otherwise (#5182). The viewer and the docked preview pane (#5311) both ask. */
export function commentBoard(opts) {
    if (opts && opts.board) return opts.board;
    const key = state.selectedTeam || boardOfPage() || sessionTeamKey(state.currentSession);
    return key ? boardKeyName(key) : undefined;
}

const btn = (cls, text, label) => { const b = el('button', 'btn ' + cls, text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };
const KIND = { owner: 'owner', hub: 'Coral Hub', agent: 'agent' };

function ago(iso) {
    const t = Date.parse(iso);
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${plural(Math.floor(s / 60), 'minute')} ago`;
    if (s < 86400) return `${plural(Math.floor(s / 3600), 'hour')} ago`;
    if (s < 172800) return 'yesterday';
    return `${plural(Math.floor(s / 86400), 'day')} ago`;
}

// An initials circle for an author, as Docs and Paper draw one: the first letters of the name's words, on one of a few fixed hues chosen by the author's id, so the same person is the same
// colour in every thread. Decoration only (the name is beside it): aria-hidden.
const AVATAR_HUES = [212, 262, 330, 8, 28, 150, 186, 48];
function avatar(c) {
    const name = bidiStripped(c.authorName || c.authorId || '?'); // a control is never the initial
    const parts = name.split(/[\s._-]+/).filter(Boolean);
    const initials = ((parts[0] || '?')[0] + (parts.length > 1 ? parts[1][0] : '')).toUpperCase();
    let h = 0; for (const ch of (c.authorId || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const a = el('span', 'ac-avatar', initials); a.setAttribute('aria-hidden', 'true');
    a.style.setProperty('--ac-hue', String(AVATAR_HUES[h % AVATAR_HUES.length]));
    return a;
}

/** Wire comments into the viewer `dialog` (or, #5311, the docked preview pane): `body` is where the document is drawn, `host` the element the panel goes into. Returns { open, docRendered, close, toggle }.
 *  opts (the preview pane's, #5311; the viewer passes none): toggleHost: the owner puts `toggle` where it wants it (the viewer's header is the default); sheet(): whether the panel is a bottom sheet over the
 *  document now (the viewer: a phone's width; the pane: the pane's own width, so a narrow docked pane on a desktop gets the sheet too); shown(): whether the pane is on screen; observe: the element whose
 *  size decides sheet(). */
let panelSeq = 0; // one id per panel (the viewer's and the docked pane's)
export function attachComments(dialog, body, host, opts = {}) {
    const sourcePolicy = data => opts.readOnly?.() ? { ...data, canComment: false, canLock: false, reason: 'Open this file from its original team to write comments.', comments: data.comments.map(c => ({ ...c, can: { reply: false, edit: false, delete: false, resolve: false } })) } : data;
    const st = { undelivered: new Map(), lifetime: 0, video: null, videoTime: null, groupOpen: {}, series: false, hex: null, server: undefined, board: undefined, source: '', text: false, whole: false, data: null, showResolved: false, active: null, composing: null, busy: false, error: '', ranges: new Map(), orphan: new Set(), gone: false };
    st.hintOn = opts.hintOn; st.hint = opts.hint; // a line under the writing box (the viewer's: where Approve is, for a file waiting for review, #15128)
    const panel = el('aside', 'pane pane-aside ac-panel'); panel.setAttribute('aria-label', 'Comments'); panel.hidden = true;
    panel.id = `ac-panel-${++panelSeq}`; // the toggle names it (aria-controls): where the opened comments are
    const toggle = btn('ac-toggle', 'Comments', 'Comments: show the comments'); toggle.hidden = true; toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-controls', panel.id);
    const selBtn = btn('ac-selbtn', 'Add comment', 'Add comment on the selected text'); selBtn.hidden = true; Object.assign(selBtn.style, { width: 'max-content', whiteSpace: 'nowrap' }); // its width does not depend on where it is put, so it is kept whole inside the dialog (#15231)
    // The width of the comments column, kept per viewer: a separator between the document and the panel, dragged with the pointer or moved with the arrow keys (#15030).
    loadStyles('artifact-comments-resize.css');
    const resizer = el('div', 'ac-resizer'); resizer.setAttribute('role', 'separator'); resizer.setAttribute('aria-orientation', 'vertical'); resizer.tabIndex = 0;
    resizer.setAttribute('aria-label', 'Resize the comments'); resizer.setAttribute('aria-controls', panel.id); resizer.title = 'Drag, or use the arrow keys, to resize the comments. Double-click to reset.';
    const widthBounds = () => { const room = host.getBoundingClientRect().width || window.innerWidth; return { min: AC_MIN_W, max: Math.max(AC_MIN_W, Math.min(AC_MAX_W, Math.round(room * 0.6))) }; };
    const setWidth = (px, keep = true, apply = true) => { const { min, max } = widthBounds(), w = Math.max(min, Math.min(max, Math.round(px))); if (apply) host.style.setProperty('--ac-w', w + 'px'); resizer.setAttribute('aria-valuemin', String(min)); resizer.setAttribute('aria-valuemax', String(max)); resizer.setAttribute('aria-valuenow', String(w)); resizer.setAttribute('aria-valuetext', `${w} pixels wide`); if (keep) browserLocal.set(AC_WIDTH_KEY, String(w)); return w; };
    const savedWidth = Number(browserLocal.get(AC_WIDTH_KEY)) || 0;
    const currentWidth = () => Math.round(panel.getBoundingClientRect().width) || Number(browserLocal.get(AC_WIDTH_KEY)) || AC_DEFAULT_W;
    resizer.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; e.preventDefault(); resizer.setPointerCapture?.(e.pointerId); resizer.classList.add('is-dragging'); resizer.focus({ preventScroll: true }); });
    resizer.addEventListener('pointermove', (e) => { if (!resizer.classList.contains('is-dragging')) return; setWidth(host.getBoundingClientRect().right - e.clientX, false); });
    const endDrag = (e) => { if (!resizer.classList.contains('is-dragging')) return; resizer.classList.remove('is-dragging'); resizer.releasePointerCapture?.(e.pointerId); setWidth(currentWidth()); };
    resizer.addEventListener('pointerup', endDrag); resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('keydown', (e) => {
        const step = e.shiftKey ? 64 : 16, { min, max } = widthBounds(), w = currentWidth();
        const next = e.key === 'ArrowLeft' ? w + step : e.key === 'ArrowRight' ? w - step : e.key === 'Home' ? min : e.key === 'End' ? max : null; // the handle is the panel's left edge: left makes the comments wider
        if (next === null) return;
        e.preventDefault(); setWidth(next);
    });
    resizer.addEventListener('dblclick', () => setWidth(AC_DEFAULT_W));
    window.addEventListener('resize', () => { if (host.isConnected) setWidth(currentWidth(), false, !!host.style.getPropertyValue('--ac-w')); });
    setWidth(savedWidth || AC_DEFAULT_W, false, !!savedWidth);
    const reviewBar = el('div', 'ac-draft-bar'); reviewBar.hidden = true; host.after(reviewBar);
    host.append(resizer, panel); if (!opts.toggleHost) (dialog.querySelector('.artifact-viewer-actions') || dialog.querySelector('.artifact-viewer-header'))?.prepend(toggle);
    dialog.append(selBtn);
    // A live region for what the panel does (a comment posted, resolved, the one stepped to): outside the panel, which is out of the accessibility tree while the phone's sheet is shut.
    const live = el('div', 'ac-live'); live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite'); live.setAttribute('aria-atomic', 'true');
    dialog.append(live);
    let liveFlip = false;
    const announce = (msg) => { liveFlip = !liveFlip; live.textContent = msg + (liveFlip ? '' : '\u00a0'); }; // the same words twice are still a change
    // The document is a region a keyboard reaches; ] and [ step through the comments from it. (While an artifact is on show: the docked pane's body also draws files and images.)
    const region = (on) => { if (on) { body.tabIndex = 0; body.setAttribute('role', 'region'); body.setAttribute('aria-label', 'Document'); body.setAttribute('aria-keyshortcuts', '] ['); } else { for (const a of ['tabindex', 'role', 'aria-label', 'aria-keyshortcuts']) body.removeAttribute(a); } };
    const phone = window.matchMedia(PHONE_QUERY);
    const sheet = opts.sheet || (() => phone.matches); // the panel is a bottom sheet over the document
    const isOpen = () => panel.classList.contains('ac-sheet-open');
    const draftMode = () => !phone.matches && dialog.hasAttribute('data-document-review') && !!st.reviewDrafts?.snapshot().data?.drafts_supported; // the Needs-you document review, which holds comments as drafts (the same pair the CSS keys on): the comments are the page's column at every width, never a sheet to open, and no remembered "closed" shuts it (#21425: the column showed, dead, with its only opener hidden)
    const focusInput = () => { const i = panel.querySelector('.ac-input'); i?.focus(); i?.scrollIntoView({ block: 'nearest' }); }; // the box that opened is where the person looks: a long thread no longer leaves it below the fold (#15119)
    const preferenceKey = () => opts.preferenceKey ? opts.preferenceKey() : OPEN_KEY;
    const remember = (open) => { const key = preferenceKey(); if (key) browserLocal.set(key, open ? 'open' : 'closed'); };
    const remembered = () => { const key = preferenceKey(), choice = key ? browserLocal.get(key) : null; return choice === 'open' ? true : choice === 'closed' ? false : null; };
    const syncOn = () => dialog.classList.toggle('ac-on', !!st.shownNow && (phone.matches || isOpen() || !!st.data?.comments?.length)); // the width the dialog has WITH the column, open or shut: opening the comments no longer widens it under the pointer (#15119)
    const shown = opts.shown || (() => !dialog.hidden);
    // Available on both the side column and the bottom sheet; never reserve a
    // column the person cannot hide.
    const syncToggle = () => { toggle.hidden = !st.shownNow; };
    // The drawn text changes after the comments were placed (a code block coloured once highlight.js has loaded): their ranges follow it, a moment after it settles (#5311).
    let relocateTimer = 0;
    new MutationObserver(() => { if (!shown()) return; clearTimeout(relocateTimer); const again = () => { if (!st.data || !st.text) return; if (panelSelection()) { relocateTimer = setTimeout(again, 400); return; } paint(true); }; relocateTimer = setTimeout(again, 150); }).observe(body, { childList: true, subtree: true, characterData: true });

    // ── the data
    const allThreads = () => {
        const all = (st.data?.comments || []);
        const replies = new Map();
        for (const c of all) if (c.parentId != null && !c.deleted) { if (!replies.has(c.parentId)) replies.set(c.parentId, []); replies.get(c.parentId).push(c); }
        return all.filter(c => c.parentId == null && (!c.deleted || replies.has(c.id))).map(c => ({ c, replies: replies.get(c.id) || [] })).sort((a,b) => st.video ? (a.c.atS ?? Infinity) - (b.c.atS ?? Infinity) : 0);
    };
    // A comment made on an OLDER version of the series (read with series=1, every one of them carries fromVersion) is hidden while the latest is open, unless the person chose to show them (#13606, the Operator):
    // the list, the marks on the text and the marks on a video's timeline all come from threads(). A toggle in the head says how many are hidden and how many of those are unresolved.
    const isEarlier = c => c.fromVersion != null;
    const earlierShown = () => browserLocal.get(storeKey(EARLIER_KEY)) === 'show';
    const hiddenEarlier = c => isEarlier(c) && (c.resolved || !!st.video); // only the RESOLVED comments of earlier versions are folded away: one that still needs an answer is carried onto the latest version, marked 'from vN', until it is resolved (#15188, walk 8)
    const threads = () => allThreads().filter(t => earlierShown() || !hiddenEarlier(t.c));
    // A comment of an EARLIER version of the series (read with series=1) is `found` in this one (pinned on its text like any), `ambiguous` (the text is here more than once: never pinned to a guess) or gone
    // (`gone`, `unchecked`): the last two are listed apart and are about the older version's text, so nothing on this one's text marks them (#6472).
    const stampRange = c => `${st.videoTime?.(c.atS) || ''}${c.endS != null ? '–' + st.videoTime?.(c.endS) : ''}`;
    const groupOf = (c) => (c.fromVersion == null || c.carried === 'found') ? 'main' : c.carried === 'ambiguous' ? 'look' : c.resolved || st.video ? 'earlier' : 'main';
    const sendOffThroughHub = (c) => api.hubSendOff() && !!st.board && !!st.data?.canComment && !c.deleted && !c.resolved && c.parentId == null; // an open thread on a board, on a Hub page that does not forward Send to agent (#19854)
    const ownHex = (c) => c.artifactId || st.hex; // a carried comment's replies, resolving and edits go to the version it was written on
    // the box takes focus and is shown whole, Save/Cancel (or Comment/Reply) with it: it was cut at the bottom of the panel (#15239, walk 10 M12)
    const focusComposer = () => { const ta = panel.querySelector('.ac-input'); if (!ta) return; ta.focus({ preventScroll: true }); (ta.closest('.ac-composer') || ta).scrollIntoView({ block: 'nearest' }); };
    // Text in the panel the person has selected (to copy it): a redraw replaces its nodes and drops the selection, so nothing redraws the panel under it (the Operator, native app: 'After I highlight it it immediately is unselected')
    const panelSelection = () => { const s = window.getSelection?.(); return !!s && !s.isCollapsed && s.rangeCount > 0 && panel.contains(s.anchorNode) && panel.contains(s.focusNode) && !panel.querySelector('textarea:focus, input:focus'); };
    const openCount = () => threads().filter(t => !t.c.deleted && !t.c.resolved && groupOf(t.c) !== 'earlier' && (t.c.fromVersion == null || ['found', 'ambiguous'].includes(t.c.carried))).length;
    async function refresh() {
        if (!st.hex || (!st.text && !st.whole)) return;
        const hex = st.hex, gen = ctxGen;
        try {
            const data = sourcePolicy(await api.listComments(hex, st.server, st.board, st.series));
            if (hex !== st.hex || gen !== ctxGen) return;
            if (/^[a-f0-9]{64}$/.test(hex) && !st.video && !opts.readOnly?.()) {
                if (!st.reviewDrafts) st.reviewDrafts = createDraftReview({ hex, server: st.server, board: st.board });
                try {
                    const drafts = await st.reviewDrafts.refresh();
                    if (drafts?.drafts_supported && !drafts.can_write) { data.canComment = false; data.reason ||= 'Draft comments cannot be changed here. Your saved drafts stay private.'; }
                }
                catch (e) { data.canComment = false; data.reason ||= 'Private draft comments could not be loaded. Retry before adding a comment.'; }
                if (hex !== st.hex || gen !== ctxGen) return;
            }
            st.data = data; st.gone = false;
            if (!st.visibilitySet) {
                st.visibilitySet = true;
                setSheet(opts.initialOpen ?? remembered() ?? (st.video ? true : false)); /* no remembered choice: shut, whatever the file has (it opened for one file and not the next, #15119) */ // a docked pane too narrow for the column (it would be a sheet over the document) starts closed too (#14846: it opened over the file and froze it); the viewer: closed until the person opens it, and then as they left it, so the file has the whole width (#12225); the docked preview keeps opening when there are comments
            }
            if (st.wantThread != null) { const w = st.wantThread; st.wantThread = null; if (data.comments.some(c => c.id === w)) { setSheet(true); activate(w, false); } } // the thread the address names (#15253)
            if (st.composeLater) { const later = st.composeLater; st.composeLater = null; if (data.canComment && !data.locked) { st.composing = { anchor: later.anchor }; st.error = ''; setSheet(true); render(); focusComposer(); } } // a Comment pressed before the comments came (#20965)
        } catch (e) {
            if (hex !== st.hex || gen !== ctxGen) return;
            st.gone = true; st.data = null; st.composeLater = null; // no comments routes here (an older Coral, a hub that does not carry them): the viewer is as it was
        }
        render(); paint();
    }

    // Live replies (#13299): an open panel (a file's, a goal's) shows what arrives while it is open, an agent's reply above all, without reopening. A light read of the thread every few seconds while the panel is on screen
    // (nothing while the page is hidden, the panel is collapsed or nothing is open), redrawn only when the thread differs from the one on show, with the panel's scroll kept; a comment being written keeps its draft
    // (st.composing.draft) and its caret and selection, and the focus goes back to the same control (render does that). The count of new comments is said once to a screen reader.
    // An answer is only used by the context it was asked for: ctxGen moves on every open and close, and a late answer must match the generation, the file, the computer, the team and the series it was asked under, so a same-hash
    // file of another computer or team (or the same file reopened) never shows an old answer.
    const LIVE_MS = Number(globalThis.__coralCommentsPollMs) || 8000, sigOf = d => (d ? JSON.stringify([d.locked, d.comments]) : '');
    let liveTimer = 0, ctxGen = 0, liveBusyGen = -1;
    async function liveTick() {
        if (liveBusyGen === ctxGen || !st.hex || !st.data || (!st.text && !st.whole) || !panel.getClientRects().length) return;
        const gen = ctxGen, hex = st.hex, server = st.server, board = st.board, series = st.series; liveBusyGen = gen;
        try {
            const data = sourcePolicy(await api.listComments(hex, server, board, series));
            const priorDrafts = JSON.stringify(st.reviewDrafts?.snapshot().data);
            if (st.reviewDrafts && !st.reviewDrafts.snapshot().busy) {
                try { await st.reviewDrafts.refresh(); }
                catch { data.canComment = false; data.reason ||= 'Private draft comments could not be loaded. Retry before adding a comment.'; }
            }
            if (st.reviewDrafts?.snapshot().data?.drafts_supported && !st.reviewDrafts.snapshot().data.can_write) { data.canComment = false; data.reason ||= 'Draft comments cannot be changed here. Your saved drafts stay private.'; }
            const draftsChanged = priorDrafts !== JSON.stringify(st.reviewDrafts?.snapshot().data);
            if (gen !== ctxGen || hex !== st.hex || server !== st.server || board !== st.board || series !== st.series || !st.data || (!draftsChanged && sigOf(data) === sigOf(st.data)) || panelSelection()) return; // selected text waits: the next tick draws what changed once it is let go
            const added = data.comments.filter(c => !c.deleted).length - st.data.comments.filter(c => !c.deleted).length, top = panel.scrollTop;
            const ta = document.activeElement && document.activeElement.matches?.('.ac-input') && panel.contains(document.activeElement) ? document.activeElement : null, sel = ta ? [ta.selectionStart, ta.selectionEnd, ta.selectionDirection] : null; // the caret of a comment being written
            st.data = data; render(); paint(); panel.scrollTop = top;
            const now = document.activeElement;
            if (sel && now && now.matches?.('.ac-input') && panel.contains(now)) { try { now.setSelectionRange(sel[0], sel[1], sel[2] || 'none'); } catch { /* a textarea always takes it */ } }
            if (added > 0) announce(added === 1 ? 'A new comment arrived' : `${added} new comments arrived`);
        } catch { /* the next tick asks again */ } finally { if (liveBusyGen === gen) liveBusyGen = -1; }
    }
    const liveStart = () => { ctxGen++; clearInterval(liveTimer); liveTimer = pollEvery(liveTick, LIVE_MS, { machine: () => st.server || '' }); }; // pollEvery: its ticks wait out an overloaded Coral or computer and a hidden tab
    const liveStop = () => { ctxGen++; clearInterval(liveTimer); liveTimer = 0; };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && liveTimer) liveTick(); });

    const { locate, hover, paint: paintText, forget } = createHighlights({ st, dialog, body, panel, threads, groupOf, render });
    const paint = (relocate = true) => { paintText(relocate); st.frame?.sync(); }; // an HTML preview's marks follow the same threads (#622)
    const placed = id => st.ranges.has(id) || !!st.frame?.placed.has(id); // the comment's place is on show: in the drawn text, or marked in an HTML preview

    // ── the panel
    // What has focus in the panel, so a redraw (every action redraws it) puts it back on the same control, or, when that control is gone (a posted comment's composer), on the current card.
    function focusKey() {
        const a = document.activeElement;
        if (!a || !panel.contains(a)) return null;
        const card = a.closest('.ac-card, .ac-reply');
        const cls = [...a.classList].find(c => c.startsWith('ac-')) || a.tagName;
        return { id: a.dataset.focusId || '', card: card ? card.dataset.id : '', cls, text: (a.textContent || '').trim(), isCard: a.classList.contains('ac-card') };
    }
    function restoreFocus(k) {
        if (!k) return;
        if (k.id) { const t = panel.querySelector(`[data-focus-id="${k.id}"]`); if (t) { t.focus({ preventScroll: true }); return; } } // a control whose words flip (Show / Hide earlier versions) is found by its id, not its text
        const scope = k.card ? panel.querySelector(`.ac-card[data-id="${k.card}"], .ac-reply[data-id="${k.card}"]`) : panel;
        const cand = scope ? [...scope.querySelectorAll('button, textarea, a')].filter(n => n.classList.contains(k.cls) && (n.textContent || '').trim() === k.text) : [];
        const target = (k.cls === 'ac-lock' && panel.querySelector('.ac-lock')) || cand[0] || panel.querySelector('.ac-card.ac-active') || panel.querySelector('.ac-filter[aria-pressed="true"]');
        if (target) { if (!target.matches('button, textarea, a') && target.tabIndex < 0) target.tabIndex = -1; target.focus({ preventScroll: true }); }
    }
    function render() {
        const wasDraftDocument = dialog.classList.contains('av-draft-document');
        const draftDocument = !!st.reviewDrafts?.snapshot().data?.drafts_supported;
        dialog.classList.toggle('av-draft-document', draftDocument);
        if (wasDraftDocument !== draftDocument) dialog.dispatchEvent(new Event('av-review-layout'));
        syncPassageStop();
        const kept = focusKey();
        // The Send bar is kept as it is when a redraw would draw the same bar: a click that lands on the button while the live tick redraws would reach a node that is gone (#21484).
        const keptBar = { nodes: [...reviewBar.childNodes], html: reviewBar.innerHTML, hidden: reviewBar.hidden, key: reviewBar._barKey };
        panel.replaceChildren(); reviewBar.replaceChildren(); reviewBar.hidden = true;
        const show = (st.text || st.whole) && !st.gone && !!st.data;
        panel.hidden = !show; st.shownNow = show; syncToggle();
        if (show && draftMode() && !isOpen()) setSheet(true);
        syncOn();
        paintToggle();
        if (!show) return;
        const list = threads();
        st.video?.update(list.map(t => t.c).filter(c => st.showResolved || !c.resolved), st.active, !!st.data?.canComment && !st.data?.locked);
        const head = el('div', 'ac-head');
        const h = el('h3', 'ac-title', 'Comments'); h.append(el('span', 'ac-count', `${openCount()} open`));
        opts.onCanWrite?.(!!(st.data && st.data.canComment && !st.data.locked)); // the viewer shows Mark up only to someone who can comment (#12394)
        opts.onCount?.(openCount()); // a goal's Comments tab says how many are open (#11955)
        opts.onState?.({ composing: !!(st.composing && st.composing.anchor), count: openCount() }); // a file's diff (#13528): its icon says the count, and closes an empty thread whose composer was cancelled
        head.append(h);
        // Comments of earlier versions: hidden unless chosen, with how many (and how many of those still need an answer) so they stay findable (#13606).
        const earlierAll = allThreads().filter(t => hiddenEarlier(t.c) && !t.c.deleted);
        if (earlierAll.length) {
            const open = earlierAll.filter(t => !t.c.resolved).length, on = earlierShown(); // only a video still folds away unresolved ones too
            const words = open ? `${earlierAll.length} from earlier versions (${open} unresolved)` : `${earlierAll.length} resolved from earlier versions`;
            const eb = btn('ac-showearlier', on ? 'Hide earlier versions' : `Show ${words}`); eb.setAttribute('aria-pressed', String(on)); eb.dataset.focusId = 'showearlier';
            eb.title = on ? `Hide the ${words}` : `${words} are hidden while the latest version is open`;
            eb.addEventListener('click', () => { browserLocal.set(storeKey(EARLIER_KEY), on ? 'hide' : 'show'); render(); paint(); });
            head.append(eb);
        }
        // Resolved threads are out of the way, as in Docs: one toggle brings them back (and only while there are any).
        const nResolved = list.filter(t => t.c.resolved && !t.c.deleted).length;
        if (nResolved || st.showResolved) {
            const sr = btn('ac-showresolved', st.showResolved ? 'Hide resolved' : `Show resolved (${nResolved})`); sr.setAttribute('aria-pressed', String(st.showResolved));
            sr.addEventListener('click', () => { st.showResolved = !st.showResolved; render(); });
            head.append(sr);
        }
        const d = st.data;
        if (d.canLock && !(d.locked && d.lockScope === 'board')) { // a board-wide lock is not undone by the artifact Unlock (it deletes only the artifact lock): no button, the note says where (#14549)
          // one small lock beside the heading (#13578): closed lock = locked; the explanation is its tip, not a box
            const why = d.locked ? `Comments are locked: nobody can add comments to this ${opts.words?.subject || 'file'}. Press to unlock.` : `Locking stops anyone adding comments to this ${opts.words?.subject || 'file'}. You can unlock it any time.`;
            const lock = el('button', 'btn btn-quiet btn-icon btn-xs ac-lock'); lock.type = 'button';
            lock.append(el('span', 'material-icons', d.locked ? 'lock' : 'lock_open'));
            lock.setAttribute('aria-label', d.locked ? 'Unlock comments' : 'Lock comments'); lock.setAttribute('aria-pressed', String(!!d.locked)); lock.title = why;
            lock.addEventListener('click', async () => { try { await api.setLocked(st.hex, st.server, !d.locked); await refresh(); } catch (e) { showToast(e.message, true); } });
            head.append(lock);
        }
        const close = btn('ac-sheet-close ic-close', '', 'Hide the comments'); close.addEventListener('click', () => { userSet(false); toggle.focus(); }); head.append(close);
        panel.append(head);
        if (d.locked) panel.append(el('p', 'ac-note ac-locked', api.lockedWords(d, opts.words?.subject || 'file')));
        else if (!d.canComment) panel.append(el('p', 'ac-note ac-readonly', d.reason || 'You can read the comments here but not write them.'));
        const setup = !d.locked && askSetup();
        if (setup) { // Send to agent is not offered: say why, and where it is set up (#13230)
            const n = el('p', 'ac-note ac-ask-setup', setup.ssh ? 'Send to agent is not set up for this computer: this hub has no Approve secret for it. Open the computer, then choose Set up approvals.' : 'Send to agent is not set up for this computer: this hub has no Approve secret for it. Open the computer, then choose Approve through this hub.');
            const go = btn('ac-act ac-ask-setup-open', 'Open the computer'); go.addEventListener('click', async () => { // the viewer this panel is in closes first, or Computers opens behind it (#13251, UI Reviewer); a phone's viewer has its own history entry, whose Back lands after the click, so Computers opens once it has
                const viewer = document.querySelector('#artifact-viewer:not([hidden])');
                const settled = viewer && isPhoneLayout() ? new Promise(res => { window.addEventListener('popstate', () => res(), { once: true }); setTimeout(res, 600); }) : Promise.resolve();
                viewer?.querySelector('.artifact-viewer-close')?.click();
                for (const d of document.querySelectorAll('dialog[open]')) { try { d.close(); } catch { /* already closing */ } }
                await settled;
                const { openServersTab } = await importOnce('./servers_tab.js'); openServersTab(setup.id);
            });
            panel.append(n, go);
        }
        const wrap = el('ul', 'ac-list');
        const shownAll = list.filter(t => st.showResolved || !t.c.resolved);
        const shown = shownAll.filter(t => groupOf(t.c) === 'main');
        for (const t of shown) wrap.append(card(t));
        const groups = [['look', 'Needs a look', true], ['earlier', 'From earlier versions', false]];
        for (const [g, label, open] of groups) {
            const members = shownAll.filter(t => groupOf(t.c) === g);
            if (!members.length) continue;
            const li = el('li', 'ac-groupitem'), d = el('details', 'ac-group'); d.open = st.groupOpen[g] ?? open; d.dataset.group = g;
            d.append(el('summary', '', `${label} (${members.length})`));
            for (const t of members) d.append(card(t));
            d.addEventListener('toggle', () => { st.groupOpen[g] = d.open; });
            li.append(d); wrap.append(li);
        }
        if (!shownAll.length && !opts.compact && !st.reviewDrafts?.snapshot().data?.count) wrap.append(el('p', 'empty-state empty-state-tight', !d.canComment ? 'No open comments.' : st.text ? (isPhoneLayout() ? 'No open comments. Select some text to add one.' : 'No open comments. Select some text to add one, or Tab to the document and press Enter to choose a passage.') : opts.words?.empty || 'No open comments. Use the button below to comment on the whole document.'));
        panel.append(wrap);
        if (draftDocument) panel.append(draftPanel({ review: st.reviewDrafts, run, refresh, server: st.server, composing: !!st.composing, bar: reviewBar }));
        if (draftDocument) {
            const barKey = [st.reviewDrafts, st.hex, st.server, st.board, st.series];
            if (keptBar.key && keptBar.key.every((v, i) => v === barKey[i]) && keptBar.nodes.length && keptBar.html === reviewBar.innerHTML && keptBar.hidden === reviewBar.hidden) reviewBar.replaceChildren(...keptBar.nodes); // the same document and the same words: the old buttons, with their listeners
            reviewBar._barKey = barKey;
        } else reviewBar._barKey = null;
        const sendable = list.map(t => t.c).filter(c => canAsk(c) && !d.locked && unsent(c)); // a recorded send stays sent after reload, reply or expiry (#21769)
        if (st.bulkSent) { const b = st.bulkSent, who = b.agents.join(', '); const done = el('p', 'ac-send-done', `Sent ${plural(b.total, 'open comment')}${b.of > b.total ? ` of ${b.of}` : ''} to ${who}${b.queued ? ` (delivers when ${b.agents.length === 1 ? who : 'the agent'} is free)` : b.messages > 1 ? `, in ${b.messages} messages because of the size limit of one` : ', in one message'}. Each comment says where it stands.`); done.setAttribute('role', 'status'); panel.append(done); }
        if (!st.reviewDrafts?.snapshot().data?.drafts_supported && sendable.length) { const sendAll = btn('ac-send-open', `Send ${sendable.length === 1 ? '1 comment' : plural(sendable.length, st.bulkSent ? 'remaining open comment' : 'open comment')} to an agent`); sendAll.addEventListener('click', () => openMany(sendable)); panel.append(sendAll); }
        if (draftDocument && st.error && !st.composing && st.wholeComposerClosed) { const error = el('p', 'ac-error', st.error); error.setAttribute('role', 'alert'); panel.append(error); }
        if (st.composing && st.composing.anchor) panel.append(composer());
        else if (draftDocument && opts.inlineWhole && !st.wholeComposerClosed && d.canComment && !d.locked && !opts.compact) {
            st.wholeComposer ||= { anchor: { whole: true } };
            panel.append(composer(undefined, st.wholeComposer));
        } else if (d.canComment && !d.locked && !opts.compact) {
            const whole = btn('ac-whole', st.video ? 'Comment at playhead' : opts.words?.whole || 'Comment on the whole document'); whole.addEventListener('click', () => { const time = st.video?.current(); st.composing = { anchor: opts.wholeAnchor ? opts.wholeAnchor() : { whole: true }, ...time, ...(time ? { timeLabel: stampRange(time) } : {}) }; st.error = ''; render(); focusComposer(); });
            panel.append(whole);
        }
        const act = panel.querySelector('.ac-card.ac-active'); if (act && st.scrollCard) { st.scrollCard = false; act.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() }); }
        syncInert();
        restoreFocus(kept);
    }

    // One entry of a thread (the comment, then each reply), as Docs and Paper draw it: an avatar, the name in bold, a dot and the time, the text under it. On the thread's first entry the state (lines,
    // resolved, text changed) follows the time and Resolve sits at the right; a thin line joins the avatars down the thread (css). What this viewer may do to the entry (Edit, Delete) shows
    // when the card is hovered or has focus, always on a touch screen.
    function entry(c, top) {
        const e = el('div', 'ac-entry' + (top ? '' : ' ac-reply')); e.dataset.id = String(c.id);
        const av = avatar(c); e.append(c.authorKind === 'agent' ? linkAvatar(av, c.authorName || c.authorId, { board: boardTeamKey(st.server, st.board) }) : av); // an agent's circle and name open its chat (#12168)
        const main = el('div', 'ac-entry-main');
        const m = el('div', 'ac-meta');
        m.append(markBidi(c.authorKind === 'agent' ? agentLink(c.authorName || c.authorId, { board: boardTeamKey(st.server, st.board), cls: 'ac-author' }) : el('span', 'ac-author', nameOf(c)))); // the author's name is another person's text too (#14241)
        if (KIND[c.authorKind]) m.append(el('span', 'ac-kind', KIND[c.authorKind]));
        const dot = el('span', 'ac-dot', '·'); dot.setAttribute('aria-hidden', 'true'); m.append(dot);
        const time = el('span', 'ac-time', ago(c.createdAt)); time.title = c.createdAt; m.append(time);
        if (c.editedAt && !c.deleted) m.append(el('span', 'chip ac-pill', 'edited')); // a deleted comment's words are gone: it is not 'edited' any more (#15239, walk 10 M10)
        let resolveBtn = null;
        if (top) {
            const a = c.anchor || {};
            if (st.video && c.atS != null) { const seek = btn('ac-video-time', stampRange(c), `Seek to ${stampRange(c)}`); seek.addEventListener('click', () => { st.video.seek(c.atS); activate(c.id, true); }); m.append(seek); }
            if (a.start_line) m.append(el('span', 'ac-lines', a.end_line && a.end_line !== a.start_line ? `In the file, lines ${a.start_line} to ${a.end_line}` : `In the file, line ${a.start_line}`));
            if (c.resolved) m.append(el('span', 'chip ac-pill ac-pill-resolved', 'resolved'));
            if (c.fromVersion != null) {
                const g = groupOf(c);
                if (g === 'main') m.append(el('span', 'ac-from', `from v${c.fromVersion}`)); // muted text, not a pill
                else m.append(el('span', 'chip ac-pill ac-pill-orphan', g === 'look' ? 'text appears twice' : a.region ? 'area not placed' : 'text no longer present'));
            } else if (st.orphan.has(c.id)) m.append(el('span', 'chip ac-pill ac-pill-orphan', 'text changed'));
            if (opts.outdated && opts.outdated(c)) m.append(el('span', 'chip ac-pill ac-pill-orphan', 'outdated')); // a comment on an agent's diff whose lines are no longer in it (#12536): kept, never dropped, and never sent again
            if (!c.deleted && c.can.resolve) {
                const r = act(c.resolved ? 'Reopen' : 'Resolve', () => run(() => (c.resolved ? api.reopenComment : api.resolveComment)(ownHex(c), st.server, c.id), c.resolved ? 'Comment reopened' : 'Comment resolved'));
                r.classList.add('ac-resolve'); r.setAttribute('aria-label', `${c.resolved ? 'Reopen' : 'Resolve'} the thread by ${nameSaid(c)}`);
                resolveBtn = r;
            }
        }
        if (resolveBtn) { const row = el('div', 'ac-headrow'); row.append(m, resolveBtn); main.append(row); } // Resolve at the top right: the name line wraps beside it, never under it
        else main.append(m);
        main.append(editing(c) || (c.deleted ? el('p', 'ac-body ac-deleted', 'Comment deleted') : markBidi(linkArtifactRefsIn(el('p', 'ac-body', c.body), { server: st.server })))); // another person's words: their bidirectional controls are shown, not applied, and the text is its own isolate (#14113)
        if (!c.deleted && c.images && c.images.length && !editing(c)) main.append(pictures(c));
        if (top && c.fromVersion != null && c.carried !== 'found') main.append(el('p', 'ac-from ac-from-note', groupOf(c) === 'look' ? `From v${c.fromVersion}. The quote is in this version more than once, so it is not pinned to either.` : (c.anchor || {}).region ? `On v${c.fromVersion}. This version's picture is another size, so the area is not placed on it.` : `On v${c.fromVersion}. Its text is not in this version.`));
        if (top && c.fromVersion != null && c.carried !== 'found' && (c.anchor || {}).region && c.artifactId) { // the area, cut from the picture it was drawn on (#622 step 4)
            const slot = el('div', 'ac-area-thumb-slot'), r = c.anchor.region, url = api.commentImageUrl(c.artifactId, st.server);
            main.append(slot);
            importOnce('./artifact_comment_image.js').then(mod => { if (slot.isConnected) slot.replaceWith(mod.areaThumb(url, r)); }).catch(() => slot.remove());
        }
        main.append(actions(c, top));
        if (top && !canAsk(c) && sendOffThroughHub(c)) main.append(el('p', 'ac-note ac-send-help ac-send-hub', api.SEND_NOT_THROUGH_HUB)); // a phone through the Hub, switched off there: said, not missing (#19854)
        if (top && canAsk(c)) { const sp = el('p', 'ac-note ac-ask-status'); fillStatus(sp, c.id); main.append(sp); } // does the agent have it? said at rest, under the comment: the actions row is hidden until hover
        e.append(main);
        return e;
    }
    /** The pictures a comment carries, inline under its words, in the order they were sent: each is the image itself (its name for a screen reader) and opens whole in the viewer's own tab on a click. */
    function pictures(c) {
        const ul = el('ul', 'ac-pics'); ul.setAttribute('aria-label', 'Pictures in this comment');
        for (const p of c.images) {
            const li = el('li', 'ac-pic'), a = el('a', 'ac-pic-link'); a.href = api.commentImageUrl(p.hex, st.server); a.target = '_blank'; a.rel = 'noopener'; a.classList.add('mb-artifact-ref'); a.dataset.artifact = p.hex; a.dataset.server = st.server || LOCAL_SERVER;
            const img = el('img', 'ac-pic-img'); img.src = api.commentImageUrl(p.hex, st.server); img.alt = p.name || 'Picture in the comment'; img.loading = 'lazy'; img.decoding = 'async';
            a.append(img); li.append(a); ul.append(li);
        }
        return ul;
    }
    function card({ c, replies }) {
        // ac-composing: a card with its reply box open keeps its actions row when the box loses the focus, so nothing under it moves between a press and its release (#12301)
        const li = el('li', 'ac-card' + (st.active === c.id ? ' ac-active' : '') + (c.resolved ? ' ac-resolved' : '') + (st.composing && st.composing.parentId === c.id ? ' ac-composing' : '')); li.dataset.id = String(c.id); li.setAttribute('aria-label', `Comment by ${nameSaid(c)}`); li.setAttribute('role', 'group');
        const a = c.anchor || {};
        const q = markBidi(el('blockquote', 'ac-quote' + (st.orphan.has(c.id) ? ' ac-orphan' : ''), st.video && c.atS != null ? `Video: ${stampRange(c)}` : a.whole ? (opts.words?.quote || 'The whole document') : a.region && !a.quote ? AREA_WORDS : a.quote || '')); // the quoted text is the commenter's too (#14113)
        li.append(q);
        li.append(entry(c, true));
        for (const r of replies) li.append(entry(r, false));
        if (st.ask && st.ask.id === c.id) li.append(askBlock());
        if (c.fromVersion != null && !c.deleted && c.can.reply) li.append(el('p', 'ac-note ac-from-note ac-old-thread', `Written on version ${c.fromVersion}, before this one. Your reply is added to this comment, on version ${c.fromVersion}.`)); // a reply on an old version's thread is said, not silent (#15188, walk 8); plain words (walk 5, task #23400)
        // The reply box at the foot of the card, where Docs has it; it opens the composer in place.
        if (!c.deleted && c.can.reply && !(st.composing && st.composing.parentId === c.id)) {
            const rb = btn('ac-replybox', 'Reply…', `Reply to the comment by ${nameSaid(c)}`);
            rb.addEventListener('click', () => { st.composing = { parentId: c.id, hex: ownHex(c) }; st.error = ''; render(); focusComposer(); });
            li.append(rb);
        }
        if (st.composing && st.composing.parentId === c.id) li.append(composer());
        // a click on the card (not its buttons, links or boxes), or Enter on the card, goes to its text in the document (task #23138): a whole-document comment is only made current, one whose text changed says so
        const go = () => { if (placed(c.id)) jumpTo(c.id); else { activate(c.id, true); if (st.orphan.has(c.id)) announce('Its text changed: it is not in the document now'); } };
        if (placed(c.id)) li.tabIndex = 0;
        li.addEventListener('click', (e) => { if (e.target.closest('button, textarea, a, input, select, .ac-ask') || panelSelection()) return; go(); }); // the picker's own clicks (a checkbox) are not a click on the card: drawing it again would drop the box that was ticked
        li.addEventListener('keydown', (e) => { if (e.target !== li || e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return; e.preventDefault(); go(); });
        // The card and its highlight light each other while the pointer is on either (a click makes them current).
        li.addEventListener('pointerenter', () => hover(c.id)); li.addEventListener('pointerleave', () => hover(null));
        return li;
    }
    function actions(c, top) {
        const row = el('div', 'ac-actions');
        if (c.deleted) return row;
        const who = nameSaid(c);
        if (c.can.edit) row.append(commentIcon(act('Edit', () => { st.composing = { editId: c.id }; st.error = ''; render(); focusComposer(); }), 'Edit', who));
        if (c.can.delete) row.append(commentIcon(act('Delete', () => confirmThen(`Delete this comment?${(() => { const read = [...new Set((c.asks || []).filter(k => k.agent && (k.seen || k.readAt || k.replies)).map(k => k.agent))]; return read.length ? ` ${read.join(' and ')} already read it, and keeps what it read.` : ''; })()}`, () => run(() => api.deleteComment(ownHex(c), st.server, c.id), 'Comment deleted'))), 'Delete', who));
        // Send to agent (#6357, #6456): the owner, on this computer, for a thread of this board that is open; never through Coral Hub. Hidden while an ask is queued (sent but not yet read or replied: the status line says where it stands, and the button would just confuse; #17734).
        if (!st.reviewDrafts?.snapshot().data?.drafts_supported && top && canAsk(c) && !(c.asks || []).some(k => k.open && k.agent && !k.replies && !(k.readAt || k.seen))) { const b = act('Send to agent', () => openAsk(c)); b.classList.add('ac-ask-open'); b.setAttribute('aria-label', `Send the comment by ${nameSaid(c)} to an agent`); b.setAttribute('aria-expanded', String(!!st.ask && st.ask.id === c.id)); row.append(b); }
        // not an .ac-act: it writes nothing, so a read-only viewer has it too
        if (top && placed(c.id)) { const j = btn('ac-jump', 'Show in text', `Show the text of the comment by ${who} in the document`); j.addEventListener('click', () => jumpTo(c.id)); row.append(j); }
        return row;
    }
    const act = (text, label, fn) => { if (typeof label === 'function') { fn = label; label = ''; } const b = btn('ac-act', text, label); b.addEventListener('click', fn); return b; };

    const { resetAsk, canAsk, askSetup, openAsk, openMany, askBlock, unsent, fillStatus } = createAsk({ st, panel, render, announce, refresh, ownHex, uploaderHint: opts.uploader, ago });
    function confirmThen(msg, fn) { if (window.showConfirmModal) window.showConfirmModal('Delete comment', msg, fn, undefined, { label: 'Delete comment', danger: true }); else fn(); }
    async function run(fn, said) {
        if (st.busy) return;
        st.busy = true;
        // Reviews already show the error inline and announce success; a duplicate toast covers the comment.
        const reviewFeedback = !!st.reviewDrafts?.snapshot().data?.drafts_supported;
        const hadKeys = panel.contains(document.activeElement); // the keyboard was in the comment box: it must not be dropped on the page when the box goes (#15174)
        try { const sentTo = await fn(); st.error = ''; st.composing = null; st.wholeComposer = null; await refresh(); if (hadKeys && (!document.activeElement || document.activeElement === document.body || !document.activeElement.isConnected)) (panel.querySelector(`.ac-card[data-id="${st.active}"] .ac-replybox`) || panel.querySelector('.ac-card .ac-replybox') || toggle).focus(); if (said) announce(said + (typeof sentTo === 'string' && sentTo ? `. Sent to ${sentTo}` : sentTo && sentTo.queuedFor ? `. Queued for ${sentTo.queuedFor}, delivers when it's free` : '')); if (!reviewFeedback && typeof sentTo === 'string' && sentTo) showToast(`Sent to ${sentTo}`, false); else if (!reviewFeedback && sentTo && sentTo.queuedFor) showToast(`Queued for ${sentTo.queuedFor}, delivers when it's free`, false); } // the owner's comment reaches the agent on its own (#12203): the person sees who got it
        catch (e) { st.error = e.message || 'The change was refused.'; if (!reviewFeedback) showToast(st.error, true); render(); }
        finally { st.busy = false; }
    }

    const { composer, editing } = createComposer({ st, render, run, ownHex });

    // ── a comment's text from its card, and the next or previous comment from the document, by keyboard
    function jumpTo(id) {
        if (sheet()) setSheet(false); // first: a phone's sheet covers the text, and the page under it is laid out again when it goes
        activate(id, true);
        if (!st.ranges.has(id) && st.frame?.placed.has(id)) st.frame.show(id); // a mark in an HTML preview: the frame scrolls to it and lights it
        flash(id);
        body.focus({ preventScroll: true });
    }
    // The text a comment is on, lit for a moment when its card is chosen (task #23138): the eye finds it after the jump.
    let flashTimer = 0;
    function flash(id) {
        const hl = window.CSS && CSS.highlights, r = st.ranges.get(id);
        if (!hl || !r || typeof Highlight !== 'function') return;
        const h = new Highlight(r); h.priority = 1; hl.set('ac-flash', h);
        clearTimeout(flashTimer); flashTimer = setTimeout(() => hl.delete('ac-flash'), 1200);
    }
    function step(dir) {
        const ids = [...panel.querySelectorAll('.ac-card')].map(c => Number(c.dataset.id)).filter(placed);
        if (!ids.length) { announce('No comments on this text'); return; }
        const at = ids.indexOf(st.active);
        const id = ids[at < 0 ? (dir > 0 ? 0 : ids.length - 1) : (at + dir + ids.length) % ids.length];
        activate(id, true); st.scrollCard = true; paint();
        const c = threads().find(t => t.c.id === id);
        announce(`Comment ${ids.indexOf(id) + 1} of ${ids.length}: ${c ? bidiWritten(c.c.body).slice(0, 80) : ''}`);
    }
    body.addEventListener('keydown', (e) => {
        if (e.target !== body || e.ctrlKey || e.metaKey || e.altKey || !st.data) return;
        if (e.key === ']') { e.preventDefault(); step(1); } else if (e.key === '[') { e.preventDefault(); step(-1); }
    });
    // A hidden panel is out of reach at every width; an open sheet also removes the document behind it from Tab and screen readers.
    const footEl = dialog.querySelector('.artifact-viewer-foot'); // the viewer's footer (Approve, Request changes, Close): a phone's sheet ends above it, never over it (#15165)
    const footRoom = () => { panel.style.bottom = footEl && phone.matches && sheet() && panel.classList.contains('ac-sheet-open') ? `${Math.max(0, Math.round((panel.offsetParent || dialog).getBoundingClientRect().bottom - Math.min(footEl.getBoundingClientRect().top, reviewBar.hidden ? Infinity : reviewBar.getBoundingClientRect().top)))}px` : ''; panel.style.setProperty('--ac-foot', panel.style.bottom || '0px'); }; // the sheet's height limit leaves the same room (--ac-foot: with the keyboard up the sheet was as tall as the viewer and its header went above the screen); an inline bottom (from the footer's top to the viewer's bottom: its padding and the safe area count): the start CSS has no room for a rule
    if (footEl && typeof ResizeObserver === 'function') new ResizeObserver(footRoom).observe(footEl); if (typeof ResizeObserver === 'function') new ResizeObserver(footRoom).observe(reviewBar); // the Send comments bar is between the file and the footer: the sheet ends above it too (task #23425) // the review buttons arrive after the viewer opens
    function syncInert() {
        footRoom();
        const open = panel.classList.contains('ac-sheet-open');
        panel.inert = !st.shownNow || !open;
        body.inert = !!st.shownNow && sheet() && open && !st.video && phone.matches && !draftMode(); // only a phone's sheet is modal: a docked pane's open sheet leaves the file above it to scroll (#14846)
    }
    phone.addEventListener('change', () => { syncInert(); syncOn(); });
    dialog.addEventListener('av-review-layout', () => { if (st.shownNow && draftMode() && !isOpen()) setSheet(true); setWidth(currentWidth(), false, !!host.style.getPropertyValue('--ac-w')); }); // the review context (data-document-review) arrives after the comments: the column opens when it does
    if (opts.observe && typeof ResizeObserver === 'function') new ResizeObserver(() => { syncInert(); syncToggle(); paintToggle(); }).observe(opts.observe); // the pane's width decides whether the panel is a sheet

    // ── a card or a highlight is made current, and the other follows
    const syncThread = id => importOnce('./open_link.js').then(m => m.keepThread(id)).catch(() => {}); // the address names the thread on show (#15253)
    function activate(id, fromCard) {
        st.active = id; st.scrollCard = !fromCard;
        syncThread(id);
        paint(false);
        const r = st.ranges.get(id);
        if (fromCard && r) reveal(r);
    }
    // The commented text in the middle of its scroller; a block taller than the scroller is scrolled to the text, not to the block's middle (task #23138).
    function reveal(r) {
        const el = r.startContainer.parentElement || body;
        let sc = el.parentElement; while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
        if (!sc || sc === document.body || el.getBoundingClientRect().height <= sc.clientHeight) { el.scrollIntoView({ block: 'center', behavior: scrollBehavior() }); return; }
        const b = r.getBoundingClientRect(), box = sc.getBoundingClientRect();
        sc.scrollBy({ top: b.top - box.top - (box.height - b.height) / 2, behavior: scrollBehavior() });
    }
    // The comment whose text is under the point, if any.
    function rangeIdAt(x, y) {
        const pos = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
        const range = pos ? null : (document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null);
        const node = pos ? pos.offsetNode : range && range.startContainer, off = pos ? pos.offset : range && range.startOffset;
        if (!node) return null;
        for (const [id, r] of st.ranges) { try { if (r.isPointInRange(node, off)) return id; } catch { /* a range gone with its nodes */ } }
        return null;
    }
    body.addEventListener('click', (e) => {
        if (!st.data || !st.ranges.size) return;
        const id = rangeIdAt(e.clientX, e.clientY);
        if (id != null && window.getSelection().isCollapsed) { st.active = id; st.scrollCard = true; paint(false); userSet(true); syncThread(id); } // a commented passage opens the panel at its thread
    });
    let hoverFrame = 0;
    body.addEventListener('mousemove', (e) => {
        if (!st.data || !st.ranges.size || hoverFrame) return;
        hoverFrame = requestAnimationFrame(() => { hoverFrame = 0; hover(rangeIdAt(e.clientX, e.clientY)); });
    });
    body.addEventListener('mouseleave', () => hover(null));

    // ── an HTML preview's marks (#622): its controller announces itself when the preview is drawn, and the panel binds to it
    function bindFrame(wrapper) {
        const ctl = wrapper && wrapper.coralMarks;
        if (!ctl || st.frameCtl === ctl) return; // bound already, or binding (the module is loading)
        st.frame?.detach(); st.frame = null; st.frameSel = null; st.frameCtl = ctl;
        const lifetime = st.lifetime;
        importOnce('./artifact_comment_frame.js').then(m => {
            if (lifetime !== st.lifetime || st.frameCtl !== ctl || !ctl.frame.isConnected) return;
            st.frame = m.bindFrameComments(ctl, wrapper, {
                st, threads, groupOf, render,
                drawing: () => { if (isPhoneLayout()) setSheet(false, { force: true }); }, // a phone's sheet covers the preview: it steps aside while a block is chosen, and opens again on the composer
                placeSelButton, hideSelButton: () => { selBtn.hidden = true; },
                compose: anchor => { st.composing = { anchor }; st.error = ''; selBtn.hidden = true; userSet(true); setSheet(true); render(); focusComposer(); },
                fromMark: id => { st.active = id; st.scrollCard = true; paint(false); userSet(true); syncThread(id); },
            });
            st.frame.sync();
        }).catch(() => { /* no marks: whole-document comments as before */ });
    }
    const unbindFrame = () => { st.frame?.detach(); st.frame = null; st.frameCtl = null; st.frameSel = null; };
    body.addEventListener('coral-marks-ready', e => bindFrame(e.target));
    // ── a picture's areas (#622 step 4): "Comment on an area", and the open comments' areas drawn over it; it takes the frame's seam (placed, show, sync, detach)
    function bindImage() {
        const img = body.querySelector('.image-panes:not(.image-panes-compare) .image-pane-frame img');
        if (!img || st.frameCtl === img || /^data:image\/svg/i.test(img.getAttribute('src') || '')) return; // an SVG takes no area (the server measures PNG, JPEG, GIF and WebP)
        st.frame?.detach(); st.frame = null; st.frameSel = null; st.frameCtl = img;
        const lifetime = st.lifetime;
        importOnce('./artifact_comment_image.js').then(m => {
            if (lifetime !== st.lifetime || st.frameCtl !== img || !img.isConnected) return;
            st.frame = m.bindImageComments(img.closest('.image-pane-frame'), img, {
                st, threads, groupOf,
                drawing: () => { if (isPhoneLayout()) setSheet(false, { force: true }); }, // a phone's sheet covers the picture: it steps aside while the area is drawn, and opens again on the composer
                compose: anchor => { st.composing = { anchor }; st.error = ''; selBtn.hidden = true; userSet(true); setSheet(true); render(); focusComposer(); },
                fromMark: id => { st.active = id; st.scrollCard = true; paint(false); userSet(true); syncThread(id); },
            });
            st.frame.sync();
        }).catch(() => { /* no areas: whole-document comments as before */ });
    }

    // ── the Comment button by a selection
    let selTimer = 0;
    function selectionAnchor() {
        const sel = window.getSelection();
        if (!st.text || !st.data || !st.data.canComment || st.data.locked || !sel || sel.isCollapsed || !sel.rangeCount) return null; // a document that is not text takes whole-document comments only
        return anchorOf(sel.getRangeAt(0));
    }
    function anchorOf(r) { // the anchor of a range of the document: a selection's, or a passage chosen by keyboard (#15173)
        if (dialog.classList.contains('av-comparing') || !body.contains(r.commonAncestorContainer)) return null; // Diff text spans two versions; keep passage anchors on the original document.
        const before = document.createRange(); before.setStart(body, 0); before.setEnd(r.startContainer, r.startOffset);
        const after = document.createRange(); after.setStart(r.endContainer, r.endOffset); after.setEnd(body, body.childNodes.length);
        const a = buildAnchor(before.toString(), r.toString(), after.toString(), st.source);
        return a ? { anchor: a, rect: r.getBoundingClientRect() } : null;
    }
    function syncSelButton() {
        if (st.frameSel) { const own = window.getSelection?.(); if (!own || own.isCollapsed) return; st.frameSel = null; } // a selection in an HTML preview places the button itself (placeSelButton), until one is made out here
        if (!shown()) { selBtn.hidden = true; return; }
        const s = selectionAnchor();
        selBtn.hidden = !s;
        if (!s) return;
        placeSelButton(s.rect);
    }
    function placeSelButton(rect) {
        if (!shown()) { selBtn.hidden = true; return; }
        selBtn.hidden = false;
        const s = { rect };
        // the button's own width, kept inside the dialog (it was cut at the dialog's right edge, #15231), and below the selection, or above it when there is no room below
        const box = (dialog.querySelector('.artifact-viewer-content') || dialog).getBoundingClientRect(), wide = selBtn.offsetWidth || 120, tall = selBtn.offsetHeight || 36, lo = Math.max(8, box.left + 8), hi = Math.min(window.innerWidth - 8, box.right - 8) - wide;
        let x = Math.max(lo, Math.min(s.rect.right - 40, hi)), below = s.rect.bottom + 6, y = below + tall <= Math.min(window.innerHeight, box.bottom) - 8 ? below : Math.max(8, s.rect.top - tall - 6);
        const foot = window.matchMedia?.('(pointer: coarse)').matches && dialog.querySelector('.artifact-viewer-foot'); // a touch screen (walk 11 M3): not over the lines under the selection, but above the bar, on the right
        if (foot) { const bottom = foot.getClientRects().length ? foot.getBoundingClientRect().top : reviewBar.getClientRects().length ? reviewBar.getBoundingClientRect().top : box.bottom; const h = selBtn.offsetHeight || 44, w = selBtn.offsetWidth || 110, t = bottom - h - 8; x = window.innerWidth - w - 12; y = s.rect.bottom + 6 > t - 4 ? Math.max(8, s.rect.top - h - 6) : t; }
        selBtn.style.left = x + 'px'; selBtn.style.top = y + 'px';
    }
    document.addEventListener('selectionchange', () => { if (!shown()) return; clearTimeout(selTimer); selTimer = setTimeout(syncSelButton, 120); });
    selBtn.addEventListener('mousedown', (e) => e.preventDefault()); // the selection stays while the button is pressed
    selBtn.addEventListener('click', () => {
        const s = st.frameSel ? { anchor: st.frameSel } : selectionAnchor();
        st.frameSel = null;
        if (!s) return;
        st.composing = { anchor: s.anchor }; st.error = ''; selBtn.hidden = true;
        window.getSelection().removeAllRanges();
        userSet(true); render(); // the new comment opens the panel
        focusComposer();
    });

    // ── a passage by keyboard (#15173, Beta walk 7 H1: a document cannot be selected from the keyboard, so there was no way to comment on a passage)
    // Tab reaches the document; Enter or C there starts choosing a passage (a paragraph, list item, heading, quote, code block or table row); Up and Down move, Enter or C comments on it, Escape goes back to the document.
    const PASSAGES = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr, dt, dd';
    const passages = () => [...body.querySelectorAll(PASSAGES)].filter(b => !b.querySelector(PASSAGES) && b.textContent.trim() && b.getClientRects().length);
    const canPassage = () => shown() && st.text && st.data && st.data.canComment && !st.data.locked && !st.composing;
    body.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || !canPassage()) return;
        const onBody = e.target === body, at = onBody ? -1 : passages().indexOf(e.target.closest(PASSAGES));
        if (!onBody && at < 0) return;
        const key = e.key === 'c' || e.key === 'C' ? 'c' : e.key;
        if (onBody && (key === 'Enter' || key === 'c')) {
            const list = passages(), top = body.getBoundingClientRect().top, first = list.find(b => b.getBoundingClientRect().bottom > top) || list[0];
            if (!first) return;
            e.preventDefault(); list.forEach(b => { b.tabIndex = -1; }); first.focus();
            announce('Choosing a passage to comment on. Up and Down move, Enter comments on it, Escape leaves.');
            return;
        }
        if (onBody) return;
        const list = passages();
        if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
            e.preventDefault();
            const to = key === 'Home' ? 0 : key === 'End' ? list.length - 1 : Math.min(list.length - 1, Math.max(0, at + (key === 'ArrowDown' ? 1 : -1)));
            list[to].tabIndex = -1; list[to].focus(); list[to].scrollIntoView({ block: 'nearest' });
        } else if (key === 'Escape') { e.preventDefault(); e.stopPropagation(); body.focus(); }
        else if (key === 'Enter' || key === 'c') {
            const r = document.createRange(); r.selectNodeContents(list[at]);
            const s = anchorOf(r); if (!s) return;
            e.preventDefault(); st.composing = { anchor: s.anchor }; st.error = ''; userSet(true); render();
            panel.querySelector('.ac-input')?.focus();
        }
    });
    function syncPassageStop() { // the document is a tab stop while a person can comment on a text in it
        const on = !!(st.text && st.data && st.data.canComment && !st.data.locked);
        if (on) { body.tabIndex = 0; body.setAttribute('role', 'group'); body.setAttribute('aria-label', 'Document: press Enter to choose a passage to comment on'); }
        else if (body.getAttribute('aria-label') === 'Document: press Enter to choose a passage to comment on') { body.removeAttribute('tabindex'); body.removeAttribute('role'); body.removeAttribute('aria-label'); }
    }

    // ── the phone's sheet
    let sheetOverlay = 0; // the sheet's entry in overlay_history.js while it is open on a phone (#5219)
    function setSheet(open, { popped = false, force = false } = {}) {
        if (!open && !force && draftMode()) open = true;
        if (open === panel.classList.contains('ac-sheet-open')) return;
        panel.classList.toggle('ac-sheet-open', open);
        syncInert();
        syncOn();
        paintToggle();
        if (open && !sheetOverlay && isPhoneLayout() && !draftMode()) sheetOverlay = pushOverlay(() => setSheet(false, { popped: true }));
        else if (!open && sheetOverlay) { const id = sheetOverlay; sheetOverlay = 0; if (!popped) popOverlay(id); }
    }
    function paintToggle() {
        const open = panel.classList.contains('ac-sheet-open');
        toggle.setAttribute('aria-expanded', String(open));
        const n = openCount();
        toggle.textContent = n ? `Comments (${n})` : 'Comments';
        toggle.setAttribute('aria-label', toggle.textContent);
    }
    // Remember explicit actions; the count-based initial default never writes a preference.
    function userSet(open) { setSheet(open); remember(open); }
    toggle.addEventListener('click', () => userSet(!isOpen()));
    // Escape closes the docked pane's open sheet and puts focus back on its toggle (#5371); the composer's own Escape (cancel) stops the key before it gets here, and the viewer's dialog keeps Escape for itself.
    panel.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || draftMode() || !opts.sheet || !sheet() || !panel.classList.contains('ac-sheet-open')) return;
        e.preventDefault(); e.stopPropagation(); setSheet(false); toggle.focus();
    });

    return {
        /** The Comments button in either layout: the owner places it when toggleHost was given. */
        toggle,
        /** Snapshot the resolvable threads before a review decision; resolve only after approval succeeds. */
        reviewTargets: () => st.reviewDrafts?.snapshot().data?.targets || [],
        approvalThreads() {
            const hex = st.hex, server = st.server, gen = ctxGen;
            const rows = threads().map(t => t.c).filter(c => !c.deleted && !c.resolved && c.can.resolve && (c.fromVersion == null || ['found', 'ambiguous'].includes(c.carried)));
            return { count: rows.length, resolve: async () => {
                for (const c of rows) await api.resolveComment(c.artifactId || hex, server, c.id);
                if (hex === st.hex && gen === ctxGen) await refresh();
            } };
        },
        beforeLeave(leave) {
            const count = st.reviewDrafts?.snapshot().data?.count || 0;
            if (!count) return false;
            showConfirmModal('Leave document?', 'Your drafts stay saved. No comments have been sent. You can continue this review from the Inbox.', leave, undefined, { label: 'Leave and keep drafts', cancelLabel: 'Back to review', danger: false });
            return true;
        },
        /** Open a newly sent edit's existing artifact thread without discarding a composer. */
        async showThread(id) {
            const hex = st.hex, gen = ctxGen; await refresh();
            if (hex !== st.hex || gen !== ctxGen || !st.data?.comments.some(c => c.id === id)) return false;
            setSheet(true); activate(id, false); render();
            const card = panel.querySelector(`.ac-card[data-id="${id}"]`); if (card) { card.tabIndex = -1; card.focus(); }
            return true;
        },
        /** Whether the panel (a phone's sheet) is open, and open or close it without remembering a choice: the version compare closes the sheet that would hide the document from the keyboard. */
        sheetOpen: () => isOpen(), setSheet: (open) => setSheet(open),
        /** A new artifact is on show. */
        // The computer whose artifact it is: the caller's, else the one on show (the rule renderArtifact reads the content by); a bare /api/ route is the hub's own and 404s there (#6245).
        open(hex, server, board, series = false) { unbindFrame(); st.reviewDrafts?.close(); st.reviewDrafts = null; liveStart(); st.lifetime++; resetAsk(); st.video?.close(); st.video = null; st.videoTime = null; dialog.classList.remove('avc-video'); st.series = !!series; region(false); { const hl = window.CSS && CSS.highlights; if (hl) { hl.delete('ac-comment'); hl.delete('ac-active'); } } forget(); st.hex = hex; st.server = server || contextServer(); st.board = board; st.data = null; st.active = null; st.composeLater = null; st.composing = null; st.wholeComposer = null; st.wholeComposerClosed = false; st.error = ''; st.text = false; st.whole = false; st.gone = false; st.filter = 'open'; st.visibilitySet = false; render(); setSheet(false, { force: true }); importOnce('./open_link.js').then(m => { st.wantThread = m.takeThread('coral://artifacts/' + hex); }).catch(() => {}); },
        /** The document was drawn: `text` says whether it is text the comments apply to. */
        /** The document drawn is not text the comments can point into (HTML in its frame, a picture, a PDF, a table, a video, a download): the panel is there for a comment on the whole document. */
        /** Mark up in the viewer (#12367): the marked copy of the picture on show starts a comment on the whole file, in the tray with the text box ready, and the panel (a phone's sheet) opens on it. Resolves false when this person cannot comment here. */
        async composeWithPicture(blob, name) {
            if (!st.hex || !st.data || !st.data.canComment || st.data.locked) return false;
            if (!st.composing || st.composing.editId) st.composing = { anchor: { whole: true } }; // a comment already being written keeps its words and takes the picture too
            st.error = ''; setSheet(true); render();
            const cm = st.composing; focusComposer();
            if (cm.tray) cm.tray.add([new File([blob], name || 'marked-picture.png', { type: blob.type })]);
            return true;
        },
        /** Whether a comment is being written now (a draft stays while the panel is hidden). */
        isComposing: () => !!(st.composing && st.composing.anchor),
        /** A comment on an anchor the caller made (the lines selected in an agent's diff, #12536): the composer opens on it, in the panel. Resolves false when this person cannot comment here. */
        composeOn(anchor) {
            if (st.hex && !st.data && !st.gone) { st.composeLater = { anchor }; return true; } // the comments are still coming: the composer opens when they have, a press on Comment is not lost (#20965)
            if (!st.hex || !st.data || !st.data.canComment || st.data.locked) return false;
            st.composing = { anchor }; st.error = ''; setSheet(true); render(); focusComposer();
            return true;
        },
        async docWhole() {
            st.source = ''; st.text = false; st.whole = true;
            bindFrame(body.querySelector('.artifact-linked-preview'));
            bindImage();
            const video = body.querySelector('video'), hex = st.hex, lifetime = st.lifetime;
            if (video && !st.video) {
                try {
                    const m = await importOnce('./artifact_video_comments.js');
                    if (lifetime !== st.lifetime || hex !== st.hex || !video.isConnected || st.video) return;
                    st.videoTime = m.videoTime;
                    st.video = m.attachVideoComments(video, {
                        onComment: time => { if (!st.data?.canComment || st.data.locked) return; st.composing = { anchor: { whole: true }, ...time, timeLabel: stampRange(time) }; st.error = ''; setSheet(true); render(); focusComposer(); },
                        onActivate: id => { activate(id, false); setSheet(true); },
                    });
                    dialog.classList.add('avc-video'); region(true); setSheet(true);
                } catch (e) { showToast('Video review controls could not be loaded. ' + e.message, true); }
            }
            refresh();
        },
        docRendered(source, text) { st.source = source || ''; st.text = !!text; if (!st.text) { render(); return; } region(true); refresh(); },
        close() { unbindFrame(); st.reviewDrafts?.close(); st.reviewDrafts = null; liveStop(); st.lifetime++; resetAsk(); st.video?.close(); st.video = null; st.videoTime = null; dialog.classList.remove('avc-video'); hover(null); setSheet(false, { force: true }); region(false); forget(); st.ranges.clear(); st.hex = null; st.data = null; st.composeLater = null; clearTimeout(selTimer); selBtn.hidden = true; const hl = window.CSS && CSS.highlights; if (hl) { hl.delete('ac-comment'); hl.delete('ac-active'); } render(); },
    };
}
