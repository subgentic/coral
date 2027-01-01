/* The chat's live status line (task #26640, the Operator's Option B of task #26626's mock: "no jumping in chat").
 * One fixed 44 px line docked above the message box, outside the scrolling chat. Working, it shows the pulsing dots, "Working…" and the current step.
 * Hovering, focusing or tapping "Working…" shows the live elapsed time (and step count) in a tooltip. It is the same height in every state, so a turn starting, growing or ending never
 * changes the chat's height. While the agent works, the turn's steps stay out of the chat (no group that grows or rolls up under the reader): they show when the
 * turn ends, or above a reply the agent writes mid-turn. No terminal tail (the Operator: "we already have the online information"): Terminal opens the agent's
 * own terminal. A screen reader hears the line on a step change only, politely; the time and the dots are hidden from it. */
import { platform } from './platform/detect.js';
import { loadStyles } from './lazy_styles.js';
import { lastContent } from './chat_content.js';
import { state } from './state.js';
import { setTerminalToggleHint } from './terminal_leave_key.js';
import { registerActions } from './actions.js';
import { importOnce } from './import_once.js';
import { pendingBySession, syncPendingBubbles } from './pending_messages.js';
import { setLiveViewMode } from './live_view_mode.js';

await loadStyles('chat_status_bar.css');

const userOnlyButton = document.getElementById('chat-mine-btn');
if (platform.isMacOS && userOnlyButton) userOnlyButton.title = 'User messages only (Option+Shift+U)';

// Reuse the header action, including when the context view has replaced the transcript.
document.addEventListener('keydown', e => { // listener-ok: the chat header module loads once per page
    if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyU' ||
        e.defaultPrevented || e.repeat || e.isComposing) return;
    if (document.querySelector('dialog[open], #artifact-viewer:not([hidden])') || e.target.closest?.('#xterm-container')) return;
    if (!userOnlyButton?.closest('.capture-wrapper.chat-mode')?.getClientRects().length) return;
    e.preventDefault();
    userOnlyButton.click();
});

// A queued message whose agent stopped and never took it (Escape in the terminal puts it back in the terminal's box, so no transcript entry comes) stops saying it waits for the agent (#27521).
const STOPPED_MS = 5000; // an agent between two turns takes its queue well within this
let stoppedTimer = 0;
function watchQueued(container, sessionId) {
    const queued = () => (pendingBySession.get(sessionId) || []).filter(p => p.queued && !p.sending);
    if (container.dataset.turn || container.querySelector(':scope > .chat-needs-input') || !queued().length) { clearTimeout(stoppedTimer); stoppedTimer = 0; return; }
    stoppedTimer ||= setTimeout(() => {
        stoppedTimer = 0;
        if (state.currentSession?.session_id !== sessionId) return;
        for (const p of queued()) { p.queued = false; p.unconfirmed = true; }
        syncPendingBubbles(container, sessionId);
    }, STOPPED_MS);
}

const isWork = el => !!el && (el.classList.contains('work-group') || el.classList.contains('work-rollup'));

/** "12 s", "1 min 05 s". */
export function elapsedText(secs) {
    return secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${String(secs % 60).padStart(2, '0')} s`;
}

/** The run of step groups at the chat's tail (the turn's work so far), newest last. */
function tailRun(container) {
    const run = [];
    for (let el = lastContent(container); isWork(el); el = el.previousElementSibling) run.unshift(el);
    return run;
}

function stepsIn(run) {
    return run.reduce((n, el) => n + (el.classList.contains('work-group') ? el.querySelector(':scope > .work-group-body').children.length : 0), 0);
}

function latestStep(run) {
    const g = [...run].reverse().find(el => el.classList.contains('work-group'));
    return g ? g.querySelector('.work-group-latest').textContent : '';
}

function barFor(container) {
    let bar = document.getElementById('chat-status-bar');
    if (bar) return bar;
    // The first agent chat can load the send handler while the reader types (#27480).
    // Never hold up the status line. Send shares this import and retries if it failed.
    importOnce('./send_acceptance.js').catch(() => {});
    bar = document.createElement('div');
    bar.id = 'chat-status-bar';
    bar.className = 'chat-status-bar';
    bar.innerHTML = `<span class="chat-status-dot" aria-hidden="true"><i></i><i></i><i></i></span>`
        + `<span class="chat-status-text"><button type="button" class="chat-status-label" aria-describedby="chat-status-time-tip" aria-expanded="false" hidden></button><b class="chat-status-wait-label" aria-hidden="true" hidden></b><span class="chat-status-step" aria-hidden="true"></span></span>`
        + `<span id="chat-status-time-tip" class="chat-status-time-tip" role="tooltip" hidden></span>`
        // the facts (task #26754, mock v3): context use and running shells, quiet text; each a button for its small popover (chat_status_facts.js draws them)
        + `<span class="chat-status-facts"><button type="button" class="chat-status-stat chat-status-shells" aria-haspopup="dialog" aria-expanded="false" hidden></button><button type="button" class="chat-status-stat chat-status-ctx" aria-haspopup="dialog" aria-expanded="false" hidden></button></span>`
        // one switch in one place, both ways (the Operator, task #26742: "if people click terminal, they won't know how to get back"): Terminal in the chat, Chat in the terminal
        + `<button type="button" class="chat-status-terminal" data-coral-hook="live-view-switch" data-on-click="terminal-view-open" aria-pressed="false"><span class="chat-status-face chat-status-to-terminal"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3.5 5 6.5 8 3.5 11"/><line x1="8" y1="11" x2="12.5" y2="11"/></svg>Terminal</span><span class="chat-status-face chat-status-to-chat"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2z"/></svg>Chat</span></button>`
        + `<span class="chat-status-said sr-only" role="status" aria-live="polite" aria-atomic="true"></span>`;
    container.after(bar); // under the chat, in its column: the chat's own height is what never changes
    const labelBtn = bar.querySelector('.chat-status-label'), tip = bar.querySelector('#chat-status-time-tip');
    let tipHover = false, tipFocus = false, tipPinned = false, tipDismissed = false, pointerDownOnLabel = false;
    const outsideTip = e => { if (!labelBtn.contains(e.target) && !tip.contains(e.target)) { tipPinned = false; tipFocus = false; tipDismissed = false; syncTip(); } };
    const onTipKey = e => { if (e.key === 'Escape' && !tip.hidden) { e.stopPropagation(); tipDismissed = true; tipPinned = false; tipFocus = false; syncTip(); } };
    const syncTip = (working = bar.dataset.state === 'working') => {
        if (!working) { tipHover = false; tipFocus = false; tipPinned = false; tipDismissed = false; }
        const open = working && !tipDismissed && (tipHover || tipFocus || tipPinned);
        tip.hidden = !open;
        labelBtn.setAttribute('aria-expanded', String(open));
        document.removeEventListener('pointerdown', outsideTip, true);
        document.removeEventListener('keydown', onTipKey, true);
        if (open) { document.addEventListener('pointerdown', outsideTip, true); document.addEventListener('keydown', onTipKey, true); }
    };
    const onEnter = e => { if (e.pointerType !== 'touch') { tipHover = true; tipDismissed = false; syncTip(); } };
    const onLeave = e => { if (e.pointerType !== 'touch') { tipHover = !!(e.relatedTarget && (labelBtn.contains(e.relatedTarget) || tip.contains(e.relatedTarget))); if (!tipHover) tipDismissed = false; syncTip(); } };
    labelBtn.addEventListener('pointerenter', onEnter); labelBtn.addEventListener('pointerleave', onLeave);
    tip.addEventListener('pointerenter', onEnter); tip.addEventListener('pointerleave', onLeave);
    labelBtn.addEventListener('pointerdown', () => { pointerDownOnLabel = true; });
    labelBtn.addEventListener('pointerup', () => { setTimeout(() => { pointerDownOnLabel = false; }, 0); });
    labelBtn.addEventListener('pointercancel', () => { pointerDownOnLabel = false; });
    labelBtn.addEventListener('focus', () => { if (!pointerDownOnLabel) { tipFocus = true; tipDismissed = false; syncTip(); } });
    labelBtn.addEventListener('blur', () => { tipFocus = false; tipDismissed = false; syncTip(); });
    labelBtn.addEventListener('click', () => { pointerDownOnLabel = false; tipPinned = !tipPinned; tipDismissed = !tipPinned && tipHover; if (!tipPinned) tipFocus = false; syncTip(); });
    bar._syncTip = syncTip;
    const wrapper = document.getElementById('capture-wrapper');
    const pressed = () => {
        const term = !!wrapper && wrapper.contains(bar) && !wrapper.classList.contains('chat-mode');
        const b = bar.querySelector('.chat-status-terminal');
        b.hidden = !state.currentSession || state.currentSession.agent_type === 'terminal';
        b.setAttribute('aria-pressed', String(term));
        b.setAttribute('data-on-click', term ? 'chat-status-switch' : 'terminal-view-open');
        setTerminalToggleHint(b, term ? 'Chat view: read and send messages' : 'Terminal view: what the agent sees, live');
    };
    pressed();
    // Terminal is the prompt cards' terminal-view-open (the keyboard goes into the terminal, its leave key said); the chat's place is kept first, as the chat hides
    bar.addEventListener('click', e => { const c = document.getElementById('live-history-messages'); if (e.target.closest('[data-on-click="terminal-view-open"]') && c) kept = { sid: state.currentSession?.session_id, top: c.scrollTop, pinned: state.autoScroll }; });
    if (wrapper) new MutationObserver(pressed).observe(wrapper, { attributes: true, attributeFilter: ['class'] }); // every way into the terminal (the header's switch, a card, the menu) shows the same way back
    if (wrapper && typeof ResizeObserver === 'function') new ResizeObserver(() => { const h = Math.round(bar.getBoundingClientRect().height); if (h > 0) wrapper.style.setProperty('--chat-status-h', `${h}px`); }).observe(bar);
    return bar;
}

function draw(bar, container, session) {
    const since = Number(container.dataset.turn || 0);
    const working = !!since;
    const run = working ? tailRun(container) : [];
    // the turn's steps stay in the chat as its one collapsed box (task #27805); the line only says what the agent is doing now, it hides nothing
    const secs = working ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : 0;
    // the whole turn's steps, not only the tail run: a reply written mid-turn ends the run, and its steps still count (and "Last turn" still says them)
    if (working && bar._turn?.since !== since) bar._seen = new Set();
    for (const el of run) bar._seen?.add(el);
    const seen = working ? [...bar._seen].filter(el => el.isConnected) : [];
    const steps = stepsIn(seen), step = latestStep(run) || latestStep(seen);
    if (working) bar._turn = { since, steps, secs };
    else bar._turn = null;
    bar.dataset.state = working ? 'working' : 'idle';
    // not working, the line says nothing (the Operator, task #26742: "We don't need the task assigned idle"); working, "Working… · <step>" with live elapsed time in the tooltip on hover/focus/tap (task #27820)
    const waits = !working && bar._waits ? bar._waits(session) : ''; // parked on an explicit wait (a task, a commit, a board message): "Waiting · task #42"; idle with none says nothing
    const detail = working ? step : waits;
    const set = (sel, text) => { const el = bar.querySelector(sel); if (el.textContent !== text) el.textContent = text; };
    const labelBtn = bar.querySelector('.chat-status-label'), waitEl = bar.querySelector('.chat-status-wait-label');
    labelBtn.hidden = !working;
    set('.chat-status-label', working ? 'Working…' : '');
    waitEl.hidden = !waits;
    set('.chat-status-wait-label', waits ? 'Waiting' : '');
    set('.chat-status-step', detail ? ` · ${detail}` : '');
    const tipText = working ? (steps ? `${elapsedText(secs)} · ${steps} step${steps === 1 ? '' : 's'}` : elapsedText(secs)) : '';
    set('#chat-status-time-tip', tipText);
    bar._syncTip?.(working);
    // said on a change of step, never on the clock; not when the turn ends (chat_announce.js says the reply then)
    const said = working ? (step ? `Working: ${step}` : 'Working') : waits ? `Waiting: ${waits}` : ''; // emptied when it ends (an empty region says nothing), so the next turn's Working is said again
    if (bar._said !== said) { bar._said = said; set('.chat-status-said', said); }
    if (bar._facts?.syncFacts) bar._facts.syncFacts(bar, session);
}

// The switch keeps the chat's place: the chat is hidden while the terminal shows, which loses its scroll position
let kept = null;
const backToChat = () => {
    const c = document.getElementById('live-history-messages');
    setLiveViewMode('chat'); // a chosen view: saved (task #26854); the chat's place comes back below
    if (kept && c && kept.sid === state.currentSession?.session_id) { c.scrollTop = kept.top; state.autoScroll = kept.pinned; }
    kept = null;
};
// The header's one switch icon (task #26822): the chat's place is kept the same way, but the focus stays on the icon (the status line's Terminal moves it into the terminal box).
// Its action lives in app_actions.js (the icon is page markup, so its action must be registered at load, task #26854) and loads this module.
export function headerViewSwitch() {
    const c = document.getElementById('live-history-messages');
    if (!document.getElementById('capture-wrapper')?.classList.contains('chat-mode')) return backToChat();
    if (c) kept = { sid: state.currentSession?.session_id, top: c.scrollTop, pinned: state.autoScroll };
    setLiveViewMode('terminal');
}
registerActions({ 'chat-status-switch': backToChat });

/** Draw the line for the chat `container` (#live-history-messages) of `session`: working when the container carries data-turn (pending_messages.js sets it, the turn's start in ms). */
export function syncStatusBar(container, session, bare = false) {
    if (!container) return;
    if (!bare && session?.board_project) importOnce('./auth_request_card.js').then(m => m.mountChat(container, session)).catch(() => {});
    const bar = barFor(container);
    if (!bar._facts && !bare) { // bare: the line drawn for Terminal's Chat switch reads no facts until the chat shows (task #27418)
        bar._facts = {}; importOnce('./chat_status_facts.js').then(m => { bar._facts = m; bar._waits = m.waitingWhat; draw(bar, container, state.currentSession || session); }).catch(() => { bar._facts = null; }); }
    draw(bar, container, session);
    watchQueued(container, session.session_id);
    clearInterval(bar._tick);
    if (container.dataset.turn) bar._tick = setInterval(() => { // interval-ok: one second of the status line while a turn runs; cleared on the next sync and when the turn ends
        if (!container.isConnected || !container.dataset.turn) { clearInterval(bar._tick); return; }
        draw(bar, container, state.currentSession);
    }, 1000);
}
