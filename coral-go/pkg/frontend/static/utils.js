// Load order only (#4996): the imports below with no names are loaded for what the module registers at load, in the order this module imported them before the split (the startup-sequence golden records it).
import './routes.js';
import { importOnce } from './import_once.js';
import './vendor_loader.js';
import './agent_view.js';
import { browserLocal } from './safe_storage.js';
import './dock_page.js';
import { showToast } from './notifications.js';
import { markHidden } from './visible_marks.js';
export { MORE_DOTS_SVG, escapeAttr, escapeHtml, tagColor } from './html_escape.js';
export { notificationLinkTarget, showAlertNotification, showNotificationToast, showToast, showWorkflowNotification } from './notifications.js';
export { buildWelcome, showView, viewChanges } from './view_switch.js';
export { DOMPURIFY_CONFIG, artifactRefHex, highlightCodeIn, keepFragmentsInside, renderMarkdown, renderMarkdownStrict, sanitizeHtml, sanitizeMarkdown } from './markdown.js';
export { isImagePath, isMediaPath, renderImagePanes, renderMediaPanes } from './media_panes.js';
export { _boardBodyCacheStatsForTests, boardMessageDisplayText, askBadge, externalMessageBadge, replyWithHtml, hubUserBadge, boardSenderName, labelCodeBlocks, renderBoardMessageBody, setBoardMentionNames, highlightMentionsIn } from './board_message_text.js';
export { AGENT_NAME_PALETTE, agentNameColor, boardMessageColorStyle, boardTextColor, getAgentColor, hexToRgba } from './agent_colors.js';
/* Utility functions: HTML escaping and toast notifications */

// Debug logging — enabled via ?debug=1 URL param or localStorage coral-debug=1
const _debugEnabled = new URLSearchParams(location.search).has('debug') ||
    browserLocal.get('coral-debug') === '1';

export function dbg(...args) {
    if (_debugEnabled) console.log('[coral]', ...args);
}

















 


























/** The dashboard's board identity: the reserved Operator subscriber that task
 *  actions already use (agent_docs/board.md). Team chat posted as "dashboard"
 *  before #3171; those messages still render as the Operator's. */
export const OPERATOR_ID = 'Operator';
export function isOperatorId(id) { return id === 'Operator' || id === 'dashboard'; }

/** Label fenced code blocks with their language (shown by .chat-prose CSS). */
/** Copy text to the clipboard. navigator.clipboard needs a secure context
 *  (https or localhost), so a dashboard opened over plain http from another
 *  machine falls back to a hidden textarea. Resolves to whether it worked. */
export async function copyText(text) {
    try {
        if (window.isSecureContext && typeof navigator.clipboard?.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch { /* a refused async clipboard may still allow the copy command */ }
    const back = document.activeElement, selection = window.getSelection();
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
    const inputSelection = back && typeof back.selectionStart === 'number' ? [back.selectionStart, back.selectionEnd, back.selectionDirection] : null;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.readOnly = true;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    try {
        // A native modal makes the rest of the page inert, including a body-level textarea.
        (back?.closest('dialog[open]') || document.body).append(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        return document.execCommand('copy') === true;
    } catch { return false; } finally {
        ta.remove();
        if (back?.isConnected) back.focus({ preventScroll: true });
        if (inputSelection) back.setSelectionRange(...inputSelection);
        if (selection) { selection.removeAllRanges(); for (const range of ranges) selection.addRange(range); }
    }
}

































export function copyBranchName(btn) {
    // The live header's chip is .branch-chip; the history header's is .title-branch (its copy
    // button threw before #3645's test found it).
    const chip = btn.closest(".branch-chip, .title-branch");
    const branchText = chip ? chip.querySelector(".branch-text").textContent : "";
    if (!branchText) return;
    copyText(branchText).then(ok => showToast(ok ? 'Copied branch name' : 'Failed to copy', !ok));
}

// The rule for a NEW board or team name (#3534; the server's board.NewNamePattern): letters,
// digits, '-' and '_', starting with a letter or digit, at most 64. Existing boards keep
// any name. Returns '' when the name is fine, else a sentence saying why not.
const NEW_BOARD_NAME_RE = /^[a-z0-9][\w-]{0,63}$/i;
export function boardNameProblem(name) {
    const n = String(name || '');
    if (!n) return 'A name is required.';
    if (n.length > 64) return 'A name is at most 64 characters.';
    if (!NEW_BOARD_NAME_RE.test(n)) return 'Use English letters (A-Z), digits, - or _, starting with a letter or digit: no accents or spaces.'; // short: the same words are on the field and are not said again in the footer (#10371)
    if (/^(projects|remotes|tasks)$/i.test(n)) return `"${n}" is reserved; choose another name.`;
    return '';
}

/** Whether resp is Coral Hub's refusal of a reply too large to check for secrets (#3718: a JSON
 *  reply over 2 MiB), so a view can say why it is empty instead of showing "nothing". Reads a
 *  clone: resp's own body is left for the caller. */
export async function refusedTooLarge(resp) {
    try { return (await importOnce('./hub_reply_check.js')).refusedTooLarge(resp); } catch { return false; }
}

/** A page that opens by a key or a click puts the keyboard on its heading (the control that opened it is gone or behind it): a heading is not a tab stop, so it takes tabindex -1. A person typing in a box keeps it (#10496). */
export function focusPageHeading(heading) {
    if (!heading) return;
    const a = document.activeElement;
    if (a?.matches('input, textarea, select') && a.getClientRects().length) return;
    if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
}

/** Moves a list row's highlight and its aria-current together (#7006): a row is an li holding a .row-btn, and the button, the thing a screen reader lands on, says it is the current one. */
export function setRowCurrent(li, on) {
    li.classList.toggle('active', on);
    const btn = li.querySelector(':scope > .row-btn');
    if (btn) { if (on) btn.setAttribute('aria-current', 'true'); else btn.removeAttribute('aria-current'); }
}


/* A file's stable id and the version line (#14145): the server tells both on every row ("version 3 of plan.md (file <32 hex>)"), and every surface (the Inbox row, the viewer's Details, Team Artifacts) shows that one line and copies that one id. Nothing here makes the words up: a row with no line shows none. */
const FILE_ID = /^[0-9a-f]{32}$/;

/** The row's file id, or '' when it has none or it is not a 32-hex id (a row from an older server). */
export const fileIdOf = it => (it && typeof it.file_id === 'string' && FILE_ID.test(it.file_id) ? it.file_id : '');

/** The row's version line as the server told it ("version N of <name> (file <id>)"), or ''. The file's name is an agent's text, so every hidden or reordering character in it is written out (<U+202E>) on every surface that shows the line (#14178). */
export const versionLineOf = it => (fileIdOf(it) && typeof it.version_line === 'string' ? markHidden(it.version_line.slice(0, 300), { strict: true }).replace(/ \(file [^)]*\)$/, '') : ''); // the version and the name; the file id is in Details and Copy file ID (#15142)

/** Copy the file id: the id an agent passes to --new-version-of (add @<version> for one version). toast(text, isError) tells the person. */
export function copyFileId(it, toast) {
    const id = fileIdOf(it);
    if (!id) return Promise.resolve(false);
    const say = (t, bad) => { try { toast?.(t, bad); } catch { /* the toast is a courtesy */ } };
    const failed = () => { say('The file ID could not be copied', true); return false; };
    return copyText(id).then(ok => { if (!ok) return failed(); say('File ID copied'); return true; });
}
