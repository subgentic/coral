const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Entry',width:'minmax(12rem,1fr)'},{key:'tags',label:'Tags',width:'100px'},'agent','status','updated'], { ownHeader: true, aliases: { entry: 'name', from: 'agent', kind: 'status' } });
import { responseUpdateError, splitKey } from './server_base.js';
/* The team page's Knowledge tab (#7453 stage 3): what the team knows as rows of the shared library (task #22445, mock v4: Entry · Tags · From · Kind · Updated at 1280, two-band rows on a phone), "Distill knowledge" in the bar, and a row opens the right sidebar with the entry (#7761).
 * An entry is the team's index or one agent's distilled notes (GET /api/teams/detail/{team}/knowledge), Markdown with a YAML front matter. The pane shows the front matter as a block of facts (type, title, tags as chips, the
 * time as words with the exact one on hover) and the rest through the safe renderer (safe_markdown.js, as the Inbox and a task's text): distilled from agents' words, it is never run as HTML here, and a link to another
 * entry (./orchestrator.md) opens that entry in the same pane. When a distillation ends, the entry it wrote opens there. The sidebar is the documents pane with its resize handle (detail_pane.js, the goal page's column).
 * Everything is built with the DOM and textContent. Lazy: team_page.js imports it. */
import { importOnce } from './import_once.js';
import { teamFetch, sessionTeamKey, isCloud } from './server_base.js';
import { state } from './state.js';
import { refusedTooLarge } from './utils.js';
import { loadStyles } from './lazy_styles.js';
import { whenText } from './when_text.js';
import { refreshDistill, startDistill, distillJob } from './knowledge_distill.js';
const { splitFrontMatter, entryForLink } = await importOnce('./knowledge_text.js'); // the entry's front matter and its links (pure)
const { stateNode } = await importOnce('./list_base.js'); // the one empty / loading / error line (task #25658)
const { renderSafe } = await importOnce('./safe_markdown.js'); // the Inbox's renderer: DOM-built, no markup from text
const { loadSafeMarkdown } = await importOnce('./vendor_loader.js');
const Toolbar = await importOnce('./team_toolbar.js'); // the one toolbar of the team tabs (#7717)
const { el } = await importOnce('./team_table.js'); // lazy modules load the others they need through importOnce, so a failed load is retried
const { tipIf } = await importOnce('./data_table.js'); // a cut From name's title
const { openDetailPane, closeDetailPane, detailKey } = await importOnce('./detail_pane.js');
const { moreMenu } = await importOnce('./more_menu.js');

await loadStyles('knowledge_note.css'); // the Distill-for row's rules, the note form's (#19560) and the rows' columns (task #22445)
const { rowHeader } = await importOnce('./inbox_row.js'); // an entry is a row of the shared library (task #22445, mock v4)
const { isPhoneLayout } = await importOnce('./phone_layout.js');
let sortBy = { key: 'updated', dir: 'desc' }; // newest first, as mock v4's Updated ↓

const model = { daily: null, dailyOpen: false, team: '', data: null, refused: false, failed: '', loading: false, search: '', source: '' };
let root = null, hooks = {};
const say = (t) => { const s = root && root.querySelector('.team-knowledge-status'); if (s) { s.textContent = ''; s.textContent = t; } };
const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };

/** The table's entries: the team's index first, then each agent's notes by name, and the notes a person wrote by hand (their title as the name, "Added by hand"). `file` is the file's own name, what a save is addressed to;
 *  `at` the file's last change (the Updated column), `kind` the Kind chip, `fromType` whether From is the team, a hand or an agent, `tags` the front matter's. */
function entriesOf(data) {
    if (!data || !data.exists) return [];
    const out = [], tagsOf = text => ((splitFrontMatter(text).facts || {}).tags || []).map(String);
    // each entry's own time (task #22445); a server without them gives the bundle's
    if (data.index) out.push({ key: 'index', name: 'Index', file: 'index', text: data.index, from: 'The whole team', fromType: 'team', kind: 'Index', at: data.index_updated_at || data.created_at || '', tags: tagsOf(data.index) });
    for (const a of [...(data.agents || [])].sort((x, y) => String(x.name).localeCompare(String(y.name)))) {
        const text = a.content || '', note = /^note-.*[^_]$/.test(String(a.name)); // a note's file never ends in '_', an agent named note-... does (#17974)
        const title = note ? (splitFrontMatter(text).facts || {}).title : '';
        out.push({ key: `agent:${a.name}`, name: title || a.name, file: a.name, text, from: note ? 'Added by hand' : a.name, fromType: note ? 'hand' : 'agent', kind: note ? 'Hand note' : 'Distilled', at: a.updated_at || data.created_at || '', tags: tagsOf(text) });
    }
    return out;
}

async function load() {
    const team = model.team; if (!team) return;
    await loadStyles('knowledge_note.css'); // the two actions' margins and the note form, not at start (page_weight)
    if (team !== model.team) return;
    if (!model.data) { model.loading = true; draw(); }
    let refused = false, update = '';
    const data = await teamFetch(team, n => `/api/teams/detail/${encodeURIComponent(n)}/knowledge`)
        .then(async r => { if (r.ok) return r.json(); update = (await responseUpdateError(r, splitKey(team).server))?.message || ''; refused = await refusedTooLarge(r); return null; }).catch(() => null);
    if (team !== model.team) return;
    model.loading = false; model.refused = refused;
    if (data) { model.data = data; model.failed = ''; hooks.onCount?.(entriesOf(data).length); }
    else if (!refused) model.failed = update || 'The knowledge could not be read.';
    draw();
}

const exactTime = (stamp) => { const d = new Date(stamp); return stamp && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : ''; };

/** The entry's front matter as a quiet block of facts: type, title, description and tags as chips. The time is the pane's header line alone (one time format, UI/UX on #7761). */
function factsBlock(f) {
    const dl = el('dl', 'facts detail-facts');
    const row = (k, v) => { dl.append(el('dt', null, k), v); };
    if (f.type) row('Type', el('dd', null, f.type));
    if (f.title) row('Title', el('dd', null, f.title));
    if (f.description) row('About', el('dd', null, f.description));
    if (f.tags.length) { const dd = el('dd'), box = el('span', 'knowledge-tags'); for (const t of f.tags) box.append(el('span', 'chip chip-tag knowledge-tag', t)); dd.append(box); row('Tags', dd); }
    return dl.children.length ? dl : null;
}

/** Draws the entry's Markdown in `host` (its front matter is the pane's Details, entryFacts). The text is on screen as plain text first, and the rendered DOM replaces it when the renderer is there (a failed load leaves the plain text, never markup).
 *  A link to another entry of the team opens it through `open`; any other relative link is plain text. */
async function showEntry(host, entry, open) {
    host.replaceChildren();
    if (!entry.text) { host.append(Object.assign(el('pre', 'team-task-text knowledge-text'), { textContent: 'Nothing written yet.' })); return; }
    const { body } = splitFrontMatter(entry.text); // the front matter is behind the pane's Details button (#7775), not above the text
    const plain = Object.assign(el('pre', 'team-task-text knowledge-text'), { textContent: body });
    host.append(plain);
    try {
        await loadSafeMarkdown().catch(() => {});
        const entries = entriesOf(model.data);
        const linkPolicy = (url) => { const e = entryForLink(url, entries); if (e) return { href: `/team-knowledge/${encodeURIComponent(e.key)}`, shown: '', internal: true }; return /^\.{1,2}\//.test(String(url)) ? false : undefined; };
        const text = body.replace(/\[([^\]\n]*)\]\((\.{1,2}\/[^)\s]*)\)/g, (m, label, url) => (entryForLink(url, entries) ? m : label)); // a link to a file that is no entry of this team is its words, not "[words](./file.md)"
        const { node, partial } = renderSafe(text, { linkPolicy });
        if (partial || !host.isConnected || !plain.isConnected) return; // the renderer did not load: the plain text stays; or the pane moved on
        node.classList.add('knowledge-md');
        for (const a of node.querySelectorAll('a[href^="/team-knowledge/"]')) { const host2 = a.nextElementSibling; if (host2 && host2.classList.contains('md-host')) host2.remove(); } // the renderer names a link's host after it; an entry of this team needs no host
        const go = (ev) => {
            const a = ev.target instanceof Element ? ev.target.closest('a[href^="/team-knowledge/"]') : null;
            if (!a) return;
            ev.preventDefault();
            if (ev.type === 'auxclick') return;
            const key = decodeURIComponent(a.getAttribute('href').slice('/team-knowledge/'.length));
            const e = entriesOf(model.data).find(x => x.key === key);
            if (e) open(e);
        };
        node.addEventListener('click', go); node.addEventListener('auxclick', go);
        plain.replaceWith(node);
    } catch { /* the plain text stays */ }
}

/** The entry's front matter as the block the pane's Details button holds, or null when it has none. */
const entryFacts = (entry) => { const { facts } = splitFrontMatter(entry.text || ''); return facts ? factsBlock(facts) : null; };

function openEntry(entry, opener, { focus = true, edit = false } = {}) {
    let more = null;
    const showFacts = () => { if (!more) return; more.clear(); const b = entryFacts(entry); if (b) more.add(b); };
    const when = entry.at;
    const editable = entry.key !== 'index' && !isCloud(); // the team's index is written by the distillation; an agent's notes can be changed by hand
    let bodyHost = null, editButton = null, status = null;
    const foot = () => document.querySelector('#detail-pane .detail-foot');
    const say = (t) => { if (status) { status.textContent = ''; status.textContent = t; } };
    const showText = () => showEntry(bodyHost, entry, (e) => openEntry(e, opener));
    const toView = (focus = true) => { showFacts(); showText(); foot()?.replaceChildren(status, editButton); if (focus) editButton.focus({ preventScroll: true }); };
    // Edit: the text becomes a box and the pane's bar reads Cancel at the left and Save at the right with a status line; Escape and Cancel ask once, in the bar, when the text was changed.
    function startEdit() {
        const box = el('textarea', 'knowledge-editor'); box.value = entry.text || ''; box.setAttribute('aria-label', `Notes of ${entry.name}`); box.rows = 16;
        const save = btn('btn btn-primary', 'Save', null), cancel = btn('btn', 'Cancel', null);
        const dirty = () => box.value !== (entry.text || '');
        const toEdit = () => { foot()?.replaceChildren(status, cancel, save); };
        const askDiscard = () => {
            const keep = btn('btn', 'Keep editing', () => { toEdit(); box.focus(); }), drop = btn('btn btn-danger', 'Discard', () => { say(''); toView(); }); // Keep editing is the plain button and has the focus; Discard is the danger style, never the blue primary
            const q = el('span', 'detail-status detail-ask', 'Discard your changes?'); q.setAttribute('role', 'alert');
            foot()?.replaceChildren(q, keep, drop); keep.focus();
        };
        const leave = () => { if (dirty()) askDiscard(); else { say(''); toView(); } };
        cancel.addEventListener('click', leave);
        box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leave(); } });
        save.addEventListener('click', async () => {
            save.disabled = true; cancel.disabled = true; say('Saving…');
            try {
                const r = await teamFetch(model.team, n => `/api/teams/detail/${encodeURIComponent(n)}/knowledge/${encodeURIComponent(entry.file || entry.name)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: box.value }) });
                const b = await r.json().catch(() => ({}));
                if (!r.ok || !b.ok) { say(`Could not save: ${(b && b.error) || `HTTP ${r.status}`}`); save.disabled = false; cancel.disabled = false; return; }
                entry.text = box.value;
                const a = model.data && model.data.agents.find(x => x.name === (entry.file || entry.name)); if (a) a.content = box.value;
                toView(); say(`Saved. It reaches ${entry.name} at its next start.${b.redacted ? ' A secret in the text was replaced before it was saved.' : ''}`); // a running agent is not sent it (#19252)
                load(); // Updated and the table are read again
            } catch (e) { say(`Could not save: ${e && e.message ? e.message : 'no answer'}`); save.disabled = false; cancel.disabled = false; }
        });
        bodyHost.replaceChildren(box);
        say(''); toEdit();
        box.focus();
    }
    openDetailPane({
        key: entry.key, opener, title: entry.name, sub: [whenText(when), entry.from].filter(Boolean).join(' · '), subTitle: exactTime(when), resizable: true, backLabel: 'Knowledge', focus, details: (h) => { more = h; showFacts(); },
        body: (host) => { bodyHost = host; showText(); },
        actions: editable ? [{ label: 'Edit', run: (b) => { editButton = b; startEdit(); } }] : [],
        onClose: () => { root?.querySelectorAll('.ir-row[aria-current="true"]').forEach(r => r.removeAttribute('aria-current')); },
    });
    if (editable) { // the status line sits in the bar beside the buttons, a live region that stays
        status = el('span', 'detail-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        editButton = foot()?.querySelector('button');
        foot()?.prepend(status);
        foot()?.addEventListener('keydown', (e) => { if (e.key !== 'Escape' || !bodyHost?.querySelector('textarea')) return; e.preventDefault(); e.stopPropagation(); const k = [...foot().querySelectorAll('button')].find(b => b.textContent === 'Keep editing'); if (k) k.click(); else [...foot().querySelectorAll('button')].find(b => b.textContent === 'Cancel')?.click(); });
    }
    root?.querySelectorAll('.ir-row[data-row-key]').forEach(r => { if (r.dataset.rowKey === entry.key) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); });
    if (edit && editable && editButton) startEdit(); // the row's Edit: the pane opens on the box
}

async function addNote(opener) {
    try {
        const [{ openNoteForm }, pane] = await Promise.all([importOnce('./team_knowledge_note.js'), importOnce('./detail_pane.js')]); // the form loads when it is asked for
        openNoteForm({ team: model.team, pane, opener, onSaved: async (name) => { await load(); const e = entriesOf(model.data).find(x => x.key === `agent:${name}`); if (e) openEntry(e, null); else pane.closeDetailPane(); say('Note saved.'); } });
    } catch (e) { say(`Could not open the note form: ${e && e.message ? e.message : 'it did not load'}`); }
}

/** The agents on this team that can be distilled alone: name and session (#19560). */
function members(team) {
    return (state.liveSessions || []).filter(s => s.session_id && s.board_project && sessionTeamKey(s) === team)
        .map(s => ({ id: s.session_id, name: s.display_name || s.agent_name || s.name })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/** The team's menu, or an agent's own (sessionId, with no team named): the Knowledge tab opens and a run starts, or joins the one already running (#3325). A run of ONE agent writes only its notes (#19560). */
export async function distillTeam(team, sessionId) {
    const { showToast } = await importOnce('./notifications.js');
    if (sessionId) { const s = (state.liveSessions || []).find(x => x.session_id === sessionId && x.board_project); team = s && sessionTeamKey(s); if (!team) return; }
    if (window.openTeamPage) await window.openTeamPage(team, { tab: 'knowledge' });
    try { await startDistill(team, sessionId); if (sessionId) showToast('Distilling this agent’s knowledge…'); } catch (err) { showToast(`Could not start: ${err && err.message ? err.message : 'no answer'}`, true); }
}

function distill() { // what Distill does and costs, before it runs (#17485): the one button here that spends model usage and rewrites files. The agent is the one the source filter picked (#19560), else every agent
    const one = members(model.team).find(m => m.name === model.source);
    const words = one ? `Distill knowledge reads ${one.name}’s conversations and asks Claude to write its notes: two model calls, a few minutes, on your Claude plan. It rewrites ${one.name}’s notes, edits included; the other agents’ notes and the team’s index stay as they are.`
        : 'Distill knowledge reads every agent’s conversations and asks Claude to write their notes: two model calls per agent and one for the team, a few minutes, on your Claude plan. It rewrites each agent’s notes, edits included. Notes you add are kept.';
    importOnce('./confirm_dialog.js').then(({ showConfirmModal }) => showConfirmModal('Distill knowledge', words, () => runDistill(one ? one.id : ''), null, { label: 'Distill', danger: false }));
}
async function runDistill(one) {
    const team = model.team;
    try { await startDistill(team, one || undefined); say(one ? 'Distilling this agent’s knowledge…' : 'Distilling the team’s knowledge…'); } catch (e) { say(`Could not start: ${e && e.message ? e.message : 'no answer'}`); }
    draw();
}

/** The source filter (mock v4's "All sources ▾"): every entry, the team's index, the notes added by hand, or one agent's. */
function sourceMenu(entries) {
    const agents = [...new Set([...entries.filter(e => e.fromType === 'agent').map(e => e.from), ...members(model.team).map(m => m.name)])].sort((a, b) => String(a).localeCompare(String(b)));
    const opts = [['', 'All sources'], ['team', 'The whole team'], ['hand', 'Added by hand'], ...agents.map(a => [a, a])];
    if (model.source && !opts.some(o => o[0] === model.source)) model.source = '';
    const box = moreMenu('team-knowledge-source', opts.map(([v, label]) => ({ label, pressed: model.source === v, run: () => { model.source = v; draw(); } })), { label: 'Source', wrapClass: 'task-more kn-source' });
    const b = box.querySelector('button'); b.className = 'btn btn-small kn-source-btn'; b.textContent = `${opts.find(o => o[0] === model.source)[1]} ▾`; b.setAttribute('aria-label', `Source: ${opts.find(o => o[0] === model.source)[1]}`); return box;
}
/** The tabs' one empty line: the sentence, and an optional hint under it. */
const emptyLine = (text, hint) => stateNode('empty', text, { hint });

function draw() {
    const body = root && root.querySelector('.team-knowledge-body'); if (!body) return;
    const a = document.activeElement;
    const held = a && body.contains(a) ? (a.closest('.ir-row')?.dataset.rowKey || (a.classList.contains('team-distill') ? '#distill' : '')) : '';
    body.replaceChildren();
    const running = distillJob(model.team).status === 'running';
    const everything = entriesOf(model.data), q = model.search.trim().toLowerCase();
    const entries = everything.filter(e => (!q || String(e.name || '').toLowerCase().includes(q)) && (!model.source || (e.fromType === 'agent' ? e.from : e.fromType) === model.source));
    const d = btn('btn btn-small btn-primary team-distill', running ? 'Distilling…' : isPhoneLayout() ? 'Distill' : 'Distill knowledge', distill); d.disabled = running;
    d.setAttribute('aria-label', running ? 'Distill knowledge, running' : 'Distill knowledge');
    // The one toolbar line (#7717): the search field and Distill knowledge at the right (no count line: the table is the count).
    const bar = Toolbar.build({ id: 'team-knowledge-search', label: 'Search knowledge', placeholder: 'Search knowledge', value: model.search, onSearch: text => { model.search = text; draw(); }, action: d });
    const add = btn('btn btn-small team-add-note', 'Add note', () => addNote(add)); add.classList.add('team-tb-action'); d.before(add); add.hidden = isCloud(); // through the Hub a note is not written (the route is never in the tunnel, #19630); Add note first, Distill knowledge at the far right (#17485)
    const phone = isPhoneLayout();
    let dd = null;
    if (model.daily) { // Daily distil: the switch's row opens under the toolbar, shut until asked for, so the first row sits where every tab's does
        dd = btn('btn btn-small team-tb-action kn-daily-open', 'Daily distil', () => { model.dailyOpen = !model.dailyOpen; draw(); (model.dailyOpen ? model.daily.querySelector('.kn-daily-switch') : body.querySelector('.kn-daily-open'))?.focus(); });
        dd.setAttribute('aria-expanded', model.dailyOpen); dd.setAttribute('aria-label', 'Daily distil settings'); if (!phone) bar.querySelector('.list-bar-search-wrap').after(dd); // a phone's one toolbar line is Add note and Distill: its button goes under it
    }
    body.append(bar);
    if (model.daily) { model.daily.hidden = !model.dailyOpen; bar.after(model.daily); if (phone) bar.after(dd); }
    bar.querySelector('.list-bar-search-wrap').after(sourceMenu(everything)); // All sources: the team, by hand or one agent (mock v4); Distill takes the agent it picks
    // A run in progress says how long it has gone and what it is doing; a failed one keeps its error here (#15272).
    const job = distillJob(model.team), pr = job.progress || {};
    if (running) {
        const m = Math.floor((Date.now() - Date.parse(job.started_at)) / 60000), at = Number.isFinite(m) ? (m < 1 ? 'Started just now' : `Started ${m} min ago`) : 'Distilling';
        const what = { extracting: `reading ${pr.agent || 'an agent'} (${(pr.completed || 0) + 1} of ${pr.total || '?'})`, 'cross-referencing': 'comparing the agents', formatting: `writing ${pr.agent || 'an agent'} (${(pr.completed || 0) + 1} of ${pr.total || '?'})` }[pr.phase];
        body.append(el('p', 'goals-note team-distill-note', `${at}${what ? `: ${what}` : ''}. It stops by itself after 10 minutes.`));
    } else if (job.status === 'failed') { const f = el('div', 'goals-failed team-distill-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, `The last distilling failed${job.error ? `: ${job.error}` : ''}`)); body.append(f); }
    if (model.failed) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, model.failed), btn('btn btn-small', 'Retry', () => load())); body.append(f); }
    if (model.loading) body.append(el('p', 'goals-note', 'Loading knowledge…'));
    else if (model.refused) body.append(emptyLine('This team’s knowledge is too large to show through Coral Hub; open it on the computer.'));
    else if (!entries.length) { if (!model.failed) body.append(everything.length ? emptyLine(q ? 'No entries match this search.' : 'No entries from this source.') : emptyLine('No knowledge yet.', 'Add note writes one by hand. Distill knowledge reads the team’s work and writes what each agent learned. Run it when a goal is done.')); }
    else {
        body.append(entryRows(entries));
    }
    if (held) (held === '#distill' ? body.querySelector('.team-distill') : [...body.querySelectorAll('.ir-row')].find(r => r.dataset.rowKey === held))?.focus({ preventScroll: true });
}

// ── the rows (task #22445, mock v4): Entry · Tags · From · Kind · Updated at 1280 (From is R2, Kind R3, Updated R4); a phone draws the tags under the name and Kind, From and Updated in the strip ──
const TONE = { Index: 'purple', 'Hand note': 'blue' }; // Distilled is the quiet grey chip
const SORTS = { entry: e => e.name, from: e => e.from, kind: e => e.kind, updated: e => Date.parse(e.at) || 0 };
const FROM_ICON = { team: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6m13 9v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8', hand: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z' };
function sorted(entries) {
    const f = SORTS[sortBy.key]; if (!f) return entries;
    const sign = sortBy.dir === 'asc' ? 1 : -1;
    return [...entries].sort((x, y) => { const a = f(x), b = f(y); return sign * (typeof a === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { sensitivity: 'base' })); });
}
/** From when it is not an agent: the team's or a hand's glyph and the words (a picture of where the entry came from, not a control). */
function fromNode(e) {
    const w = el('span', 'knowledge-from'), NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    for (const [k, v] of Object.entries({ width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    p.setAttribute('d', FROM_ICON[e.fromType]); s.append(p); const name = el('span', 'knowledge-from-name', e.from); w.append(s, name); tipIf(w, e.from, () => name.scrollWidth > name.clientWidth); return w; // the name in a title only while it is cut
}
const tagsNode = tags => { const w = el('span', 'kn-row-tags'); for (const t of tags) w.append(el('span', 'chip chip-tag kn-row-tag', t)); return w; };
function entryModel(e, table) {
    const editable = e.key !== 'index' && !isCloud(), running = distillJob(model.team).status === 'running';
    const open = (btn, o = {}) => openEntry(e, btn?.closest?.('.ir-row')?.querySelector('.ir-name') || btn, o);
    const actions = [{ label: 'Open', run: b => open(b) }, editable ? { label: 'Edit', run: b => open(b, { edit: true }) } : e.key === 'index' && !running ? { label: 'Distill', title: 'Distill knowledge', run: () => distill() } : null].filter(Boolean);
    const tags = e.tags.length ? tagsNode(e.tags) : null;
    return { kind: 'item', ...(e.fromType === 'hand' ? { file: 'doc' } : { file: 'book' }), kindLabel: e.fromType === 'hand' ? 'Note' : 'Knowledge', key: e.key, title: e.name, cls: 'knowledge-row',
        context: !table && tags ? [{ node: tags }] : [],
        cols: table ? [{ key: 'tags', node: tags || el('span') }] : [],
        agent: e.fromType === 'agent' ? { name: e.from, showName: true } : { name: e.from, node: fromNode(e) },
        status: { text: e.kind, tone: TONE[e.kind] || 'neutral' }, time: e.at ? { at: e.at } : null, actions,
        open: { run: row => open(row) } };
}
function entryRows(entries) {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16, room = document.getElementById('team-panel-knowledge')?.clientWidth || innerWidth; // the five columns need about 40 rem: at 200% text a desktop box holds the list, not a table squeezed to nothing
    const table = !isPhoneLayout() && room >= 40 * rem, list = modeRows.rowList({ label: `Knowledge, ${entries.length}`, table, cls: 'knowledge-rows' });
    if (table) list.append(modeRows.rowHeader({ columns: [{ key: 'entry', label: 'Entry', sort: true }, { key: 'tags', label: 'Tags' }, { key: 'from', label: 'From', sort: true }, { key: 'kind', label: 'Kind', sort: true }, { key: 'updated', label: 'Updated', sort: true, firstDir: 'desc', align: 'end' }],
        sort: sortBy.key ? sortBy : null, onSort: (key, dir) => { sortBy = { key, dir }; draw(); } }));
    const current = detailKey();
    for (const e of sorted(entries)) {
        const { row } = modeRows.rowOf(entryModel(e, table), { table });
        if (current === e.key) row.setAttribute('aria-current', 'true');
        if (table && !e.at) { const t = row.querySelector('.ir-side > .ir-time') || row.querySelector('.ir-side').appendChild(el('span', 'ir-time ir-passive')); t.textContent = '—'; t.setAttribute('aria-label', 'not known'); }
        list.append(row);
    }
    return list;
}

/** The result of a distillation, in the pane (#7761): the entry it wrote or changed (the team's index first) opens in the sidebar when the tab is on screen. Nothing opens when nothing changed or the person is elsewhere
 *  (the toast says the knowledge is ready); the focus stays where it is, the pane's announcement says what opened. */
function openWritten(before) {
    if (!root || !root.isConnected || !root.getClientRects().length || !model.data) return;
    const changed = entriesOf(model.data).filter(e => !before.has(e.key) || before.get(e.key) !== e.text);
    const e = changed.find(x => x.key === 'index') || changed[0];
    if (e) openEntry(e, null, { focus: false });
}

// The run's progress: the button says so while it runs, and the table is read again when it ends.
document.addEventListener('coral:distill-status', (e) => {
    const { team, job, prev } = e.detail || {};
    if (!root || !root.isConnected || team !== model.team) return;
    if (prev && prev.status === 'running' && job.status !== 'running') {
        say(job.status === 'complete' ? 'Knowledge is ready.' : job.status === 'failed' ? `Distilling failed${job.error ? `: ${job.error}` : ''}.` : 'Distilling stopped.');
        const before = new Map(entriesOf(model.data).map(e => [e.key, e.text]));
        load().then(() => openWritten(before));
    } else draw();
});

/** Show the team's knowledge in `host`. hooks: onCount(n). */
export function showKnowledge(host, team, h = {}) {
    if (team !== model.team) { sortBy = { key: 'updated', dir: 'desc' }; Object.assign(model, { team, data: null, refused: false, failed: '', loading: false, search: '', source: '' }); }
    hooks = h;
    if (!host.dataset.built) {
        host.dataset.built = '1';
        const page = el('div', 'goals-page goals-table-page');
        const status = el('div', 'team-knowledge-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        page.append(status, el('div', 'team-knowledge-body'));
        host.replaceChildren(page);
    }
    root = host.firstChild;
    if (root.dataset.dailyTeam !== team) { // the daily switch (task #25680): the person's alone, so a Hub view has none; a toolbar button opens its row under the toolbar (task #25818)
        model.daily = null; model.dailyOpen = false; root.dataset.dailyTeam = team;
        if (!isCloud()) importOnce('./knowledge_daily_switch.js').then(m => { if (root.dataset.dailyTeam === team) { model.daily = m.dailySwitchRow(team, say); draw(); } }).catch(() => {});
    }
    draw();
    refreshDistill(team).then(draw, () => {});
    return load();
}

export { closeDetailPane };
