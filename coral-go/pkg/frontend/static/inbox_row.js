/* One row for every Inbox list (goal #347, task #22404; the spec v5 and the approved mock v4): goal, task, item, question and permission rows share one set of slots, so Team and Time sit in
 * the same place on every row of every view. L0 select · rail · L1 kind · L2 title / L3 context · Prog · R0 star · R1 team · R2 agent · R3 status · R4 time · R5 fold; L4 body and L5 choices under them.
 * A view gives a RowModel to rowOf (or nodes to inboxRow) and puts rows in a rowList, which owns the only listeners (one click, one change, one keydown) and finds a row's model in a WeakMap.
 * At a mouse the hover actions sit on the row's third line at the right, by visibility alone (task #22901); on a phone the right side is one strip under the lines. The look is css/inbox_row.css. Text is set as text, never HTML. */
import { loadStyles } from './lazy_styles.js';
const { numbered } = await importOnce('./goal_task_words.js');
import { markAgent } from './agent_live.js';
import { isPhoneLayout } from './phone_layout.js';
import { markHidden } from './visible_marks.js';
import { importOnce } from './import_once.js';
let flags = null; importOnce("./has_flags.js").then(m => { flags = m; }).catch(() => {}); // the :has() stand-in flags (task #25461): lazy, and rows swapped before it loads are flagged by its own observers
const { taskLabel, taskText } = await importOnce('./task_label.js');
const { shortTitle } = await importOnce('./goal_short.js');
const [{ teamLabelLink }, { agentLink }, { moreMenu }] = await Promise.all([importOnce('./team_label_link.js'), importOnce('./agent_link.js'), importOnce('./more_menu.js'), loadStyles('inbox_row.css')]); // the app loads these through importOnce: one instance each

const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const txt = s => markHidden(s == null ? '' : String(s), { strict: true });
const btn = (cls, text, ctl) => { const b = make('button', cls, text); b.type = 'button'; if (ctl) b.dataset.irCtl = ctl; return b; };
const models = new WeakMap(), heads = new WeakMap();
const noHover = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches; // a touch screen of any width has no hover: a row's actions live in its ⋯ menu there
let menuSeq = 0;

// ── icons: static SVG (24 px box, drawn at 16 px), built with createElementNS ──
const NS = 'http://www.w3.org/2000/svg', P = d => ['path', { d }], BOX = ['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], C = { cx: 12, cy: 12, r: 8.5 }, DOT = r => ['circle', { cx: 12, cy: 12, r, fill: 'currentColor', stroke: 'none' }];
const ICON = {
    goal: [P('M5 21V4h11l-2 4 2 4H5')], question: [P('M7 11V6.5a1.5 1.5 0 0 1 3 0V11m0-1V5a1.5 1.5 0 0 1 3 0v5m0 0V6a1.5 1.5 0 0 1 3 0v6m0-2.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L3.5 14a1.5 1.5 0 0 1 2.5-1.6L7 14')],
    permission: [['rect', { x: 5, y: 11, width: 14, height: 10, rx: 2 }], P('M8 11V7a4 4 0 0 1 8 0v4')], doc: [P('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zm0 0v5h5')],
    html: [P('M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zm0 0v5h5'), P('M10.5 13l-2 2 2 2m3-4l2 2-2 2')], image: [BOX, ['circle', { cx: 9, cy: 10, r: 1.5 }], P('M21 16l-5-5-9 9')], table: [BOX, P('M3 10h18M3 15h18M9 4v16')], code: [P('M9 8l-4 4 4 4m6-8l4 4-4 4')], message: [P('M4 5h16v11H9l-5 4z')], book: [P('M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20')],
    bookmark: [P('M7 4h10v17l-5-4-5 4z')], mailread: [BOX, P('M3 7l9 6 9-6'), P('M14.5 16l1.8 1.8 3.2-3.4')], mailunread: [BOX, P('M3 7l9 6 9-6'), ['circle', { cx: 19, cy: 6, r: 2.6, fill: 'currentColor', stroke: 'none' }]], dismiss: [['circle', C], P('M6 6l12 12')], intake: [P('M12 4v10'), P('M8 10l4 4 4-4'), P('M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3')], person: [['circle', { cx: 12, cy: 8, r: 4 }], P('M4 21a8 8 0 0 1 16 0')], team: [P('M4 5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H8l-4 3z'), P('M19 9h1a1 1 0 0 1 1 1v10l-3-2h-7a1 1 0 0 1-1-1')], fold: [P('M6 9l6 6 6-6')], // the ⋯ and ★ are text, as the mock draws them (fewer elements a row)
    active: [['circle', { ...C, 'stroke-opacity': 0.35 }], P('M12 3.5A8.5 8.5 0 0 1 20.5 12'), DOT(3)], inreview: [['circle', C], DOT(3.2)], blocked: [['circle', C], P('M9.5 9v6m5-6v6')],
    done: [['circle', C], P('M8.5 12.2l2.3 2.3 4.8-4.8')], waiting: [['circle', { ...C, 'stroke-dasharray': '3.2 2.5' }]] };
function svg(name) {
    const s = document.createElementNS(NS, 'svg'), set = (n, a) => { for (const [k, v] of Object.entries(a)) n.setAttribute(k, String(v)); return n; };
    set(s, { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
    for (const [tag, a] of ICON[name] || []) s.append(set(document.createElementNS(NS, tag), a));
    return s;
}

// ── words ──
const STATES = { in_progress: ['In progress', 'blue', 'active'], review_pending: ['In review', 'purple', 'inreview'], blocked: ['Blocked', 'amber', 'blocked'], parked: ['Parked', 'amber', 'blocked'],
    completed: ['Done', 'green', 'done'], pending: ['Queued', 'slate', 'waiting'], skipped: ['Cancelled', 'neutral', 'waiting'], draft: ['Draft', 'slate', 'waiting'] }; // each state its own colour, Cancelled grey (the Operator, task #25222)
/** A task's status as every view says it: { text, tone, ring }, or null when it is not known (no pill, an empty ring box). */
export function taskState(status) { const s = STATES[status]; return s ? { text: s[0], tone: s[1], ring: s[2] } : null; }
const KIND = { goal: 'Goal', task: 'Task', question: 'Question', permission: 'Permission', agent: 'Agent', post: 'Post' }, FILE = { doc: 'Document', html: 'Web page', image: 'Image', table: 'CSV table', code: 'Code', message: 'Saved message', book: 'Knowledge' };
const kindWord = m => m.kindLabel || (m.kind === 'item' ? FILE[m.file] || 'Document' : KIND[m.kind] || 'Item'); // any other kind (a branch, a linked team) names itself with kindLabel
const DAY = 86400e3, ago = (at, now) => Math.max(0, now - Date.parse(at));
const dateWords = (t, now) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date(t).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
/** "now", "14m ago", "3h ago", "2d ago", then "Nov 23" (with the year when not this year); style 'clock': the locale's hour and minute. */
// One formatter for every row's hover date: toLocaleString with options builds a new one each call, about 0.1 ms a row, 230 rows a redraw (task #27563).
let longFormat = null;
const longDate = () => longFormat ||= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });
export function rowTime(at, style = 'ago', now = Date.now()) {
    const t = Date.parse(at); if (!Number.isFinite(t)) return '';
    if (style === 'clock') return new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const s = ago(at, now) / 1000;
    return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < DAY / 1e3 ? `${Math.floor(s / 3600)}h ago` : s < 7 * DAY / 1e3 ? `${Math.floor(s * 1e3 / DAY)}d ago` : dateWords(t, now);
}
const timeSaid = (at, now = Date.now()) => { const t = Date.parse(at); if (!Number.isFinite(t)) return ''; const s = ago(at, now) / 1000, n = (v, w) => `${v} ${w}${v === 1 ? '' : 's'} ago`;
    return s < 60 ? 'just now' : s < 3600 ? n(Math.floor(s / 60), 'minute') : s < 86400 ? n(Math.floor(s / 3600), 'hour') : s < 604800 ? n(Math.floor(s / 86400), 'day') : dateWords(t, now); };

const wideTime = s => s.length > 8; // year-bearing dates ("Nov 27, 2026") need more than the 62 px phone reserve (#30575/#30623)
/** A list's ages move on in place (task #26717): each ago-style time node is rewritten when its words changed, and so is the row's spoken label; nothing is rebuilt, so a selection, a hover or the row's own nodes stay. */
export function refreshRowTimes(root, now = Date.now()) {
    if (!root) return;
    for (const t of root.querySelectorAll('time.ir-time[data-ago]')) {
        const words = rowTime(t.dateTime, 'ago', now); if (!words) continue;
        if (t.textContent !== words) { t.textContent = words; t.closest('.ir-row')?.classList.toggle('ir-time-wide', wideTime(words)); }
        const said = timeSaid(t.dateTime, now), old = t.dataset.said;
        if (said === old) continue;
        t.dataset.said = said;
        const row = t.closest('[aria-label][data-row-key]'), label = row?.getAttribute('aria-label');
        if (label && old && label.includes(old)) row.setAttribute('aria-label', label.replace(old, said));
    }
}
// ── parts: the builders rowOf uses, for cells outside a row grid too ──
/** A link goes only to an in-app route ('/' or '#', never '//' or '/\\', which a browser reads as another host) or an https: address (Security's MUST on task #22459). */
export const safeHref = h => typeof h === 'string' && !/[\t\r\n]/.test(h) && (/^#/.test(h) || /^\/(?![/\\])/.test(h) || /^https:\/\//i.test(h));
const linkOr = (o, cls, text, ctl) => { if (o.href && !safeHref(o.href)) return make('span', cls, text); /* javascript:, data:, http: or protocol-relative: plain text, no link and no button */ const n = o.href ? make('a', cls, text) : o.run ? btn(cls, text) : make('span', cls, text); if (o.href) { n.href = o.href; n.setAttribute('data-route', ''); } if (ctl && (o.href || o.run)) n.dataset.irCtl = ctl; return n; };
const own = (node, cls) => { const w = make('div', cls); w.dataset.irOwn = ''; w.append(node); return w; };
export const parts = {
    taskRing(state) { const s = taskState(state), i = make('span', `ir-ring ir-ring-${s ? `${s.ring} ir-tone-${state === 'completed' ? 'green' : s.tone}` : 'none'}`); i.setAttribute('role', 'img'); i.setAttribute('aria-label', s ? `Task ${s.text.toLowerCase()}` : 'Task'); if (s) i.append(svg(s.ring)); return i; },
    kindIcon(m) {
        if (m.kind === 'task' && !m.icon) { const r = parts.taskRing(m.state); r.classList.add('ir-kind', 'ir-kind-task'); return r; }
        const tone = m.kindTone || ({ question: 'amber', permission: 'amber', goal: 'purple' }[m.kind]) || (m.kind === 'item' && m.file && !/^(message|book)$/.test(m.file) ? 'blue' : 'neutral');
        const i = make('span', `ir-kind ir-kind-${m.kind} ir-tone-${tone}`); i.setAttribute('role', 'img'); i.setAttribute('aria-label', kindWord(m)); // m.icon: an ICON name or the view's own Node
        i.append(m.icon instanceof Node ? m.icon : svg(m.icon || (m.kind === 'item' ? m.file || 'doc' : m.kind))); return i;
    },
    statusChip(text, tone = 'neutral') { const c = make('span', `chip ir-tone-${tone}`, text); c.title = text; if (text === 'New') c.classList.add('ir-new'); return c; }, // the title carries the whole words when the track cuts them (task #22766)
    teamNode(team) {
        const w = make('span', 'ir-team');
        w.append(team.key ? teamLabelLink(team.key, { full: team.full, name: team.name, sub: team.sub }) : linkOr(team, 'team-label-link', txt(team.text), 'team'));
        const a = w.querySelector('a, button'); if (a) a.dataset.irCtl = 'team'; w.title = w.textContent; return w;
    },
    agentNode(agent, showName = false) {
        const name = txt(agent.name).trim(), b = btn('ir-agent', null, 'agent'), dot = make('span', 'ir-agent-dot', [...name][0]?.toUpperCase() || '?');
        dot.setAttribute('aria-hidden', 'true'); b.append(dot); // one grey for all (task #23864)
        if (showName) b.append(make('span', 'ir-agent-name', name));
        b.setAttribute('aria-label', `Open ${name}`); b.title = name;
        if (!agent.run) markAgent(b, agent.name, { board: agent.board, session: agent.session }); // a running agent's chat opens through the app's one agent-link listener
        return b;
    },
    goalFlag() { const f = svg('goal'); f.classList.add('ir-flag'); f.setAttribute('width', '12'); f.setAttribute('height', '12'); return f; }, // the goal's flag in its colour, the same before every goal link (mock v4)
    labelNode(text) { return make('span', 'ir-time ir-passive', txt(text)); }, // R4 as a literal word ('Local', 'Hub linked'), not a time
    timeNode(at, style = 'ago') { const t = make('time', 'ir-time ir-passive', rowTime(at, style)); t.dateTime = at || ''; if (style === 'ago') { t.dataset.ago = ''; t.dataset.said = timeSaid(at); } const d = Date.parse(at); if (Number.isFinite(d)) t.title = longDate().format(d); return t; }, // the hover names the zone (task #23400)
    progress(done, total, tone = '') { const w = make('span', `ir-prog${tone ? ` ir-prog-${tone}` : ''}`); w.style.setProperty('--ir-p', `${total ? Math.round(100 * done / total) : 0}%`); w.append(make('b', '', `${done}/${total}`), ' tasks done'); return w; }, // the bar is the strip's ::before; N/M bold, the words muted; tone: the fill's colour
    starButton(star, name) { const b = btn('btn btn-small btn-quiet btn-icon ir-star', '★', 'star'); b.setAttribute('aria-pressed', String(!!star?.on)); b.setAttribute('aria-label', `Star ${name}`); b.title = star?.on ? 'Starred' : 'Star'; return b; },
    hoverBar(actions, more, name, { zone = 186, phone = false } = {}) {
        const h = make('span', 'ir-actions ir-hover'), { drawn, moved } = phone ? { drawn: [], moved: actions } : fitActions(actions, more, zone);
        drawn.forEach((a, n) => {
            const b = btn(`btn btn-small${a.primary ? ' btn-primary' : ' btn-quiet'}${a.icon ? ' btn-icon' : ''}${a.danger ? ' btn-danger' : ''}`, a.icon ? null : a.label, a.menu ? `amenu:${n}` : `act:${n}`);
            if (a.icon) b.append(svg(a.icon)); b.title = a.title || a.label; b.setAttribute('aria-label', a.ariaLabel || `${a.label}: ${name}`); if (a.menu) { b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); } h.append(b);
        });
        if (moved.length || more.length || phone) { const b = btn('btn btn-small btn-quiet btn-icon ir-more', '⋯', 'menu'); b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', `More actions: ${name}`); b.title = 'More'; h.append(b); }
        return h;
    },
    // A row's context is the asker and the refs on ONE line ("Developer · #233 · task #14390"); a quote, a question or a command is its own line above it, never inside it (task #22609, the Operator).
    contextNodes(segs) {
        const out = [], rest = [], own = s => s && (s.quote != null || s.node?.matches?.('.nl-file-question, .nl-command'));
        for (const s of segs) if (s?.reply) { out.push({ quote: s.reply.quote }); rest.push({ to: s.reply.to }); } else if (own(s)) { out.push(s); rest.push(null); } else rest.push(s);
        const line = out.length ? [make('div', 'ir-quote-line')] : [];
        out.forEach((s, i) => { const n = segNode(s, i); if (n && i) line[0].append(' · '); if (n) line[0].append(n); });
        return rest.some(Boolean) ? [...line, parts.contextLine(rest)] : line;
    },
    contextLine(segs = []) {
        const line = make('div', 'ir-context'); let first = true;
        segs.forEach((s, i) => { const n = segNode(s, i); if (!n) return; if (!first) line.append(' · '); line.append(n); first = false; });
        line.querySelectorAll('.ir-link,a[data-route]').forEach(n => { if (!n.hasAttribute('data-ref-preview')) n.title ||= n.textContent; }); // a preview-card link has no native title to draw over its card (task #23893)
        return line;
    },
    bodyBox(body) {
        if (body instanceof Node) { const w = own(body, 'ir-own ir-body-own'); w.dataset.irPass = ''; return w; } // the view's body: its controls are its own, an empty click opens the row (task #24162)
        const b = make('div', 'ir-body'), ps = (body.text?.length ? body.text : ['']).map(t => make('p', '', txt(t))); if (body.label) ps[0].prepend(make('span', 'ir-body-label', body.label), ' '); b.append(...ps); return b; // the label runs inline before the first line (mock v4)
    } };
function segNode(s, i) {
    if (typeof s === 'string') return s.trim() ? document.createTextNode(txt(s)) : null;
    if (!s) return null;
    if (s.quote != null) return make('span', 'ir-quote', `“${txt(s.quote)}”`);
    if (s.strong != null) return make('strong', '', txt(s.strong));
    if (s.agent) { if (!txt(s.agent.name).trim()) return null; const st = make('strong'); st.append(s.agent.run ? btn('agent-name agent-link', txt(s.agent.name), `ctx:${i}`) : agentLink(s.agent.name, { board: s.agent.board, session: s.agent.session })); return st; }
    if (s.goal?.named) { const name = txt(s.goal.title) || 'Goal', short = name.length > 60 ? shortTitle(name) : name, n = linkOr(s.goal, 'ir-link ir-numbered ir-goal-named', short, `ctx:${i}`); n.title = name; n.setAttribute('aria-label', `Goal: ${name}`); n.prepend(parts.goalFlag()); return n; } // an Inbox list names a goal by its title, with no #N (task #23888, the Operator: "the numbers should go away completely here, for the goal")
    if (s.goal) { const n = numbered(linkOr(s.goal, 'ir-link', '', `ctx:${i}`), 'goal', s.goal.id, txt(s.goal.title)); n.prepend(parts.goalFlag()); if (s.goal.long && s.goal.title) n.append(` ${txt(s.goal.title)}`); return n; } // mock v4: the goal's flag, in its colour, before #ID; with no goal row above it (Flat tasks) the title follows the number
    if (s.task) { const n = numbered(linkOr(s.task, 'ir-link', '', `ctx:${i}`), 'task', s.task.id, txt(s.task.title), s.task.team); if (!taskLabel(s.task.id, s.task.title).review) return n; const w = make('span'); w.append('Reviewing ', n); return w; } // mock v4: 'task #ID Title'; a review task reads 'Reviewing task #N' (task 22677)
    if (s.to) { const w = make('span', 'ir-reply'), st = make('strong'); st.append(agentLink(s.to.name, { board: s.to.board, session: s.to.session })); w.append('to ', st); return w; } // a reply's agent; its quote is the line above (contextNodes)
    if (s.reply) { const w = make('span', 'ir-reply'); const st = make('strong'); st.append(agentLink(s.reply.to.name, { board: s.reply.to.board, session: s.reply.to.session })); w.append(make('span', 'ir-quote', `“${txt(s.reply.quote)}”`), ' to ', st); return w; } // the agent is bold, as a context line's own agent is
    if (s.node) { const w = make('span'); w.dataset.irOwn = ''; w.append(s.node); return w; } // inline in the line; the view's own node
    return null;
}

/** The hover zone's fit, by a width budget (no measuring): the ⋯ 32 px, an icon action 32, a worded one 20 + 7 a character, 6 px between two. Dismiss always goes in More. The first other action is drawn; the first that does not fit and all after it go into the ⋯. */
export function fitActions(actions = [], more = [], zone = 186) {
    const dismiss = actions.filter(a => a.label === 'Dismiss' && !a.icon); actions = actions.filter(a => !dismiss.includes(a)); // Dismiss as words goes to the ⋯; as an icon it stays on the row (task #27668)
    const w = a => a.icon ? 32 : 20 + 7 * a.label.length;
    const fit = dots => { let sum = dots ? 32 : 0, n = 0; for (const a of actions) { const add = w(a) + (sum ? 6 : 0); if (n && sum + add > zone) break; sum += add; n++; } return n; };
    let n = fit(more.length > 0 || dismiss.length > 0); if (n < actions.length && !more.length && !dismiss.length) n = fit(true);
    return { drawn: actions.slice(0, n), moved: [...actions.slice(n), ...dismiss] };
}

/**
 * The low level: every slot is a Node or nothing. { tag, cls, kind, depth, sel, icon, title, context: [], body: [], prog, star, team, agent, status, time, hover: [], more, actions, fold, table }.
 * R3 and R4, and L0, R0 and R5, always have their element (a list without that column hides it), so the columns line up row to row. Returns { row, main, side }.
 */
export function inboxRow(o) {
    const row = make(o.tag || 'article', `ir-row ir-${o.kind || 'item'}${o.cls ? ` ${o.cls}` : ''}`), depth = Math.max(0, Math.min(4, Number(o.depth) || 0));
    row.style.setProperty('--ir-depth', String(depth)); row.dataset.depth = String(depth); row.setAttribute('data-ir-kind', o.kind || 'item');
    const sel = make('span', 'ir-sel'); if (o.sel) sel.append(o.sel);
    const rail = make('span', 'ir-rail'); rail.setAttribute('aria-hidden', 'true');
    const icon = o.icon || make('span', 'ir-kind'); icon.classList.add('ir-kind');
    const main = make('div', `ir-main${o.mainCls ? ` ${o.mainCls}` : ''}`), side = make('div', `ir-side${o.sideCls ? ` ${o.sideCls}` : ''}`);
    if (o.title) o.title.classList.add('ir-title');
    if (o.table) { const cell = make('span', 'ir-name-cell'); cell.dataset.col = 'name'; cell.setAttribute('role', 'rowheader'); cell.append(icon, ...(o.title ? [o.title] : [])); main.append(cell); row.append(sel, main); }
    else { row.append(sel, rail, icon, main); if (o.title) main.append(o.title); }
    for (const n of o.context || []) if (n) { if (!n.classList.contains('ir-quote-line')) n.classList.add('ir-context'); main.append(n); }
    for (const n of o.body || []) if (n) main.append(n);
    const put = (n, cls) => { if (!n) return; n.classList.add(cls); side.append(n); };
    put(o.prog, 'ir-prog');
    put(o.star || make('span'), 'ir-star');
    if (o.team) { const tw = o.team.classList.contains('ir-team') ? o.team : make('span', 'ir-team'); if (tw !== o.team) { tw.title = o.team.textContent; tw.append(o.team); } side.append(tw); }
    put(o.agent, 'ir-agent');
    const status = make('span', 'ir-status ir-passive'); if (o.status) status.append(o.status); side.append(status);
    put(o.time || make('span'), 'ir-time'); side.lastChild.classList.add('ir-passive');
    if (wideTime(side.lastChild.textContent || '')) row.classList.add('ir-time-wide');
    if (o.actions) side.append(o.actions); // rowOf's hover bar (parts.hoverBar)
    else if (o.hover?.length || o.more) { const a = make('span', 'ir-actions ir-hover'); a.append(...(o.hover || [])); if (o.more) { o.more.classList.add('ir-more'); a.append(o.more); } side.append(a); }
    const choices = main.querySelector(':scope > .ir-choices'), actions = side.querySelector('.ir-actions');
    if (choices && actions && !o.foldable) choices.append(actions); /* a foldable row (task #28842) keeps its hover bar in the side column, as a closed row must, whether or not it is open */ // one action line, including view-owned choices
    put(o.fold || make('span'), 'ir-fold');
    row.append(side);
    return { row, main, side };
}

// Keep reference controls themselves: their routes, direct listeners and delegated indices survive the move.
function takeReferences(context) {
    const refs = make('span', 'ir-refs');
    for (const line of context) { const ns = line.querySelectorAll('.ir-numbered'); if (!ns.length) continue;
        for (const n of ns) { if (n.closest('[data-ir-own]')) n.dataset.irOwn = ''; if (refs.childElementCount) refs.append(' · '); refs.append(n); } // a view-owned link keeps its own click handler
        const kept = [...line.childNodes].filter(c => c.nodeType === Node.TEXT_NODE ? /[^\s·]/.test(c.textContent) : c.textContent.trim() || c.querySelector('img,svg,input,button,a'));
        line.replaceChildren(...kept.flatMap((c, i) => i ? [' · ', c] : [c])); // a separator only between two parts still drawn: a view's emptied wrapper took none with it (task #22861)
    }
    for (let i = context.length - 1; i >= 0; i--) if (!context[i].textContent.trim() && !context[i].querySelector('img,input,button,a')) context.splice(i, 1);
    return refs;
}
const review = m => m.kind === 'task' && m.id != null && taskLabel(m.id, m.title).review; // a review task is drawn once, as the task it reviews (task #22677)
const rowTitle = m => txt(review(m) ? taskText(m.id, m.title) : m.title);
/* The words a Needs you goal head or task row shows (task #23491, Fable on task #23445): a goal's title is often the team's whole first request, and its first task's title is the same five
 * lines. A model with shortTitle set (needs_ledger.js only) shows a title past 60 characters in its short form (goal_short.js, as the Goal filter chip does); the Goals ledger and Activity keep
 * the whole title (goals_phone_title). The whole title stays the row's name for its controls and its tooltip. */
const shownTitle = (m, name) => m.shortTitle && name.length > 60 ? shortTitle(name) : name;
const rowName = m => `${kindWord(m)}${m.id != null && !review(m) ? ` ${m.id}` : ''}: ${rowTitle(m)}${m.version ? ` ${txt(m.version)}` : ''}`; // the version is a word of the name, as the title shows it
function rowLabel(m, team = '') {
    return [...(m.unread ? ['Unread'] : []), rowName(m), ...(m.badges || []).map(b => b?.text && txt(b.text)), m.unread && m.status?.text === 'New' ? '' : m.status?.text, team, m.agent ? txt(m.agent.name) : '', m.time ? (m.time.label != null ? txt(m.time.label) : timeSaid(m.time.at)) : '', m.fold ? (m.fold.open ? 'Expanded' : 'Collapsed') : ''].filter(Boolean).join('. ');
}
const cellOf = (n, col, role = 'cell') => { if (role === 'cell' && n.matches('button, a, input, select')) { const w = make('span', 'ir-cell'); n.before(w); w.append(n); n = w; } n.dataset.col = col; n.setAttribute('role', role); return n; }; // a control keeps its own role inside a cell: a wrapper is the cell (task #22460)

/** The root is the single mode source. Phone layouts always keep the Normal arrangement. */
function rowSize() { return !isPhoneLayout() && document.documentElement.getAttribute('data-row-size') === 'compact' ? 'compact' : 'normal'; }
const NEW_COLUMN = { key: 'new', label: '', width: '44px' }; // Compact: an unread row's dot and 'New' get their own narrow column before Status, so every status chip starts at one x (task #24523); its header is empty: the blue dot and word name themselves
const MODE_COLUMNS = [{ key: 'name', width: 'minmax(0, 1fr)' }, NEW_COLUMN, { key: 'status', width: '114px' }, { key: 'team', width: '104px' }, { key: 'agent', width: '28px' }, { key: 'updated', width: '62px' }];
const modeColumns = mode => { const columns = mode?.columns || MODE_COLUMNS, i = columns.findIndex(c => c.key === 'status'); if (mode?.newColumn && i >= 0 && !columns.some(c => c.key === 'new')) columns.splice(i, 0, NEW_COLUMN); return columns; }; // a list that asks for it (Needs you: withRowModes newColumn, the only list whose rows are New; task #24609) gets the New column, in place, so its header, template and rows read the same list; a list that draws its own rows keeps its approved set (Goals' seven, task #24396)
function modeField(node, key, columns, own = true) {
    if (!node) return;
    const i = columns.findIndex(c => c.key === key);
    if (own) node.dataset.col = key; // our own lists name every field's column; an adapter list keeps main's markup (task #24443)
    node.classList.add('ir-mode-field'); node.classList.toggle('ir-mode-omitted', i < 0); node.classList.toggle('ir-mode-compact-only', columns[i]?.normal === false);
    node.style.setProperty('--ir-mode-column', String(i + 3));
}
function modeRow(row, mode, model, phone) {
    const columns = modeColumns(mode), own = !mode.adapter; row.classList.add('ir-mode-row');
    // inboxRow gives the metadata wrapper the progress slot class; only the
    // actual count is progress once the fields have their own mode columns.
    row.querySelectorAll('.ir-cols.ir-prog').forEach(n => n.classList.remove('ir-prog'));
    const select = row.querySelector(':scope > .ir-sel'); if (select && own) select.dataset.col = 'sel';
    const main = row.querySelector('.ir-main'), progress = row.querySelector('.ir-side > :is(.ir-prog, .ir-cols)'), lines = [...main.querySelectorAll(':scope > .ir-context')];
    if (progress || lines.length) { const detail = make('div', 'ir-mode-details'); detail.append(...(progress ? [progress] : []), ...lines); main.querySelector('.ir-title').after(detail); }
    for (const [selector, key] of [['.ir-title > .ir-name', 'name'], ['.ir-ver', 'version'], ['.ir-side > .ir-team', 'team'], ['.ir-side > .ir-agent', 'agent'], ['.ir-side > .ir-status', 'status'], ['.ir-side > .ir-time', 'updated'], ['.ir-side > .ir-star', 'star'], ['.ir-side > .ir-fold', 'fold']]) modeField(row.querySelector(selector), key === 'agent' && model.kind !== 'goal' && model.depth > 0 && mode.nestedAgentColumn ? mode.nestedAgentColumn : key, columns, own);
    row.querySelectorAll('.ir-col').forEach(n => modeField(n, n.dataset.col, columns, own));
    const status = row.querySelector('.ir-side > .ir-status'), at = columns.findIndex(c => c.key === 'status'); if (status && columns[at - 1]?.key === 'new') { status.classList.add('ir-mode-newpair'); status.style.setProperty('--ir-mode-column', `${at + 2} / span 2`); } // the status cell spans New + Status; inside it New sits in the first track and the status chip in the second (task #24523)
    row.querySelectorAll('.ir-prog:not(.ir-cols)').forEach(n => { modeField(n, 'progress', columns, own); for (const text of [...n.childNodes].filter(c => c.nodeType === 3)) { const words = make('span', 'ir-mode-progress-words', text.textContent); text.replaceWith(words); } });
    // own: a list that drew its rows on the shared modes itself (Goals, Artifacts: task #24396). An adapter list (list_row_modes.js withRowModes)
    // keeps the arrangement its own suites pin: no title badges moved, no goal-number spans, no phone meta line (the rebase onto Rows 4, task #24443).
    const name = row.querySelector('.ir-name'), id = name?.querySelector(':scope > .ir-id');
    if (!own) { if (id) { const words = make('span', 'ir-mode-title'); words.append(...[...name.childNodes].filter(n => n !== id)); name.append(words, id); } return; }
    if (name) { const words = make('span', 'ir-mode-title'); words.append(...[...name.childNodes].filter(n => n !== id), ...row.querySelectorAll('.ir-title > .ir-badge')); if (id && model.kind === 'goal') id.replaceChildren(make('span', 'ir-mode-normal-text', `goal #${model.id}`), make('span', 'ir-mode-compact-text', `#G-${model.id}`)); name.append(words, ...(id ? [id] : [])); }
    const fields = [...row.querySelectorAll('.ir-col')].filter(n => mode.titleFields?.includes(n.dataset.col));
    let titleFields;
    if (fields.length) { titleFields=make('span','ir-mode-title-fields'); fields.forEach((n,i)=>{if(i)titleFields.append(make('span','ir-mode-normal-text','·'));titleFields.append(n);}); main.querySelector('.ir-title').append(titleFields); }
    for (const empty of row.querySelectorAll('.ir-cols:empty')) empty.remove();
    const star = row.querySelector('.ir-side > .ir-star'); if (star?.childNodes.length && name && model.kind === 'item') { star.classList.remove('ir-mode-omitted'); name.after(star); }
    if (phone) {
        row.classList.add('ir-mode-phone');
        const meta=make('div','ir-mode-phone-meta'),team=row.querySelector('.ir-side > .ir-team');
        if (model.kind === 'goal' && id) meta.append(id);
        if (titleFields) meta.append(titleFields);
        // A goal row with no number drawn (the Goals list, task #24522) reads as a Needs you goal head: its title, its progress, then its state and team on one line.
        const head = model.kind === 'goal' && !id, status = head ? row.querySelector('.ir-side > .ir-status') : null;
        if (status) meta.append(status);
        if (team) { if(meta.childElementCount && !head)meta.append(make('span','ir-mode-meta-dot','·'));meta.append(team); }
        if(meta.childElementCount)(head && main.querySelector(':scope > .ir-mode-details') || main.querySelector('.ir-title')).after(meta);
    }

}

/** The normal way in: a row from its model (spec section 3). x: { phone, table, span, moreMenu }; span: in a table, the data columns a goal head's title cell spans. Any other kind works too: kindLabel names it, icon (an ICON name or a Node) is L1, cols are cells after Prog, agent.node is the view's own R2 (a wider stack sets --ir-agent-w on its list). It adds no listener; the list's listeners read the model back (modelOf). */
export function rowOf(m, x = {}) {
    const phone = x.phone ?? isPhoneLayout(), table = !!x.table && !phone && !x.modes, name = rowTitle(m), act = m.name != null ? txt(m.name) : name, lite = phone || noHover(); // act: the words a row's controls name it by (m.name, else its title), so two rows that start alike do not share a name // a table row is a normal two-band row on a phone (spec 12.1 point 8)
    let sel = null;
    if (m.select) { sel = make('input', 'check'); sel.type = 'checkbox'; sel.checked = !!m.select.checked; sel.indeterminate = !!m.select.indeterminate; sel.disabled = !!m.select.disabled; sel.dataset.irCtl = 'select'; sel.setAttribute('aria-label', m.select.label || `Select ${act}`); }
    const title = make('div', 'ir-title');
    const shown = shownTitle(m, name), nm = m.open ? linkOr({ href: m.open.href, run: m.open.run }, 'ir-name', shown, 'open') : make('span', 'ir-name', shown); if (m.open?.label) nm.setAttribute('aria-label', m.open.label); if (shown !== name) nm.title = name; title.append(nm);
    if (m.id != null && !review(m) && m.showId !== false) nm.prepend(make('span', 'ir-id', `#${m.id}`)); // inside the name, so a wrapped title is one run of text; showId: false (the Goals list, task #24522) keeps the number in the row's name for a screen reader but draws none, as Needs you's goal heads
    if (m.version) title.append(' ', make('span', 'ir-ver', txt(m.version))); // a space, so the title's text reads 'name v3' as its name does
    for (const b of m.badges || []) if (b?.text) title.append(make('span', `chip ir-badge ir-tone-${b.tone || 'neutral'}`, txt(b.text))); // generic bordered badges beside the title ('PR #418', a host): text + tone
    const context = !table && m.context?.length ? parts.contextNodes(m.context) : [];
    const refs = takeReferences(context);
    const body = table ? [] : [m.body && parts.bodyBox(m.body), m.choices && choicesOf(m.choices)];
    const cols = (m.cols || []).map(c => { const cell = make('span', `ir-col${c.align === 'end' ? ' ir-end' : ''}`); cell.dataset.col = c.key; if (c.node) { cell.dataset.irOwn = ''; cell.append(c.node); } else cell.textContent = txt(c.text); if (c.label) cell.setAttribute('aria-label', c.label); return cell; });
    if (table) for (const cell of cols) body.push(cellOf(cell, cell.dataset.col)); // a table: cells of the grid; otherwise the cells sit in the Prog track, after the progress bar
    let prog = m.progress ? parts.progress(m.progress.done, m.progress.total, m.progress.tone) : null;
    if (!table && cols.length) { const w = make('span', 'ir-cols'); w.style.gap = '10px'; w.append(...(prog ? [prog] : []), ...cols); prog = w; }
    let star = null;
    if (m.star) star = lite ? (m.star.on ? Object.assign(make('span', 'ir-star-mark', '★'), { title: 'Starred' }) : null) : parts.starButton(m.star, act);
    if (star && lite) { star.setAttribute('role', 'img'); star.setAttribute('aria-label', 'Starred'); }
    const team = m.team && (!m.inheritTeam || m.compactTeam) ? parts.teamNode(m.team) : table ? make('span', 'ir-team') : null; // a row under its goal's team says the team only in Compact, where an empty Team cell reads as missing (task #24523)
    if (refs.childElementCount) {
        const meta = make('span', 'ir-title-meta'); meta.append(refs);
        title.append(meta);
    }
    const agent = m.agent?.node ? own(m.agent.node) : m.agent ? parts.agentNode(m.agent, table || !!m.agent.showName || !!(x.modes?.nestedAgentColumn && m.kind !== 'goal' && m.depth > 0)) : table ? make('span', 'ir-agent') : null;
    if (!table && !team && agent?.querySelector(':scope > .ir-agent-name')) agent.classList.add('ir-agent-wide'); // a named owner with no team beside it takes the team's empty track too, so a long title ends before it (task #27951)
    const stat = m.status || (m.unread ? { text: 'New', tone: 'blue' } : null); // an unread row says 'New' in the status slot when it has no status of its own (task #22510)
    let status = stat ? parts.statusChip(stat.text, stat.tone) : null;
    if (m.unread && m.status && m.status.text !== 'New') { const pair = document.createDocumentFragment(); pair.append(parts.statusChip('New', 'blue'), status); status = pair; } // every unread row says New on its right, beside its status when it has one (task #22510: the Operator's decision, no rail, tint or bold)
    if (stat?.text === 'New' || m.unread) { const fresh = make('span', 'chip ir-tone-blue ir-new ir-title-new'); fresh.setAttribute('aria-hidden', 'true'); (title.querySelector(':scope > .ir-ver') || nm).after(fresh); } // Normal on a desktop: New drawn right after the title text (task #24562). CSS draws its word, so the title's text stays the row's title; the status slot's New stays the one a screen reader says (CSS shows one of the two)
    const time = m.time ? (m.time.label != null ? parts.labelNode(m.time.label) : parts.timeNode(m.time.at, m.time.style)) : null;
    const actions = (m.actions?.length || m.more?.length || (lite && (m.star || (m.open && !m.fold)))) ? parts.hoverBar(m.actions || [], m.more || [], act, { zone: table ? 185 : 186, phone: lite }) : null;
    let fold = null;
    if (m.fold) { fold = btn('btn btn-small btn-quiet btn-icon', null, 'fold'); fold.append(svg('fold')); fold.setAttribute('aria-expanded', String(!!m.fold.open)); fold.setAttribute('aria-controls', m.fold.controls); fold.setAttribute('aria-label', `${m.fold.open ? 'Collapse' : 'Expand'} ${rowName(m).replace(/^./, c => c.toLowerCase())}`); }
    const r = inboxRow({ kind: m.kind, cls: [m.cls, m.unread && 'ir-unread', m.seen && 'ir-seen'].filter(Boolean).join(' ') || undefined, depth: m.depth, sel, icon: parts.kindIcon(m), title, context, body, table, prog, star, team, agent, status, time, actions, fold, foldable: m.foldable });
    const { row, main, side } = r;
    if (refs.childElementCount) row.classList.add('ir-has-refs');
    if (m.fold && x.modes) { row.setAttribute('aria-expanded', String(!!m.fold.open)); row.setAttribute('aria-controls', m.fold.controls); }
    if (m.open || m.fold) row.classList.add('ir-opens'); // a click on it opens (or folds) it: the hand cursor says so (task #24162)
    row[Symbol.for('irKeyboard')] = key => keyboardRowAction(row, key);
    row.tabIndex = 0; row.dataset.rowKey = m.key; row.dataset.irTeam = (m.inheritTeam ? '' : team?.textContent) || ''; if (m.inheritTeam && m.compactTeam) side.querySelector(':scope > .ir-team')?.classList.add('ir-team-inherited'); row.setAttribute('aria-label', rowLabel(m, row.dataset.irTeam)); if (m.done) row.classList.add('ir-done');
    for (const [k, v] of Object.entries(m.data || {})) row.setAttribute(`data-${k}`, v);
    if (table) {
        row.classList.add('ir-trow'); row.setAttribute('role', 'row'); main.setAttribute('role', 'none'); side.setAttribute('role', 'none');
        if (row.firstChild.classList.contains('ir-sel')) cellOf(row.firstChild, 'sel');
        const span = Number(x.span) || 0, nc = row.querySelector('.ir-name-cell'); if (span > 0 && nc) { nc.classList.add('ir-span'); nc.setAttribute('aria-colspan', String(span + 1)); } // a goal head over a table group: its title cell runs to the first right-side slot, so it shrinks as a view hides data columns (spec 12.1)
        for (const [cls, col] of [['ir-star', 'star'], ['ir-team', 'team'], ['ir-agent', 'agent'], ['ir-status', 'status'], ['ir-time', 'time'], ['ir-fold', 'fold']]) { const n = side.querySelector(`:scope > .${cls}`); if (n) cellOf(n, col); }
        const a = side.querySelector(':scope > .ir-actions'); if (a) { a.setAttribute('role', 'cell'); a.setAttribute('aria-label', 'Actions'); }
    } else row.setAttribute('role', 'listitem');
    if (x.modes) modeRow(row, x.modes, m, phone);
    models.set(row, { m, x });
    return r;
}
function choicesOf(c) {
    if (c instanceof Node) { const w = make('div', 'ir-own ir-choices'), o = own(c, ''); o.dataset.irPass = ''; w.append(o); return w; } // ownership covers only the view's controls, not the shared More bar
    const w = make('div', `ir-choices ir-choices-${c.show || 'always'}`);
    c.actions.forEach((a, i) => { const b = btn(`btn btn-small${a.primary ? ' btn-primary' : ''}${a.danger ? ' btn-danger' : ''}`, a.label, `choice:${i}`); if (a.title) b.title = a.title; w.append(b); });
    return w;
}

/** The model a row was built from. */
export function modelOf(row) { return models.get(row)?.m; }

/** A reused row takes a fresh model: the list's listeners read the model at click time, so its actions, open and star run the new facts' callbacks, not the ones from when the row was built (task #25658). */
export function rebind(row, m) { const rec = models.get(row); if (rec) rec.m = m; }

/** The container a goal head folds (role=group, rowgroup with o.table); label: the goal's words. */
export function groupBody(id, open, label = '', o = {}) { const g = make('div', 'ir-group'); g.id = id; g.setAttribute('role', o.table ? 'rowgroup' : 'group'); if (label) g.setAttribute('aria-label', label); g.hidden = !open; return g; }
/** Fold or unfold a goal head: aria-expanded, its button's words, the group's hidden. No redraw. */
export function setFold(head, open) {
    const m = modelOf(head), b = head.querySelector(':scope > .ir-side .ir-fold');
    if (m?.fold) { m.fold.open = open; if (head.hasAttribute('aria-expanded')) head.setAttribute('aria-expanded', String(open)); }
    if (b) { b.setAttribute('aria-expanded', String(open)); b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/^(Collapse|Expand)/, open ? 'Collapse' : 'Expand')); }
    if (m) head.setAttribute('aria-label', rowLabel(m, head.dataset.irTeam));
    const id = b?.getAttribute('aria-controls'), g = id && (document.getElementById(id) || [...(head.parentElement?.children || [])].find(n => n.id === id)); if (g) g.hidden = !open;
}

/** Update a list's fields when grouping changes; the global preference remains on the root. */
export function setRowModes(list, mode) {
    if (!Object.hasOwn(list, 'rowSize')) Object.defineProperty(list, 'rowSize', {get:()=>list.classList.contains('ir-narrow')?'normal':rowSize()});
    list.classList.add('ir-modes');list.style.setProperty('--ir-mode-template',['var(--ir-sel-cw)','20px',...modeColumns(mode).map(c=>c.width||(c.key==='name'?'minmax(0, 1fr)':'auto'))].join(' '));
}
/** The container (spec 4): opts { tag, label, select, star, fold, table, cls, kind }; kind declares a homogeneous list, so its matching rows omit the redundant kind icon. Its three listeners are the only ones; a click finds [data-ir-ctl], then the row, then its model. */
export function rowList(o = {}) {
    const list = make(o.tag || 'div', ['ir-list', o.select && 'ir-has-select', o.star && 'ir-has-star', o.fold && 'ir-has-fold', o.table && !o.modes && 'ir-table', o.kind && `ir-only-${o.kind}`, o.cls].filter(Boolean).join(' '));
    if (o.modes) setRowModes(list, o.modes);
    list.setAttribute('role', 'list'); if (o.table && !o.modes) list.setAttribute('role', 'table'); if (o.label) list.setAttribute('aria-label', o.label); list.tabIndex = -1;
    list.addEventListener('click', listClick); list.addEventListener('change', listChange); list.addEventListener('keydown', listKey);
    return list;
}
const visibleRows = list => [...list.querySelectorAll('.ir-row')].filter(r => !r.closest('[hidden]'));
function toggleFold(row, m, open = !m.fold.open) { setFold(row, open); m.fold.onToggle(open); row.dispatchEvent(new CustomEvent('ir-fold', { bubbles: true })); } // ir-fold: the toolbar's Collapse all / Expand all redraws its icon (task #24045)
function listClick(e) {
    const list = e.currentTarget, t = e.target instanceof Element ? e.target : null; if (!t || t.closest('[data-ir-own]')?.matches(':not([data-ir-pass])') || t.closest('.menu')) return; // a view's body and choices pass an empty click on to the row: only their controls are theirs (task #24162)
    const ctl = t.closest('[data-ir-ctl]'), c = ctl?.dataset.irCtl || '';
    if (c.startsWith('sort:')) { const h = heads.get(ctl.closest('.ir-head')), key = c.slice(5), col = h.columns.find(k => k.key === key); h.onSort(key, h.sort?.key === key ? (h.sort.dir === 'asc' ? 'desc' : 'asc') : col.firstDir || 'asc'); return; }
    const row = t.closest('.ir-row'), rec = row && list.contains(row) ? models.get(row) : null; if (!rec) return;
    const { m, x } = rec, mod = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button;
    const run = (f, href) => { if (href && mod) return; if (href) e.preventDefault(); f?.(ctl); };
    if (!ctl) {
        if (t.closest('a, button, input, label, select, textarea, summary, [role=button], [contenteditable=true]') || String(globalThis.getSelection?.() || '')) return; // a drag that selected words does not open it
        if (list.classList.contains('ir-selecting') && m.select) { const box = row.querySelector('[data-ir-ctl=select]'); box.checked = !box.checked; m.select.checked = box.checked; m.select.onChange(box.checked, e); return; }
        if (m.fold && !m.fold.rowOpens) { toggleFold(row, m); return; } // a goal head folds on any empty click, its context line too
        m.open?.run(row); return;
    }
    const [kind, n] = c.split(':'), i = Number(n);
    if (kind === 'open') run(m.open?.run, m.open?.href);
    else if (kind === 'star') m.star?.run(ctl);
    else if (kind === 'team' && m.team?.run) run(m.team.run, m.team.href);
    else if (kind === 'agent' && m.agent?.run) m.agent.run(ctl);
    else if (kind === 'fold') toggleFold(row, m);
    else if (kind === 'act') fitted(m, x).drawn[i]?.run(ctl);
    else if (kind === 'choice') m.choices?.actions?.[i]?.run(ctl);
    else if (kind === 'ctx') { const s = m.context?.[i], o = s?.goal || s?.task || s?.agent; run(o?.run, o?.href); }
    else if (kind === 'menu' || kind === 'amenu') openMenu(ctl, kind === 'menu' ? menuItems(m, x) : fitted(m, x).drawn[i].menu, x);
}
const fitted = (m, x) => ((x.phone ?? isPhoneLayout()) || noHover()) ? { drawn: [], moved: m.actions || [] } : fitActions(m.actions || [], m.more || [], x.table ? 185 : 186);
export function menuItems(m, x) {
    const phone = (x.phone ?? isPhoneLayout()) || noHover(), flat = a => a.menu ? a.menu : [a];
    const seen = new Set(), items = [...(phone && m.open && m.open.menu !== false ? [{ label: 'Open', run: m.open.run }] : []), ...fitted(m, x).moved.flatMap(flat), ...(m.more || []).flatMap(flat), ...(phone && m.star ? [{ label: m.star.on ? 'Unstar' : 'Star', run: m.star.run }] : [])].filter(i => !seen.has(i.label) && seen.add(i.label)); // a label is listed once at any width
    if (!items.some(a => a.label === 'Dismiss')) return items;
    if (m.open?.run && !items.some(a => /^Open\b/.test(a.label))) items.unshift({ label: 'Open', run: m.open.run });
    return [...items.filter(a => /^Open\b/.test(a.label)), ...items.filter(a => a.label === 'Dismiss'), ...items.filter(a => a.label !== 'Dismiss' && !/^Open\b/.test(a.label))]; // every offered Dismiss follows Open, before destructive items
}
async function openMenu(toggle, items, x) {
    toggle.dataset.irOpening = '1'; // a second redraw path (menu_button's) does not press it again while this opens
    const prevId = toggle.getAttribute('aria-controls');
    if (prevId && toggle.getAttribute('aria-expanded') !== 'true') { // rebuild closed menus from the latest rebound model so updated disabled states (e.g. Move up/down) are fresh
        document.getElementById(prevId)?.remove();
        toggle.removeAttribute('aria-controls');
    }
    if (!toggle.getAttribute('aria-controls')) {
        const id = `ir-m-${++menuSeq}`, menu = (x.moreMenu || moreMenu)(`${id}-t`, items.map(a => ({ label: a.label, title: a.title, danger: a.danger, disabled: a.disabled, separatorBefore: a.separatorBefore, description: a.description, run: () => a.run(toggle) })), { label: toggle.getAttribute('aria-label') || 'More actions' }).querySelector('[role=menu]');
        menu.id = id; toggle.setAttribute('aria-controls', id); toggle.after(menu);
    }
    const key = toggle.closest('.ir-row')?.dataset.rowKey, ctl = toggle.dataset.irCtl, kind = [...(toggle.closest('.ir-list')?.classList || [])].filter(c => !c.startsWith('ir-')), menus = await importOnce('./menu_button.js');
    // a redraw that lands while the menu code loads replaces this row: the press opens the ⋯ of the row that is there now, found by its key in a list of the same kind (task #23134; data_table.js does the same, #14757)
    if (!toggle.isConnected) { delete toggle.dataset.irOpening; if (key != null) [...document.querySelectorAll('.ir-row')].find(r => r.dataset.rowKey === key && r.getClientRects().length && kind.every(c => r.closest('.ir-list')?.classList.contains(c)))?.querySelector(`[data-ir-ctl="${ctl}"]`)?.click(); return; }
    menus.toggleMenu(toggle); delete toggle.dataset.irOpening;
    if (toggle.getAttribute('aria-expanded') === 'true') (await importOnce('./menu_above_bar.js')).aboveTabBar(document.getElementById(toggle.getAttribute('aria-controls')), toggle);
}
function listChange(e) {
    const t = e.target; if (!(t instanceof HTMLInputElement) || t.closest('[data-ir-own]')) return;
    if (t.dataset.irCtl === 'selectall') { heads.get(t.closest('.ir-head'))?.select?.onChange(t.checked); return; }
    const m = t.dataset.irCtl === 'select' ? modelOf(t.closest('.ir-row')) : null; if (m?.select) { m.select.checked = t.checked; m.select.onChange(t.checked, e); }
}
function listKey(e) {
    const list = e.currentTarget, t = e.target, row = t.closest?.('.ir-row'); if (!row || t.closest('[data-ir-own]') || t.closest('.menu')) return;
    const m = modelOf(row), k = e.key, onRow = t === row;
    if (k === 'Escape') { if (!list.querySelector('[data-ir-ctl][aria-expanded=true][aria-haspopup]')) list.dispatchEvent(new CustomEvent('ir-escape', { bubbles: true })); return; }
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(k)) {
        const rows = visibleRows(list), at = rows.indexOf(row), to = rows[k === 'Home' ? 0 : k === 'End' ? rows.length - 1 : at + (k === 'ArrowUp' ? -1 : 1)]; if (!to) return;
        e.preventDefault(); const ctl = onRow ? null : t.dataset.irCtl, same = ctl && to.querySelector(`[data-ir-ctl="${ctl}"]`); (same && same.getClientRects().length ? same : to).focus({ preventScroll: false }); return;
    }
    if (!onRow || !m) return;
    if (k === 'Enter') { e.preventDefault(); m.open?.run(row); }
    else if (k === ' ' && m.fold) { e.preventDefault(); toggleFold(row, m); }
    else if ((k === 'ArrowRight' || k === 'ArrowLeft') && m.fold) { e.preventDefault(); if (m.fold.open !== (k === 'ArrowRight')) toggleFold(row, m); }
}

/** The ONE way to replace a list's rows (spec 4.1): keeps focus on the same row key and control, and the scroll place of the first row in view; an open ⋯ whose row survives opens again. */
export function swapRows(listEl, nodes, { keepPlace = true } = {}) {
    const active = document.activeElement, row = listEl.contains(active) ? active.closest?.('.ir-row') : null, rows = visibleRows(listEl);
    const focus = listEl.contains(active) ? { key: row?.dataset.rowKey, ctl: row && active !== row ? active.dataset.irCtl || active.closest('[data-ir-ctl]')?.dataset.irCtl : null, at: rows.indexOf(row) } : null;
    const open = listEl.querySelector('[data-ir-ctl][aria-haspopup][aria-expanded=true]'), menu = open ? { key: open.closest('.ir-row')?.dataset.rowKey, ctl: open.dataset.irCtl } : null;
    let sc = keepPlace ? listEl : null; while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    let place = null;
    // The place is what sits at the top of the view: a row of this list is found again by its key; anything else the redraw keeps (another goal's list on Inbox Goals, a head) is held as it is (task #26696).
    if (sc && sc !== document.body && rows.length) { const b = sc.getBoundingClientRect(), at = document.elementFromPoint?.(b.left + 24, b.top + 2), hit = at?.closest('.ir-row'), kept = at && sc.contains(at) && !(listEl.contains(at) && !at.closest('.ir-head')) ? at : null, mark = kept || hit; place = { top: sc.scrollTop, key: kept ? null : hit?.dataset.rowKey, kept, off: mark ? mark.getBoundingClientRect().top - b.top : 0 }; }
    listEl.replaceChildren(...[...listEl.children].filter(n => n.classList.contains('ir-head')), ...nodes); if (flags) for (const n of nodes) flags.flagNow(n); // flags set before the focus below (task #25461)
    const byKey = k => k == null ? null : [...listEl.querySelectorAll('.ir-row')].find(r => r.dataset.rowKey === k);
    if (place) { const r = place.kept?.isConnected ? place.kept : byKey(place.key); sc.scrollTop = r ? sc.scrollTop + r.getBoundingClientRect().top - sc.getBoundingClientRect().top - place.off : Math.min(place.top, sc.scrollHeight - sc.clientHeight); }
    if (focus) { const r = byKey(focus.key), c = r && focus.ctl && r.querySelector(`[data-ir-ctl="${focus.ctl}"]`); r?.classList.add('ir-refocus'); (c || r || (focus.at >= 0 ? visibleRows(listEl)[Math.min(focus.at, visibleRows(listEl).length - 1)] : null) || listEl).focus({ preventScroll: true }); r?.classList.remove('ir-refocus'); } // a control hidden at rest (an off star) is shown while it takes the focus back: a hidden element takes no focus (task #22460)
    if (menu) { const c = byKey(menu.key)?.querySelector(`[data-ir-ctl="${menu.ctl}"]`); if (c) c.click(); }
}

/** Table lists only (spec 12.1): the header row. opts { columns: [{ key, label, sort, firstDir, align, hideLabel }], sort: { key, dir } | null, onSort(key, dir), select }. */
export function rowHeader(o) {
    const head = make('div', 'ir-head'); if (o.modes) head.classList.add('ir-mode-head'); head.setAttribute('role', 'row'); heads.set(head, o);
    const cell = (key, cls = '') => { const c = cellOf(make('span', `ir-hcell${cls}`), key, 'columnheader'); head.append(c); return c; };
    if (o.select) { const box = make('input', 'check'); box.type = 'checkbox'; box.checked = !!o.select.checked; box.indeterminate = !!o.select.indeterminate; box.dataset.irCtl = 'selectall'; box.setAttribute('aria-label', o.select.label || 'Select'); cell('sel').append(box); }
    for (const col of o.columns) {
        const c = cell(col.key, col.align === 'end' ? ' ir-end' : ''), words = make('span', `ir-head-text${col.hideLabel ? ' sr-only' : ''}`, col.label);
        if (!col.sort) { c.append(words); continue; }
        const b = btn('ir-sort', null, `sort:${col.key}`), on = o.sort?.key === col.key, arrow = make('span', 'ir-sort-arrow', on ? (o.sort.dir === 'asc' ? '↑' : '↓') : '↕');
        arrow.setAttribute('aria-hidden', 'true'); b.title = col.label; b.append(words, arrow); c.append(b); c.setAttribute('aria-sort', on ? (o.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    }
    if (o.modes) { head.setAttribute('role', 'group'); head.setAttribute('aria-label', 'Sort columns'); const columns = modeColumns(o.modes); head.querySelectorAll('[data-col]').forEach(n => { modeField(n, n.dataset.col, columns); const direction = n.getAttribute('aria-sort'); n.setAttribute('role', 'presentation'); n.removeAttribute('aria-sort'); const control = n.querySelector('button'); if (control) control.setAttribute('aria-label', `${control.title}${direction && direction !== 'none' ? `, ${direction}` : ''}`); if (n.dataset.col === 'name') n.style.setProperty('--ir-mode-column', '2 / 4'); if (n.dataset.col === 'sel') { n.classList.remove('ir-mode-omitted'); n.style.setProperty('--ir-mode-column', '1'); } }); }
    return head;
}

/** The keyboard map uses the same row model and callbacks as its buttons; no second action implementation. */
function keyboardRowAction(row, key) {
    const rec = models.get(row); if (!rec) return null;
    const { m, x } = rec;
    // Answer controls belong to the view (Needs you passes a DOM node). Reuse
    // their clicks, including the view's read/claim/disabled guards, for keys too.
    const choices = m.choices instanceof Node ? [...m.choices.querySelectorAll('button')]
        .filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('[hidden], .inbox-row-more'))
        .map(b => ({ label: b.textContent.trim(), run: () => b.click() })) : m.choices?.actions || [];
    const actions = [...(m.actions || []), ...choices, ...(m.more || [])].flatMap(a => a.menu || [a]);
    if (key === '.') return () => {
        const anchor = row.querySelector('[data-ir-ctl="menu"]') || row;
        if (!anchor.hasAttribute('data-kbd-all-actions')) { document.getElementById(anchor.getAttribute('aria-controls'))?.remove(); anchor.removeAttribute('aria-controls'); anchor.setAttribute('data-kbd-all-actions', ''); }
        openMenu(anchor, [...(m.open ? [{ label: 'Open', run: () => m.open.run ? m.open.run(row) : row.querySelector('.ir-name')?.click() }] : []), ...actions, ...(m.star ? [{ label: m.star.on ? 'Unstar' : 'Star', run: () => m.star.run(anchor) }] : [])], x);
    };
    if (key === 's' && m.star) return () => m.star.run(row.querySelector('[data-ir-ctl="star"]') || row);
    const labels = { a: /^(Approve|Allow|Accept)$/, d: /^(Deny|Request changes)$/, r: /^(Reply|Answer|Write an answer)$/, e: /^(Done|Dismiss)$/ };
    const match = labels[key]; if (!match) return null;
    const action = actions.find(a => match.test(a.label));
    return action && (() => action.run(row));
}
