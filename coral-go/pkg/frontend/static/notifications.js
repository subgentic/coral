import { parse, routeKey } from './routes.js';
/* Toasts and notifications (moved out of utils.js, #5065; no behaviour change). */
import { importOnce } from './import_once.js';
import { escapeHtml, escapeAttr } from './html_escape.js';
import { routeHref } from './markdown.js';

/**
 * Show a short message at the bottom right. Errors are announced at once
 * (role=alert) and informational toasts politely (role=status); every toast can
 * be dismissed (close button, or Escape while focused).
 *
 * opts.blocked: prefix the text with "Blocked: " (once) so a refusal is clear
 *   without relying on colour.
 * opts.action: {label, onClick} adds a button; clicking it dismisses the toast
 *   and runs onClick. A toast with an action stays 30 s (until it is used or dismissed, and while focus is on it: nothing runs out under a keyboard-only person, WCAG 2.2.1);
 *   a plain toast keeps its short timer. Either leaves when the page changes (a toast about one page is not shown on the next).
 *
 * opts.group = { key, text(n) }: toasts of one kind fold into one card ("Restarting 5 agents"): a toast of the same key that is still shown says text(n) for the nth and starts its time again,
 *   instead of a second card (UI/UX 170 consistency pass 2, item 4).
 *
 * Returns the toast element. Text is set with textContent only.
 */
/** How long a toast with no duration of its own stays (#6727): a short one 4 s; an error at least 8 s, and either longer by the length of its words (40 ms a character past 80, at most 20 s): a person has to be able to read what went wrong. */
const ACTION_TOAST_MS = 30000;
function toastMs(text, error) {
    const extra = Math.max(0, String(text || "").length - 80) * 40;
    return Math.min(20000, (error ? 8000 : 4000) + extra);
}

// A toast about one page is not shown on the next (#10797): a route change takes the older ones away.
// The listener is added by the first toast, not at start: the start's list of listeners (startup_sequence_golden) stays as it was.
let leaveOnRoute = false;
function leaveOnRouteChange() {
    if (leaveOnRoute || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    leaveOnRoute = true;
    document.addEventListener("coral:route-changed", () => { for (const t of document.querySelectorAll("#toast-host .toast")) if (Date.now() - Number(t.dataset.at) > 1500) t.querySelector(".toast-close")?.click(); }); // one shown a moment ago is about the page that is opening (a job created, then its page)
}

export function showToast(message, isError = false, duration, opts = {}) {
    leaveOnRouteChange();
    const error = !!isError;
    const group = opts.group && opts.group.key ? opts.group : null;
    const folded = group && [...toastHost().querySelectorAll(".toast[data-group]")].find(t => t.dataset.group === group.key);
    if (folded && folded._fold) return folded._fold();
    const toast = document.createElement("div");
    toast.className = `toast ${error ? "error" : ""}`;
    toast.dataset.at = String(Date.now());

    let text = String(message ?? "");
    if (opts.blocked && !/^Blocked:/.test(text)) text = `Blocked: ${text}`;
    if (!opts.silent) announceNotice(text, error); // said once by the Notifications column's own regions, not by the toast (a region that appears already filled is not reliably announced); silent: another region already says it (a send's status)
    if (duration === undefined) duration = toastMs(text, error);
    const body = document.createElement("span");
    body.className = "toast-message";
    body.textContent = text;
    toast.appendChild(body);

    let timer = 0;
    // The keyboard goes back to where it came from when a toast it is on goes away (dismissed, or timed out); it does not drop to the page, where the next Tab starts at the top (#10247).
    let from = null;
    toast.addEventListener("focusin", (e) => { if (e.relatedTarget && !toast.contains(e.relatedTarget)) from = e.relatedTarget; });
    const dismiss = () => {
        clearTimeout(timer);
        const held = toast.contains(document.activeElement);
        toast.remove();
        if (held && from && from.isConnected) from.focus();
    };
    const action = opts.action;
    if (action && action.label && typeof action.onClick === "function") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "toast-action";
        button.textContent = action.label;
        button.addEventListener("click", () => {
            dismiss();
            try { action.onClick(); } catch (e) { console.error("toast action failed:", e); }
        });
        toast.appendChild(button);
        toast.classList.add("has-action");
        duration = ACTION_TOAST_MS; // it leaves after its action is used, or 30 s (#10797); focus on it holds the time
        toast.addEventListener("focusin", () => { clearTimeout(timer); timer = 0; });
    }
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close ic-close";
    // named by its toast (#6152): the toast's own words, cut at a word
    const words = text.replace(/\s+/g, " ").trim();
    const cut = words.lastIndexOf(" ", 40);
    const dismissLabel = (w, c) => (w.length > 40 ? `Dismiss: ${w.slice(0, c > 20 ? c : 40)}…` : `Dismiss: ${w}`);
    close.setAttribute("aria-label", dismissLabel(words, cut));
    close.addEventListener("click", dismiss);
    toast.appendChild(close);
    toast.addEventListener("keydown", (e) => { if (e.key === "Escape") dismiss(); });
    // On a phone a long toast shows two lines (css); a tap opens the rest. The full text is in the element either way, so a screen reader reads it all.
    toast.addEventListener("click", (e) => { if (!e.target.closest("button")) { toast.classList.toggle("expanded"); clearTimeout(timer); timer = 0; } }); // a toast that is being read is not timed out (#6727)

    if (group) {
        let n = 1;
        toast.dataset.group = group.key;
        toast._fold = () => { // the next of its kind: one card that counts, its time starts again, and the count is said
            n += 1;
            const said = String(group.text(n)); body.textContent = said; close.setAttribute("aria-label", dismissLabel(said.replace(/\s+/g, " ").trim(), said.replace(/\s+/g, " ").trim().lastIndexOf(" ", 40)));
            if (!opts.silent) announceNotice(said, error);
            if (timer) { clearTimeout(timer); timer = Number.isFinite(duration) ? setTimeout(dismiss, duration) : 0; }
            return toast;
        };
    }
    toastHost().appendChild(toast);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placeNotices); // the column is not drawn while it is empty, so it had no size when it was placed: place it again now it has one (the answer card is measured against the column's real width and height)
    watchPinnedBar();
    if (Number.isFinite(duration)) timer = setTimeout(dismiss, duration);
    return toast;
}

/** A page's pinned bar can appear after a toast does (a job that was just created opens its page, whose Edit, Pause and More are the bar at the foot): for a few seconds after a toast shows, the page is watched, and only a pinned bar being added places the column again (a layout read, once per frame it appears), never every change of the page (#9298). */
let _pinWatch = null, _pinStop = 0;
const PIN_WATCH_MS = 12000;
function watchPinnedBar() {
    if (typeof MutationObserver !== "function") return;
    clearTimeout(_pinStop);
    _pinStop = setTimeout(() => { if (_pinWatch) _pinWatch.disconnect(); _pinWatch = null; }, PIN_WATCH_MS, "pin-watch"); // the marker argument (ignored by the callback) lets a test tell this timer from a toast's dismiss timer
    if (_pinWatch) return;
    let frame = 0;
    const adds = n => n.nodeType === 1 && (n.matches(".item-bar") || !!n.querySelector(".item-bar"));
    _pinWatch = new MutationObserver(records => {
        if (!records.some(r => [...r.addedNodes].some(adds))) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(placeNotices);
    });
    _pinWatch.observe(document.body, { childList: true, subtree: true });
}

// Everything that appears over the page shares one column, #notices: the warnings and the update notice first (#warning-toasts), the short toasts below them (#toast-host), so none sits on another (the second short
// toast hid the first, and on a phone the toasts hid the notices' titles). Bottom right on a desktop, under the top bar on a phone (css).
export function noticeColumn() {
    let col = document.getElementById("notices");
    if (!col) {
        col = document.createElement("div");
        col.id = "notices";
        const warnings = document.createElement("div");
        warnings.id = "warning-toasts";
        const toasts = document.createElement("div");
        toasts.id = "toast-host";
        // What the notices say is said here, once, in two regions that stay in the page: polite for a toast, a notification or a status, assertive (an alert) for an error (#6213).
        const polite = document.createElement("div");
        polite.id = "notice-live"; polite.className = "sr-only"; polite.setAttribute("role", "status"); polite.setAttribute("aria-live", "polite"); polite.setAttribute("aria-atomic", "true");
        const loud = document.createElement("div");
        loud.id = "notice-alert"; loud.className = "sr-only"; loud.setAttribute("role", "alert");
        col.append(warnings, toasts);
        // One short toast is drawn on a phone (css): the newest, but an error is never covered by a later ordinary toast, so a failed save is not read as "Saved" (QA Reviewer 2, #7690).
        new MutationObserver(() => { const all = [...toasts.children], front = [...all].reverse().find(t => t.classList.contains("error")) || all[all.length - 1]; for (const t of all) t.classList.toggle("toast-front", t === front); }).observe(toasts, { childList: true });
        // Outside the column: the column is not drawn while it holds no notice (no empty landmark), and a region inside a hidden column is not announced by a browser.
        const announcer = document.createElement("div");
        announcer.id = "notice-announcer"; announcer.className = "sr-only";
        announcer.append(polite, loud);
        document.body.appendChild(announcer);
        // A named region, so a screen reader can jump to the notices (they are drawn fixed, wherever they are in the page).
        col.setAttribute("role", "region");
        col.setAttribute("aria-label", "Notifications");
        document.body.appendChild(col);
    }
    placeNotices();
    watchMenus();
    return col;
}

// An open menu is never under a banner (#10194): the column is hidden while a menu is open and comes back when it closes. Menus open and close on a click or a key, so that is when it looks.
let _menuTimer = 0;
let _openMenus = []; // the menus found open at the last full look: the follow-up look checks only these, not the whole page (#14907)
const menuIsOpen = m => m.isConnected && !m.hidden && m.getClientRects().length > 0;
function syncMenuOpen(full = true) {
    const col = document.getElementById("notices");
    if (!col) return;
    // A full look is a selector over the page: it runs after a click or a key that can open or close a menu, never per typed character. The follow-up while a menu is open asks only the menus already known; when
    // those have all closed, one full look says whether another is open.
    if (full || !_openMenus.some(menuIsOpen)) _openMenus = [...document.querySelectorAll(".menu:not([hidden])")].filter(menuIsOpen);
    const open = _openMenus.length > 0;
    col.style.visibility = open ? "hidden" : "";
    clearTimeout(_menuTimer);
    if (open) _menuTimer = setTimeout(() => syncMenuOpen(false), 300); // while hidden for a menu it looks again, so a menu that closes without a click or a key (a timer, a route change, focus moving away) brings the banners back
}
// Typing a character into a text field opens and closes no menu: it must cost nothing on the page (perf_budgets: no page-wide lookup per keystroke, #14907).
const isTyping = e => e.type === "keydown" && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])");
function watchMenus() {
    if (watchMenus._wired) return;
    watchMenus._wired = true;
    const later = e => { if (e && isTyping(e)) return; clearTimeout(_menuTimer); _menuTimer = setTimeout(syncMenuOpen, 30); }; // after the click or key has been handled by the menu's own code
    document.addEventListener("click", later, true);
    document.addEventListener("keydown", later, true);
}

let _noticeFlip = false;
const _noticeQueue = []; // { text, assertive } waiting to be said, one at a time: two said in one tick would be one replacing the other
let _noticeTimer = 0;
const NOTICE_GAP_MS = 900; // a notice has this long to be spoken before the next replaces it in the same region

function sayNextNotice() {
    const next = _noticeQueue.shift();
    if (!next) { _noticeTimer = 0; return; }
    const el = document.getElementById(next.assertive ? "notice-alert" : "notice-live");
    if (el) {
        _noticeFlip = !_noticeFlip;
        el.textContent = String(next.text || "").replace(/\s+/g, " ").trim() + (_noticeFlip ? "" : "\u00a0"); // the same words twice are still a change
    }
    _noticeTimer = setTimeout(sayNextNotice, NOTICE_GAP_MS);
}

/** Say `text` once to a screen reader through the Notifications column's own regions: polite, or assertive for an error. Several in a row are said one after another. */
export function announceNotice(text, assertive = false) {
    const fresh = !document.getElementById("notices");
    noticeColumn();
    _noticeQueue.push({ text, assertive });
    if (_noticeTimer) return; // one is being spoken: this follows it
    _noticeTimer = setTimeout(sayNextNotice, fresh ? 100 : 0); // the regions of a fresh column get a moment before they speak
}

function toastHost() {
    noticeColumn();
    return document.getElementById("toast-host");
}

// On a phone the notices and the short toasts start below the top bar (the Agents picker, home, panel, settings) and below an open agent's header, never over them: css reads --notice-top, set here from the bar's own bottom edge on the column
// itself (not on <html>, where the theme code treats every inline custom property as a theme colour) and kept current when the window changes.
const TOAST_REACH = 50; // how far below its top a phone's one-line card reaches (px), when none is on screen to measure
function placeNotices() {
    const bar = document.querySelector("header.top-bar");
    const banner = document.getElementById("local-auth-banner");
    const head = document.querySelector("#live-session-view .terminal-header"); // an open agent's header (state, name, the Chat and Terminal toggle, Find, the panel) is not covered either (Mobile tester, #9985)
    const listTitle = document.querySelector("#mobile-agent-list .phone-bar"); // the phone's list title (Agents) is not covered either (Mobile tester, #10052)
    const teamHead = document.getElementById("team-page-head"); // nor is a team page's header, its name and status ("Team demo is awake" sat over both, #10359)
    const teamTabs = document.getElementById("team-tabs-row"); // nor is its tab strip (Goals, Agents, Tasks, Artifacts): a toast over it hid the tabs until it left (#11026)
    const inboxTabs = document.querySelector(".view-list-nav"); // the Inbox's phone tab strip (Needs you, Tasks, Goals...) is not covered either (#11694)
    const goalHead = document.querySelector(".goal-back-row, .goals-back"), goalTitle = document.querySelector(".goals-detail-title"); // a goal's page: its way back and its title are not covered either (#11034)
    const inboxRow = document.querySelector(".list-bar-search-wrap.phone-searched")?.parentElement; // a phone's Inbox page has no tab strip (#13596): its title and Filters row, under the pill, is not covered either
    const bottomOf = e => (e && e.getClientRects().length ? Math.round(e.getBoundingClientRect().bottom) : 0);
    const headBottom = Math.max(bottomOf(head), bottomOf(listTitle), bottomOf(teamHead), bottomOf(teamTabs), bottomOf(inboxTabs), bottomOf(inboxRow), bottomOf(inboxRow ? document.getElementById("group-table-title") : null), bottomOf(goalHead), bottomOf(goalTitle));
    const launchNotice = document.getElementById("launch-disclosure-banner"); // the launch notice (#14825): its buttons are never under a toast either, on any page (an error toast hid "I've read this" at 390 px, 200% text)
    let topPx = Math.max(bar ? Math.round(bar.getBoundingClientRect().bottom) : 0, banner ? Math.round(banner.getBoundingClientRect().bottom) : 0, bottomOf(launchNotice), headBottom, 0) + 8;
    // A text field just under that line (the list's filter box), or a phone list's view picker (the button naming the folder: "Needs you", #10525), is not covered either (#10458): the column starts below it. Only a field the card would reach is looked at, so a form further down never moves it.
    const shown = document.getElementById("notices");
    const reach = shown && shown.getClientRects().length ? Math.max(shown.getBoundingClientRect().height, TOAST_REACH) : TOAST_REACH; // the column's own height: what it would cover from its new top
    for (let i = 0; i < 3; i++) {
        const notices = shown;
        const field = [...document.querySelectorAll("input.field, input[type=search], input[type=text], select, textarea, button.view-list-trigger")].map(e => ({ e, b: e.getBoundingClientRect() })).find(({ e, b }) => b.width > 0 && b.height > 0 && !(notices && notices.contains(e)) && getComputedStyle(e).visibility !== "hidden" && b.bottom > topPx && b.top < topPx + reach);
        if (!field) break;
        topPx = Math.round(field.b.bottom) + 8;
    }
    const top = `${topPx}px`;
    document.getElementById("notices")?.style.setProperty("--notice-top", top);
    // A page's pinned bar (its actions: Run, Edit, Done) is never under a toast: the column sits above the bar on the screen (UI/UX #7588 item 3; a phone's is at the top, where the bar is not).
    const pinned = [...document.querySelectorAll(".item-bar")].map(b => b.getBoundingClientRect()).find(r => r.height > 0 && r.bottom > window.innerHeight - 90 && r.top < window.innerHeight);
    // The open agent's composer (its text box and Send) is never under a banner either: on a desktop the column sits above it (a phone's is at the top, under the header).
    const composer = document.getElementById("command-pane");
    const composerRect = composer && composer.getClientRects().length ? composer.getBoundingClientRect() : null;
    const aboveComposer = composerRect && composerRect.height > 0 && composerRect.top < window.innerHeight ? Math.ceil(window.innerHeight - composerRect.top) + 8 : 0;
    // The chat's answer card is never under a toast either (#10251, Beta #10221): when the column would overlap it sideways (the file column shut, the card spans the chat), the column sits above the card, over the
    // messages that came before it. A column taller than the room above the card keeps its place under the header (the cap below).
    const notices = document.getElementById("notices");
    const card = [...document.querySelectorAll("#live-history-messages > .chat-needs-input")].find(e => e.getClientRects().length > 0);
    let aboveCard = 0;
    if (card && notices && notices.getClientRects().length) {
        const c = card.getBoundingClientRect(), n = notices.getBoundingClientRect();
        if (c.right > n.left + 1 && c.left < n.right - 1 && c.top < window.innerHeight) aboveCard = Math.min(Math.ceil(window.innerHeight - c.top) + 8, Math.max(0, window.innerHeight - n.height - 8 - (bar ? Math.round(bar.getBoundingClientRect().bottom) : 0)));
    }
    notices?.style.setProperty("--notice-bottom", `${Math.max(20, pinned ? Math.ceil(window.innerHeight - pinned.top) + 8 : 0, aboveComposer, aboveCard)}px`);
    // With the Inbox's list on a phone (its title row or, once, its tab strip is on screen) the column sits at the bottom, above the bottom bar: a toast at the top covered the first rows and took a finger meant for one (#11768).
    const phoneBar = document.getElementById("phone-nav"), barRect = phoneBar && phoneBar.getClientRects().length ? phoneBar.getBoundingClientRect() : null;
    if (notices) { const low = bottomOf(inboxTabs) > 0 || bottomOf(inboxRow) > 0; /* the Inbox's list on a phone: the old tab strip or, now there is none (#13596), its title row */ notices.toggleAttribute("data-bottom", low); if (low) notices.style.setProperty("--notice-bottom", `${barRect ? Math.ceil(window.innerHeight - barRect.top) + 8 : 20}px`); }
    if (!placeNotices._wired) {
        placeNotices._wired = true; window.addEventListener("resize", placeNotices);
        if (typeof ResizeObserver === 'function') { const observer = placeNotices._ro = new ResizeObserver(placeNotices); if (bar) observer.observe(bar); if (banner) observer.observe(banner); }
    }
    // The lazy robot/header module can add the phone action row after a toast's
    // first measurement (#24660). Follow its actual height without delaying the toast.
    if (placeNotices._ro && placeNotices._watchedHeader !== head) {
        if (placeNotices._watchedHeader) placeNotices._ro.unobserve(placeNotices._watchedHeader);
        placeNotices._watchedHeader = head;
        if (head) placeNotices._ro.observe(head);
    }
    // the launch notice comes after the first paint and changes size when it is opened: the column follows it (observed once per element)
    if (launchNotice && placeNotices._ro && placeNotices._watchedNotice !== launchNotice) { placeNotices._watchedNotice = launchNotice; placeNotices._ro.observe(launchNotice); }
}

/** A notification toast (an agent needs input, a workflow notice) sits in the one column with the short toasts, not fixed at the top right over the agent's name and menu (#10194): the column is placed under the headers on a phone and above the composer on a desktop, so it never covers Send. */
function joinColumn(toast) {
    for (const [k, v] of [["position", "static"], ["top", "auto"], ["right", "auto"], ["min-width", "0"], ["max-width", "none"], ["pointer-events", "auto"]]) toast.style.setProperty(k, v);
    toastHost().appendChild(toast);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(placeNotices); // as showToast: the empty column had no size when it was last placed
    syncMenuOpen();
}

export function showWorkflowNotification(title, message, level = 'info', duration = 8000) {
    const icons = { success: '✅', warning: '⚠️', error: '❌', info: '💬' };
    const icon = icons[level] || icons.info;
    const toast = document.createElement("div");
    toast.className = "notice notice-warn notice-float notice-flush notification-toast";
    toast.innerHTML = `<div class="notification-toast-body">
            <div class="notification-toast-header">
                <span class="notification-toast-title">${icon} ${title ? `<strong>${escapeHtml(title)}</strong>` : 'Notification'}</span>
                <button class="notification-toast-close ic-close" aria-label="Dismiss"></button>
            </div>
            ${message ? `<span class="notification-toast-detail">${escapeHtml(plainResult(message)?.words || message)}</span>` : ''}
        </div>`;
    toast.querySelector(".notification-toast-close").addEventListener("click", () => toast.remove());
    joinColumn(toast);
    announceNotice([title || 'Notification', message].filter(Boolean).join(': '));
    setTimeout(() => toast.remove(), duration);
}

/** Where a notification's link may go (#3622 F2): an agent writes it (coral-agent notify), so it
 *  is one of docs://<name> (the Docs tab), an http(s) address (a new tab, no opener), or a
 *  dashboard route the router accepts (rebuilt from the parse). Anything else, javascript:,
 *  data:, file:, //host, /api/..., is refused (null) and the label is shown as text. The server
 *  refuses the same links (routes/notifications.go). */
export function notificationLinkTarget(url) {
    const u = String(url || '').trim();
    if (!u || u.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(u)) return null;
    const doc = /^docs:\/\/([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.exec(u);
    if (doc) return { kind: 'docs', name: doc[1] };
    if (/^https?:\/\//i.test(u)) {
        let parsed;
        try { parsed = new URL(u); } catch { return null; }
        if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return null;
        return { kind: 'web', href: parsed.href, host: parsed.host, insecure: parsed.protocol === 'http:' };
    }
    const route = routeHref(u);
    return route !== null ? { kind: 'route', href: route } : null;
}

let _alertHostSeq = 0;

/** An agent's result as the CLI prints it ({"type":"result","is_error":false,"result":"...","usage":{...}}) said in plain words: its text, or an error's reason; the raw JSON goes behind Details (#10119). null for any other message. */
function plainResult(message) {
    const t = String(message || '').trim();
    if (!t.startsWith('{')) return null;
    let o;
    try { o = JSON.parse(t); } catch { return null; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || !(o.type === 'result' || 'is_error' in o)) return null;
    const text = typeof o.result === 'string' ? o.result.trim() : '';
    const words = o.is_error ? (text || (typeof o.error === 'string' ? o.error.trim() : '') || 'The agent reported an error.') : (text || 'The agent finished and said nothing.');
    return { words, raw: JSON.stringify(o, null, 2) };
}

export function showAlertNotification(title, message, level = 'info', link = null) {
    const icons = { success: '✅', warning: '⚠️', error: '❌', info: '💬' };
    const icon = icons[level] || icons.info;
    const overlay = document.createElement("div");
    overlay.className = "alert-notification-overlay";
    const target = link ? notificationLinkTarget(link.url) : null;
    const label = link ? String(link.label || link.url || '') : '';
    const linkHtml = !link ? ''
        // A web link shows where it goes next to its label (the label is the agent's own text), and
        // says so when it isn't encrypted (#3623, Security's NIT on #3622).
        // A screen reader hears the host too (aria-describedby). The host is URL's own form:
        // punycode (xn--...) for a look-alike name, with the port when there is one.
        : target && target.kind === 'web' ? (() => {
            const hostId = `alert-notification-host-${++_alertHostSeq}`;
            return `<a href="#" class="alert-notification-link" aria-describedby="${escapeAttr(hostId)}">${escapeHtml(label)}</a>`
                + ` <span class="alert-notification-host" id="${escapeAttr(hostId)}">${escapeHtml(target.host)}${target.insecure ? ' · not encrypted' : ''}</span>`;
        })()
        : target ? `<a href="#" class="alert-notification-link">${escapeHtml(label)}</a>`
        : `<span class="alert-notification-link blocked-link" title="Link not opened">${escapeHtml(label)}</span>`;
    const plain = plainResult(message);
    overlay.innerHTML = `<div class="alert-notification">
            <div class="alert-notification-icon">${icon}</div>
            <div class="alert-notification-title">${title ? escapeHtml(title) : 'Notification'}</div>
            ${message ? `<div class="alert-notification-message">${escapeHtml(plain ? plain.words : message)}</div>` : ''}
            ${plain ? `<details class="alert-notification-details"><summary>Details</summary><pre>${escapeHtml(plain.raw)}</pre></details>` : ''}
            ${linkHtml}
            <button class="alert-notification-ok btn btn-primary">OK</button>
        </div>`;
    overlay.querySelector(".alert-notification-ok").addEventListener("click", () => overlay.remove());
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    if (target) {
        overlay.querySelector("a.alert-notification-link").addEventListener("click", (e) => {
            e.preventDefault();
            overlay.remove();
            if (target.kind === 'docs') {
                // docs:// links navigate to the Docs tab (e.g. "docs://workflow-quickstart")
                if (window.switchNavTab) window.switchNavTab('docs');
                importOnce('./lazy_panels.js').then(l => l.loadDocs()).then(m => m.selectDoc(target.name)).catch(() => {});
            } else if (target.kind === 'web') {
                window.open(target.href, '_blank', 'noopener,noreferrer');
            } else {
                const route = parse(target.href);
                if (route?.view === 'team' && route.sub === 'tasks' && route.item) importOnce('./task_navigation.js').then(m => m.openTask(routeKey(route), route.item));
                else window.location.assign(target.href);
            }
        });
    }
    document.body.appendChild(overlay);
    announceNotice([title || 'Notification', plain ? plain.words : message].filter(Boolean).join(': '), level === 'error' || level === 'warning');
}

export function showNotificationToast(agentLabel, detail, onClick, { silent = false } = {}) { // silent: the question's own card is on screen and is the announcement (#10374)
    const toast = document.createElement("div");
    toast.className = "notice notice-warn notice-float notice-flush notification-toast";
    const detailHtml = detail
        ? `<span class="notification-toast-detail">${detail}</span>`
        : "";
    toast.innerHTML = `<div class="notification-toast-body">
            <div class="notification-toast-header">
                <span class="notification-toast-title">⏳ <strong>${agentLabel}</strong> needs your answer</span>
                <button class="notification-toast-close ic-close" aria-label="Dismiss"></button>
            </div>
            ${detailHtml}
            <a href="#" class="notification-toast-link">Open agent</a>
        </div>`;
    toast.querySelector(".notification-toast-link").addEventListener("click", (e) => {
        e.preventDefault();
        if (onClick) onClick();
        toast.remove();
    });
    toast.querySelector(".notification-toast-close").addEventListener("click", () => toast.remove());
    joinColumn(toast);
    if (!silent) announceNotice(`${toast.querySelector(".notification-toast-title").textContent.replace(/^\S+\s/, "")}${detail ? ": " + toast.querySelector(".notification-toast-detail").textContent : ""}`);
    setTimeout(() => toast.remove(), ACTION_TOAST_MS); // it has a button to press: 30 s like the other toasts with an action, not 10 s (#17636)
}
