/* The chat's "User messages only" view (task #30208, goal #521 approach B, benchmark #29945): the header toggle swaps the chat for a short list of what people typed, newest at the bottom, each
 * with how many messages it leaves out ("114 messages hidden") and a way into the full chat at that place. The server does the filtering (GET .../chat?user_only=1, chat_user_only.go): a page is one
 * request however sparse the transcript, and its cursor (next_before) is the next page's. The list is its own element beside the chat, drawn in one step when a page arrives, so older messages are put
 * above the one being read with the scroll position kept at once (the folded view this replaces hid the messages after they were drawn, and the page above never came). A page that does not fill the
 * window loads the next, so there is always something to scroll. Talking to a Coral that does not know the parameter (through the Hub, an older computer) answers an ordinary page without
 * "user_only": true; the page then filters it itself, at most WALK_PAGES pages for one load, and offers "Load older messages" for more. A click on "Show in context" reads the 30 messages around that
 * one (the ordinary page, before=index+15) and shows them in the list's place, with Back and "Open in the full chat". Read-only; only the open chat's agent. */
import { state } from './state.js';
import { loadStyles } from './lazy_styles.js';
import { serverFetch, sessionServer } from './server_base.js';
import { chatParams } from './live_history_fetch.js';
import { renderMessage, renderMessagesChunked } from './chat_messages.js';
import { importOnce } from './import_once.js';
import { pollEvery } from './overload.js';
import { isCoralNudge } from './pending_messages.js';
import { unwrapPastedContent } from './pasted_content.js';

const PAGE = 25, TRIM = 2048, WALK_PAGE = 200, WALK_PAGES = 6, FILL_PAGES = 8, CONTEXT_BEFORE = 15, CONTEXT_LIMIT = 30;
let on = false, panel = null, list = null, olderBtn = null, statusEl = null, forSession = '', server = 'local';
let nextBefore = 0, hasMore = false, loading = false, generation = 0, newestIndex = -1, timer = null, io = null, legacy = false;
let contextOf = null; // the item whose context is shown, or null

const container = () => document.getElementById('live-history-messages');
const say = text => { if (statusEl) statusEl.textContent = text; const live = document.getElementById('chat-reply-status'); if (live) live.textContent = text; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const isMine = m => m && m.type === 'user' && (m.coral_notice === false || (m.coral_notice !== true && (String(m.content || '').trim() || m.attachments) && !isCoralNudge(unwrapPastedContent(m.content))));

/** Whether the view is on. */

function url(session, params) { return `/api/sessions/live/${encodeURIComponent(session.name)}/chat?${params}`; }

function page(session, before, ctrl) {
    const params = chatParams(session);
    params.set('user_only', '1'); params.set('limit', String(PAGE)); params.set('trim', String(TRIM));
    if (before) params.set('before', String(before));
    return serverFetch(server, url(session, params), { signal: ctrl.signal });
}

function item(m, skipped) {
    const li = document.createElement('li');
    li.className = 'chat-uo-item'; li.dataset.index = String(m.index); if (m.key) li.dataset.key = m.key;
    renderMessage(m, li, state.currentSession?.agent_type || 'claude');
    const more = document.createElement('div');
    more.className = 'chat-uo-more';
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-quiet btn-xs chat-uo-context';
    b.textContent = skipped > 0 ? `${plural(skipped, 'message')} hidden · Show in context` : 'Show in context';
    b.setAttribute('aria-label', skipped > 0 ? `${plural(skipped, 'message')} hidden after this message. Show it in context` : 'Show this message in context');
    b.addEventListener('click', () => showContext(li, m));
    more.append(b); li.append(more);
    return li;
}

/** Messages of the transcript's own order (oldest first) → items. `fromServer` pages carry skipped_after; a walked page works it out from the numbers. */
function items(messages) { return messages.map(m => item(m, m.skipped_after ?? 0)); }

async function readPage(before, ctrl) {
    const session = state.currentSession;
    if (!session) return null;
    const resp = await page(session, before, ctrl);
    if (resp.status === 400) { legacy = true; return walk(session, before, null, ctrl); } // a Hub of an older Coral refuses a parameter it does not know
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (data && data.user_only === true) { legacy = false; return { messages: data.messages || [], hasMore: !!data.has_more, next: data.next_before || 0, total: data.total || 0 }; }
    legacy = true;
    return walk(session, before, data, ctrl);
}

/** A computer that does not filter answered an ordinary page: filter it here, a few pages at a time (never the whole transcript for one load). */
async function walk(session, before, first, ctrl) {
    const mine = [];
    let data = first, pages = 0, start = 0, total = first?.total || 0, more = false, cursor = before;
    for (;;) {
        if (!data) {
            const params = chatParams(session); params.set('after', '0'); params.set('limit', String(WALK_PAGE)); params.set('trim', String(TRIM)); if (before) params.set('before', String(before));
            const r = await serverFetch(server, url(session, params), { signal: ctrl.signal });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            data = await r.json();
        }
        pages++;
        const msgs = data.messages || [];
        start = data.start ?? Math.max((data.total ?? msgs.length) - msgs.length, 0);
        let nextIdx = pages === 1 && !before ? (data.total ?? start + msgs.length) : cursor;
        for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i], idx = start + i;
            if (isMine(m)) { mine.unshift({ ...m, index: idx, skipped_after: Math.max(nextIdx - idx - 1, 0) }); nextIdx = idx; }
        }
        cursor = start; more = start > 0;
        if (mine.length >= PAGE || !more || pages >= WALK_PAGES) break;
        const params = chatParams(session); params.set('after', '0'); params.set('limit', String(WALK_PAGE)); params.set('trim', String(TRIM)); params.set('before', String(cursor));
        const r = await serverFetch(server, url(session, params), { signal: ctrl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        data = await r.json();
    }
    return { messages: mine, hasMore: more, next: cursor, total };
}

function keepOlderAbove(sc, run) {
    const h = sc.scrollHeight, t = sc.scrollTop;
    run();
    sc.scrollTop = t + (sc.scrollHeight - h); // drawn in one step, so the message being read stays where it was
}

async function loadOlder({ first = false } = {}) {
    if (!on || loading || (!first && !hasMore)) return;
    loading = true; const g = generation; const ctrl = new AbortController(); loadOlder.ctrl = ctrl;
    olderBtn.disabled = true; say('Loading older messages');
    try {
        const r = await readPage(first ? 0 : nextBefore, ctrl);
        if (!on || g !== generation || !r) return;
        const sc = panel;
        const nodes = items(r.messages);
        if (first) { list.replaceChildren(...nodes); sc.scrollTop = sc.scrollHeight; } else keepOlderAbove(sc, () => list.prepend(...nodes));
        if (first && r.messages.length) newestIndex = r.messages[r.messages.length - 1].index;
        hasMore = r.hasMore; nextBefore = r.next;
        olderBtn.hidden = !hasMore; olderBtn.textContent = 'Load older messages';
        say(!list.children.length ? 'No messages from a person in this chat yet' : `${plural(list.children.length, 'message')} shown${hasMore ? ', older ones available' : ''}`);
        empty();
    } catch (e) {
        if (e.name === 'AbortError' || g !== generation) return;
        say('Older messages could not be loaded'); olderBtn.hidden = false; olderBtn.textContent = 'Could not load. Try again';
    } finally { if (g === generation) { loading = false; if (olderBtn) olderBtn.disabled = false; } }
}

function empty() {
    let n = panel.querySelector('.chat-uo-nobody');
    if (list.children.length || hasMore) { n?.remove(); return; }
    if (!n) { n = document.createElement('p'); n.className = 'chat-uo-nobody'; panel.insertBefore(n, list); }
    n.textContent = 'Nobody has typed in this chat yet.';
}

/** A page that leaves the window short has nothing to scroll: read the next, a few times at most. */
async function fill() {
    for (let i = 0; i < FILL_PAGES && on && hasMore && panel.scrollHeight <= panel.clientHeight + 40; i++) await loadOlder();
}

function watchTop() {
    io?.disconnect();
    io = typeof IntersectionObserver === 'function' ? new IntersectionObserver(es => { if (es.some(e => e.isIntersecting) && !contextOf) loadOlder().then(fill); }, { root: panel, rootMargin: '200px 0px 0px 0px' }) : null;
    io?.observe(olderBtn);
    // the observer reports only a change: a page that left the button inside the margin would never be followed by the next, so reaching the top reads it too
    if (!panel._topWatch) { panel._topWatch = true; panel.addEventListener('scroll', () => { if (hasMore && !loading && !contextOf && panel.scrollTop < 120) loadOlder().then(fill); }, { passive: true }); }
}

/** The newest messages, now and then: a new one a person types joins the list at the bottom. */
async function refreshNewest() {
    if (!on || loading || contextOf || !state.currentSession) return;
    if (state.currentSession.session_id !== forSession) { leave(); return; } // another agent opened
    const g = generation, ctrl = new AbortController();
    try {
        const params = chatParams(state.currentSession); params.set('user_only', '1'); params.set('limit', '5'); params.set('trim', String(TRIM));
        const resp = await serverFetch(server, url(state.currentSession, params), { signal: ctrl.signal });
        if (!resp.ok || !on || g !== generation) return;
        const data = await resp.json();
        if (data.user_only !== true) return; // an older computer: the list is not refreshed (it would take the walk again)
        const fresh = (data.messages || []).filter(m => m.index > newestIndex);
        if (!fresh.length) return;
        const sc = panel, atEnd = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80;
        for (const old of list.querySelectorAll('.chat-uo-item:last-child')) { const last = fresh[0]; old.querySelector('.chat-uo-context').textContent = `${plural(Math.max(last.index - Number(old.dataset.index) - 1, 0), 'message')} hidden · Show in context`; }
        list.append(...items(fresh)); newestIndex = fresh[fresh.length - 1].index;
        if (atEnd) sc.scrollTop = sc.scrollHeight;
        empty();
    } catch { /* the next beat asks again */ }
}

async function showContext(li, m) {
    const session = state.currentSession; if (!session) return;
    contextOf = m; const g = generation;
    const params = chatParams(session); params.set('after', '0'); params.set('limit', String(CONTEXT_LIMIT)); params.set('trim', String(TRIM)); params.set('before', String(m.index + CONTEXT_BEFORE));
    say('Loading the messages around it');
    try {
        const resp = await serverFetch(server, url(session, params));
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (!on || g !== generation) return;
        const view = document.createElement('div'); view.className = 'chat-uo-context-view';
        const bar = document.createElement('div'); bar.className = 'chat-uo-context-head';
        const back = document.createElement('button'); back.type = 'button'; back.className = 'btn btn-primary chat-uo-back';
        const arrow = document.createElement('span'); arrow.setAttribute('aria-hidden', 'true'); arrow.textContent = '←';
        back.append(arrow, 'Back to user messages');
        const full = document.createElement('button'); full.type = 'button'; full.className = 'btn chat-uo-open-full'; full.textContent = 'Open in the full chat';
        bar.append(back, full); view.append(bar);
        const body = document.createElement('div'); body.className = 'chat-uo-context-body'; body.dataset.agentType = session.agent_type || 'claude';
        await renderMessagesChunked(data.messages || [], body, session.agent_type || 'claude', () => on && g === generation);
        view.append(body);
        const target = body.querySelector(`[data-msg-key="${CSS.escape(m.key || '')}"]`);
        target?.classList.add('chat-search-target');
        list.hidden = true; olderBtn.hidden = true; panel.classList.add('chat-uo-in-context'); panel.append(view);
        target ? target.scrollIntoView({ block: 'center' }) : (panel.scrollTop = 0);
        back.addEventListener('click', () => { view.remove(); panel.classList.remove('chat-uo-in-context'); list.hidden = false; olderBtn.hidden = !hasMore; contextOf = null; li.scrollIntoView({ block: 'center' }); li.querySelector('.chat-uo-context')?.focus(); say('Back to user messages'); });
        full.addEventListener('click', async () => { const k = m.key, i = m.index; await toggleUserOnly(false); const h = await importOnce('./live_history.js'); h.jumpToLiveMessage(k, i); });
        back.focus();
        say(`The messages around message ${m.index + 1}`);
    } catch {
        contextOf = null; say('The messages around it could not be loaded');
    }
}

function build() {
    const c = container(); if (!c) return false;
    panel = document.createElement('div');
    panel.id = 'chat-user-only'; panel.className = 'chat-messages chat-prose live-history-panel live-history-center chat-uo';
    panel.setAttribute('role', 'region'); panel.setAttribute('aria-label', 'User messages only');
    olderBtn = document.createElement('button'); olderBtn.type = 'button'; olderBtn.className = 'btn btn-quiet btn-xs chat-uo-older'; olderBtn.textContent = 'Load older messages'; olderBtn.hidden = true;
    olderBtn.addEventListener('click', () => loadOlder().then(fill));
    statusEl = document.createElement('div'); statusEl.className = 'sr-only'; statusEl.setAttribute('role', 'status');
    list = document.createElement('ol'); list.className = 'chat-uo-list';
    panel.append(olderBtn, statusEl, list);
    c.after(panel); c.classList.add('chat-uo-away');
    return true;
}

function leave() {
    if (!on) return;
    on = false; generation++; loadOlder.ctrl?.abort(); io?.disconnect(); io = null; contextOf = null;
    if (timer) { clearInterval(timer); timer = null; }
    panel?.remove(); panel = list = olderBtn = statusEl = null; loading = false;
    container()?.classList.remove('chat-uo-away');
    document.getElementById('chat-mine-btn')?.setAttribute('aria-pressed', 'false');
}

function onAgentSelected() { if (on && state.currentSession?.session_id !== forSession) leave(); }

/** Turn the view on or off (the header button). Resolves when the first page is drawn. */
export async function toggleUserOnly(want = !on) {
    if (want === on) return;
    if (!want) { leave(); const c = container(); if (c) c.scrollTop = c.scrollHeight; return; }
    const session = state.currentSession; if (!session) return;
    await loadStyles('chat_user_only.css');
    if (!build()) return;
    on = true; generation++; forSession = session.session_id; server = sessionServer(session); nextBefore = 0; hasMore = false; newestIndex = -1; legacy = false;
    document.getElementById('chat-mine-btn')?.setAttribute('aria-pressed', 'true');
    watchTop();
    await loadOlder({ first: true });
    await fill();
    if (on) timer = pollEvery(refreshNewest, 10000, { agentView: true });
}
document.addEventListener('coral:agent-selected', onAgentSelected); // listener-ok: this module loads when the view is first turned on, and stays; one listener for the page's life
