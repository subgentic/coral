/* #30713: Sidebar 'queued' pill hover/focus tooltip explaining what the agent is queued on.
 * Lazy-loaded with status_groups.js (zero startup bytes). Uses safe plain-text DOM nodes only. */
import { markHidden } from './visible_marks.js';
import { loadStyles } from './lazy_styles.js';
import { el } from './dom_el.js';

const TIP_ID = 'queued-reason-tooltip';
const MAX_BLOCKERS = 5;
const clean = v => markHidden(String(v ?? ''), { strict: true }).replace(/\s+/g, ' ').trim();

function formatScheduled(raw, locale) {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    try {
        return new Intl.DateTimeFormat(locale || undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
    } catch {
        return d.toLocaleString();
    }
}

/** Build structured plain-text tooltip copy for a pending board_task (additive fields optional). */
export function queuedTooltipInfo(task, { locale } = {}) {
    const t = task && typeof task === 'object' ? task : {};
    const id = Number(t.id);
    const title = clean(t.title);
    const taskLine = Number.isFinite(id) && id > 0 ? (title ? `Task #${id}: ${title}` : `Task #${id}`) : (title || 'Queued task');
    const reasons = [];

    const resource = clean(t.waiting_resource);
    if (resource) reasons.push(`Queued on resource: ${resource}`);

    if (Array.isArray(t.blocked_by) && t.blocked_by.length) {
        const valid = t.blocked_by.filter(b => b && typeof b === 'object');
        for (const b of valid.slice(0, MAX_BLOCKERS)) {
            const bid = Number(b.id);
            const bTitle = clean(b.title);
            if (Number.isFinite(bid) && bid > 0) reasons.push(bTitle ? `Blocked by #${bid} ${bTitle}` : `Blocked by #${bid}`);
            else if (bTitle) reasons.push(`Blocked by ${bTitle}`);
        }
        if (valid.length > MAX_BLOCKERS) reasons.push(`+${valid.length - MAX_BLOCKERS} more blockers`);
    }

    const startAfter = clean(t.start_after);
    if (startAfter) reasons.push(`Scheduled for ${formatScheduled(startAfter, locale)}`);

    if (t.parked === true) reasons.push('Parked in backlog (--later)');

    const qc = Number(t.queued_count);
    const moreQueued = Number.isFinite(qc) && qc > 1 ? `+${Math.floor(qc) - 1} more queued` : '';

    const hasReasons = reasons.length > 0;
    const summary = hasReasons
        ? `${reasons.join('; ')} · ${taskLine}${moreQueued ? ` (${moreQueued})` : ''}`
        : `${taskLine} — waiting to be claimed${moreQueued ? ` (${moreQueued})` : ''}`;
    const lines = hasReasons
        ? [...reasons, taskLine, ...(moreQueued ? [moreQueued] : [])]
        : [taskLine, 'Waiting to be claimed', ...(moreQueued ? [moreQueued] : [])];

    return { taskLine, reasons, moreQueued, lines, summary, fallback: !hasReasons };
}

let mounted = false;
let activePill = null;
let activeRow = null;
let tipEl = null;

function hide() {
    tipEl?.remove();
    tipEl = null;
    if (activePill) {
        if (activePill.dataset.qtTitle !== undefined) {
            activePill.setAttribute('title', activePill.dataset.qtTitle);
            delete activePill.dataset.qtTitle;
        }
        activePill.removeAttribute('aria-describedby');
        activePill = null;
    }
    if (activeRow) {
        activeRow.classList.remove('queued-tip-open');
        activeRow = null;
    }
}

function place() {
    if (!tipEl || !activePill?.isConnected) { hide(); return; }
    const r = activePill.getBoundingClientRect();
    if (!r.width && !r.height) { hide(); return; }
    const c = tipEl.getBoundingClientRect();
    const gap = 8, pad = 8;
    const vw = window.innerWidth || 1280, vh = window.innerHeight || 800;
    let left, top;
    if (r.right + gap + c.width <= vw - pad) {
        left = r.right + gap;
        top = Math.max(pad, Math.min(r.top - 4, vh - c.height - pad));
    } else {
        left = Math.max(pad, Math.min(r.left, vw - c.width - pad));
        const below = r.bottom + gap;
        const fitsBelow = below + c.height <= vh - pad;
        const above = r.top - gap - c.height;
        top = fitsBelow || above < pad ? Math.max(pad, Math.min(below, vh - c.height - pad)) : above;
    }
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
}

function show(pill) {
    if (!pill?.isConnected || !pill.dataset.queuedTip) return;
    if (activePill === pill && tipEl?.isConnected) { place(); return; }
    hide();
    let data;
    try { data = JSON.parse(pill.dataset.queuedTip); } catch { return; }
    if (!data || typeof data !== 'object') return;

    const tip = el('div', 'queued-tooltip');
    tip.id = TIP_ID;
    tip.setAttribute('role', 'tooltip');

    const reasons = Array.isArray(data.reasons) ? data.reasons : [];
    if (reasons.length) {
        const list = el('div', 'queued-tooltip-reasons');
        for (const line of reasons) list.append(el('div', 'queued-tooltip-reason', String(line)));
        tip.append(list);
    } else if (data.fallback) {
        tip.append(el('div', 'queued-tooltip-reason', 'Waiting to be claimed'));
    }

    if (data.taskLine) tip.append(el('div', 'queued-tooltip-task', String(data.taskLine)));
    if (data.moreQueued) tip.append(el('div', 'queued-tooltip-more', String(data.moreQueued)));

    if (pill.hasAttribute('title')) {
        pill.dataset.qtTitle = pill.getAttribute('title') || '';
        pill.removeAttribute('title');
    }
    pill.setAttribute('aria-describedby', TIP_ID);

    const row = pill.closest('.session-group-item');
    if (row) {
        row.classList.add('queued-tip-open');
        const st = row.querySelector(':scope > .session-tooltip');
        if (st) st.classList.remove('visible');
    }

    document.body.append(tip);
    activePill = pill;
    activeRow = row;
    tipEl = tip;
    place();
}

function ensureListeners() {
    if (mounted || typeof document === 'undefined') return;
    mounted = true;
    loadStyles('queued_tooltip.css');
    const match = e => e.target?.closest?.('.status-queued[data-queued-tip]') || null;
    document.addEventListener('pointerover', e => {
        if (activePill && !activePill.isConnected) hide();
        const p = match(e);
        if (p && !p.contains(e.relatedTarget)) show(p);
    });
    document.addEventListener('pointerout', e => {
        const p = match(e);
        if (p && p === activePill && !p.contains(e.relatedTarget)) hide();
    });
    document.addEventListener('pointermove', () => {
        if (activePill && !activePill.isConnected) hide();
    }, { passive: true });
    document.addEventListener('focusin', e => {
        const p = match(e);
        if (p) show(p);
    });
    document.addEventListener('focusout', e => {
        const p = match(e);
        if (p && p === activePill) hide();
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && tipEl) hide();
    });
    document.addEventListener('scroll', () => { if (tipEl) hide(); }, { capture: true, passive: true });
    document.addEventListener('click', () => { if (tipEl) hide(); });
    document.addEventListener('coral:route-changed', hide);
    if (typeof window !== 'undefined') window.addEventListener('resize', () => { if (tipEl) hide(); });
}

/** Return escaped-ready summary and JSON payload for a queued pill, and mount listeners once. */
export function queuedTooltipData(task) {
    ensureListeners();
    const info = queuedTooltipInfo(task);
    return {
        summary: info.summary,
        payload: JSON.stringify({
            reasons: info.reasons,
            taskLine: info.taskLine,
            moreQueued: info.moreQueued,
            fallback: info.fallback,
        }),
    };
}
