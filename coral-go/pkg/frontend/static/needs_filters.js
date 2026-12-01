import { importOnce } from './import_once.js';
const { shortTitle } = await importOnce('./goal_short.js');
export const { openQuestion } = await importOnce('./needs_open_text.js');
import { serverUrl } from './server_base.js';
const { artifactThumbnail, thumbnailPath } = await importOnce('./artifact_thumbnail.js');
import { serverFilter } from './inbox_servers.js';
/* The Inbox Needs you folder's search, pills and Filters (#8604, UI/UX #8589 section 9): what they are, how they are kept in the browser, and how a waiting agent is matched against them. Pure (no DOM; it
 * imports the model and the browser store) so it is tested on its own; inbox_toolbar.js draws the controls on the shared list bar. Every field is one the rows already carry (the agent, its team, the kind of
 * what it waits on, since when): no server field. */
import { defineFilters, text } from './filter_model.js';
import { browserLocal } from './safe_storage.js';

/** What an agent waits on, as the pills say it: its permission, its question, or anything else (an input request, a plan, a prompt only the screen showed). */
export const KINDS = ['permission', 'question', 'other', 'review', 'run', 'proposal', 'goal_done', 'skill_review', 'welcome', 'access'];
export const KIND_ART = {}; // a kind drawn as another's icon (the second tab's two, #19904)
export const KIND_LABEL = { access: 'Access granted', permission: 'Permission', question: 'Question', other: 'Needs input', review: 'For review', run: 'Failed run', proposal: 'To approve', goal_done: 'Goal looks done', skill_review: 'Skill to approve', welcome: 'Welcome', ask: 'Question' };
/** How long it has waited, at least (minutes), as the Filters panel offers it. */
export const LONGER = ['5', '15', '60', '240'];
export const LONGER_LABEL = { 5: '5 minutes', 15: '15 minutes', 60: '1 hour', 240: '4 hours' };
export const SORTS = ['newest', 'oldest', 'blockers'];
export const SORT_LABEL = { blockers: 'Blocking first', oldest: 'Waiting longest', newest: 'Waiting least' }; // Blocking first (#11442): what holds up the most work, a high-priority task first, then how long it has waited

const model = defineFilters({
    q: { type: 'text', max: 200, chip: v => `Filtered by: ${v}` },
    server: serverFilter,
    kind: { type: 'choice', values: KINDS }, // the pills of the toolbar: a shortcut of this field, so it has no chip of its own
    team: { type: 'custom', empty: '', clean: v => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : ''), filtered: v => !!v, chip: v => `Team: ${v}`, clear: f => ({ ...f, team: '' }) },
    agent: { type: 'text', max: 80, chip: v => `Agent: ${v}` },
    goal: { type: 'text', max: 200, chip: v => `Goal: ${shortTitle(v)}` }, // the goal a row's task serves, or "No goal" (#8917); named by its short title, cut once (a goal's title is the team's whole first request, task #23413)
    longer: { type: 'choice', values: LONGER, chip: v => `Waiting longer than ${LONGER_LABEL[v]}` },
    sort: { type: 'order', values: SORTS, default: 'newest' }, // newest first (#11552, the operator); Blocking first is one pick away and, once picked, kept
});
export const { EMPTY, clean, isFiltered, isQuery, chips, without } = model;

export const storageKey = () => 'coral-inbox-needs-filters';
/** The empty card's filter names as a sentence: one full stop, none after a name already cut with an ellipsis, so never "…." (task #23413). */
export const sentence = names => /[.…]$/.test(names) ? names : `${names}.`;
const kept = model.persist(storageKey);
/** The filters kept in this browser for the folder (the search words are not kept), or the empty ones. */
export const loadFilters = () => ({ ...kept.load('inbox-needs', browserLocal), q: '' });
export const saveFilters = f => kept.save('inbox-needs', { ...f, q: '' }, browserLocal);

/** The leading icon of a Needs you row (#13144): one glyph per kind, drawn in a full-height gutter by css/data_table.css from data-kind (all from the icon subset, tests/frontend/fixtures/material-icons.names.txt), named by the kind's own word for a screen reader. The glyph is drawn by CSS (data-kind), so the row's text stays its words. */
/** A file's tile: its type's mark, or its own picture when it is a stored image (the Activity thumbnail path), for the Saved and Starred rows (#19841). */
export function fileTile(item, server) {
    const i = document.createElement('span'), m = item.media_type || '';
    i.className = 'material-icons inbox-kind-icon inbox-artifact-thumbnail'; i.dataset.kind = 'review'; i.dataset.type = /^video\//.test(m) ? 'video' : /html/.test(m) ? 'html' : /markdown/.test(m) ? 'md' : ''; i.setAttribute('aria-hidden', 'true');
    i.append(artifactThumbnail(item, { size: 32, url: typeof server === 'string' && thumbnailPath(item) ? serverUrl(thumbnailPath(item), server) : '' }));
    return i;
}
export function kindIcon(s) {
    const k = s && s.waiting_kind === 'ask' ? 'ask' : kindOf(s), i = document.createElement('span'); // board questions share the Question chip (#16548)
    const word = s?.waitItem && KIND_LABEL[s.waitItem.kind] ? KIND_LABEL[s.waitItem.kind] : KIND_LABEL[k]; // an answered ask's icon is the question mark, but it is named for what the row is, not as a Question (walk #20067 row 14)
    i.className = 'material-icons inbox-kind-icon'; i.dataset.kind = KIND_ART[k] || k; i.setAttribute('role', 'img'); i.setAttribute('aria-label', word); i.title = word;
    if (s?.review) i.dataset.type = /^video\//.test(s.review.media_type || '') ? 'video' : /html/.test(s.review.media_type || '') ? 'html' : /markdown/.test(s.review.media_type || '') ? 'md' : '';
    if (s?.review) { i.classList.add('inbox-artifact-thumbnail'); i.append(artifactThumbnail(s.review, { size: 32, url: typeof s.server === 'string' && thumbnailPath(s.review) ? serverUrl(thumbnailPath(s.review), s.server) : '' })); }
    return i;
}
/** A row's item cell with its kind's icon in front (a string cell becomes a span). */
export function withKindIcon(s, cell) {
    const node = typeof cell === 'string' || !cell ? Object.assign(document.createElement('span'), { textContent: cell || '' }) : cell;
    node.insertBefore(kindIcon(s), node.firstChild);
    return node;
}
/** A permission's "Wants to run: <command>" as the approved design draws it: the line, the command alone in its own box, and what Yes and No do. The words keep their text (the colon is only hidden), so search and screen readers read what they did. */
function splitCommand(words) {
    const text = words.textContent, mk = (tag, cls, t) => { const n = document.createElement(tag); n.className = cls; n.textContent = t; return n; };
    words.classList.add('inbox-row-command');
    words.replaceChildren(mk('span', 'inbox-cmd-lead', 'Wants to run'), mk('span', 'inbox-cmd-colon', ': '), mk('span', 'inbox-cmd-code', text.slice(14)));
    words.lastChild.title = text.slice(14); // a long command is cut to its first lines in the box: the whole of it is on the hover
}
/** Reserve one full-height icon gutter without changing the table's data/action columns. */
export function decorateKindRow(tr) {
    const icon = tr.querySelector('.inbox-kind-icon');
    if (!icon || tr.classList.contains('dt-mailed')) return;
    tr.classList.add('inbox-kind-row');
    tr.classList.toggle('inbox-row-new', tr.classList.contains('dt-unread')); // css names an unread row without a dt- class (#21271)
    const badge = icon.dataset.kind === 'permission' ? ['Permission', 'warn', '.dt-person'] : null; /* mock v3: only Permission is a chip; a Yes / No ask and a question show no chip (#20066, final walk #20101) */ // the kind chip beside the name, drawn from data-badge so the name's text stays the name (#19833)
    if (icon.dataset.kind === 'ask') tr.classList.add('inbox-ask-row'); // its buttons sit beside its text on a wide card (#20016)
    if (icon.dataset.kind === 'question') tr.classList.add('inbox-stack'); // the question card is the permission card's stack (#19962)
    if ((badge && badge[0] === 'Permission') || icon.dataset.kind === 'question') { const cli = tr.querySelector('td[data-key="cli"]'), folder = tr.querySelector('td[data-key="folder"]'); if (cli && folder && folder.textContent.trim()) { const dir = document.createElement('span'); dir.className = 'inbox-meta-dir'; dir.textContent = folder.textContent.trim(); cli.append(dir); folder.hidden = true; } } // "Claude · folder" is one meta line under the command, as the mock draws it
    const host = badge && tr.querySelector(badge[2]); if (host) { host.setAttribute('data-badge', badge[0]); host.setAttribute('data-tone', badge[1]); if (badge[0] === 'Permission') host.querySelector('.dt-avatar')?.remove(); }
    if (icon.dataset.kind === 'question') tr.querySelector('.dt-person .dt-avatar')?.remove(); // the kind icon is the face of the row (#20016)
    if (tr.querySelector('.inbox-bookmark')) tr.classList.add('inbox-file-row'); // not a :has() in css (#15953)
    let split = false; // a split command keeps its own lines on a phone too: the lead, then the command in its box (mock 390, final walk #20101)
    const words = tr.querySelector('.dt-subtitle'); if (words) { words.classList.add('inbox-row-words'); if (/^Wants to run: ./.test(words.textContent)) { splitCommand(words); split = true; } } /* the row's own class for it: the lazy card CSS styles this, not the table's (data_table_census) */ const wrap = tr.querySelector('.inbox-agent-first'), kindWord = words && /^(For review|Needs your answer)$/.test(words.textContent.trim());
    const phone = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 760px)').matches, holds = phone && wrap && tr.querySelector('.inbox-blocks'); // what a file or an agent holds up goes on the description's own lines, after it, never as a line of its own (#13911: three lines at most)
    if (holds && holds.textContent.trim()) { wrap.classList.add('has-holds'); holds.classList.add('inbox-holds-inline'); wrap.append(holds); const news = wrap.querySelector('.inbox-new-comments'); if (news) holds.prepend(news, ' '); } // the row's third line: the file's name takes one line, what it holds up the next; the file's question gives way to it
    if (words && wrap && !kindWord && !tr.querySelector('.inbox-holds-inline') && tr.querySelector('[data-review-artifact]') && words.textContent.trim()) { wrap.classList.add('has-question'); words.classList.add('inbox-file-question'); } // the question put on a file (#11555) is what the person is to decide: it stays, as the one line under the file's name
    else if (words && (wrap || kindWord) && !split) words.classList.add('inbox-kind-words'); // a phone's one row has its own two lines: the second line of the old row is for a screen reader only (#13911) // the kind's own words under the sender: a phone leaves them to the icon (#13795)
    if (split) wrap?.querySelector('.inbox-whole-name')?.setAttribute('hidden', ''); // the phone's own copy of the words: the split lines say them
    const cell = icon.closest('td'), column = document.createElement('span');
    column.className = 'inbox-kind-column'; column.append(icon); cell.append(column);
}
/** The kind of a waiting agent for the pills: `waiting_kind` permission or question, else other. */
export const kindOf = s => { const k = s?.waiting_kind; return k === 'ask' ? 'question' : KINDS.includes(k) ? k : 'other'; };

/** Whether a waiting agent passes the filters. ctx: { text(s) the words the search covers, teamOf(s), nameOf(s) }; `now` (ms) is the clock. The pill's kind is a filter here too. */
export function matches(s, f, ctx, now = Date.now()) {
    const c = clean(f);
    if (c.q && !ctx.text(s).toLowerCase().includes(c.q.toLowerCase())) return false;
    if (c.kind && kindOf(s) !== c.kind) return false;
    if (c.team && ctx.teamOf(s) !== c.team) return false;
    if (c.agent && ctx.nameOf(s) !== c.agent) return false;
    if (c.goal && ctx.goalOf && text(ctx.goalOf(s), 200) !== c.goal) return false; // the row's goal as the filter keeps it: a goal's title is the team's whole first request, often past the filter's 200 characters (task #23413, beta walk 6 M1: its own question hidden)
    if (c.longer) {
        const since = Date.parse(s.waiting_since || '');
        if (!Number.isFinite(since) || now - since < Number(c.longer) * 60000) return false; // no time to go by is not "longer than"
    }
    return true;
}

/** Keeps the order a person is looking at (#12636): a row already shown stays where it is, in its old order. A row that is new from another computer goes after them (a computer that answered late brings rows that would otherwise
 *  slot in among the ones on screen), except one that sorts above everything on screen: that is the freshest arrival, as in any inbox, and goes on top (the Inbox shows only a few review rows per agent, so a
 *  new version of a file at the bottom would be hidden). `memory` is { sig, rank: Map(key -> place) }, kept by the caller; a different `sig` (filters, sort, search changed) or none starts the order afresh.
 *  The returned memory is the order of what is returned, so a second call with the same rows gives the same list. */
export function keepOrder(rows, keyOf, memory, sig, isLate = () => true) {
    const rank = memory && memory.sig === sig ? memory.rank : new Map();
    const seen = [], fresh = [], at = new Map(rows.map((r, i) => [keyOf(r), i]));
    for (const r of rows) (rank.has(keyOf(r)) ? seen : fresh).push(r);
    seen.sort((a, b) => rank.get(keyOf(a)) - rank.get(keyOf(b)));
    const first = seen.length ? Math.min(...seen.map(r => at.get(keyOf(r)))) : Infinity;
    const slot = fresh.filter(r => !isLate(r)), late = fresh.filter(r => isLate(r)); // only a row from another computer waits its turn at the bottom: one from this computer goes in at its sorted place (walk #20067 row 6)
    const merged = [...seen]; for (const r of slot) { const i = merged.findIndex(x => at.get(keyOf(x)) > at.get(keyOf(r))); merged.splice(i < 0 ? merged.length : i, 0, r); }
    const out = [...late.filter(r => at.get(keyOf(r)) < first), ...merged, ...late.filter(r => at.get(keyOf(r)) >= first)];
    return { rows: out, memory: { sig, rank: new Map(out.map((r, i) => [keyOf(r), i])) } };
}

/** The waiting agents in the order the filters ask for (a new array): longest waiting first by default; one with no time goes last either way. */
export function ordered(sessions, f, weightOf = () => 0) {
    const c = clean(f), at = s => { const t = Date.parse(s.waiting_since || ''); return Number.isFinite(t) ? t : null; };
    const dir = c.sort === 'newest' ? -1 : 1;
    const byAge = (a, b) => { const x = at(a), y = at(b); if (x === null && y === null) return 0; if (x === null) return 1; if (y === null) return -1; return dir * (x - y); };
    return [...sessions].sort((a, b) => (c.sort === 'blockers' ? (weightOf(b) - weightOf(a)) || byAge(a, b) : byAge(a, b)));
}
