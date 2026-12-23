/* The facts in the chat's status bar (task #26754, the Operator-approved mock v3, Option A): "ctx 62%" (amber from 80%, red from 95% or "ctx full"; a tap opens the breakdown and offers /compact),
 * "N shells" (the agent's running background shells; none, nothing; a tap lists them with a link to the Info tab) and "Waiting · <what>" while the agent is parked on a wait. Quiet text at rest.
 * Every word from the agent is a text node; the popover is one small dialog under the bar's own button, closed by Escape, a tap outside, or the same button. */
import { state } from './state.js';
import { serverFetch, sessionServer } from './server_base.js';
import { pollEvery } from './overload.js';
import { modelName } from './model_labels.js';
import { getCachedAgentAvailability } from './team_availability.js';

const el = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, ...(text === undefined ? {} : { textContent: text }) });
const running = j => ['running', 'starting'].includes(j.status);
const duration = s => s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
/** Tokens as the mock says them: 124k, 1.2M. */
const formatTokens = n => n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
const SHELL_TYPES = ['claude', 'codex', 'agy', 'antigravity'];

/** What a parked agent waits for, in a few words ("task #42", "commit a1b2c3d4e5f6", a board name); '' when it is not parked on a wait. */
export function waitingWhat(session) {
    const w = getCachedAgentAvailability(session)?.waiting_on; if (!w) return '';
    const id = String(w.target_id || '').trim();
    switch (w.wait_type) {
        case 'task': return id ? `task #${id}` : 'a task update';
        case 'commit': return id ? `commit ${id.slice(0, 12)}` : 'a commit';
        case 'message': return id === '*' ? '' : id; // a bare wait (no sender, or *) ends on what reaches any idle agent: it is idle, not waiting on something (the Operator, task #28729)
        default: return id;
    }
}

/** The context's level: 'ok' (quiet), 'warn' (amber, 80% and over) or 'full' (red, 95% and over or "ctx full"). */
export const ctxLevel = pct => pct >= 95 ? 'full' : pct >= 80 ? 'warn' : 'ok';
const ctxWords = pct => pct >= 100 ? 'ctx full' : `ctx ${Math.round(pct)}%`;
const headroom = pct => pct >= 95 ? 'The context window is nearly full: compact it before the next long step.' : pct >= 80 ? 'Getting full: consider compacting soon.' : 'Comfortable headroom in the current context window.';

let pop = null, popFor = null;
function closePop(restore = false) {
    if (!pop) return;
    const owner = popFor; pop.remove(); pop = null; popFor = null;
    owner?.setAttribute('aria-expanded', 'false'); if (restore) owner?.focus();
    document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true);
}
const outside = e => { if (pop && !pop.contains(e.target) && !popFor?.contains(e.target)) closePop(); };
const onKey = e => { if (e.key === 'Escape' && pop) { e.stopPropagation(); closePop(true); } };
function openPop(button, title, build) {
    if (popFor === button) { closePop(true); return; }
    closePop();
    pop = el('div', 'chat-status-pop'); pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', title); pop.tabIndex = -1;
    build(pop);
    const bar = button.closest('.chat-status-bar'); bar.append(pop); popFor = button; button.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true);
    pop.focus({ preventScroll: true });
}
const infoLink = () => { const b = el('button', 'chat-status-pop-link', 'Open Info →'); b.type = 'button'; b.addEventListener('click', () => { closePop(); window.toggleAgenticPanel?.(true); window.switchAgenticTab?.('info', 'top'); }); return b; }; // the side panel opens first: a phone's is a closed sheet, a desktop's dock may be shut (task #27442)

function ctxPop(s) {
    const pct = Number(s.context_pct), win = Number(s.context_window) || 0;
    return pop => {
        pop.append(el('h4', 'chat-status-pop-title', pct >= 100 ? 'Context window · full' : `Context window · ${Math.round(pct)}%`));
        if (win) { const used = Math.round(win * Math.min(pct, 100) / 100), model = modelName(s.agent_type, s.model, sessionServer(s)); pop.append(el('p', 'chat-status-pop-line', `${formatTokens(used)} / ${formatTokens(win)} tokens${model ? ` (${model})` : ''}`)); }
        pop.append(el('p', 'chat-status-pop-line chat-status-pop-quiet', headroom(pct)));
        const breakdown = el('div', 'chat-status-token-usage'); pop.append(breakdown);
        loadTokenBreakdown(breakdown, s);
        const row = el('div', 'chat-status-pop-actions'), ins = el('button', 'btn btn-small', 'Insert /compact'); ins.type = 'button';
        ins.addEventListener('click', () => { const box = document.getElementById('command-input'); closePop(); if (!box) return; box.value = '/compact'; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); }); // the person sends it: nothing is sent from here
        row.append(ins, infoLink()); pop.append(row);
    };
}
function shellsPop(jobs) {
    return pop => {
        const live = jobs.filter(running);
        pop.dataset.jobs = live.map(j => j.id).join();
        pop.append(el('h4', 'chat-status-pop-title', `Background shells (${live.length} running)`));
        for (const j of live.slice(0, 6)) {
            const row = el('div', 'chat-status-pop-shell'), since = Date.parse(j.started_at);
            row.append(el('code', 'chat-status-pop-cmd', String(j.command || j.description || 'shell').slice(0, 160)), el('span', 'chat-status-pop-quiet', Number.isFinite(since) ? duration(Math.max(0, Math.floor((Date.now() - since) / 1000))) : ''), el('span', 'chat-status-pop-quiet', 'Shell · Running'));
            pop.append(row);
        }
        const row = el('div', 'chat-status-pop-actions'); row.append(infoLink()); pop.append(row);
    };
}

function setFact(button, text, level) {
    button.hidden = !text; if (!text) return;
    if (button.textContent !== text) button.textContent = text;
    if (button.dataset.level !== (level || '')) button.dataset.level = level || '';
}

/** Draw the facts of `session` into `bar`'s `.chat-status-facts` (the buttons are made by the bar). Called on every sync of the bar. */
export function syncFacts(bar, session) {
    const ctx = bar.querySelector('.chat-status-ctx'), shells = bar.querySelector('.chat-status-shells');
    // The selected chat holds identity. The list carries live usage, including explicit nulls after /compact.
    const sid = session?.session_id, server = sessionServer(session);
    const row = sid && state.liveSessions?.find(s => s.session_id === sid && sessionServer(s) === server);
    const usage = row && 'context_pct' in row ? row : session;
    const pct = usage?.context_pct, known = pct !== null && pct !== undefined && Number.isFinite(Number(pct));
    setFact(ctx, known ? ctxWords(Number(pct)) : '', known ? ctxLevel(Number(pct)) : '');
    if (known) ctx.onclick = () => openPop(ctx, 'Context window', ctxPop(usage));
    const type = row?.agent_type || session?.agent_type, name = row?.name || session?.name;
    const key = JSON.stringify([server, sid, type, name]);
    const n = bar._shellKey === key ? (bar._jobs || []).filter(running).length : 0;
    setFact(shells, n ? `${n} shell${n === 1 ? '' : 's'}` : '');
    shells.onclick = () => { openPop(shells, 'Background shells', shellsPop(bar._jobs || [])); if (popFor === shells) bar._shellRead?.(true); }; // a tap reads the shells once more, so it shows a shell that started or ended since the 30 s beat (task #26858)
    // the beat that reads the shells: only for the sessions whose route exists (a claude, codex or agy agent, on this computer or another), one read every 30 s while the chat shows (6 s made an idle page 10 requests a minute, over the idle-requests guard, task #26851)
    if (bar._shellKey === key) return;
    clearInterval(bar._shellTimer); bar._shellKey = key; bar._jobs = []; bar._shellRead = null; closePop();
    if (!sid || !name || !SHELL_TYPES.includes(type)) return; // a computer reached through Coral Hub or a registered remote answers the same route (task #26976)
    let busy = false, again = false; // one read at a time for this agent; a tap while one is out reads once more after it, so its answer is from after the tap
    const read = async (tap = false) => {
        if (busy) { again ||= tap; return; }
        if (!bar.isConnected || bar._shellKey !== key || document.hidden) return;
        busy = true;
        try {
            const r = await serverFetch(server, `/api/sessions/live/${encodeURIComponent(name)}/background-jobs?session_id=${encodeURIComponent(sid)}`), answer = r.ok ? await r.json() : null;
            if (bar._shellKey !== key || !Array.isArray(answer?.jobs)) return;
            bar._jobs = answer.jobs.filter(j => Number.isSafeInteger(j.id) && j.id > 0);
            const btn = bar.querySelector('.chat-status-shells'), live = bar._jobs.filter(running), ids = live.map(j => j.id).join();
            setFact(btn, live.length ? `${live.length} shell${live.length === 1 ? '' : 's'}` : '');
            if (popFor !== btn || !pop) return;
            if (!live.length) closePop();
            else if (pop.dataset.jobs !== ids) { const kept = pop.contains(document.activeElement) && document.activeElement !== pop; pop.replaceChildren(); shellsPop(bar._jobs)(pop); if (kept) pop.querySelector('.chat-status-pop-link')?.focus({ preventScroll: true }); } // the open list shows what was just read
        } catch { /* the line keeps what it had */ } finally { busy = false; if (again) { again = false; read(); } }
    };
    bar._shellRead = read;
    read(); bar._shellTimer = pollEvery(() => { if (!bar.isConnected) { clearInterval(bar._shellTimer); return; } read(); }, 30000, { agentView: true }); // interval-ok: one slow read of the open agent's background shells, stopped when the bar is gone
    bar._shellTimer?.unref?.(); // a Node test process (jsdom) must not be held open by this read; a browser's timer id is a number
}


// Read on opening, not on the status bar's beat. Late replies belong to this
// dialog node only and cannot populate a different agent's popover.
async function loadTokenBreakdown(target, session) {
    const sid = session.session_id;
    if (!sid) return;
    const read = async path => {
        try { const r = await serverFetch(sessionServer(session), path); return r.ok ? await r.json() : null; } catch { return null; }
    };
    const id = encodeURIComponent(sid);
    const [usage, recent] = await Promise.all([
        read(`/api/token-usage?session_id=${id}`),
        read(`/api/token-usage/turns?session_id=${id}&order=time&limit=1`)
    ]);
    if (!target.isConnected) return;
    const section = (title, data) => {
        if (!data) return;
        const rows = [['input_tokens', 'Input'], ['output_tokens', 'Output'], ['cache_read_tokens', 'Cache read (cache in)'], ['cache_write_tokens', 'Cache write (cache out)']];
        const list = el('dl', 'chat-status-token-list');
        for (const [key, label] of rows) {
            const n = data[key];
            if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) continue;
            // Non-Claude providers do not all report cache creation. Their
            // normalized zero is not proof that they measured that field.
            if (key.startsWith('cache_') && session.agent_type !== 'claude' && n === 0) continue;
            list.append(el('dt', '', label), el('dd', '', n.toLocaleString('en-US')));
        }
        if (!list.children.length) return;
        target.append(el('h5', 'chat-status-token-title', title), list);
    };
    const last = recent?.turns?.[0];
    if (last?.num_turns === 1) section('Last turn', last);
    if (usage?.totals?.num_sessions > 0) section('Session total', usage.totals);
}
