/* Settings > Terminal backend (#3634): tmux keeps agents running across Coral restarts but any
 * agent can reach other agents' terminals through its socket; pty isolates agents, which end when
 * Coral restarts. One Coral runs one backend, chosen when it starts, so a change applies at the
 * next start: Apply asks first, puts the running agents to sleep when going to pty, saves, and
 * restarts Coral where it can restart itself. Wording: Security's (#3632, with its #3634 edits).
 * Under pty, agents still running in Coral's old tmux server get a banner with End them. None of
 * this exists through Coral Hub. */

import { showToast } from './utils.js';
import { setHooksMissing, setPiHooksInactive } from './hooks_missing.js';
import { isCloud } from './server_base.js';
import { isSignedOut, pollEvery } from './overload.js';
import { showConfirmModal } from './render.js';
import { state } from './state.js';
import { browserSession } from './safe_storage.js';
import { importOnce } from './import_once.js';

let _status = null; // GET /api/system/terminal-backend
let _autoWakeShown = null; // the auto-wake values as the dialog opened (#3636)
const show = (id, on) => { const r = document.getElementById(id)?.closest('.sv-row'); if (r) r.hidden = !on; };
const $ = id => document.getElementById(id);

/** Writes the sentence that goes with the choice under the select (a redraw of the form reads it again through the field's helpOf). */
function paintBackendHint() {
    const p = $('tb-choice')?.closest('.sv-row')?.querySelector('.tb-hint');
    if (p) p.textContent = backendHint();
}

async function fetchStatus() {
    const resp = await fetch('/api/system/terminal-backend', { signal: AbortSignal.timeout(10000) }); // a read that hangs on a slow machine ends as the same "Couldn't read" row, not as rows that never come (task #24360)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
}

/** The backend the next start uses as things stand (what is saved, else the default). */
function nextBackend(st) {
    if (st.forced) return st.running;
    if (!st.choice) return 'pty';
    return st.next || st.saved || 'pty'; // the server says what the next start runs (the default is pty, #6064)
}

function picked() {
    const sel = $('tb-choice');
    return sel && sel.value ? sel.value : null;
}

function renderPending() {
    const st = _status;
    const note = $('tb-pending');
    if (!st || !note) return;
    const want = picked();
    if (st.forced) {
        note.textContent = `This run was started with --backend ${st.running}, which wins over this setting.`;
    } else if (want && want !== st.running) {
        note.textContent = `Switches to ${want} when Coral restarts. Changing backend asks first.`;
    } else {
        note.textContent = ''; // always in the page, only its text changes: a status that appears with its words is often not read
    }
}

/** Fill the Settings rows (called as the dialog opens). */
export async function loadTerminalBackendRow() {
    const hideAll = () => { for (const id of TERMINAL_BACKEND_IDS) show(id, false); };
    if (!$('tb-choice')) return;
    // The row never vanishes without a word (task #24360): through Hub it says where the setting is; a read that fails or hangs says so and offers Try again.
    show('tb-unreadable', false); show('tb-cloud', false);
    if (isCloud()) { hideAll(); show('tb-cloud', true); return; }
    try {
        _status = await fetchStatus();
    } catch {
        _status = null;
        hideAll();
        show('tb-unreadable', true);
        const retry = $('tb-retry');
        if (retry) { retry.disabled = false; retry.textContent = 'Try again'; if (!retry._tbWired) { retry._tbWired = true; retry.addEventListener('click', () => { retry.disabled = true; retry.textContent = 'Reading…'; loadTerminalBackendRow(); }); } }
        return;
    }
    const pty = _status.running === 'pty';
    $('tb-now').textContent = _status.running;
    show('tb-now', true); show('tb-choice', !!_status.choice); show('tb-pending', !!_status.choice); show('tb-fixed', !_status.choice);
    // Waking the agents that were running when Coral stopped (#3636): a pty Coral only.
    const st = state.settings || {};
    const on = String(st.auto_wake_after_restart ?? 'true') !== 'false';
    const cap = Number.parseInt(st.auto_wake_cap, 10);
    $('tb-autowake-on').checked = on;
    $('tb-autowake-cap').value = cap >= 1 && cap <= 50 ? cap : 8;
    show('tb-autowake-on', pty); show('tb-autowake-cap', pty);
    _autoWakeShown = pty ? { on, cap: Number($('tb-autowake-cap').value) } : null;
    if (_status.choice) {
        const next = nextBackend(_status);
        const sel = $('tb-choice');
        if (sel) {
            sel.value = next;
            if (!sel._tbWired) { sel._tbWired = true; sel.addEventListener('change', () => { renderPending(); paintBackendHint(); }); }
        }
        renderPending();
        paintBackendHint();
        const box = $('tb-autowake-on');
        if (box && !box._tbWakes) { box._tbWakes = true; box.addEventListener('change', paintBackendHint); }
    }
}

async function post(path) {
    const resp = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    let body = {};
    try { body = await resp.json(); } catch { /* not JSON */ }
    return { ok: resp.ok, status: resp.status, body };
}

async function saveAndRestart(want) {
    const resp = await fetch('/api/system/terminal-backend', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ backend: want }),
    });
    let body = {};
    try { body = await resp.json(); } catch { /* not JSON */ }
    if (!resp.ok) {
        showToast(body.error ? `Terminal backend not changed: ${body.error}` : 'Could not change the terminal backend', true);
        return false;
    }
    if (body.can_restart) {
        const r = await post('/api/system/restart');
        if (r.ok) { showToast(`Restarting Coral on ${want}…`); return true; }
    }
    showToast(`Saved: quit Coral and start it again to switch to ${want}.`);
    return true;
}

function confirmWith(title, message, yesLabel, opts = {}) {
    return new Promise(resolve => {
        const yes = $('confirm-modal-yes');
        const before = yes ? yes.textContent : '';
        const restore = () => { const b = $('confirm-modal-yes'); if (b) b.textContent = before; };
        showConfirmModal(title, message, () => { restore(); resolve(true); }, () => { restore(); resolve(false); }, { danger: opts.danger === true, label: yesLabel });
        const b = $('confirm-modal-yes');
        if (b) b.textContent = yesLabel;
    });
}

/** Apply a changed backend choice (after the rest of Settings is saved). Resolves to true when
 *  nothing changed or the change went through, false when the user cancelled or it failed. */
async function saveAutoWake() {
    if (!_autoWakeShown) return true;
    const on = $('tb-autowake-on').checked;
    const cap = Number($('tb-autowake-cap').value);
    if (on === _autoWakeShown.on && cap === _autoWakeShown.cap) return true;
    if (!Number.isInteger(cap) || cap < 1 || cap > 50) {
        showToast('Wake up to: a whole number from 1 to 50', true);
        return false;
    }
    const resp = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto_wake_after_restart: on, auto_wake_cap: cap }) });
    if (!resp.ok) {
        let body = {};
        try { body = await resp.json(); } catch { /* not JSON */ }
        showToast(body.error || 'Could not save the wake setting', true);
        return false;
    }
    state.settings = { ...(state.settings || {}), auto_wake_after_restart: String(on), auto_wake_cap: String(cap) };
    _autoWakeShown = { on, cap };
    return true;
}

/** True when the backend choice or the wake setting in the dialog differs from what it opened with: Save has something to apply
 *  beyond the plain settings (the same tests applyTerminalBackendChange and saveAutoWake make). */
export function hasUnsavedBackendChange() {
    if (_autoWakeShown && ($('tb-autowake-on').checked !== _autoWakeShown.on || Number($('tb-autowake-cap').value) !== _autoWakeShown.cap)) return true;
    const st = _status;
    if (!st || !st.choice || st.forced || isCloud()) return false;
    const want = picked();
    return Boolean(want) && want !== nextBackend(st);
}

export async function applyTerminalBackendChange() {
    if (!(await saveAutoWake())) return false;
    const st = _status;
    if (!st || !st.choice || st.forced || isCloud()) return true;
    const want = picked();
    if (!want || want === nextBackend(st)) return true;
    if (want !== st.running && (want === 'pty' || want === 'tmux')) { // the wording of the two switches loads only when one is asked for (#15253: bytes back from the start path)
        const m = await importOnce('./terminal_backend_switch.js');
        return m.switchBackend(st, want, { confirmWith, post, saveAndRestart });
    }
    // Going back to the backend this run already uses: just save it.
    return saveAndRestart(want);
}

/** Main Settings saves wake rows independently; a backend change keeps its existing confirmation. */
export async function saveTerminalRow(id) {
    if (id === 'tb-choice') {
        const ok = await applyTerminalBackendChange();
        if (ok && _status) { _status.saved = picked(); _status.next = picked(); }
        renderPending(); return ok;
    }
    if (!_autoWakeShown) return false;
    const key = id === 'tb-autowake-on' ? 'auto_wake_after_restart' : 'auto_wake_cap';
    const value = key === 'auto_wake_cap' ? Number($('tb-autowake-cap').value) : $('tb-autowake-on').checked;
    if (key === 'auto_wake_cap' && (!Number.isInteger(value) || value < 1 || value > 50)) return false;
    const resp = await fetch('/api/settings', { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({[key]:value}) });
    if (!resp.ok) throw new Error('Wake setting not saved');
    state.settings = {...state.settings,[key]:String(value)};
    if (key === 'auto_wake_cap') _autoWakeShown.cap=value; else _autoWakeShown.on=value;
    return true;
}

// ── Agents left in Coral's old tmux server (under pty) ───────────────────

/** The page's lines about the backend, from one read of the status: the agents left in the old tmux server, and (all) the one-time "agents now stop when you quit" line (#6064). A remote browser is refused this read (403 other_user), so it does not ask (#21543). */
async function notices(all) {
    let st;
    try { if (!await (await importOnce('./operator_here.js')).operatorHere()) return; st = await fetchStatus(); } catch { return; }
    showLeftoverTmux(st);
    if (all) showDefaultNotice(st);
}
export const checkTerminalNotices = () => notices(true);
export const checkLeftoverTmux = () => notices(false);

function showLeftoverTmux(st) {
    const banner = $('leftover-tmux-banner');
    if (!banner) return;
    const n = st.running === 'pty' ? (st.leftover_tmux_agents || 0) : 0;
    banner.hidden = n === 0;
    if (!n) return;
    $('leftover-tmux-count').textContent = `${n} agent${n === 1 ? ' is' : 's are'} still running in Coral's old tmux server.`;
}

export async function endLeftoverTmux() {
    const ok = await confirmWith('End the agents left in the old tmux server?',
        "They stop at once (a tool that is running is not finished). Then wake them here: they resume their conversation on pty.", 'End them', { danger: true });
    if (!ok) return;
    const r = await post('/api/system/terminal-backend/end-leftover');
    if (!r.ok) { showToast(r.body.error || 'Could not end them', true); return; }
    showToast(`Ended ${r.body.ended} agent${r.body.ended === 1 ? '' : 's'}: wake them from the list`);
    checkLeftoverTmux();
}

// ── The built-in terminal became the default (#6064) ─────────────────────
// One line, once, for an install that ran on the old tmux default; dismissing it is kept in the server's settings.

function showDefaultNotice(st) {
    const banner = $('default-notice-banner');
    if (banner) banner.hidden = !st.default_notice;
}

export async function dismissDefaultNotice() {
    const r = await post('/api/system/terminal-backend/notice-seen');
    if (!r.ok) { showToast(r.body.error || 'Could not dismiss this', true); return; }
    const banner = $('default-notice-banner');
    // The button that had focus is hidden with the line: focus goes to the Agents search box, so a keyboard user is not left on the page body.
    if (banner) { banner.hidden = true; $('agent-search-input')?.focus(); }
}

// ── More agents to wake than Coral wakes by itself (#3636) ───────────────

async function autoWakeStatus() {
    const resp = await fetch('/api/system/auto-wake');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
}

export function showAutoWakeBanner(st) {
    const banner = $('auto-wake-banner');
    if (!banner) return;
    const n = (st && st.state === 'pending') ? st.pending.length : 0;
    // Write only what changed: the status is read again every 5 s while the pass runs, and a same-value write is still a DOM write (an attribute record), a
    // redraw nobody can see. The perf budget (a quiet feed message writes nothing) caught it as a late write on a slow machine (#15630).
    if (banner.hidden !== (n === 0)) banner.hidden = n === 0;
    const count = n ? $('auto-wake-count') : null, text = `${n} agents were running when Coral stopped.`;
    if (count && count.textContent !== text) count.textContent = text;
}

/** After a start, look for the over-the-cap question (the pass runs a few seconds in). */
export function watchAutoWake() {
    if (isCloud()) return;
    let tries = 0;
    const look = async () => {
        if (isSignedOut()) return; // the wait every poller keeps while signed out; the page reloads when the user signs in (a stray request landed in auth_redirect's quiet window)
        tries++;
        let st;
        try { st = await autoWakeStatus(); } catch { return; }
        showAutoWakeBanner(st);
        if ((st.state === '' || st.state === 'waking') && tries < 6) setTimeout(look, 5000); // sleep-ok: the pass starts 5 s after Coral
    };
    setTimeout(look, 6000); // sleep-ok: the pass starts 5 s after Coral
}

/** Wake them: each through the per-agent wake route, 2 s plus up to 1 s apart. */
export async function wakePendingAgents() {
    let st;
    try { st = await autoWakeStatus(); } catch { return; }
    const pending = (st.pending || []).slice();
    const detail = $('auto-wake-detail');
    for (const btn of [$('auto-wake-go'), $('auto-wake-dismiss')]) if (btn) btn.disabled = true;
    let woken = 0;
    for (let i = 0; i < pending.length; i++) {
        if (i) await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000)); // sleep-ok: the stagger between wakes
        if (detail) detail.textContent = `Waking ${i + 1} of ${pending.length}…`;
        try {
            const resp = await fetch(`/api/sessions/live/${encodeURIComponent(pending[i].session_id)}/wake`, { method: 'POST' });
            const data = await resp.json().catch(() => ({}));
            if (data.ok) woken++;
        } catch { /* the next one */ }
    }
    for (const btn of [$('auto-wake-go'), $('auto-wake-dismiss')]) if (btn) btn.disabled = false;
    showToast(`Woke ${woken} of ${pending.length} agents`);
    try { showAutoWakeBanner(await autoWakeStatus()); } catch { /* keep it */ }
}

/** Not now: they stay asleep, and can be woken from the list. */
export async function dismissAutoWake() {
    const resp = await fetch('/api/system/auto-wake/dismiss', { method: 'POST' });
    if (!resp.ok) { showToast('Could not dismiss this', true); return; }
    showAutoWakeBanner(await resp.json());
}

// ── Agents on an older hook set (#3665) ──────────────────────────────────
// Claude reads its hooks once, at launch: an agent started before a hook-set change keeps the old
// set until it is resumed. The banner lists them (or ones not heard from since Coral started) and
// resumes each through Sleep then Wake: the same session, its conversation and its settings.

const HOOKS_DISMISS_KEY = 'coral.hooksBanner.dismissed';
let _hooksWired = false;
let _hooksTimer = null;

async function hooksStatus() {
    const resp = await fetch('/api/system/hooks-status');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
}

function hooksDismissed() {
    try { return browserSession.get(HOOKS_DISMISS_KEY) === '1'; } catch { return false; }
}

function wireHooksBanner() {
    if (_hooksWired) return;
    _hooksWired = true;
    $('hooks-go')?.addEventListener('click', () => resumeAllOnCurrentHooks());
    $('hooks-dismiss')?.addEventListener('click', () => {
        try { browserSession.set(HOOKS_DISMISS_KEY, '1'); } catch { /* it just hides for now */ }
        const banner = $('hooks-banner');
        if (banner) banner.hidden = true;
    });
    $('hooks-toggle')?.addEventListener('click', () => {
        const panel = $('hooks-panel'), btn = $('hooks-toggle');
        if (!panel || !btn) return;
        panel.hidden = !panel.hidden;
        btn.setAttribute('aria-expanded', String(!panel.hidden));
        btn.textContent = panel.hidden ? 'Show agents' : 'Hide agents';
    });
    $('hooks-list')?.addEventListener('click', ev => {
        const btn = ev.target.closest('button[data-session-id]');
        if (btn) resumeOneOnCurrentHooks(btn.dataset.sessionId, btn.dataset.name || 'the agent');
    });
}

/** What Coral can truthfully say about one agent's hook set. An agent on a hook set from before the revision
 *  existed never reports one, so "older" without a revision is all the server can tell; "unknown" is an agent
 *  with no revision recorded and no event heard since Coral started, which may well be current. */
 function hooksStateText(agent, current) {
    if (agent.status === 'unknown') return 'started before hook versions were tracked';
    if (agent.rev > 0) return `older hooks (rev ${agent.rev}, current is ${current})`;
    return 'older hooks (no version reported)';
}

function hooksRow(agent, current) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'hooks-name';
    name.textContent = agent.name;
    name.title = agent.team ? `${agent.name} (${agent.team})` : agent.name;
    const status = document.createElement('span');
    status.className = 'hooks-state';
    status.textContent = hooksStateText(agent, current);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = 'Resume';
    btn.title = `Resume ${agent.name} on the current hooks`;
    btn.dataset.sessionId = agent.session_id;
    btn.dataset.name = agent.name;
    li.append(name, status, btn);
    return li;
}

/** The agents grouped by team (the server sorts them by team, then name). */
function hooksGroups(agents, current) {
    const groups = new Map();
    for (const a of agents) {
        const team = a.team || 'No team';
        if (!groups.has(team)) groups.set(team, []);
        groups.get(team).push(a);
    }
    return [...groups].map(([team, list]) => {
        const section = document.createElement('section');
        section.className = 'hooks-team';
        const h = document.createElement('h4');
        h.textContent = `${team} (${list.length})`;
        const ul = document.createElement('ul');
        ul.append(...list.map(a => hooksRow(a, current)));
        section.append(h, ul);
        return section;
    });
}

function showHooksBanner(st) {
    const banner = $('hooks-banner');
    if (!banner) return;
    const agents = (st && st.agents) || [];
    banner.hidden = agents.length === 0 || hooksDismissed();
    if (!agents.length) return;
    wireHooksBanner();
    $('hooks-count').textContent = agents.length === 1 ? '1 agent runs an older hook set' : `${agents.length} agents run an older hook set`;
    $('hooks-list').replaceChildren(...hooksGroups(agents, st.current));
}

/** After a start, list the agents on an older hook set (Operator only: not through Coral Hub). */
export async function watchHooksStatus() {
    if (isCloud()) return;
    try {
        const st = await hooksStatus();
        showHooksBanner(st);
        setHooksMissing(st.missing); // the agents whose hook programs are gone are flagged on their rows (#6089)
        setPiHooksInactive([...(st.pi_inactive || []), ...(st.hermes_inactive || [])]); // a Pi agent whose extension, or a Hermes agent whose hooks, never reported (#11107, #12041)
    } catch { /* not shown */ }
    if (!_hooksTimer) _hooksTimer = pollEvery(watchHooksStatus, 60000); // an app replaced while Coral runs is seen within a minute
}

async function refreshHooksOf(sessionId, force) {
    const resp = await fetch(`/api/sessions/live/${encodeURIComponent(sessionId)}/refresh-hooks`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ force: !!force }),
    });
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, data };
}

/** One agent: in a turn, it asks before stopping that turn. */
async function resumeOneOnCurrentHooks(sessionId, name) {
    let r = await refreshHooksOf(sessionId, false);
    if (r.status === 409 && r.data.code === 'busy') {
        const ok = await confirmWith(`Resume ${name} now?`,
            'It is in a turn or waiting on a prompt. Resuming stops that turn; its conversation is kept.', 'Resume now', { danger: true });
        if (!ok) return;
        r = await refreshHooksOf(sessionId, true);
    }
    if (r.data.ok) showToast(`${name} resumed on the current hooks`);
    else showToast(r.data.error || 'Could not resume it', true);
    watchHooksStatus();
}

/** All of them, one at a time, 2 s plus up to 1 s apart; an agent in a turn is skipped and stays listed. */
 async function resumeAllOnCurrentHooks() {
    let st;
    try { st = await hooksStatus(); } catch { return; }
    const agents = (st.agents || []).slice();
    // Progress shows in the banner's one line (the detail sits in the collapsed list).
    const count = $('hooks-count');
    const countText = count ? count.textContent : '';
    const buttons = [$('hooks-go'), $('hooks-dismiss')];
    for (const btn of buttons) if (btn) btn.disabled = true;
    let resumed = 0;
    let busy = 0;
    for (let i = 0; i < agents.length; i++) {
        if (i) await new Promise(r => setTimeout(r, 2000 + Math.random() * 1000)); // sleep-ok: the stagger between resumes
        if (count) count.textContent = `Resuming ${i + 1} of ${agents.length}…`;
        try {
            const r = await refreshHooksOf(agents[i].session_id, false);
            if (r.data.ok) resumed++;
            else if (r.status === 409 && r.data.code === 'busy') busy++;
        } catch { /* the next one */ }
    }
    for (const btn of buttons) if (btn) btn.disabled = false;
    if (count) count.textContent = countText;
    showToast(busy
        ? `Resumed ${resumed}; ${busy} in a turn were skipped. Resume all again when they are idle.`
        : `Resumed ${resumed} of ${agents.length} agents on the current hooks`);
    watchHooksStatus();
}

/* Small terminal helpers shared by the backend status and the lazy Settings fields. */
export const TERMINAL_BACKEND_IDS = ['tb-choice', 'tb-fixed', 'tb-now', 'tb-pending', 'tb-autowake-on', 'tb-autowake-cap', 'tb-unreadable', 'tb-cloud']; // the ids of the rows that start hidden
// The one line under the backend choice says what the chosen backend does (#9490): it follows the select, and the pty sentence says they wake next time only while Wake agents after a restart is on (#6263).
const BACKEND_HINT = { tmux: "Agents keep running when you quit Coral, and can reach each other's terminals.", ptyWake: 'Agents stop when you quit Coral and wake next time.', pty: 'Agents stop when you quit Coral.' };
export const backendHint = () => {
    const sel = document.getElementById('tb-choice'), wake = document.getElementById('tb-autowake-on');
    return !sel || sel.value === 'tmux' ? BACKEND_HINT.tmux : (wake && wake.checked ? BACKEND_HINT.ptyWake : BACKEND_HINT.pty);
};
