/* The chat's live status line (task #26640, the Operator's Option B of task #26626's mock: "no jumping in chat").
 * One fixed 44 px line docked above the message box, outside the scrolling chat. Working, it shows the pulsing dots, the step the agent is on, the time and the
 * step count; not working, a quiet state ("Ready · Last turn: 6 steps (24 s)"). It is the same height in every state, so a turn starting, growing or ending never
 * changes the chat's height. While the agent works, the turn's steps stay out of the chat (no group that grows or rolls up under the reader): they show when the
 * turn ends, or above a reply the agent writes mid-turn. No terminal tail (the Operator: "we already have the online information"): Terminal opens the agent's
 * own terminal. A screen reader hears the line on a step change only, politely; the time and the dots are hidden from it. */
import { loadStyles } from './lazy_styles.js';
import { lastContent } from './chat_content.js';
import { deriveSessionState, SESSION_STATES } from './session_state.js';
import { state } from './state.js';

await loadStyles('chat_status_bar.css');

const isWork = el => !!el && (el.classList.contains('work-group') || el.classList.contains('work-rollup'));
const lastTurn = new Map(); // session_id -> { since, steps, secs } of the turn that ended last on this page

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
    bar = document.createElement('div');
    bar.id = 'chat-status-bar';
    bar.className = 'chat-status-bar';
    bar.innerHTML = `<span class="chat-status-dot" aria-hidden="true"><i></i><i></i><i></i></span>`
        + `<span class="chat-status-text" aria-hidden="true"><b class="chat-status-label"></b><span class="chat-status-step"></span></span>`
        + `<span class="chat-status-meta" aria-hidden="true"></span>`
        + `<button type="button" class="btn btn-small chat-status-terminal" data-on-click="terminal-view-open" title="Open the agent's terminal">Terminal</button>`
        + `<span class="chat-status-said sr-only" role="status" aria-live="polite" aria-atomic="true"></span>`;
    container.after(bar); // under the chat, in its column: the chat's own height is what never changes
    return bar;
}

function draw(bar, container, session) {
    const since = Number(container.dataset.turn || 0);
    const working = !!since;
    const run = working ? tailRun(container) : [];
    // the turn's steps wait out of the chat while it works (the line says them); everything else is shown
    for (const el of container.querySelectorAll(':scope > .turn-live')) if (!working || !run.includes(el)) el.classList.remove('turn-live');
    for (const el of run) el.classList.add('turn-live');
    const secs = working ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : 0;
    // the whole turn's steps, not only the tail run: a reply written mid-turn ends the run, and its steps still count (and "Last turn" still says them)
    if (working && bar._turn?.since !== since) bar._seen = new Set();
    for (const el of run) bar._seen?.add(el);
    const seen = working ? [...bar._seen].filter(el => el.isConnected) : [];
    const steps = stepsIn(seen), step = latestStep(run) || latestStep(seen);
    if (working) bar._turn = { since, steps, secs, sid: session && session.session_id };
    else if (bar._turn) { if (bar._turn.sid) lastTurn.set(bar._turn.sid, bar._turn); bar._turn = null; }
    bar.dataset.state = working ? 'working' : 'idle';
    let label, detail = '', meta = '';
    if (working) {
        label = secs >= 30 ? 'Still working' : 'Working';
        detail = step;
        meta = [secs >= 5 ? elapsedText(secs) : '', steps || ''].filter(Boolean).join(' · '); // quiet digits from 5 s (#6058), then the step count
    } else {
        const row = (state.liveSessions || []).find(s => s.session_id === session?.session_id) || session;
        const key = deriveSessionState(row);
        label = key === 'your_turn' || key === 'idle' || key === 'working' ? 'Ready' : SESSION_STATES[key]?.label || 'Ready';
        const t = session && lastTurn.get(session.session_id);
        if (t && t.steps) detail = `Last turn: ${t.steps} step${t.steps === 1 ? '' : 's'} (${elapsedText(t.secs)})`;
    }
    const set = (sel, text) => { const el = bar.querySelector(sel); if (el.textContent !== text) el.textContent = text; };
    set('.chat-status-label', label);
    set('.chat-status-step', detail ? ` · ${detail}` : '');
    set('.chat-status-meta', meta);
    bar.querySelector('.chat-status-meta').title = steps ? `${steps} step${steps === 1 ? '' : 's'}` : '';
    // said on a change of step, never on the clock; not when the turn ends (chat_announce.js says the reply then)
    const said = working ? (step ? `Working: ${step}` : 'Working') : ''; // emptied when it ends (an empty region says nothing), so the next turn's Working is said again
    if (bar._said !== said) { bar._said = said; set('.chat-status-said', said); }
}

/** Draw the line for the chat `container` (#live-history-messages) of `session`: working when the container carries data-turn (pending_messages.js sets it, the turn's start in ms). */
export function syncStatusBar(container, session) {
    if (!container) return;
    const bar = barFor(container);
    draw(bar, container, session);
    clearInterval(bar._tick);
    if (container.dataset.turn) bar._tick = setInterval(() => { // interval-ok: one second of the status line while a turn runs; cleared on the next sync and when the turn ends
        if (!container.isConnected || !container.dataset.turn) { clearInterval(bar._tick); return; }
        draw(bar, container, state.currentSession);
    }, 1000);
}
