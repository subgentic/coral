const { withRowModes } = await importOnce('./list_row_modes.js');
const P = await importOnce('./people.js'); // who asked, answered or decided (task #25389)
const { activityPerson, describeOperator, provenance } = await importOnce('./activity_person.js');
const modeRows = withRowModes(['name','status','team','agent','updated','fold']);
/* The Activity folder's list on the shared row (goal #347, task #22405; spec v5 sections 8 and 12, mock v4): one row per action. Under day headings (the view's own, with their counts) every
 * row is flat: ⚑ goal · task in its context line, its team at the right, the clock time. Grouped by Goal (and Task), a goal row folds its children: its tasks, and under each task the
 * actions on it; an action whose team is not the goal's shows its own. The library (inbox_row.js) draws the slots, the hover swap, the phone strip and the names; this file turns the
 * folder's records (inbox_activity.js) into row models. Every string is text: titles, notes and names are words an agent wrote. */
import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
const { decisionOf } = await importOnce('./operator_activity_filters.js');
const { fileKindOf } = await importOnce('./file_kind.js');
const { artifactTypeTone } = await importOnce('./artifact_icon_kind.js');
const { swapRows, groupBody } = await importOnce('./inbox_row.js');
const LB = await importOnce('./list_base.js'); // the day lists kept across draws, rows reused by key (task #25755, clean-up slice 6)

/** The kind a row's icon shows: the item it was about, a permission or a skill by its action. */
export const tileKind = r => /^(prompt_allow|prompt_reject|wait_)/.test(r.action || '') ? 'permission' : /^skill_/.test(r.action || '') ? 'skill' : /\.(png|jpe?g|webp|gif)$/i.test(r.title || '') && r.item_kind === 'file' ? 'image' : r.item_kind;
/** The verdict's colour: what you did, as the record says it. */
export const verdictOf = r => { const d = decisionOf(r); return ({ approve: 'approve', changes: 'changes', deny: 'deny', answer: 'answer', dismiss: 'neutral' })[d] || (['goal_close', 'task_complete'].includes(r.action) ? 'approve' : ['goal_review', 'proposal'].includes(r.action) ? 'purple' : 'neutral'); };

const midnight = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** The date header's words for a row's time: Today, Yesterday, else the weekday and day. */
export function dayWords(at, now = Date.now()) {
    const t = Date.parse(at); if (!Number.isFinite(t)) return 'Earlier';
    const days = Math.round((midnight(now) - midnight(t)) / 864e5);
    return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : new Date(t).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(new Date(t).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/** The zone Activity's clock times are in (walk 5 item 8, task #23400): the browser's, named, since the board and the server say UTC ("PST", "UTC", "GMT+1"). */
export function zoneWords(now = Date.now()) {
    try { const z = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date(now)).find(p => p.type === 'timeZoneName')?.value; return z ? `Times in ${z}` : ''; } catch { return ''; }
}

/** A file's versions: the server's list (the team's series) when the row has one, else the versions the records in the list name (same file name and team), oldest first. */
const fileKey = r => `${r.server || ''}|${r.team || ''}|${r.title || ''}`;
function versionsList(r, x) {
    const known = (x.versions && x.versions.get(fileKey(r))) || [];
    const said = new Map(known.map(v => [String(v.version || v.item_id), v]));
    const all = Array.isArray(r.file_versions) && r.file_versions.length ? r.file_versions.map(v => ({ n: v.n, digest: v.digest, row: said.get(v.digest) || { ...r, item_id: v.digest, version: v.digest } }))
        : known.map((v, i) => ({ n: i + 1, digest: String(v.version || v.item_id), row: v }));
    return r.item_kind !== 'file' || all.length < 2 ? [] : all;
}
/** "Versions (3)": newest first, each says what was done to it when a record in the list holds that digest, else whether it is the newest; a pick opens that version. */
function versionsAction(r, x) {
    const all = versionsList(r, x); if (!all.length) return null;
    const known = new Map(((x.versions && x.versions.get(fileKey(r))) || []).map(v => [String(v.version || v.item_id), v])), mine = String(r.version || r.item_id || ''), latest = all[all.length - 1].digest;
    const state = v => { const has = known.get(v.digest); return v.digest === latest ? (has ? `Latest · ${x.parts(has).did}` : 'Latest') : has ? x.parts(has).did : v.digest === mine ? 'Reviewed here' : 'Earlier'; };
    return { label: `Versions (${all.length}) ▾`, title: 'Document versions', menu: [...all].reverse().map(v => ({ label: `v${v.n} · ${state(v)}`, run: () => x.openRow(v.row) })) };
}

/** Which glyph an item gets: a file by what it is, a message or a chat by the chat bubble. */
const fileGlyph = r => { const k = tileKind(r); if (k === 'message' || k === 'chat') return 'message'; const fk = fileKindOf(r.title || ''); return fk?.kind === 'html' ? 'html' : fk?.kind === 'image' || k === 'image' ? 'image' : fk?.kind === 'table' ? 'table' : fk?.kind === 'code' ? 'code' : 'doc'; };
const KIND = { question: 'question', permission: 'permission', goal: 'goal', task: 'task' };
const AGENT_DID = { file_review: 'Asked to review', file_reply: 'Replied on file', file_version: 'New version' };
/** The status pill: the verdict with its mark (spec section 12), else what was done, quiet. */
function statusOf(r, p) {
    const a = r.action, v = verdictOf(r);
    if (a === 'prompt_allow') return { text: '✓ Allowed', tone: 'green' };
    if (a === 'prompt_reject') return { text: '× Denied', tone: 'red' };
    if (a === 'goal_close') return { text: '✓ Closed', tone: 'green' };
    if (v === 'approve') return { text: `✓ ${a === 'task_complete' ? 'Done' : 'Approved'}`, tone: a === 'task_complete' ? 'neutral' : 'green' };
    if (v === 'changes') return { text: '↺ Sent back', tone: 'purple' };
    if (v === 'deny') return { text: `× ${a === 'skill_reject' ? 'Rejected' : 'Denied'}`, tone: 'red' };
    if (v === 'answer') return { text: 'Answered', tone: 'green' };
    if (AGENT_DID[a]) return { text: AGENT_DID[a], tone: a === 'file_reply' ? 'green' : 'blue' }; // an agent's own action: the avatar beside it names the agent, so the pill does not ("Quill asked you to re", cut at 1280: task #23300)
    return { text: p.did, tone: v === 'purple' ? 'purple' : 'neutral' };
}
const goalSeg = (r, x) => ({ goal: { named: true, id: Number(r.goal_id), title: r.goal_title || '', run: x.openGoal ? () => x.openGoal(r) : undefined } });
const taskSeg = (r, x) => ({ task: { id: Number(r.task_id), title: r.task_title || '', team: r.team, run: x.openTask ? () => x.openTask(r) : undefined } });

/** A record as a line of the Calendar's day list (cal_rows.js, task #25870; the mock's Inbox Done rows): its title, who (the agent who asked, else the one the row names) and the decision as a plain word
 *  ("Approved", not the pill's "✓ Approved"). `x` is the folder's toRow context. */
export function dayFacts(x) {
    const word = r => statusOf(r, x.parts(r)).text.replace(/^[✓×↺]\s*/, '');
    return {
        title: r => toRow(r, x).title,
        who: r => { const from = (x.fromWords(r) || '').replace(/^from /, ''); if (from) return from; const a = toRow(r, x).agent; return a?.name || a?.node?.textContent || ''; },
        fact: word,
    };
}
/** One record's row model. `x`: the folder's { parts(r), opens(r), openRow(r), moreFor(r), fromWords(r), agentName?(r), openGoal?, openTask?, openAgent?, keyOf(r), versions };
 *  `at`: { depth, links: 'all'|'task'|'none', goalTeam } where the row sits (spec section 8). */
export function toRow(r, x, at = { depth: 0, links: 'all' }) {
    const perm = r.action === 'prompt_allow' || r.action === 'prompt_reject', p0 = x.parts(r);
    const who = (x.agentName && x.agentName(r)) || r.item_id || 'An agent';
    const p = perm ? { ...p0, on: `${who} asked for permission`, detail: '' } : p0; // the record keeps no command yet for most (task #22144): the title names the agent
    const kind = KIND[tileKind(r)] || 'item', open = x.opens(r);
    const said = String(p.detail || '').replace(/^from [^·]+(?: · |$)/, '').replace(/^Your answer: /, '');
    const asker = r.item_kind === 'question' && x.fromWords(r) ? x.fromWords(r).replace(/^from /, '') : '';
    const agentOf = name => ({ name, run: x.openAgent ? () => x.openAgent(name) : undefined });
    const context = [];
    const srv = r.server && r.server !== 'local' ? r.server : undefined, did = r.person ? P.personOf(r.person, srv) : null, asked = r.asked_person ? P.personOf(r.asked_person, srv) : null; // keys from the server; null when not shared or an agent
    const actor = did && activityPerson(r, did);
    const phrase = (verb, person, grey = false) => {
        const part = P.byPhrase(verb, { name: person.label }, { grey });
        describeOperator(part.node, person, grey ? {} : r);
        context.push(part);
    };
    if (r.item_kind === 'question') {
        if (asked) phrase('asked', activityPerson({ person: r.asked_person }, asked), true);
        if (actor) phrase('answered', actor);
    } else if (r.item_kind === 'file' && actor) {
        const v = verdictOf(r);
        if (v === 'approve' || v === 'changes' || v === 'deny') phrase(v === 'approve' ? 'approved' : v === 'changes' ? 'sent back' : 'rejected', actor);
    }
    const mark = did && P.markNode(did, { label: false });
    if (mark) mark.title = provenance(actor, r);
    if (r.item_kind === 'question' && said) context.push(asker ? { reply: { quote: said, to: agentOf(asker) } } : { quote: said }); // "answer" to Asker (spec section 3)
    const label = perm ? String(r.note || '').trim() : '';
    if (label && !/^(yes|no)(,? once)?\.?$/i.test(label)) context.push(`(${label})`); // "Yes, and don't ask again" says more than the pill; a bare Yes or No does not
    if (perm && r.command) context.push(String(r.command)); // the command as text: the record already redacted and cut it (task #22144)
    const self = (k, id) => r.item_kind === k && String(r.item_id) === String(id);
    if (at.links === 'all' && r.goal_id && !self('goal', r.goal_id)) context.push(goalSeg(r, x));
    if (at.links !== 'none' && r.task_id && !self('task', r.task_id)) context.push(taskSeg(r, x));
    const words = !perm && said && r.item_kind !== 'question' ? said : '', boxed = words && verdictOf(r) === 'changes'; // mock v4: a send-back's note is a box (what to change); any other note is a quote on the line
    if (words && !boxed) context.push({ quote: words });
    if (r.source === 'hub') context.push('via Coral Hub');
    const note = boxed ? { label: r.item_kind === 'file' ? 'Your note:' : 'Note:', text: [words] } : undefined;
    const from = (x.fromWords(r) || '').replace(/^from /, '') || (perm ? who : '');
    const actions = [];
    const vs = open ? versionsAction(r, x) : null;
    if (vs) actions.push(vs);
    else if (kind === 'question' && open) actions.push({ label: 'View thread', run: () => x.openRow(r) });
    else if (kind === 'permission' && x.openAgent && who) actions.push({ label: 'Terminal', title: 'Open terminal', run: () => x.openAgent(who) });
    else if (kind === 'goal' && open) actions.push({ label: 'Open goal', run: () => x.openRow(r) });
    const more = (x.moreFor ? x.moreFor(r) : []).map(m => ({ label: m.label, run: m.run }));
    if (kind === 'goal' && r.action === 'goal_close') { const re = more.findIndex(m => m.label === 'Reopen goal'); if (re >= 0) actions.push({ label: 'Reopen', run: more.splice(re, 1)[0].run }); }
    const team = at.depth && at.goalTeam === r.team ? null : r.team;
    return {
        kind, key: x.keyOf(r), depth: at.depth || 0, cls: `al-row${r.action === 'wait_send' ? ' is-noise' : ''}`, data: { key: x.keyOf(r), kind: tileKind(r) || 'other' },
        file: kind === 'item' ? fileGlyph(r) : undefined, kindTone: kind === 'item' && r.item_kind === 'file' ? artifactTypeTone({ name: r.title }) : undefined, // a file's type color, as on Artifacts (task #24228)
        id: kind === 'task' ? r.item_id : undefined, // a goal has no #N in the Inbox (task #23888); a task keeps its number
        title: p.on, version: r.file_n ? (r.file_latest_n > r.file_n ? `version ${r.file_n} of ${r.file_latest_n}` : `version ${r.file_n}`) : '',
        open: open ? { run: () => x.openRow(r), label: `Open ${kind === 'task' ? `#${r.item_id} ` : ''}${p.on}` } : undefined, // the words it shows, a task's #id too, so its name holds them (WCAG 2.5.3)
        context, body: note,
        progress: kind === 'goal' && r.action === 'goal_close' && Number(goalFact(r, 'tasks_total') ?? r.tasks_total) > 0 ? { done: Number(goalFact(r, 'tasks_done') ?? r.tasks_done) || 0, total: Number(goalFact(r, 'tasks_total') ?? r.tasks_total) } : undefined, // a closed goal's progress, when the record carries it (task #22436)
        team: team ? { key: team, full: x.teamWords ? x.teamWords(r) : '' } : undefined, inheritTeam: !team, // the folder's words: hidden characters written out (#18244) and, with several computers, ' · computer' (#21538)
        agent: mark ? { node: mark } : from ? agentOf(from) : kind === 'goal' && goalFact(r, 'driver') ? agentOf(String(goalFact(r, 'driver'))) : undefined, // a goal's row: its driver (task #22436), as the mock draws it
        status: statusOf(r, p), time: { at: r.at, style: 'clock' },
        actions, more,
    };
}

/** A goal fact the record carries (task #22436: the goal's team, state, driver and task counts), flat (goal_state) or in its goal; undefined until the server sends it. */
const goalFact = (r, k) => r[`goal_${k}`] ?? (r.goal && typeof r.goal === 'object' ? r.goal[k] : undefined);
const goalTeamOf = r => String(r.team || ''); // a goal lives on its record's team (task #22436 reads it there); goal_team is only that team's display name, and the team link draws the name from the key
const GOAL_STATE = { active: ['Active', 'blue'], open: ['Active', 'blue'], blocked: ['Blocked', 'amber'], closed: ['\u2713 Closed', 'green'], done: ['\u2713 Closed', 'green'], completed: ['\u2713 Closed', 'green'] };
/** A goal's row in Goal (and Task) grouping: the goal, how many actions it holds, the newest one's time; it folds what is under it (spec section 8; no progress on a group head). */
function goalHead(key, rs, x, open, onToggle, own = null) {
    const r = rs[0], newest = rs.reduce((a, b) => (Date.parse(b.at) > Date.parse(a.at) ? b : a));
    const linked = !!r.goal_id;
    const st = GOAL_STATE[String(goalFact(r, 'state') || '').toLowerCase()] || (own?.action === 'goal_close' ? GOAL_STATE.closed : null), driver = goalFact(r, 'driver');
    const note = own ? String(x.parts(own).detail || '').replace(/^from [^·]+(?: · |$)/, '').trim() : ''; // the goal's own record (its close) is the head, not a row under it: its words join the head's line (Gemini's MUST-3 on task #22405)
    const reopen = own?.action === 'goal_close' ? (x.moreFor ? x.moreFor(own) : []).find(m => m.label === 'Reopen goal') : null;
    return { kind: 'goal', key: `g:${key}`, cls: 'al-row al-group-head', data: { groupKey: key },
        title: r.goal_title || 'Goal', // by its title, no #N (task #23888)
        open: linked && x.openGoal ? { run: () => x.openGoal(r) } : undefined, // named by its words
        context: [`${rs.length} ${rs.length === 1 ? 'action' : 'actions'}`, ...(note ? [{ quote: note }] : [])], modeNote: `${rs.length} ${rs.length === 1 ? 'action' : 'actions'}`, team: linked && goalTeamOf(r) ? { key: goalTeamOf(r) } : undefined,
        status: linked && st ? { text: st[0], tone: st[1] } : undefined, agent: linked && driver ? { name: String(driver), run: x.openAgent ? () => x.openAgent(String(driver)) : undefined } : undefined,
        time: { at: newest.at, style: 'clock' }, actions: [...(linked && x.openGoal ? [{ label: 'Open goal', run: () => x.openGoal(r) }] : []), ...(reopen ? [{ label: 'Reopen', run: reopen.run }] : [])],
        fold: { open, controls: `al-g-${key}`, onToggle } };
}
/** A task's row under its goal: the task and its story in the menu (#14444); its state is not read here, so its ring box keeps its room empty (spec section 3). */
function taskRow(key, r, x, g, at) {
    return { kind: 'task', key: `t:${key}`, depth: 1, cls: 'al-row al-subgroup-head', data: { groupKey: key }, id: r.task_id, title: r.task_title || `Task #${r.task_id}`,
        open: x.openTask ? { run: () => x.openTask(r) } : undefined, inheritTeam: true, time: at ? { at, style: 'clock' } : undefined, // its newest action's time, like its goal's head
        actions: x.openTask ? [{ label: 'Open task', run: () => x.openTask(r) }] : [],
        more: g?.onStory ? [{ label: g.storyOpen ? 'Hide story' : 'Story', run: g.onStory }] : [] };
}

const folds = new Set(); // the goals shut in this page's life (a fold is one hidden, no redraw: spec section 4.1)
/** The ledger: rows under date headers (newest or oldest first as given), or a goal > task > action tree when grouped (`groupFor(row)`: the folder's groups, for the task's story). */
export function ledger(rows, x, { groupFor = null, now = Date.now(), byTask = true } = {}) {
    const versions = new Map();
    for (const r of [...rows].sort((p, q) => Date.parse(p.at) - Date.parse(q.at))) if (r.item_kind === 'file' && (r.version || r.item_id)) { const k = fileKey(r), list = versions.get(k) || []; if (!list.some(v => (v.version || v.item_id) === (r.version || r.item_id))) list.push(r); versions.set(k, list); }
    x = { ...x, versions };
    const opts = { ...(x.phone != null ? { phone: x.phone } : {}), ...(x.moreMenu ? { moreMenu: x.moreMenu } : {}) }, build = m => modeRows.rowOf(m, opts).row; // the library's own phone test and menu unless the folder says
    if (!groupFor) { // days: the view's heading with its count above its own list of rows
        const box = el('div', 'al-days'), counts = new Map();
        for (const r of rows) { const h = dayWords(r.at, now); counts.set(h, (counts.get(h) || 0) + 1); }
        const days = [], seen = new Map();
        for (const r of rows) { const head = dayWords(r.at, now); if (days.at(-1)?.head !== head) { const n = (seen.get(head) || 0) + 1; seen.set(head, n); days.push({ head, key: `day:${head}:${n}`, models: [] }); } days.at(-1).models.push(toRow(r, x)); }
        for (const d of days) {
            const h = el('h3', 'al-date-head'); h.append(el('span', '', d.head), el('span', 'al-day-count', String(counts.get(d.head)))); if (!box.children.length && zoneWords(now)) h.append(el('span', 'al-zone', zoneWords(now)));
            const label = `${x.label || 'Activity'}, ${d.head}`, make = () => modeRows.rowList({ tag: 'div', label, cls: 'al-list' });
            let list;
            if (x.listHost) { // the folder's own draws (x.listHost): each day's list is kept and a record whose drawn facts did not change keeps its row, its callbacks the new ones
                list = LB.stableList(x.listHost, d.key, make); list.setAttribute('aria-label', label);
                LB.patchRows(list, d.models, { key: m => m.key, sig: m => LB.rowSig(m, opts), build, model: m => m });
            } else { list = make(); swapRows(list, d.models.map(build)); }
            box.append(h, list);
        }
        return box;
    }
    const goalKey = r => (r.goal_id ? `${goalTeamOf(r)}|${r.goal_id}` : 'none'); // a goal is its team's
    const goals = new Map();
    for (const r of rows) { const k = goalKey(r); if (!goals.has(k)) goals.set(k, []); goals.get(k).push(r); }
    const list = modeRows.rowList({ tag: 'div', label: x.label || 'Activity', fold: true, cls: 'al-list' }), units = [];
    for (const [k, rs] of goals) {
        if (k === 'none') { for (const r of rs) units.push({ at: r.at, nodes: [build(toRow(r, x, { depth: 0, links: 'all' }))] }); continue; } // an action with no goal is a row of its own among the goals, not a "Not tied to a goal" group (task #23894)
        const id = k.replace(/[^\w-]/g, '_'), open = !folds.has(k), body = groupBody(`al-g-${id}`, open), goalTeam = goalTeamOf(rs[0]);
        const isOwn = r => r.goal_id && r.item_kind === 'goal' && String(r.item_id) === String(r.goal_id), own = rs.filter(isOwn).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] || null;
        const head = build(goalHead(id, rs, x, open, on => { if (on) folds.delete(k); else folds.add(k); }, own));
        const tasks = new Map(), loose = [];
        for (const r of rs) { if (isOwn(r)) continue; if (byTask && r.goal_id && r.task_id) { const tk = `${id}-${r.task_id}`; if (!tasks.has(tk)) tasks.set(tk, []); tasks.get(tk).push(r); } else loose.push(r); }
        const kids = [...loose.map(r => ({ at: r.at, nodes: [build(toRow(r, x, { depth: 1, links: r.goal_id ? 'task' : 'all', goalTeam }))] })),
            ...[...tasks].map(([tk, trs]) => { const g = groupFor(trs[0]), newest = trs.reduce((a, b) => (Date.parse(b.at) > Date.parse(a) ? b.at : a), trs[0].at), out = [build(taskRow(tk, trs[0], x, g, newest))];
                if (g?.story && g.storyOpen) { const s = el('div', 'al-story-row'); s.append(g.story()); out.push(s); }
                out.push(...trs.map(r => build(toRow(r, x, { depth: 2, links: 'none', goalTeam }))));
                return { at: newest, nodes: out }; })];
        kids.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)); // newest first; a task sorts by its newest child (spec section 8)
        body.append(...kids.flatMap(c => c.nodes));
        units.push({ at: rs.reduce((a, b) => (Date.parse(b.at) > Date.parse(a) ? b.at : a), rs[0].at), nodes: [head, body] });
    }
    units.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)); // goals and loose actions newest first, a goal by its newest action
    swapRows(list, units.flatMap(u => u.nodes));
    return list;
}
