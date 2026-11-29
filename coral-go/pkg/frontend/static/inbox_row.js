/* One row for every Inbox list (goal #347, task #22404, the approved mock v4 "Unified Row Grammar"): a goal, a task, an item (a file or a message) and a question
 * share one fixed set of slots, so Team and Time sit in the same place on every row of every view (Needs you, Activity, Saved, Artifacts, Goals).
 *
 *   L0 select · rail (nesting) · L1 kind · L2 title / L3 context · Prog · R0 star · R1 team · R2 agent · R3 status · R4 time · R5 fold
 *   L4 body box and L5 choices sit under the title, up to 900 px, under the right side too.
 *
 * At a mouse the row's hover actions take R3 + R4 only (186 px): visibility swaps, nothing moves, and Team, Agent, Star and Fold stay where they are and stay clickable.
 * On a phone (under 768 px) the title takes the width beside ⋯ or ▾, and the right side is one strip under the lines: [★] [Status] [Prog] [Team] [Agent] ··· [Time].
 * The look is css/inbox_row.css, loaded with this module. Each list keeps its own class names on the nodes it passes (the slots add theirs). */
import { loadStyles } from './lazy_styles.js';
await loadStyles('inbox_row.css');

const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const slot = (cls, node, tag = 'span') => { const s = make(tag, cls); if (node != null) s.append(node); return s; };

/** A row's team for R1: its link (teamLabelLink) or its words, cut with an ellipsis, its whole name the tip (task #22382, the Operator: "keep the location of the team common"). */
export function sideTeam(node, cls = '') {
    const wrap = make('span', `ir-team inbox-side-team${cls ? ` ${cls}` : ''}`);
    wrap.append(typeof node === 'string' ? document.createTextNode(node) : node); wrap.title = wrap.textContent;
    return wrap;
}

/** R3's status words as a pill. tone: new, review, active, blocked, inreview, done, waiting, sentback, denied (the mock's colours). */
export function statusPill(text, tone = 'waiting', cls = '') {
    const p = make('span', `ir-pill ir-pill-${tone}${cls ? ` ${cls}` : ''}`, text); return p;
}

/**
 * Build one row. Every slot is a Node or nothing; a slot left out keeps no room except R3, R4 and R5, whose widths are fixed so the columns line up row to row.
 *   { tag, cls, kind: 'goal'|'task'|'item'|'question', depth, sel, icon, title, context: [nodes], body: [nodes], prog, star, team, agent, status, time, hover: [nodes], more, fold, sideCls }
 * Returns { row, main, side }: the lists add their own listeners and nodes to these. main holds the title, the context lines and then the body (L4/L5); it is display: contents,
 * so a node a list appends to it later is a body line too (the title on the first line, a context line under it, everything else full width under both sides).
 */
export function inboxRow(o) {
    const row = make(o.tag || 'article', `ir-row ir-${o.kind || 'item'}${o.cls ? ` ${o.cls}` : ''}`);
    const depth = Math.max(0, Math.min(4, Number(o.depth) || 0)); row.style.setProperty('--ir-depth', String(depth)); if (depth) row.dataset.depth = String(depth);
    row.append(slot('ir-sel', o.sel), slot('ir-rail'));
    if (o.icon) { o.icon.classList.add('ir-kind'); row.append(o.icon); } else row.append(make('span', 'ir-kind'));
    const main = make('div', `ir-main ${o.mainCls ?? 'nl-body'}`);
    if (o.title) { o.title.classList.add('ir-title'); main.append(o.title); }
    for (const n of o.context || []) if (n) { n.classList.add('ir-context'); main.append(n); }
    for (const n of o.body || []) if (n) main.append(n);
    row.append(main);
    const side = make('div', `ir-side ${o.sideCls ?? 'nl-side'}`);
    if (o.prog) side.append(slot('ir-prog', o.prog));
    if (o.star) { o.star.classList.add('ir-star'); side.append(o.star); }
    if (o.team) side.append(o.team.classList.contains('ir-team') ? o.team : slot('ir-team', o.team));
    if (o.agent) { o.agent.classList.add('ir-agent'); side.append(o.agent); }
    side.append(o.status ? slot('ir-status', o.status) : make('span', 'ir-status'));
    if (o.time) { o.time.classList.add('ir-time'); side.append(o.time); }
    if (o.hover?.length) { const h = make('span', `ir-hover ${o.hoverCls ?? 'nl-hover-actions'}`); h.append(...o.hover); side.append(h); }
    if (o.more) { o.more.classList.add('ir-more'); side.append(o.more); }
    if (o.fold) { o.fold.classList.add('ir-fold'); side.append(o.fold); }
    row.append(side);
    return { row, main, side };
}

const C = { cx: 12, cy: 12, r: 8.5 }, DOT = r => ['circle', { cx: 12, cy: 12, r, fill: 'currentColor', stroke: 'none' }];
const RING = { // a task's state as the mock v4 draws it, a 16 px ring: an arc and a dot while in progress, a dot in review, a pause when blocked, a check when done, dashed when queued
    active: [['circle', { ...C, 'stroke-opacity': 0.35 }], ['path', { d: 'M12 3.5A8.5 8.5 0 0 1 20.5 12', 'stroke-linecap': 'round' }], DOT(3)],
    inreview: [['circle', C], DOT(3.2)],
    blocked: [['circle', C], ['path', { d: 'M9.5 9v6M14.5 9v6', 'stroke-linecap': 'round' }]],
    done: [['circle', C], ['path', { d: 'M8.5 12.2l2.3 2.3 4.8-4.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]],
    waiting: [['circle', { ...C, 'stroke-dasharray': '3.2 2.5' }]] };
export const TASK_STATE = { in_progress: ['In progress', 'active'], review_pending: ['In review', 'inreview'], blocked: ['Blocked', 'blocked'], completed: ['Done', 'done'], pending: ['Queued', 'waiting'], skipped: ['Skipped', 'waiting'], draft: ['Draft', 'waiting'] }; // a task's status: its words and its tone (its pill and its ring), the same in every view
const svg = (tag, attrs) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };
export const taskRing = (tone, label) => { const i = make('span', `ir-ring ir-ring-${tone}`), pic = svg('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' }); i.setAttribute('role', 'img'); i.setAttribute('aria-label', label); for (const [tag, attrs] of RING[tone] || RING.waiting) pic.append(svg(tag, attrs)); i.append(pic); return i; };
