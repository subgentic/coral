import { responseUpdateError } from './server_base.js';

import { inboxSources, serverColumns, multipleServers, serverLabel, serverOf } from './inbox_servers.js';
import { serverFetch, isCloud, nativeInbox, sessionServer, identityKey, keyLabel, hasBoardLabel } from './server_base.js';
/* The mailbox's chat folders (#7776, UI/UX's mock #7773): All chats, Teams, With notes, Starred, Active now and Archived; by CLI (Claude, Codex, Antigravity, Pi); and the chat tags. One chat is one line of
 * the one table (data_table.js): the chat's title, the agent, when it last spoke (and the server with more than one): one line per chat (#8961); the days are its dividers, the list grows as it is read (the footer scrolls into view),
 * and the folders' counts come from one grouped read (GET /api/sessions/history/counts). A chat is starred or archived with its own two quiet buttons (PATCH /api/sessions/history/{id}/flags: only the person).
 *   chatSections(counts)        -> the view list's sections for the chat folders
 *   chatFolder(key, counts)     -> { title, params } for a folder key, or null when the key is not a chat folder
 *   chatsSpec(key, ctx)         -> the table spec sidebar_groups.js draws (title, rows, node, signature, empty)
 *   loadChatCounts(redraw)      the counts, read again (after a flag, on the Inbox's own refresh)
 * Text of a chat (its title, the agent's name, a tag) is written by an agent or a person: it is only ever textContent. */
import { importOnce, loadedModule } from './import_once.js';
import { state } from './state.js';
import { browserLocal } from './safe_storage.js';
import { isSignedOut } from './overload.js';
import { manyTeams, teamOfChat } from './team_names.js';
const DT = await importOnce('./data_table.js');
const TL = await importOnce('./teams_list.js'); // the Teams folder's rows (task #22530, team mock v4)
const AT = await importOnce('./archived_teams.js'); // which teams are archived (#21850): the Teams folder lists them last, under Archived teams, with Restore team
const IR = await importOnce('./inbox_read.js'); // which chats and boards the person has opened since they changed (#9687)
const readKey = s => `${s.server}:${s.session_id}`, readKind = s => (isGroup(s) ? 'board' : 'chat');
/** Whether a chat is unread (#11873): changed since the read marker began AND something Coral launched (an agent's chat, a row with an agent name) or a board's history. A transcript Coral did not launch (another Claude on the same computer) is in the list and the totals, never unread: it is not something waiting for the person. */
const chatUnread = s => (isGroup(s) || !!s.agent_name) && IR.isUnread(readKind(s), readKey(s), stampOf(s));
const { historyFetch, setHistorySource } = await importOnce('./history_source.js');
const { historyLabel: plainLabel, hitWithoutTitle } = await importOnce('./history_label.js');
// A chat that opened with a picture has its attachment link and Coral's reading instructions for a first message: its title is the person's words after them, else "Image" (task #24534)
const historyLabel = s => { const raw = String((s && s.title) || ''), said = raw.replace(/\(To read the image\(s\) above[^)]*(\)|$)|coral:\/\/?(artifacts\/)?[0-9a-f]*…?/gi, ' ').replace(/\s+/g, ' ').trim(); return plainLabel(said === raw.trim() ? s : { ...s, title: said || 'Image' }); };
const { snippetText, markSnippet, prepareSnippets } = await importOnce('./chat_snippet.js');
const CI = await importOnce('./chat_import.js'); // the earlier chats of this computer, listed once the person imports them (#11970)
const SA = await importOnce('./mailbox_starred_artifacts.js'); // the Starred folder's second part: starred artifacts (#10258)

const PAGE = 50;
export const CHAT_KEY = /^chats(-|$)/;
const CLIS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['pi', 'Pi'], ['opencode', 'OpenCode'], ['hermes', 'Hermes']];
const FOLDERS = [
    { key: 'chats', label: 'All chats', params: { type: 'agent' }, count: 'all' }, // the agents' chats: the boards' have their own folder
    { key: 'chats-group', label: 'Teams', params: { type: 'group' }, count: 'group' },
    { key: 'chats-notes', label: 'With notes', params: { type: 'agent', with_notes: '1' }, count: 'notes' },
    { key: 'chats-starred', label: 'Starred', params: { starred: '1' }, count: 'starred' },
    { key: 'chats-active', label: 'Active now', params: { type: 'agent', active: '1' }, count: 'active' },
    { key: 'chats-archived', label: 'Archived', params: { type: 'agent', archived: '1' }, count: 'archived' },
];
let counts = null; // the last answer of the counts route
let unread = null; // the last count of unread chats per folder (#9687): { folder key: n }, from the chats changed since the marker began

/** What a chat folder's search box says (#12664): the Teams folder lists boards, every other chat folder lists chats. */
export const searchWords = key => key === 'chats-group' ? 'Search teams' : 'Search chats';

export function chatFolder(key, c = counts) {
    const f = FOLDERS.find(x => x.key === key);
    if (f) return { title: f.label, params: f.params };
    const cli = /^chats-cli-(.+)$/.exec(key), tag = /^chats-tag-(\d+)$/.exec(key);
    if (cli) { const known = CLIS.find(x => x[0] === cli[1]); return { title: known ? known[1] : cli[1], params: { type: 'agent', source_types: cli[1] } }; }
    if (tag) { const t = ((c && c.tags) || []).find(x => String(x.id) === tag[1]); return { title: t ? t.name : 'Tag', params: { type: 'agent', tag_ids: tag[1] } }; }
    return null;
}

/** The number shown beside a folder and in its heading: its own total, and for Starred the starred artifacts too (#10258). folderCount stays the chats' own total (the list's "Showing N of total" and its paging use it). */
export function shownCount(key, c = counts) {
    const chats = folderCount(key, c);
    if (key !== 'chats-starred') return chats;
    const arts = SA.starredArtifactCount();
    return chats === undefined && arts == null ? undefined : (chats || 0) + (arts || 0);
}

/** How many chats of automated runs the lists leave out (task #26579): 0 when they are shown or there are none. */
const showAutomated = () => browserLocal.get('coral-inbox-chats-show-automated') === '1'; // the setting chat_filters.js writes (task #26579)
export const automatedHidden = () => (showAutomated() ? 0 : Number(counts?.automated) || 0);
/** A folder's total from the last counts read (undefined until it is known): the number beside the folder and the one in the table's heading, so the two never differ. */
export function folderCount(key, c = counts) {
    const n = (v) => (c && Number.isFinite(c[v]) ? c[v] : undefined);
    const f = FOLDERS.find(x => x.key === key);
    if (f) return n(f.count); // each count is its folder's total, as the counts route sends it (#8065)
    const cli = /^chats-cli-(.+)$/.exec(key), tag = /^chats-tag-(\d+)$/.exec(key);
    if (cli) { const t = cli[1], by = c && c.by_agent_type; return by ? by[t] : undefined; } // the server already gives agy, antigravity and gemini the one count of their shared history: shown as it is, not added three times (#8011)
    if (tag) { const t = ((c && c.tags) || []).find(x => String(x.id) === tag[1]); return t ? t.count : undefined; }
    return undefined;
}

/** A folder's unread chats (undefined at none, and for a folder this count cannot tell: With notes, a tag): the number beside the folder in the sidebar and the drawer (UI/UX #9687); the table's heading keeps the total. */
const folderUnread = key => (unread && unread[key]) || undefined;

/** The view list's sections for the chat folders: the number beside a folder is its unread chats, its total is the tooltip (a folder with none unread shows no number). */
export function chatSections(c = counts) {
    const item = (key, label) => {
      const total = shownCount(key, c);
      return { key, label, count: folderUnread(key), total, unread: true, ...(key === 'chats-active' && total != null ? { words: `${total} running` } : {}) };
    };
    const out = [{ title: 'Chats', items: FOLDERS.filter(f => f.key === 'chats' || shownCount(f.key, c) > 0).map(f => item(f.key, f.label)) },
        { title: 'By CLI', items: CLIS.filter(([t]) => folderCount(`chats-cli-${t}`, c) > 0).map(([t, label]) => item(`chats-cli-${t}`, label)) }];
    out[1].items = out[1].items.length > 1 ? out[1].items : [];
    const tags = ((c && c.tags) || []).filter(t => t.count > 0);
    if (tags.length && !nativeInbox()) out.push({ title: 'Tags', items: tags.map(t => ({ key: `chats-tag-${t.id}`, label: t.name, dot: /^#[0-9a-f]{3,8}$/i.test(t.color || '') ? t.color : undefined })) });
    return out.filter(section => section.items.length);
}

/** The chat tags there are (from the last counts read): id, name, count, colour. */
export const chatTags = () => (counts && counts.tags) || [];

/** The chats changed since the marker began, read once (at most 200 a computer), counted by folder against the read marker: how many of each folder the person has not opened. The Chats list pages by folder, so the total the counts route gives cannot say it. */
const RECOUNT_MS = 60000; // the unread numbers are recounted from the history at most once a minute (coral-hub's rate rule, #9703)
let lastRecount = 0;
const inboxShows = () => document.body?.getAttribute('data-nav-tab') === 'hub-inbox';
async function loadUnread() {
    lastRecount = Date.now();
    try {
        const day = new Date(IR.readSince() - 86400000).toISOString().slice(0, 10); // a day early: the stamps are compared exactly below
        const settled = await Promise.allSettled(inboxSources().map(async server => {
            const r = await serverFetch(server, `/api/sessions/history?${new URLSearchParams({ date_from: day, page: '1', page_size: '200' })}`);
            if (!r.ok) throw new Error('History unavailable'); // a read that failed is not "nothing is unread": the numbers stay as they were (unknown at start)
            const d = await r.json(); return (d.sessions || []).map(row => ({ ...row, server }));
        }));
        const replies = settled.filter(r => r.status === 'fulfilled').map(r => r.value); // a computer that does not answer must not blank the others' numbers
        if (!replies.length && settled.length) return;
        const rows = replies.flat().filter(s => chatUnread(s));
        const next = { chats: rows.filter(s => !isGroup(s)).length, 'chats-group': rows.filter(isGroup).length, 'chats-starred': rows.filter(s => s.starred).length, 'chats-active': rows.filter(s => s.active && !isGroup(s)).length, 'chats-archived': rows.filter(s => s.archived && !isGroup(s)).length }; // Active now and Archived are the agents' folders, as the counts route has them: a team's board chat is in Teams, and a live team made it 'active' too (3 agents, Active now 4, #17482)
        for (const [t] of CLIS) { const types = t === 'agy' ? ['agy', 'antigravity', 'gemini'] : [t]; next[`chats-cli-${t}`] = rows.filter(s => !isGroup(s) && types.includes(s.source_type)).length; }
        unread = next;
    } catch { /* the folders keep their last numbers */ }
}

/** The folders a chat row is in, for the unread numbers. */
const foldersOf = s => [isGroup(s) ? 'chats-group' : 'chats', ...(s.starred ? ['chats-starred'] : []), ...(s.active && !isGroup(s) ? ['chats-active'] : []), ...(s.archived && !isGroup(s) ? ['chats-archived'] : []),
    ...(isGroup(s) ? [] : CLIS.filter(([t]) => (t === 'agy' ? ['agy', 'antigravity', 'gemini'] : [t]).includes(s.source_type)).map(([t]) => `chats-cli-${t}`))];
const bump = (keys, by) => { if (unread) for (const k of keys) unread[k] = Math.max(0, (unread[k] || 0) + by); };
/** A chat opened from the list, on its computer; a job run with no conversation yet opens to a page that says why (#17447): its agent has not written a line (Starting) or never started (Did not start). */
export async function openHistory(c) {
    if (!setHistorySource(c.server || 'local')) return;
    if (await window.selectHistorySession?.(c.session_id, null, c) !== false || !c.run_state) return;
    (await importOnce('./history_note.js')).noChat(() => openHistory(c));
}

/** A chat was opened from the Inbox: marked read, and the numbers of the folders it is in go down by one, in memory, with no request (#9703). */
export function chatOpened(s) {
    if (chatUnread(s)) bump(foldersOf(s), -1);
    IR.markRead(readKind(s), readKey(s), stampOf(s) || Date.now());
}

/** A folder's list read before its chats were all indexed (after a restart the index fills in for a while) stays at the total it had, while the counts read moves on: the header said 2 over a list of 1 (#10197). An unfiltered list whose total is not the folder's count is marked to be read again (its rows stay on screen until the new read lands, #10230), once for each count it differs from (a count that stays different, as with a computer that does not answer, does not read again and again). */
const rereadFor = new Map(); // list key -> the folder count it was last read again for
function dropStaleLists() {
    for (const [k, L] of [...lists]) {
        const [, folder, q, extra] = k.split('|');
        const n = q === '' && extra === '{}' && !L.busy && L.page > 0 && !L.error ? folderCount(folder) : undefined;
        if (n === undefined || L.total === n || rereadFor.get(k) === n) continue;
        rereadFor.set(k, n); L.refresh = true; /* read again on the next draw, the rows stay on screen until it lands (#10230) */
    }
}

export async function loadChatCounts(redraw) {
    try {
        const sources = inboxSources();
        const read = async server => { const r = await serverFetch(server, `/api/sessions/history/counts${showAutomated() ? '?show_automated=1' : ''}`); if (!r.ok) throw new Error('Chat counts unavailable'); return r.json(); };
        // one computer that does not answer must not blank the others' counts on a Hub (the folders add up what answered); a local Coral's one source still fails as a whole
        const replies = isCloud() ? (await Promise.allSettled(sources.map(read))).filter(r => r.status === 'fulfilled').map(r => r.value) : await Promise.all(sources.map(read));
        counts = { ...replies[0], by_agent_type: Object.create(null) };
        if (nativeInbox()) delete counts.tags; // tags are per computer: the Hub-served Inbox has no Tags folder
        for (const key of ['all','group','notes','starred','active','archived','automated']) counts[key] = replies.reduce((sum, d) => sum + (Number(d[key]) || 0), 0);
        for (const d of replies) for (const [key, value] of Object.entries(d.by_agent_type || {})) counts.by_agent_type[key] = (counts.by_agent_type[key] || 0) + value;
        dropStaleLists();
    } catch { /* the folders keep their last counts */ }
    CI.loadImportOffer().then(() => redraw?.()); // not awaited: the unread numbers below must not wait for it
    if (Date.now() - lastRecount >= RECOUNT_MS && (unread === null || inboxShows())) await loadUnread(); // the first read at start (and a start read that failed is tried again only after a minute, not at every counts read); then at most one a minute, and only while the Inbox shows: an open or a flag updates the numbers in memory (chatOpened, setChatFlag), no request
    redraw?.();
    return counts;
}

// ── a folder's rows: read a page at a time, from the first, again when the folder or the search changes ──
const lists = new Map(); // folder key + search + filters -> { rows, page, total, done, busy, error }
const listOf = (key, q, extra = '') => { const k = `${inboxSources().join(",")}|${key}|${q}|${extra}`; if (!lists.has(k)) lists.set(k, { rows: [], page: 0, total: null, done: false, busy: false, error: '' }); return lists.get(k); };
/** One page of a folder from each online computer: its rows (each with its server) and the folders' total. */
async function readPage(page, folder, q, extra) {
    const { server: selected, ...query } = extra;
    const p = new URLSearchParams({ ...query, ...folder.params, page: String(page), page_size: String(PAGE) }); // the folder's own rule wins over a filter
    if (q) p.set('q', q);
    const sources = inboxSources().filter(server => (!selected || server === selected) && (!p.has('tag_ids') || server === 'local'));
    if (!inboxSources().length) throw new Error('No computers online.'); // a Hub with none linked or none online: say so, not "No chats"
    const replies = await Promise.all(sources.map(async server => {
        const r = await serverFetch(server, `/api/sessions/history?${p}`);
        if (!r.ok) throw await responseUpdateError(r, server) || new Error('Chats could not be read');
        const d = await r.json(); return { ...d, sessions: (d.sessions || []).map(row => ({ ...row, server })) };
    }));
    const rows = replies.flatMap(d => d.sessions);
    if (q && rows.some(s => s.snippet)) await prepareSnippets();
    return { rows, total: replies.reduce((sum, d) => sum + (Number(d.total) || d.sessions.length), 0), indexing: replies.some(d => d.indexing) };
}
/** The Calendar's dots (task #25813): how many chats each day of `month` holds in this folder under its search and filters, the dates left out, from every computer the folder reads (one request
 *  each, calendar=YYYY-MM&tz, task #25812). A computer that does not answer, or an older Coral that sends a list instead, adds nothing. */
export async function readChatDays(key, q, extra, month, tz) {
    const folder = chatFolder(key); if (!folder) return { days: {} };
    const { server: selected, from, to, tz: _tz, ...query } = extra;
    const p = new URLSearchParams({ ...query, ...folder.params, calendar: month, tz });
    if (q) p.set('q', q);
    const sources = inboxSources().filter(server => (!selected || server === selected) && (!p.has('tag_ids') || server === 'local'));
    const replies = await Promise.allSettled(sources.map(async server => { const r = await serverFetch(server, `/api/sessions/history?${p}`); return r.ok ? r.json() : null; }));
    const days = {};
    for (const r of replies) for (const [d, n] of Object.entries((r.status === 'fulfilled' && r.value && r.value.days) || {})) days[d] = (days[d] || 0) + (Number(n) || 0);
    return { days };
}
/** "7 of 212" with a date on (task #26023): 212 is the folder's chats under the same search and filters without the date. With no search or filter but the date it is the folder's own count;
 *  with one, the total of one one-row read of each computer without the date, kept per folder, search and filters (read again when the lists are). null until it is known. */
const wholes = new Map();
function wholeWithout(key, folder, q, extra, redraw) {
    const { from, to, tz, ...rest } = extra;
    if (!q && !Object.keys(rest).filter(k => k !== 'server').length) return folderCount(key);
    const k = `${inboxSources().join(',')}|${key}|${q}|${JSON.stringify(rest)}`, kept = listOf(key, q, JSON.stringify(rest)); // the list without the date, if it was read, already knows
    if (!kept.error && Number.isFinite(kept.total)) return kept.total;
    if (wholes.has(k)) return wholes.get(k);
    wholes.set(k, null);
    const { server: selected, ...query } = rest, p = new URLSearchParams({ ...query, ...folder.params, page: '1', page_size: '1' });
    if (q) p.set('q', q);
    const sources = inboxSources().filter(server => (!selected || server === selected) && (!p.has('tag_ids') || server === 'local'));
    Promise.all(sources.map(async server => { const r = await serverFetch(server, `/api/sessions/history?${p}`); if (!r.ok) throw new Error('no count'); const d = await r.json(); return Number(d.total); }))
        .then(ns => { if (ns.every(Number.isFinite)) { wholes.set(k, ns.reduce((a, b) => a + b, 0)); redraw?.(); } }, () => {});
    return null;
}
const byNewest = rows => rows.sort((a, b) => stampOf(b).localeCompare(stampOf(a)));
const STALE_MS = 20000; // a kept list older than this is read again at the next draw
const REFRESH_PAGES = 4; // a list read again keeps up to this many of its pages (200 chats), the rest load as the person scrolls
async function readMore(key, folder, q, extra, redraw) {
    const L = listOf(key, q, JSON.stringify(extra));
    if (L.busy || (L.done && !L.refresh)) return;
    L.busy = true; // no redraw here: the spec is being built inside a draw, and a nested draw would close the table it is drawing (the empty line already says Loading)
    try {
        if (L.refresh) { // read again because the folder's count moved (#10230): the rows on screen stay until the new ones are in, the same pages come back at once
            const keep = Math.min(L.page, REFRESH_PAGES); // not named for the Material icon of that word: a name before a semicolon makes the icon scan want the icon in the font subset (#10261)
            let rows = [], total = 0, indexing = false;
            for (let page = 1; page <= keep; page++) { const got = await readPage(page, folder, q, extra); rows = rows.concat(got.rows); total = got.total; indexing = got.indexing; if (!got.rows.length) break; }
            L.rows = byNewest(rows); L.page = keep; L.total = Number.isFinite(total) ? total : rows.length; L.error = ''; L.refresh = false;
            L.done = !rows.length || L.rows.length >= L.total; L.at = Date.now(); L.indexing = indexing; // the first index pass after start is still going (#10291)
        } else {
            const got = await readPage(L.page + 1, folder, q, extra), rows = got.rows;
            L.indexing = got.indexing; // the first index pass after start is still going (#10291)
            L.rows = byNewest(L.rows.concat(rows)); L.page += 1; L.total = Number.isFinite(got.total) ? got.total : L.rows.length; L.error = '';
            L.done = !rows.length || L.rows.length >= L.total; L.at = Date.now();
            if (L.page > 1 && rows.length) importOnce('./notifications.js').then(m => m.announceNotice(`${rows.length} more chats loaded`)).catch(() => {}); // heard once: the rows came in below the footer the person was on (#8022)
        }
    } catch (e) { L.refresh = false; L.error = e.message || 'Chats could not be read'; L.tooOld = e.code === 'coral_too_old'; L.done = true; } // only a Hub's version refusal (#20440) puts its own words in the empty line; a refused search says Search failed
    L.busy = false; redraw();
    if (L.indexing) setTimeout(() => { if (isSignedOut()) return; /* a signed-out page makes no /api request (#12439) */ L.refresh = true; L.done = false; redraw(); }, 4000); // interval-ok: while the history is still being read for the first time the list is read again every few seconds, and the flag ends it (#10291)
}
/** Forget what was read (a chat was starred or archived): the folders are read again from their first page. */
/** Forget the kept lists: all of them, or only a folder's (a search sent on Enter reads that folder again, though the same words were read before: the Hub-served Inbox, #9574). The key is `sources|folder|words|filters`. */
export function resetChatLists(folder) { wholes.clear(); if (!folder) { lists.clear(); return; } for (const k of [...lists.keys()]) if (k.split('|')[1] === folder) lists.delete(k); }

const isGroup = (s) => s.type === 'group' || String(s.session_id || '').startsWith('board:');
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The divider a chat is under: Today, Yesterday, the weekday for the week before, then the date ("Oct 17", with the year when it is not this one). */
function dayOf(iso, now = new Date()) {
    const d = new Date(iso);
    if (!iso || isNaN(d)) return 'No messages yet'; // a board nobody has written to has no day: it is not "unknown"
    const day0 = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((day0(now) - day0(d)) / 86400000);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return DAYS[d.getDay()];
    return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() !== now.getFullYear() ? `, ${d.getFullYear()}` : ''}`;
}
const stampOf = (s) => s.last_timestamp || s.updated_at || '';
/** A board's name as people read it (#11070): the page's registry name for that board key (the sidebar's, and the BOARDS filter's), else the row's own board_label, else its title, else the key. A team-launched
 *  board's key and title are an id (b-guj2uyancw); this folder's rows are built here, not by the Chats page's history_list.js, so the label has to be asked for here too. */
const groupKey = (s) => s.title || String(s.session_id).replace(/^board:/, '');
const groupName = (s) => { const key = identityKey(s.server, groupKey(s)); return hasBoardLabel(key) || !s.board_label ? keyLabel(key) : String(s.board_label); };
const name = (s) => (isGroup(s) ? groupName(s) : (s.display_name || s.agent_name || ''));
const teamKey = s => identityKey(s.server, groupKey(s)), teamArchived = s => isGroup(s) && AT.isArchived(teamKey(s));
/** The actions of a team's row, in its ⋯ menu on a computer and on a phone (#21915, the approved mock): Open team, Team settings, Sleep team, Archive team (the same words and hints as the team page's More menu) and Remove team. An archived team's row has Restore team. */
const teamActions = (g, ctx) => {
    const k = teamKey(g), open = { label: 'Open team', run: () => ctx.open(g) };
    if (teamArchived(g)) return [{ label: 'Restore team', run: () => window.toggleTeamSleep?.(k, 'restore') }, open];
    return [open,
        { label: 'Team settings', run: () => importOnce('./team_settings_modal.js').then(m => m.openTeamSettings(k)).catch(() => {}) },
        { label: 'Sleep team', help: 'Stops every agent for now', run: () => window.toggleTeamSleep?.(k, 'sleep') },
        { separatorBefore: true, label: 'Archive team', help: 'Puts the team away; nothing is deleted', run: () => window.toggleTeamSleep?.(k, 'archive') },
        { danger: true, label: 'Remove team', run: () => importOnce('./message_board.js').then(m => m.deleteTeam(k)) }];
};
/** A team row's one line as the approved mock draws it (#21915): "Team · today · 3 agents running", "Team · 23 Nov · no agent running", an archived team's "Team · archived 24 Nov · 4 agents". */
const teamLine = g => {
    const k = groupKey(g), mine = (state.liveSessions || []).filter(a => a.board_project === k), up = mine.filter(a => !a.archived && !a.sleeping).length, d = dayOf(stampOf(g)), day = /^[A-Z][a-z]+$/.test(d) && d !== 'Today' && d !== 'Yesterday' ? d : d.toLowerCase(), n = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
    return teamArchived(g) ? `Team \u00b7 archived ${day} \u00b7 ${n(mine.length, 'agent')}${AT.goalsKept(teamKey(g)) ? ` \u00b7 ${n(AT.goalsKept(teamKey(g)), 'goal')} kept` : ''}` : `Team \u00b7 ${day} \u00b7 ${up ? n(up, 'agent') + ' running' : 'no agent running'}`;
};
let archivedOpen = null; // the Archived teams group: open on a computer, shut on a phone (the mock) until it is pressed
const archivedIsOpen = () => (archivedOpen === null ? !window.matchMedia?.('(max-width: 767px)').matches : archivedOpen);
let redrawTeams = null, teamsAsked = false; // the Teams folder's own redraw, and whether the teams' archived flags have been read (the projects list says them)
document.addEventListener('coral:team-archived-changed', () => redrawTeams?.());
/** The line under a chat's title in Normal when the agent is on a task (history's current_task, the live row's board_task): "#12 The task title · The goal title", or '' (task #24621). */
const taskText = t => (t && t.title ? `#${t.id} ${t.title}${t.goal_title ? ` \u00b7 ${t.goal_title}` : ''}` : '');
/** The agent of a chat with its team after it ("Orchestrator · alpha"): two teams' agents of one role are two chats the person can tell apart (#10592). A chat of an agent on no team, or of a session with no live record, is just its name. */
const agentLabel = (s) => { const n = name(s); return !isGroup(s) && n && s.board_name ? `${n} · ${keyLabel(identityKey(sessionServer(s), s.board_name))}` : n; };

/** Star or archive a chat (the flags route): true when it was saved; a failure says so in a toast. */
export async function setChatFlag(sessionId, flag, value, server = null) {
    try {
        if (isCloud() || (server && server !== 'local')) throw new Error('Remote history is read-only');
        const read = server ? (url, options) => serverFetch(server, url, options) : historyFetch;
        const r = await read(`/api/sessions/history/${encodeURIComponent(sessionId)}/flags`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [flag]: value }) });
        if (!r || !r.ok) throw new Error('not saved');
    } catch { (await importOnce('./utils.js')).showToast?.('The chat could not be changed', true); return false; }
    const cached = (state.historySessionsList || []).find(x => x.session_id === sessionId && (!server || (x.server || 'local') === server));
    if (cached) cached[flag] = value; // the chat's own page reads its star from this list: one star state everywhere (#10391)
    for (const L of lists.values()) { // an unread chat starred or archived moves between the folders' numbers: in memory, no request (#9703)
        const row = L.rows.find(r => r.session_id === sessionId && (!server || r.server === server));
        if (row) { if (chatUnread(row) && (flag === 'starred' || flag === 'archived')) bump([`chats-${flag}`], value ? 1 : -1); break; }
    }
    resetChatLists();
    return true;
}
// Starring or archiving from the keyboard keeps the keyboard where it was and says what happened (#10420, Beta #10409: focus dropped to the page and nothing said "starred"): the list is drawn again, so the same chat's button is looked for in the new
// list (a few frames), and a polite status says the result. A row that leaves the list (an archived chat in a list of the unarchived) leaves the keyboard on the page's list as it was.
function refocusFlag(sessionId, flag, tries = 20) {
    const b = [...document.querySelectorAll('#group-table-view button.dt-flag')].find(x => x.dataset.sid === sessionId && x.dataset.flag === flag);
    if (b) { b.focus({ preventScroll: true }); return; }
    if (tries > 0) requestAnimationFrame(() => refocusFlag(sessionId, flag, tries - 1));
}
async function setFlag(s, flag, value, after, said) {
    const hadFocus = !!document.activeElement && document.activeElement.matches?.('button.dt-flag') && document.activeElement.dataset.sid === s.session_id;
    if (!(await setChatFlag(s.session_id, flag, value, s.server))) return;
    after();
    if (flag === 'archived' && value && said) undoToast(said, [s], after); // an archive says so where it can be seen, with the way back (#10391)
    else if (said) importOnce('./notifications.js').then(m => m.announceNotice(said)).catch(() => {});
    if (hadFocus) refocusFlag(s.session_id, flag);
}
/** "Archived: <chat>" as a toast with Undo, which puts the chats back through the same route; said once by the notices' own region (the toast itself is silent). */
function undoToast(text, rows, after) {
    importOnce('./notifications.js').then(m => m.showToast(text, false, 8000, { silent: false, action: { label: 'Undo', onClick: async () => { for (const r of rows) await setChatFlag(r.session_id, 'archived', false, r.server); after(); } } })).catch(() => {});
}

/** The folders whose Calendar is open (task #25813): the list is then the mock's day list (cal_rows.js, task #25870), as it is while a date is on. */
const calOpen = new Set();
export function setCalendarOpen(key, on) { if (on) calOpen.add(key); else calOpen.delete(key); }
const chatState = DT.tableState(); // the chats the person has selected on a phone (an avatar tap): kept across the redraws of a folder
/** The table spec of a chat folder. ctx: { query, params, open(session), redraw(), after() } (params: the Filters' extra parameters of the history read, chat_filters.js; open: the chat in the viewer; redraw: draw the table again; after: counts and rows read again). */
function chatFolderSpec(key, ctx) {
    const folder = chatFolder(key);
    if (!folder) return null;
    const q = (ctx.query || '').trim();
    const snippet = s => { const text = snippetText(s.snippet), without = hitWithoutTitle({ ...s, snippet: text }); return q && text.toLowerCase().includes(q.toLowerCase()) && !without.toLowerCase().includes(q.toLowerCase()) ? text : without; };
    const extra = { ...(ctx.params || {}), ...(multipleServers() && ctx.server ? { server: ctx.server } : {}) }, filtered = !!q || Object.keys(extra).length > 0;
    const L = listOf(key, q, JSON.stringify(extra));
    if (!L.page && !L.busy && !L.done) readMore(key, folder, q, extra, ctx.redraw);
    else if (!L.busy && !L.error && L.page > 0 && (L.refresh || (L.at && Date.now() - L.at > STALE_MS))) { L.refresh = true; readMore(key, folder, q, extra, ctx.redraw); } // a list kept from an earlier look is read again once it is a while old, its rows staying until the new ones land (#10262: after a restart the folder listed the one chat that was indexed when it was first opened, and not the other agent's)
    // An agent archived before it had a chat has no row in the history list: Archived lists it too, as one that opens the agent (#10654). Only a whole, unfiltered list: a search or a page not yet read could hide its chat.
    const chatless = key === 'chats-archived' && !filtered && L.done && !L.error ? (state.liveSessions || []).filter(a => a.archived && !L.rows.some(r => r.session_id === a.session_id))
        .map(a => ({ session_id: a.session_id, server: sessionServer(a), type: 'agent', title: 'Archived, no messages yet', display_name: a.display_name || a.name, agent_name: a.name, agent_type: a.agent_type, last_timestamp: a.created_at || '', archived: true, openAgent: true })) : [];
    if (key === 'chats-group') { redrawTeams = ctx.redraw || null; if (!teamsAsked) { teamsAsked = true; importOnce('./board_fetch.js').then(m => m.fetchProjects()).then(() => ctx.redraw?.(), () => { teamsAsked = false; }); } }
    const rows0 = chatless.length ? [...L.rows, ...chatless] : L.rows, folderKey = key;
    const rows1 = key === 'chats-group' ? [...rows0.filter(s => !teamArchived(s)), ...rows0.filter(teamArchived)] : rows0; // the archived teams come last, under their own divider
    const rows = ctx.order && key !== 'chats-group' ? ctx.order(rows1, s => `${s.server}:${s.session_id}`, `${q}|${JSON.stringify(extra)}`) : rows1; // newest first does not re-sort under a reader who is scrolled or resting the pointer on the list (task #27056)
    const dated = !!(extra.from || extra.to), whole = dated ? wholeWithout(key, folder, q, extra, ctx.redraw) : null; // a date on: the count reads "7 of 212", the chats of those days of the folder's chats under the same search and filters (the mock v2, task #25813; task #26023)
    const shown = L.error ? null : L.done ? rows.length : Number.isFinite(L.total) ? L.total : null; // a search or filter: what the server matched, before every page is in (task #26023: a list of three pages had no count)
    // Calendar mode (the Calendar open, or a date on): the mock's day list, a heading per day and rows of title, agent, team and time of day (task #25870); its module loads on the first use, the table until then
    const calMode = (calOpen.has(key) || dated) && key !== 'chats-group' && key !== 'chats-starred', CR = calMode ? loadedModule('./cal_rows.js') : null;
    if (calMode && !CR) importOnce('./cal_rows.js').then(() => ctx.redraw?.(), () => {});
    return { title: folder.title, noun: ['chat', 'chats'], rows, count: filtered ? (shown == null ? null : dated && whole != null ? `${shown} of ${whole}` : shown) : (L.done && !L.error ? Math.max(rows.length, folderCount(key) ?? 0) : folderCount(key) ?? null), /* unfiltered: the folder's total, but never fewer than the chats listed once the list is whole (after a clear the counts route can still say 0 for a moment, #10512) */ /* a search or filter counts the chats it matched (the server's total while pages load, task #26023), not the folder's total (#10357: "All chats 0" over one result) */ empty: { line: L.error ? (L.tooOld ? L.error : q ? 'Search failed' : 'Chats could not be read') : L.busy || !L.page ? 'Loading chats\u2026' : L.indexing && !rows.length ? 'Reading your past sessions\u2026' : (filtered ? (q && key !== 'chats-archived' && key !== 'chats-group' ? 'No chat matches the search and filters. Archived chats are not listed here: open Archived to search them.' : 'No chat matches the search and filters.') : key === 'chats-archived' ? 'No archived chats yet. Archive a chat or an agent and it is kept here.' : key === 'chats-starred' ? 'Nothing starred yet.' : key === 'chats-notes' ? 'No chats with notes yet. A chat you add a note to is listed here.' : key === 'chats-active' ? 'No chat is active now. Chats of agents that are running are listed here.' : key === 'chats' ? 'No chats yet. Start an agent and its conversation is listed here.' : 'No chats here.'), ...(key === 'chats' && !filtered && !L.error && !L.busy && L.page ? CI.importEmpty(() => { for (const ms of [0, 4000, 10000]) setTimeout(() => { resetChatLists(); loadChatCounts(ctx.redraw); }, ms); }) : {}), ...(key === 'chats-starred' && !filtered && !L.error && !L.busy && L.page ? { hint: 'Star a chat or an artifact (the star on its row) and it is kept here.' } : {}) },
        more: L.done || L.error ? null : { busy: L.busy, run: () => readMore(key, folder, q, extra, ctx.redraw) }, // the Teams rows' Load more (the table has its own footer)
        // A background read of a complete list changes no visible loading control.
        // Keep its rows while the same answer is read again (#25228).
        signature: JSON.stringify([key, q, extra, calOpen.has(key), !!CR, folderCount(key), CI.importSignature(), L.busy && (!rows.length || !L.done), L.done, L.error, archivedIsOpen(), rows.filter(isGroup).map(teamLine), rows.map(s => [teamArchived(s), s.server, s.session_id, s.title, s.summary, stampOf(s), s.starred, s.archived, s.active, s.duration_sec, chatUnread(s), agentLabel(s), taskText(s.current_task), (teamOfChat(s) || {}).name || '', (teamOfChat(s) || {}).color || '']), manyTeams()]),
        node: () => { if (CR) return CR.dayList(rows.filter(s => !isGroup(s)), { noun: 'chat', label: `${folder.title}, by day`, key: s => `${s.server}:${s.session_id}`, when: stampOf, title: s => historyLabel(s),
                who: s => name(s), fact: s => (teamOfChat(s) || {}).name || (s.board_name ? keyLabel(identityKey(sessionServer(s), s.board_name)) : ''), open: s => (s.openAgent ? window.selectLiveSession(s.agent_name, s.agent_type, s.session_id, s.server, { focusChat: true }) : ctx.open(s)) });
            const table = DT.dataTable({ rowModes: { kind: 'item', file: 'message' }, label: `${folder.title}, ${filtered ? rows.length + ' filtered' : folderCount(key) ?? rows.length}`, rows,
            reuse: { sig: s => isGroup(s) ? null : JSON.stringify([s, key, q, calOpen.has(key), multipleServers(), manyTeams(), (t => t ? [t.name, t.color] : 0)(teamOfChat(s)), chatUnread(s), DT.timeCell(stampOf(s)).textContent]), env: { after: ctx.after } }, // a chat row whose facts did not change keeps its node (its signature: the chat, folder, search, the Calendar open or not (its columns are narrower, task #25813), computers, team, unread mark and the time words; a team's row has callbacks in its menu and is never kept); its star, archive and continue read the row and the callbacks of the last draw (task #25794)
            decorate: (s, tr) => { for (const hit of tr.querySelectorAll('.dt-title-snippet, .dt-mail-snippet')) markSnippet(hit, hit.textContent, q); }, rowKey: s => `${s.server}:${s.session_id}`, state: chatState,
            onModeChange: () => ctx.redraw?.(), // the window crossed 767 px: this spec's selectable (phone only) is decided at draw, so the owner draws the table again
            selectable: isCloud() || !window.matchMedia?.('(max-width: 767px)').matches ? null : { contextKey: key, canSelect: s => !isGroup(s) && !s.openAgent && (!s.server || s.server === 'local'), onChange: keys => ctx.selection?.(keys.size ? table.bar : null),
                actions: [{ label: 'Star', run: async rows => { for (const s of rows) await setChatFlag(s.session_id, 'starred', true, s.server); chatState.selected.clear(); ctx.after(); } }, { label: 'Archive', run: async rows => { for (const s of rows) await setChatFlag(s.session_id, 'archived', true, s.server); chatState.selected.clear(); ctx.after(); undoToast(rows.length === 1 ? 'Archived 1 chat' : `Archived ${rows.length} chats`, rows, ctx.after); } }] }, // select by the avatar on a phone, then Star or Archive (the flags route: this computer's chats only) rowName: s => name(s) || historyLabel(s),
            groupBy: key === 'chats-starred' ? undefined : s => (teamArchived(s) ? { key: 'archived-teams', label: `Archived teams (${rows.filter(teamArchived).length})`, open: archivedIsOpen(), onToggle: () => { archivedOpen = !archivedIsOpen(); ctx.redraw?.(); } } : { key: dayOf(stampOf(s)), label: dayOf(stampOf(s)) }),
            open: s => (s.openAgent ? window.selectLiveSession(s.agent_name, s.agent_type, s.session_id, s.server, { focusChat: true }) : ctx.open(s)), // an archived agent with no chat opens the agent
            unread: s => chatUnread(s),
            mail: s => { const group = isGroup(s), who = name(s) || (group ? 'Board' : historyLabel(s)), t = group ? null : teamOfChat(s); const title = group ? who : agentLabel(s) || who, words = group ? '' : snippet(s) || (historyLabel(s) !== title ? historyLabel(s) : ''); /* the chat's label is the second line only when it is not already the title: an imported chat with no agent said it twice (#14665) */ return { ...(group ? { actions: teamActions(s, ctx) } : {}), unread: chatUnread(s), lead: { text: who, name: who, square: group }, title, medium: true, live: s.active && !s.archived ? 'Active now' : '', timeNode: key === 'chats-starred' && !group && s.starred ? (n => (n.setAttribute('aria-hidden', 'true'), n))(DT.el('span', 'dt-star dt-star-on inbox-mail-star material-icons', 'star')) : undefined, snippet: group ? teamLine(s) : (t ? [t.name, words].filter(Boolean).join(' \u00b7 ') : words), time: group ? '' : DT.shortTime(stampOf(s)) }; }, // a phone's row: the agent or board, the chat's title after it, the time
            footer: (L.done && !L.error) ? undefined : { text: L.error || (L.done ? '' : (L.total != null ? `Showing ${rows.length} of ${L.total}` : '')), auto: !L.done && !L.error, more: L.done ? null : { label: 'Load more', busy: L.busy, run: () => readMore(key, folder, q, extra, ctx.redraw) } },
            oneLine: true, resize: true, sortBar: false, // one line per chat, never folded (#8961, the shared one-row table of #8931): Server, then Agent drop as the box narrows; the role and the first message are in the chat that opens
            columns: [
                { key: 'title', label: key === 'chats-group' ? 'Team' : 'Title', primary: true, width: 'grow', cell: s => { const group = isGroup(s), n = group ? (name(s) || 'Board') : historyLabel(s), who = group ? '' : agentLabel(s); const b = DT.primaryButton(n, group ? `Open the chat of the board ${n}` : `Open the chat ${n}${who ? ` of ${who}` : ''}`); b.dataset.sessionId = s.session_id; b.classList.add('dt-chat-name'); b.title = [n, who, multipleServers() ? serverLabel(serverOf(s)) : ''].filter(Boolean).join(' · '); /* what the row no longer draws is on the hover: the agent and, with several computers, which one (#9730) */ // the Server column goes first on a narrow row (#8961): the computer stays on the hover
                    const marks = []; /* one chip a row at most (Goal #79, #9730): the first of Active now, Archived (an archived board stays in Teams, marked), Board; a folder that already says it (Archived, Teams) leaves its own word off */ const word = s.run_state || (s.active ? 'Active now' : (s.archived && key !== 'chats-archived') ? 'Archived' : (group && key !== 'chats-group') ? 'Board' : ''); if (word) marks.push(DT.tag(word)); if (word && word !== 'Board') b.setAttribute('aria-label', `${b.getAttribute('aria-label')}, ${word.toLowerCase()}`); /* the chip beside the button is its state: the name ends with it, as the phone row's does (#9747; a board's own name already says Board) */
                    const taskLine = group ? '' : taskText(s.current_task), shownHit = group ? teamLine(s) : snippet(s) || taskLine; const hit = shownHit ? DT.el('span', group ? 'dt-team-line' : shownHit === taskLine ? 'dt-title-snippet dt-title-task' : 'dt-title-snippet') : null; if (hit) { hit.textContent = shownHit; DT.tipIf(hit, shownHit, () => hit.scrollWidth > hit.clientWidth); } /* a search's hit: one line of the chat around the matched words (#10137) */
                    const cardRow = key === 'chats-starred' && !group; /* the Starred folder's chat rows read as the approved folder draws them: who and team, then the chat (#19841) */
                    if (!marks.length && !hit && !cardRow) return b; const w = DT.el('span', cardRow ? 'dt-title-cell inbox-chat-item' : 'dt-title-cell'); if (cardRow) { const t = teamOfChat(s), l = DT.el('span', 'inbox-chat-who', who); if (t && t.name) l.append(DT.el('span', 'inbox-saved-team', t.name)); w.append(l); } w.append(b, ...marks, ...(hit ? [hit] : [])); return w; } },
                ...(key === 'chats-group' || key === 'chats-starred' ? [] : [{ key: 'agent', label: 'Agent', width: '12rem', dropAt: 36, cell: s => agentLabel(s) }]),
                ...(key === 'chats-group' || key === 'chats-starred' || !manyTeams() ? [] : [{ key: 'team', label: 'Team', width: '9rem', dropAt: 36, cell: s => { const t = teamOfChat(s); if (!t) return ''; const w = DT.el('span', 'dt-team'), dot = DT.el('i', 'dt-team-dot'); if (t.color) dot.style.setProperty('--team-accent', t.color); dot.setAttribute('aria-hidden', 'true'); w.append(dot, t.name); return w; } }]), // two or more teams: which team each chat's agent is on (#10134)
                ...serverColumns().map(c => ({ ...c, line: undefined, sort: false, width: '7rem', dropAt: 52 })),
                { key: 'flags', label: 'Star, archive and continue', hideLabel: true, width: key === 'chats-group' ? '11rem' : '8.5rem', dropAt: 36, /* the three icon buttons (star, archive, continue) are about 100 px and the cell has its padding: at 6.5 rem the third was cut by the cell's edge (#10523; at 5 rem the second was, #9458) */ cell: (s, _c, row) => {
                    if (isCloud() || (s.server && s.server !== 'local') || s.openAgent || s.run_state) return ''; // a row with no chat has nothing to star or archive here
                    const w = DT.el('span', 'dt-chat-flags');
                    const teamButtons = g => { // a team's row: Restore team once archived, else the row's ⋯ menu as the mock draws it (#21850, #21915)
                        // an archived team's row has the same ⋯ menu: Restore team and Open team (#21924)
                        return [DT.rowMore(teamActions(g, ctx), name(g) || 'team')];
                    };
                    // icon buttons that show on the row's hover or focus (the star stays drawn when set); a phone has them in the opened chat
                    const flag = (key, on, icon, label, pressed) => { const b = DT.el('button', `dt-flag${key === 'starred' && on ? ' dt-flag-on' : ''}${key === 'starred' && on && folderKey === 'chats-starred' ? ' inbox-folder-star' : ''}`); b.type = 'button'; b.title = label; b.dataset.sid = s.session_id; b.dataset.flag = key; b.setAttribute('aria-label', `${label}: ${name(s) || historyLabel(s)}`); if (pressed) b.setAttribute('aria-pressed', String(!!on)); const i = DT.el('span', 'material-icons', icon); i.setAttribute('aria-hidden', 'true'); b.append(i); b.addEventListener('click', (e) => { e.stopPropagation(); const cur = row.r, who = name(cur) || historyLabel(cur); setFlag(cur, key, !on, row.cfg.reuse.env.after, key === 'starred' ? (on ? `Star removed: ${who}` : `Starred: ${who}`) : (on ? `Unarchived: ${who}` : `Archived: ${who}`)); }); return b; };
                    w.append(flag('starred', s.starred, 'star', s.starred ? 'Unstar' : 'Star', false), ...(isGroup(s) ? teamButtons(s) : [flag('archived', s.archived, s.archived ? 'unarchive' : 'archive', s.archived ? 'Unarchive' : 'Archive', false)]));
                    if (!isGroup(s) && s.session_id) { // Continue this chat: the chat opens and the Resume dialog asks where it goes on (#10400)
                        const c = DT.el('button', 'dt-flag'); c.type = 'button'; c.title = 'Continue this chat'; c.setAttribute('aria-label', `Continue this chat: ${name(s) || historyLabel(s)}`);
                        const i = DT.el('span', 'material-icons', 'play_arrow'); i.setAttribute('aria-hidden', 'true'); c.append(i);
                        c.addEventListener('click', e => { e.stopPropagation(); Promise.resolve(window.selectHistorySession?.(row.r.session_id)).then(() => document.getElementById('btn-resume-session')?.click()); }); // the chat page's own Continue button: the one way to the Resume dialog
                        w.append(c);
                    }
                    return w; } },
                ...(key === 'chats-group' ? [] : [{ key: 'when', label: 'When', tone: 'tertiary', align: 'end', width: '10rem', cell: s => DT.timeCell(stampOf(s)) }]), // a team's day is in its line (the mock) // last, after the star and archive buttons: the time is the right-most thing on a chat row (task #24638)
            ] }); ctx.selection?.(chatState.selected.size ? table.bar : null);
            table.el.classList.add('dt-chat-rows'); // the Inbox's row look on a chat row: no field labels, actions on the hover (data_table_modes.css, task #24534)
            if (key === 'chats-group') table.el.classList.add('teams-table'); // the Archived teams heading's own look (data_table_goals.css)
            if (q) { const wrap = DT.el('div'), cue = DT.el('p', 'group-table-note chat-search-filter'); cue.append(document.createTextNode(`Filtered by “${q}” · `)); const clear = DT.el('button', 'btn-link', 'Clear'); clear.type = 'button'; clear.addEventListener('click', () => ctx.clearSearch?.()); cue.append(clear, document.createTextNode('. Sidebar counts include all chats.')); wrap.append(cue, table.el); return wrap; }
            return table.el; } };
}

let tally = { all: 0, active: 0, archived: 0 };
/** How many teams the Teams folder holds, all, live and archived: its pills' numbers (task #22530). */
export const teamTally = () => tally;
/** Which teams the Teams folder lists: 'all', 'active' or 'archived'. */
export const teamsShowNow = () => TL.teamsShow();
/** A phone's Teams head and its Search button (teams_list.js). */
export const teamsPhoneHead = (count, onNew) => TL.phoneHead(count, onNew), teamsFindButton = () => TL.findButton();
/** The Teams folder (task #22530, team mock v4 "0. Teams list"): the same read as the chat folders, drawn as the shared rows of teams_list.js, the pills picking all, the live or the archived teams. */
function teamsFolder(spec, ctx) {
    const all = spec.rows.filter(isGroup).map(s => ({ key: teamKey(s), board: groupKey(s), name: name(s) || 'Board', host: multipleServers() && s.server && s.server !== 'local' ? serverLabel(s.server) : '', archived: teamArchived(s), archivedAt: AT.archivedAt(teamKey(s)),
        stamp: stampOf(s), starred: !!s.starred, open: () => ctx.open(s), star: on => setChatFlag(s.session_id, 'starred', on, s.server).then(ok => { if (ok) ctx.after?.(); }), actions: teamActions(s, ctx) }));
    tally = { all: all.length, active: all.filter(t => !t.archived).length, archived: all.filter(t => t.archived).length };
    const pick = TL.teamsShow(), shown = all.filter(t => pick === 'all' || (pick === 'archived') === t.archived), phone = !!window.matchMedia?.('(max-width: 767px)').matches;
    return { ...spec, rows: shown, count: phone ? tally.active : null, // a phone's head says the live teams (the mock's "Teams 4"); a computer's says none, its pills do
        empty: all.length && !shown.length ? { line: pick === 'archived' ? 'No archived teams.' : 'No active teams.' } : spec.empty,
        signature: `${spec.signature}|${TL.teamsSignature(shown)}|${!!spec.more}|${spec.more?.busy}`,
        node: () => { const w = TL.teamsNode(shown, ctx); if (spec.more) { const b = DT.el('button', 'btn btn-small tl-load', 'Load more'); b.type = 'button'; b.disabled = !!spec.more.busy; b.addEventListener('click', () => spec.more.run()); w.append(b); } return w; } };
}

/** The table spec of a chat folder. The Starred folder has a second part, its starred artifacts (#10258): unfiltered only (a search or Filters narrow the chats, and the artifacts part is the whole folder's). */
export function chatsSpec(key, ctx) {
    const spec = chatFolderSpec(key, ctx);
    if (spec && key === 'chats-group') return teamsFolder(spec, ctx);
    if (spec && key === 'chats' && spec.rows.length && !(ctx.query || '').trim() && !Object.keys(ctx.params || {}).length) { // the offer stays reachable above a list that has chats (#11970); an empty list says it in its own words
        const banner = CI.importBanner(() => { for (const ms of [0, 4000, 10000]) setTimeout(() => { resetChatLists(); loadChatCounts(ctx.redraw); }, ms); }), listNode = spec.node;
        if (banner) return { ...spec, node: () => { const wrap = DT.el('div', 'inbox-chats-import'); wrap.append(banner(), listNode()); return wrap; } };
    }
    if (!spec || key !== 'chats-starred' || (ctx.query || '').trim() || Object.keys(ctx.params || {}).length) return spec;
    SA.ensureStarredArtifacts(() => { ctx.redraw?.(); ctx.nav?.(); }); // the page and the folder's number beside it
    const chatsNode = spec.node;
    const alone = !spec.rows.length && SA.hasStarredArtifacts(); // starred artifacts and no starred chat: the page is the artifacts, not the chats' empty line
    const arts = SA.starredArtifactCount(); // the header counts what the page lists: the chats read (or the counts, when more) and the starred artifacts (#10485)
    return { ...spec, count: spec.count == null || arts == null ? null : (arts ? `${arts} artifact${arts === 1 ? '' : 's'} \u00b7 ${spec.count} chat${spec.count === 1 ? '' : 's'}` : spec.count), signature: spec.signature + SA.starredArtifactsSignature(), ...(alone ? { empty: undefined } : {}),
        node: () => {
            const wrap = DT.el('div', 'inbox-starred-folder');
            const part = SA.starredArtifactsSection();
            if (part) wrap.append(part); // the artifacts first, then the chats, each under its own head, as the approved folder draws it (#19833)
            if (part && spec.rows.length) { const head = DT.el('h3', 'inbox-chats-head', 'Starred chats'); head.append(DT.el('span', 'inbox-chats-head-note', `${spec.rows.length} conversation${spec.rows.length === 1 ? '' : 's'}`)); wrap.append(head); }
            if (spec.rows.length || !SA.hasStarredArtifacts()) wrap.append(chatsNode()); // with no starred chat, the artifacts stand alone; with nothing at all, the chat table says "Nothing starred yet"
            return wrap;
        } };
}

/** A confirmed stop changes Active now immediately, including its unread badge, without waiting for the Inbox poll. */
export function chatsStopped(redraw) {
    lastRecount = 0;
    resetChatLists('chats-active');
    return loadChatCounts(redraw);
}
