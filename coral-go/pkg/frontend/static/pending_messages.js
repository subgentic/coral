/* Pending (sent, not yet in the transcript) messages, whether a turn runs (the status line, task #26640) and the Coral notices (#3837). Moved out of live_chat.js as it
 * was. The pending messages are the chat's trailing chrome rows (.pending-messages): each builds its row with
 * makeBubble (chat_bubbles.js) and places it with lastContent and appendContent (chat_content.js), which keep the rows below the
 * transcript. live_chat.js calls syncPendingBubbles and syncWorkingIndicator after it renders. */
import { markHidden } from './visible_marks.js';
import { appendWork, lastContent } from './chat_content.js';
import { deriveSessionState } from './render.js';
import { escapeHtml, renderMarkdown } from './utils.js';
import { CHAT_MARKDOWN } from './markdown.js';
import { makeBubble } from './chat_bubbles.js';
import { unwrapPastedContent } from './pasted_content.js';
import { splitSharedImages } from './shared_images.js';
import { importOnce, loadedModule } from './import_once.js';
import { state } from './state.js';
import { storeKey } from './local_store.js';
import { browserLocal } from './safe_storage.js';
import { flushReply } from './chat_announce.js';

// ── Pending (sent, not yet in the transcript) messages ───────────────────
// A message typed into the command box only reaches the transcript once the
// agent takes it, which can be a whole turn later. Until then it is shown at
// the bottom of the chat so it does not seem to vanish: "Sent" when the agent
// was free and is taking it now, "Queued" when it was busy and the message
// waits behind the current work.
// Before either, "Sending…" while the server has not yet said the agent's
// input box took it and it was submitted (#4587): Sent means submitted.
const PENDING_TTL_MS = 15 * 60 * 1000;
const UNANSWERED_TTL_MS = 24 * 60 * 60 * 1000; // a message the agent never answered because its CLI ended stays, marked, for a day (#10439)
const pendingAlive = (p, now) => now - (p.at || 0) < (p.unanswered ? UNANSWERED_TTL_MS : PENDING_TTL_MS);
const STORAGE_KEY_PENDING = "coral-pending-messages";
export const pendingBySession = new Map(); // session_id -> [{ id, text, at, queued, sending, unconfirmed }]
let pendingSeq = 0;
const recentUserEntriesBySession = new Map();

// Loaded by app.js once the store knows whose they are (#3681).
export function loadPendingFromStorage() {
    pendingBySession.clear();
    try {
        const raw = browserLocal.get(storeKey(STORAGE_KEY_PENDING));
        if (!raw) return;
        const obj = JSON.parse(raw);
        const now = Date.now();
        for (const [sid, list] of Object.entries(obj)) {
            if (Array.isArray(list)) {
                // A send still unconfirmed when the page went is not known to have been submitted: its draft is kept instead.
                const valid = list.filter(p => p && p.text && !p.sending && pendingAlive(p, now));
                if (valid.length > 0) {
                    pendingBySession.set(sid, valid);
                    for (const p of valid) {
                        if (p.id > pendingSeq) pendingSeq = p.id;
                    }
                }
            }
        }
    } catch (e) {
        console.warn("[coral] Failed to load pending messages from storage", e);
    }
}

function savePendingToStorage() {
    try {
        const obj = {};
        const now = Date.now();
        for (const [sid, list] of pendingBySession.entries()) {
            const valid = (list || []).filter(p => pendingAlive(p, now));
            if (valid.length > 0) {
                obj[sid] = valid;
            }
        }
        browserLocal.set(storeKey(STORAGE_KEY_PENDING), JSON.stringify(obj));
    } catch (e) {
        console.warn("[coral] Failed to save pending messages to storage", e);
    }
}


const normalizeMsg = (t) => String(t || "").replace(/\s+/g, " ").trim();

// Codex can record attached images separately or wrap their paths in image
// metadata. Match the accompanying text, not the transport representation.
function pendingMatchText(text) {
    const normalized = normalizeMsg(String(text || "")
        .replace(/<image\b[^>]*\bpath="([^"]+)"[^>]*>[\s\S]*?<\/image>/g, '$1')
        .replace(/\[Image #\d+\]/g, ''));
    const body = splitSharedImages(normalized).rest.replace(/^(?:(?:\/(?:[^\/]+\/)*uploads\/[^\s]+|\/\S*\/uploads\/\S+)\s+)+/, '').trim();
    return body || normalized;
}

export function rememberUserMessage(sessionId, msg) {
    const entries = recentUserEntriesBySession.get(sessionId) || [];
    const entry = { ...msg, receivedAt: Date.now(), remaining: pendingMatchText(msg.content) };
    entries.push(entry);
    recentUserEntriesBySession.set(sessionId, entries.slice(-200));
    settlePending(sessionId, entry);
    dropStaleSentPending(sessionId, msg);
}


// Claude Code records an Esc interrupt as a user entry like this
export const INTERRUPT_RE = /^\[Request interrupted by user[^\]]*\]$/;

// Messages Coral types into the agent's terminal: board and task nudges
// (internal/background/notifier.go, routes/board.go, routes/agent_tasks.go).
// The transcript records them as if the user sent them.
// Not anchored at the end: two nudges typed at the same moment arrive as one
// message ("...to start.You have 1 unread message...").
const CORAL_NUDGE_RES = [
    /^You have (?:\d+ )?unread messages? on the message board/i,
    /^You have tasks available/i,
    /^You have a new task in Coral \(#\d+:/i,
    /^\[Task #\d+[^\]]*\]/i,
    /^\[New Task #\d+[^\]]*\]/i, // the new-task broadcast, "@notify-all [New Task #N (priority)] ..."
    /^\[Wait resolved\]/i,
	/^\[Coral\b[^\]]*\]/i,
	/^Stop hook feedback:/i, // Claude Code's block from a Stop hook (the board check): not something the user typed (#4171)
];

const CORAL_HEALTH_NUDGE_RE = /^\[Coral health check\]/i;

// Back-to-back notices (nudges that queued up while the agent was busy)
// roll up into one showing the latest text and how many there were.
function coralNoticeSummary(text) {
    return /^\[Coral UI panel request\b/i.test(text) ? text.split(/\r?\n/, 1)[0] : text;
}
// A reminder longer than this has a toggle that shows the whole of it (the pill keeps to one line otherwise).
const NOTICE_FOLD_CHARS = 60;
function syncNoticeToggle(pill, text) {
    let btn = pill.querySelector(".chat-system-toggle");
    const long = text.length > NOTICE_FOLD_CHARS || /\n/.test(text);
    if (!long) { if (btn) btn.remove(); pill.classList.remove("open"); return; }
    if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chat-system-toggle";
        btn.innerHTML = '<span class="material-icons" aria-hidden="true">expand_more</span>';
        btn.addEventListener("click", () => {
            const open = pill.classList.toggle("open");
            btn.setAttribute("aria-expanded", String(open));
            btn.setAttribute("aria-label", open ? "Show less of this reminder" : "Show all of this reminder");
        });
        btn.setAttribute("aria-expanded", String(pill.classList.contains("open")));
        btn.setAttribute("aria-label", pill.classList.contains("open") ? "Show less of this reminder" : "Show all of this reminder");
        const badge = pill.querySelector(".chat-system-count");
        pill.insertBefore(btn, badge);
    }
}
export function appendCoralNotice(container, text, health = false) {
    text = coralNoticeSummary(text);
	// A notice is a step of the work it prompts, not a pill of its own (#4171): it goes into the steps group, which it starts when
	// the last thing on the page is not one. Back-to-back notices still roll up into one.
	const tail = lastContent(container);
	const prev = tail && tail.classList.contains("work-group") ? tail.querySelector(":scope > .work-group-body").lastElementChild : tail;
	const noticeClass = health ? "chat-system-health" : "chat-system-general";
	if (prev && prev.classList.contains("chat-system") && prev.classList.contains(noticeClass)) {
        const count = (Number(prev.dataset.count) || 1) + 1;
        prev.dataset.count = String(count);
        const textEl = prev.querySelector(".chat-system-text");
        textEl.textContent = text;
        textEl.title = text;
        syncNoticeToggle(prev, text);
        let badge = prev.querySelector(".chat-system-count");
        if (!badge) {
            badge = document.createElement("span");
            badge.className = "chat-system-count";
            prev.appendChild(badge);
        }
        badge.textContent = `×${count}`;
        badge.title = `${count} notices from Coral in a row`;
        return;
    }
	const pill = makeBubble(`chat-system ${noticeClass}`,
		`<span class="material-icons" aria-hidden="true">${health ? "health_and_safety" : "notifications"}</span><span class="chat-system-label">${health ? "Coral · Health check" : "Coral reminder"}</span><span class="chat-system-text" title="${escapeHtml(text)}">${escapeHtml(text)}</span>`);
	syncNoticeToggle(pill, text);
	appendWork(container, pill);
}

export function normalizeNudgeText(content) {
    let text = String(content || "").trim();
    // In CLI agents (e.g. Antigravity CLI in plan/goal mode), the agent prefixes
    // terminal input with one or more slash commands (e.g. "/plan ").
	text = text.replace(/^(?:\/[a-zA-Z0-9_-]+\s*)+/, "").trim();
	text = text.replace(/^\[Coral health check\]\s*/i, "").trim();
    // If preceded by a notification tag like "@QA Engineer " or "@notify-all "
    return text.replace(/^@[^@\n\r]+?\s+(?=(?:You have|\[Task #|\[New Task #|\[Wait resolved\]|\[Coral\b))/i, "").trim();
}

export function isCoralHealthNudge(content) {
	const text = String(content || "").trim().replace(/^(?:\/[a-zA-Z0-9_-]+\s*)+/, "").trim();
	return CORAL_HEALTH_NUDGE_RE.test(text);
}

export function isCoralNudge(content) {
	const raw = String(content || "").trim().replace(/^(?:\/[a-zA-Z0-9_-]+\s*)+/, "").trim();
	if (CORAL_HEALTH_NUDGE_RE.test(raw)) return true;
	const text = normalizeNudgeText(content);
	return CORAL_NUDGE_RES.some(re => re.test(text));
}

// What a send is doing, said once in one persistent live region (#4680): the bubbles' labels are made in their final words each time (a bubble moves between groups), which some screen readers
// do not announce, so they carry no role; this element stays in the page and its text changes in place. Only for the agent on screen.
function announceSend(sessionId, words) {
    if (!(state.currentSession && state.currentSession.session_id === sessionId)) return;
    const el = document.getElementById("chat-send-status");
    if (!el) return;
    if (el.textContent !== words) { el.textContent = words; return; }
    el.textContent = ""; // the same words again (two sends in a row): cleared first so the change is heard
    requestAnimationFrame(() => { el.textContent = words; });
}

/** Say that the composer has started its one send, before transport acceptance. */
export const announceSendStarting = sessionId => announceSend(sessionId, "Sending message");

/** Record a message just sent to an agent so the chat can show it right away. sending: it shows "Sending…" until
 *  confirmPendingMessage (the server said it was submitted) or removePendingMessage (it was not). */
export function addPendingMessage(sessionId, text, sentAt = Date.now(), { sending = false, defer = false, announce = true } = {}) {
    if (!sessionId || !normalizeMsg(text)) return;
    // Panel retries carry one stable identity even when the first delivery's
    // transcript arrived before the retry began. Never add a second notice.
    const panelMarker = /^\[Coral UI panel request [^\]]+\]/.exec(text)?.[0];
    if (panelMarker && ((pendingBySession.get(sessionId) || []).some(p => p.text.includes(panelMarker))
        || (recentUserEntriesBySession.get(sessionId) || []).some(entry => String(entry.content || '').includes(panelMarker)))) return;
    const session = (state.liveSessions || []).find(s => s.session_id === sessionId)
        || (state.currentSession && state.currentSession.session_id === sessionId ? state.currentSession : { session_id: sessionId });
    const queued = agentIsBusy(session);
    const list = pendingBySession.get(sessionId) || [];
    list.push({ id: ++pendingSeq, text, at: sentAt, queued, sending, defer });
    pendingBySession.set(sessionId, list);
    // A fast transcript poll may beat the send response. Reconcile against
    // unconsumed recent receipts instead of waiting for another transcript entry.
    for (const entry of recentUserEntriesBySession.get(sessionId) || []) {
        if (entry.receivedAt >= sentAt && !Number.isNaN(Date.parse(entry.timestamp || ""))) settlePending(sessionId, entry);
    }
    savePendingToStorage();
    if (!queued) lastSendAt.set(sessionId, Date.now());
    const container = document.getElementById("live-history-messages");
    if (container && state.currentSession && state.currentSession.session_id === sessionId) {
        syncPendingBubbles(container, sessionId);
        syncWorkingIndicator(container, state.currentSession);
        if (sending && state.autoScroll && container.isConnected) container.scrollTop = container.scrollHeight; // task #26662: only a send from this chat's own box (sending) scrolls, and only a reader pinned to the end (state.autoScroll); one adopted from another screen never moves the chat. keepPinned went with #26640's status line, so its one line is inline here.
    }
    if (sending && announce) announceSendStarting(sessionId);
}

// What the agent's live row lists as typed in the last 90 seconds and not yet in its transcript (pending_sends, #10467): a message another screen sent shows here as a pending bubble, settled
// like this screen's own when the transcript has it. Each listed message is looked at once; one this screen sent itself (its own pending bubble has the same words), or that its transcript
// already holds, is not shown twice.
const adoptedSends = new Set();
// The row keeps a message's first 1000 characters (pendingSendsRunes in routes/pending_sends.go): a long paste is listed cut. The cut copy is the beginning of the message this screen has whole, so it is the same
// message (it was drawn as a second bubble, which the whole one then left stranded, #11166); and a transcript entry that holds the beginning, wrapped as Claude Code wraps a paste, is the message too.
const PENDING_SENDS_RUNES = 1000;
function isKnownSend(sessionId, text, at) {
    const want = pendingMatchText(text);
    const cut = Array.from(String(text || '')).length >= PENDING_SENDS_RUNES;
    const same = (have) => have === want || (cut && have.startsWith(want));
    if ((pendingBySession.get(sessionId) || []).some(p => same(pendingMatchText(p.text)))) return true;
    return (recentUserEntriesBySession.get(sessionId) || []).some(e => (!Number.isFinite(at) || e.receivedAt >= at - 60000)
        && [e.content, unwrapPastedContent(e.content)].some(c => { const have = pendingMatchText(c); return have === want || (cut && have.includes(want)); }));
}
export function syncSendsFromRow(row) {
    if (!row || !row.session_id || !Array.isArray(row.pending_sends)) return;
    const sid = row.session_id;
    for (const p of row.pending_sends) {
        if (!p || !p.id || !p.text) continue;
        const k = `${sid}|${p.id}`;
        if (adoptedSends.has(k)) continue;
        if (adoptedSends.size > 500) adoptedSends.clear();
        adoptedSends.add(k);
        const at = Date.parse(p.at);
        if (isKnownSend(sid, p.text, at)) continue;
        addPendingMessage(sid, p.text, Number.isFinite(at) ? at : Date.now());
    }
}

/** The server said the send at sentAt was submitted: its bubble says Sent (or Queued) from now on (#4587). With unconfirmed, the server could not confirm it though it may well have arrived (not_sent: false, #318):
 *  the bubble stays, as "Sent, not confirmed", and nothing is put back in the box. */
export function confirmPendingMessage(sessionId, sentAt, unconfirmed) {
    const p = (pendingBySession.get(sessionId) || []).find(x => x.at === sentAt);
    if (!p || !p.sending) return;
    p.sending = false;
    if (unconfirmed) p.unconfirmed = true;
    savePendingToStorage();
    const container = document.getElementById("live-history-messages");
    if (container && state.currentSession && state.currentSession.session_id === sessionId) {
        syncPendingBubbles(container, sessionId);
        syncWorkingIndicator(container, state.currentSession); // the Sent bubble moves to the end
    }
    announceSend(sessionId, unconfirmed ? "Message sent, but not confirmed" : p.queued ? "Message queued" : "Message sent");
}

/** Withdraw the pending bubble of a send that was refused (its terminal was gone, #3218). announce: false when the caller says what happened itself (the error under the composer, a hold). */
export function removePendingMessage(sessionId, sentAt, { announce = true } = {}) {
    const list = pendingBySession.get(sessionId);
    const i = list ? list.findIndex(p => p.at === sentAt) : -1;
    if (i < 0) return;
    list.splice(i, 1);
    lastSendAt.delete(sessionId);
    savePendingToStorage();
    const container = document.getElementById("live-history-messages");
    if (container && state.currentSession && state.currentSession.session_id === sessionId) {
        syncPendingBubbles(container, sessionId);
        syncWorkingIndicator(container, state.currentSession);
    }
    // A caller that says what happened itself passes announce: false (#352): the status is then cleared without a word (an emptied region says nothing), so it does not stay at "Sending message".
    if (!announce) { announceSend(sessionId, ""); return; }
    // The error under the composer (an alert) says why, a moment after this: say it here only when that did not appear (one failure, one announcement, #6213).
    setTimeout(() => { if (document.getElementById("composer-error")?.hidden !== false) announceNotSent(sessionId); }, 50);
}

/** Say that a send was refused and its text is back in the box: for a caller that withdrew the message with announce: false and had no error under the composer to show (#352). */
export function announceNotSent(sessionId) {
    announceSend(sessionId, "Message not sent, your text is back in the box");
}

// An interrupt ends the current work; Claude Code then submits whatever was
// queued, so those messages are now being worked on.
export function noteInterrupt(sessionId, msg) {
    const list = pendingBySession.get(sessionId);
    const ts = Date.parse(msg.timestamp || "");
    let released = false;
    for (const p of list || []) {
        if (p.queued && (Number.isNaN(ts) || p.at <= ts + 5000)) {
            p.queued = false;
            released = true;
        }
    }
    if (released) {
        lastSendAt.set(sessionId, Date.now());
        savePendingToStorage();
    } else {
        lastSendAt.delete(sessionId);
    }
}

// Drop the pending messages this transcript entry accounts for. Messages
// queued while the agent was busy can arrive merged into one entry (e.g.
// after an interrupt), so every pending message it contains is settled, each
// occurrence consuming one. Only entries written after the send can match,
// so an earlier identical message ("continue") does not clear a new one.
function settlePending(sessionId, msg) {
    const list = pendingBySession.get(sessionId);
    if (!list || !list.length) return;
    let rest = msg.remaining;
    const ts = Date.parse(msg.timestamp || "");
    if (!rest) return;
    const whole = rest;
    const eligible = (p) => Number.isNaN(ts) || ts >= p.at - 10000;
    let settled = 0;
    let lastSettledId = 0;
    for (let i = 0; i < list.length;) {
        const p = list[i];
        const want = pendingMatchText(p.text);
        const at = eligible(p) && want ? rest.indexOf(want) : -1;
        if (at !== -1) {
            lastSettledId = Math.max(lastSettledId, p.id);
            rest = rest.slice(0, at) + rest.slice(at + want.length);
            list.splice(i, 1);
            settled++;
        } else {
            i++;
        }
    }
    // The transcript may hold a shortened form of a long message
    if (!settled) {
        const i = list.findIndex(p => eligible(p) && pendingMatchText(p.text).includes(whole));
        if (i !== -1) {
            lastSettledId = Math.max(lastSettledId, list[i].id);
            list.splice(i, 1);
            settled++;
            rest = "";
        }
    }
    msg.remaining = rest;
    // The agent took one of our messages: it is working on it from then on
    if (settled) {
        dropEarlierPending(list, lastSettledId);
        lastSendAt.set(sessionId, Number.isNaN(ts) ? Date.now() : ts);
        savePendingToStorage();
    }
}

// Messages reach the agent in the order they were sent, so once a later one
// shows up in the transcript every earlier pending message was taken too, even
// when its text did not match (reworded, merged, image paths). Without this
// such a bubble would sit at the bottom of the chat until it expired.
function dropEarlierPending(list, settledId) {
    for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].id < settledId) list.splice(i, 1);
    }
}

// A "Sent" message (the agent was free) is picked up within moments. When the
// transcript has moved on well past it, it was taken even if never matched.
// Queued messages are exempt: they legitimately wait behind a long turn.
const SENT_STALE_MS = 60 * 1000;
function dropStaleSentPending(sessionId, msg) {
    const list = pendingBySession.get(sessionId);
    if (!list || !list.length) return;
    const ts = Date.parse(msg.timestamp || "");
    if (Number.isNaN(ts)) return;
    const before = list.length;
    for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i].queued && ts > list[i].at + SENT_STALE_MS) list.splice(i, 1);
    }
    if (list.length !== before) savePendingToStorage();
}

// A message with a code block is drawn once chat_code_blocks.js is in, so its block has its Copy and Wrap row from the first frame, as the message in the transcript does
// (task #27235: on a phone it painted 56 px short, then grew). The first such message of a page waits for that one module; the chat is drawn again when it is in.
const FENCE_RE = /(^|\n)\s*(```|~~~)/;
let codeWait = null, codeFailed = false;
function codeReady(p) {
    if (codeFailed || !FENCE_RE.test(p.text) || loadedModule('./chat_code_blocks.js')) return true;
    codeWait ||= importOnce('./chat_code_blocks.js').catch(() => { codeFailed = true; }).then(() => { // a load that failed draws it as before
        codeWait = null;
        const c = document.getElementById("live-history-messages"), sid = state.currentSession?.session_id;
        if (c && sid) { syncPendingBubbles(c, sid); syncWorkingIndicator(c, state.currentSession); }
    });
    return false;
}
function syncPendingGroup(container, cls, items, label) {
    items = items.filter(codeReady);
    let wrap = container.querySelector(`:scope > .pending-messages.${cls}`);
    if (!items.length) {
        if (wrap) wrap.remove();
        return null;
    }
    if (!wrap) {
        wrap = document.createElement("div");
        wrap.className = `pending-messages ${cls}`;
    }
    if (wrap.dataset.count !== String(items.length)) wrap.dataset.count = String(items.length); // a phone says "2 queued" once instead of a label on every bubble (#6737)
    wrap.classList.toggle("pending-many", cls === "pending-queued" && items.length > 1); // a phone folds two or more to one line each; one alone keeps its box (task #27235)
    const want = new Set(items.map(p => p.id));
    for (const el of Array.from(wrap.children)) {
        if (!el.classList.contains("pending-count") && !want.has(Number(el.dataset.pendingId))) el.remove();
    }
    const have = new Set(Array.from(wrap.children).map(el => Number(el.dataset.pendingId)));
    for (const p of items) {
        if (have.has(p.id)) continue;
        const coral = /^\[Coral UI panel request\b/i.test(normalizeNudgeText(p.text));
        const lead = splitSharedImages(unwrapPastedContent(p.text));
        const summary = coralNoticeSummary(normalizeNudgeText(p.text));
        const el = coral
            ? makeBubble("chat-system chat-system-general pending", `<span class="material-icons" aria-hidden="true">notifications</span><span class="chat-system-label">Coral</span><span class="chat-system-text" title="${escapeHtml(summary)}">${escapeHtml(summary)}</span><span class="pending-label">${label}</span>`)
            : makeBubble("chat-bubble human pending", `<div class="message-text prose">${renderMarkdown(markHidden(lead.rest), CHAT_MARKDOWN, 'chat')}</div><div class="pending-images"></div><div class="pending-label">${label}</div>`);
        el.dataset.pendingId = String(p.id);
        // Images pasted in the dashboard lead the text as links and a download hint for the agent (#5284): the person sees the same thumbnail chips the sent message will have, never the links (#6199).
        if (!coral && lead.images.length) {
            importOnce('./chat_thumbs.js').then(m => { const slot = el.querySelector(':scope > .pending-images'); if (slot) { slot.innerHTML = m.sharedImageChips(lead.images); m.wireThumbs(el); } }).catch(() => {});
        }
        // Keep send order even when a message moves between groups
        const next = Array.from(wrap.children).find(c => Number(c.dataset.pendingId) > p.id);
        wrap.insertBefore(el, next || null);
    }
    // "2 queued" is a line of text in the list (a phone shows it; the per-message labels go then), not a ::before: assistive technology reads text, not generated content (#6737)
    if (cls === "pending-queued") {
        let c = wrap.querySelector(":scope > .pending-count");
        const said = items.length > 1 ? `${items.length} waiting for the agent` : "";
        if (said) {
            if (!c) { c = document.createElement("div"); c.className = "pending-count"; wrap.prepend(c); }
            if (c.textContent !== said) c.textContent = said;
        } else if (c) c.remove();
    }
    return wrap;
}

/** The agent's CLI ended with these messages unanswered (#10439): each stays in the chat, marked "Not answered", instead of vanishing when the turn ends; what waited behind a turn (queued) and what was still being sent are not claimed as sent. The status line stops working: it is not. */
export function markUnanswered(sessionId) {
    const list = pendingBySession.get(sessionId) || [];
    let changed = false;
    for (const p of list) if (!p.queued && !p.sending && !p.unanswered) { p.unanswered = true; changed = true; }
    lastSendAt.delete(sessionId);
    if (changed) savePendingToStorage();
    const container = document.getElementById("live-history-messages");
    if (container) { syncPendingBubbles(container, sessionId); syncWorkingIndicator(container, { session_id: sessionId }); }
}

export function syncPendingBubbles(container, sessionId) {
    const now = Date.now();
    const list = (pendingBySession.get(sessionId) || []).filter(p => pendingAlive(p, now));
    pendingBySession.set(sessionId, list);
    savePendingToStorage();
    const plain = list.filter(p => !p.unconfirmed);
    const sent = syncPendingGroup(container, "pending-sent", plain.filter(p => !p.queued && !p.sending && !p.unanswered), "Sent");
    const unconfirmed = syncPendingGroup(container, "pending-unconfirmed", list.filter(p => p.unconfirmed && !p.unanswered), "Sent, not confirmed");
    const queued = syncPendingGroup(container, "pending-queued", plain.filter(p => p.queued && !p.sending && !p.unanswered), "Waiting for the agent to finish");
    const sending = syncPendingGroup(container, "pending-sending", list.filter(p => p.sending && !p.defer && !p.unanswered), "Sending…");
    const unanswered = syncPendingGroup(container, "pending-unanswered", list.filter(p => p.unanswered), "Not answered");
    // Always last, below any newly rendered messages: not answered (the agent ended), sent, the unconfirmed, then queued, then the ones still sending
    for (const wrap of [unanswered, sent, unconfirmed, queued, sending]) {
        if (wrap && container.lastElementChild !== wrap) container.appendChild(wrap);
    }
}

// ── Working indicator ────────────────────────────────────────────────────
// Between sending a message and the first tool call or reply there can be a
// long silence. Show a "Working" row at the bottom of the chat while the
// agent's state is Working, and right after a send until the agent's first
// output lands (its state can take a moment to flip).

const SEND_GRACE_MS = 90 * 1000;
const lastSendAt = new Map(); // session_id -> ms of the last send with no agent output since

state.lastSendAt = lastSendAt; // read by the sleeping view: a message sent and nothing back since (#6058)

export function noteAgentActivity(sessionId, msg) {
    dropStaleSentPending(sessionId, msg);
    const sent = lastSendAt.get(sessionId);
    if (!sent) return;
    const ts = Date.parse(msg.timestamp || "");
    if (Number.isNaN(ts) || ts >= sent - 2000) lastSendAt.delete(sessionId);
}

function agentIsWorking(session) {
    const row = (state.liveSessions || []).find(s => s.session_id === session.session_id) || session;
    const key = deriveSessionState(row);
    if (key === "working") return true;
    // Awaiting the user, stuck, asleep or ended: nothing is in flight
    if (key !== "idle" && key !== "your_turn" && key !== "waiting_on") return false;
    const sent = lastSendAt.get(session.session_id);
    return !!sent && Date.now() - sent < SEND_GRACE_MS;
}

// Busy for queueing purposes: working, or still on a message just sent
const agentIsBusy = agentIsWorking;

/** Whether the agent is on a turn (task #26640, the Operator's Option B): the chat's fixed status line says it, never a row in the chat, so a turn starting, growing or
 *  ending moves no text (the Working row at the chat's tail came, grew at 30 s and went: #10846, #26616). The container carries data-turn, the turn's start in ms (from the send
 *  when there was one), while it runs; the line itself is lazy (chat_status_bar.js). A card asking for input ends the turn, and the reply is said once when it ends. */
export function syncWorkingIndicator(container, session) {
    const asking = !!container.querySelector(":scope > .chat-needs-input");
    if (agentIsWorking(session) && !asking) {
        if (!container.dataset.turn) container.dataset.turn = String(lastSendAt.get(session.session_id) || Date.now());
    } else if (container.dataset.turn) {
        delete container.dataset.turn;
        if (!asking) flushReply(session.session_id);
    }
    importOnce("./chat_status_bar.js").then(m => m.syncStatusBar(container, session)).catch(() => {});
}
