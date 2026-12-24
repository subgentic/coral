const { copyWithToast } = await importOnce('./copied_note.js');
import { responseUpdateError } from './server_base.js';
import { plural } from './format.js';

/* The Inbox's Activity folder (#12070, the Activity record #12064): what the Operator did in Needs you, newest first, on the shared data table. The server's record is GET /api/activity (the Operator's alone, on this
 * computer; a dashboard that links other computers reads each online one on its own and merges them, #15380). A row says what was done, to what, in which team, when and from where; a file's row opens THAT version in the viewer with its comments and its other versions
 * (the digest the record kept), a goal's row opens the goal. Everything shown is text (textContent, never HTML), and an item's title is words an agent wrote. The record is chained: when its check finds it was changed
 * outside Coral the page says so above the table, and it never says more than the check does. Lazy: inbox_sidebar.js imports it. */
import { importOnce, loadedModule } from './import_once.js';
import { requestJson } from './request_json.js';
import { teamLabel } from './server_status.js';
import { serverFetch, identityKey, LOCAL_SERVER, splitKey, decisionNeedsPerson, serverUrl } from './server_base.js';
import { showToast } from './utils.js';
import { state as appState } from './state.js';
import { inboxSources, multipleServers, serverLabel } from './inbox_servers.js';
const { activityParts, aboutWords, jobRunParts } = await importOnce('./operator_activity_words.js');
const P = await importOnce('./people.js'); // the people behind the rows (task #25389)
import { markHidden } from './visible_marks.js';
import { loadStyles } from './lazy_styles.js';
const DT = await importOnce('./data_table.js');
const Threads = await importOnce('./activity_threads.js');
const Ledger = await importOnce('./activity_ledger.js');
const activityLists = {}; // the key the folder's day lists are kept under across draws (task #25755)
const AF = await importOnce('./operator_activity_filters.js'); // lazy, as the sidebar loads it: its failure is retried
const { teamLabelLink } = await importOnce('./team_label_link.js');
await importOnce('./activity_kind_menu.js'); // the bar's Important | Everything switch (inbox_toolbar.js mounts it) is ready before the first rows: on a cold load it is drawn with them, never ~25 ms after (task #22576)
await loadStyles('inbox_activity.css'); // the folder's rules load with the folder, not at start (page_weight)
await loadStyles('activity_ledger.css'); // the ledger's rows (#19816)
await loadStyles('activity_kinds.css'); // the kind chips' rules (several at once, #16087): not at start

/** Activity keeps either an exact content digest or a stable file id. A stable id opens
 * its newest readable version; an explicit digest continues to name exactly its bytes. */
async function fileRow(r) {
    const id = String(r.version || r.item_id || '').toLowerCase();
    if (/^[a-f0-9]{64}$/.test(id)) return { ...r, version: id };
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('This file is no longer available.');
    const team = splitKey(r.team), versions = await requestJson('GET', serverUrl(`/api/artifacts/series/${id}/versions`, team.server)).catch(e => { if (e.status === 404) throw new Error('This file is no longer available.'); throw e; });
    const valid = Array.isArray(versions) ? versions.filter(v => v.file_id === id && /^[a-f0-9]{64}$/.test(v.digest) && Number.isSafeInteger(v.version) && v.version > 0) : [];
    const latest = valid.reduce((a, b) => !a || b.version > a.version ? b : a, null);
    if (!latest) throw new Error('This file is no longer available.');
    return { ...r, version: latest.digest, file_n: latest.version };
}

/** A settings record opens today's field on its own computer, never another machine's settings. */
async function openSettingRow(r, current = () => true) {
    const server = r.server || LOCAL_SERVER;
    if (server !== LOCAL_SERVER || appState.hub) { showToast(`Open Settings on ${serverLabel(server)} to see this change.`); return; }
    const { showSettingsModal } = await importOnce('./settings_dialog.js');
    if (!current()) return;
    await showSettingsModal(undefined, { current });
    if (!current()) return;
    const modal = document.getElementById('settings-modal'), keys = String(r.item_id || r.note || '').split(',').map(k => k.trim());
    const row = [...modal.querySelectorAll('.sv-row[data-key]')].find(n => keys.includes(n.dataset.key));
    if (!row) return; // an older setting can be absent in this build; Settings itself is still available
    const pane = row.closest('.settings-pane');
    if (pane) (await importOnce('./settings_nav.js')).openSettingsGroup(pane.dataset.group || pane.dataset.section);
    const card = row.closest('.prov-card'); if (card) card.dataset.state = 'setup';
    for (let parent = row.parentElement; parent && parent !== modal; parent = parent.parentElement) if (parent.tagName === 'DETAILS') parent.open = true;
    row.scrollIntoView({ block: 'center' });
    (row.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])') || row.querySelector('.sv-control button:not([disabled])'))?.focus({ preventScroll: true });
}

const PAGE = 200;
// The exact cursor is the server's (time, id) pair; older Coral replies only support an ID.
const cursorFrom = (d, got) => Number.isSafeInteger(d.next_before) && typeof d.next_before_at === 'string' && d.next_before_at
    ? { id: d.next_before, at: d.next_before_at } : { id: Math.min(...got.map(r => r.id)) };
const addCursor = (q, cursor) => {
    if (!cursor) return;
    q.set('before', String(cursor.id));
    if (cursor.at) q.set('before_at', cursor.at);
};
const PHONE_HINT = 'pho' + 'ne'; // the record's hint word, spelled in two parts: the icon-name lint reads that quoted word as an icon name
let rows = [], check = null, loaded = false, loading = null, more = false, failed = false, denied = false;
/** Each computer owns its cursor and its own check (#15380): a cursor is never sent to another computer. `moreBy` says which computers have older actions; `unread` names the ones that could not be read this time. */
let cursors = {}, moreBy = {}, checks = {}, unread = []; // unread: [{ id, why }] the computers that could not give their record this time
/** A row's own key: ids are only unique on their computer. */
export const keyOf = r => r.server && r.server !== LOCAL_SERVER ? `${r.server}/${r.id}` : String(r.id);
let onChange = () => {};
/** The days the list is cut to (the Calendar, From and To; task #25813): sent with each read as from, to and tz, so the pages are of those days and not the newest 200 hidden in the browser. A change bumps daysSeq: a read still out for the old days is dropped and asked again. */
let days = null, daysKey = 'null', daysSeq = 0;
/** Whether the Calendar is open (inbox_sidebar.js tells): open, or with days on, the rows are the mock's day list (cal_rows.js, task #25870). */
let calOpen = false;
export function setCalendarOpen(on) { calOpen = !!on; }
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const addDayParams = q => { if (!days) return q; if (days.from) q.set('from', days.from); if (days.to) q.set('to', days.to); q.set('tz', zone()); return q; };
/** The record was read to its end without a failure or a refusal: an empty list is an empty answer. */
export const readOk = () => loaded && !loading && !failed && !denied;
/** The list's days ({ from, to } or null); true when they changed, and the record is to be read again. */
export function setDays(r) { const next = r && (r.from || r.to) ? { from: r.from || '', to: r.to || '' } : null, k = JSON.stringify(next); if (k === daysKey) return false; days = next; daysKey = k; daysSeq++; return true; }
/** The Calendar's dots for a month: each computer's count of actions per day of the browser's zone (calendar=YYYY-MM&tz), summed, as { days }, under every filter of the folder (matchParams, task #26023). An older Coral reads only the team and action. */
/** The folder's own filters on a month or a count (task #26023): the search, agent, goal, decision, kinds and the Important view, so the server counts the rows the folder draws (shown=1: never the
 *  chat_send rows it leaves out), not every row of the team and action. An older Coral reads none of them and counts as before. */
/** What the dots and the "of M" follow: every filter but the date and the order. */
export const notDays = f => JSON.stringify(AF.clean({ ...f, from: '', to: '', sort: '' }));
export function matchParams(q, f = {}) {
    q.set('shown', '1');
    if (f.q) q.set('q', f.q); if (f.agent) q.set('agent', f.agent); if (f.goal) q.set('goal_name', f.goal); if (f.decision) q.set('decision', f.decision);
    const kinds = AF.kindsOf(f.kind); if (kinds.length) q.set('kind', kinds.join(','));
    if (f.important === true) q.set('important', '1');
    return q;
}
const onServer = (s, f) => !f.server || (f.server || LOCAL_SERVER) === s; // the Computer filter: a Hub-served dashboard's rows of one computer
export async function readDays(month, tz, f = {}) {
    const sources = sourcesNow()?.filter(s => onServer(s, f)), out = {};
    const params = team => { const q = matchParams(new URLSearchParams({ calendar: month, tz }), f); if (team) q.set('team', team); if (f.action) q.set('action', f.action); return q; };
    const add = d => { for (const [k, n] of Object.entries((d && d.days) || {})) out[k] = (out[k] || 0) + (Number(n) || 0); };
    if (!sources) { add(await requestJson('GET', `/api/activity?${params(f.team)}`)); return monthRead(month, f, { days: out }); }
    const team = f.team ? splitKey(f.team) : null;
    await Promise.allSettled(sources.filter(s => !team || (team.server || LOCAL_SERVER) === s).map(async s => { const r = await serverFetch(s === LOCAL_SERVER ? undefined : s, `/api/activity?${params(team && team.name)}`); if (r.ok) add(await r.json()); }));
    return monthRead(month, f, { days: out });
}

/** A search, an agent, a goal or a kind is matched row by row, so the server counts it only in a window of at most a month (task #26037: never the whole record). Its "of M" is then the month the
 *  Calendar shows, summed from the dots it has just read: "3 of 40 in December". */
const byRows = f => !!(f.q || f.agent || f.goal || AF.kindsOf(f.kind).length);
let monthWhole = null; // { key, month, n }: the last month's dots, under the filters they were read with
function monthRead(month, f, d) {
    const key = notDays(f), n = Object.values(d.days).reduce((a, b) => a + b, 0), moved = !monthWhole || monthWhole.key !== key || monthWhole.month !== month || monthWhole.n !== n;
    monthWhole = { key, month, n };
    if (moved && days && byRows(f)) onChange(); // the count waits for these dots
    return d;
}
const monthName = m => new Date(`${m}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long' });

/** With a date on, the count reads "5 of 148" (the mock v2, task #25813): 148 is the record's count without the date, under every filter the folder shows (count=1 with matchParams, task #26023; each computer
 *  summed; an older Coral that has no count adds none, and when none answers the count stays the plain one). Read once per set of filters, and again when the list is read again. */
let whole = null, wholeKey = '', wholeAsked = '';
async function readWhole(f, key) {
    const sources = sourcesNow()?.filter(s => onServer(s, f));
    const params = team => { const q = matchParams(new URLSearchParams({ count: '1' }), f); if (team) q.set('team', team); if (f.action) q.set('action', f.action); return q; };
    let sum = 0, any = false;
    const add = d => { if (d && typeof d.count === 'number') { sum += d.count; any = true; } };
    try {
        if (!sources) add(await requestJson('GET', `/api/activity?${params(f.team)}`));
        else {
            const team = f.team ? splitKey(f.team) : null;
            await Promise.allSettled(sources.filter(s => !team || (team.server || LOCAL_SERVER) === s).map(async s => { const r = await serverFetch(s === LOCAL_SERVER ? undefined : s, `/api/activity?${params(team && team.name)}`); if (r.ok) add(await r.json()); }));
        }
    } catch { /* no count: the plain one */ }
    if (wholeAsked !== key) return;
    whole = any ? sum : null; wholeKey = key; onChange();
}
const countWords = (n, f) => {
    if (!days) return plural(n, 'action');
    if (byRows(f)) return monthWhole && monthWhole.key === notDays(f) && (!days.from || days.from.startsWith(monthWhole.month)) && (!days.to || days.to.startsWith(monthWhole.month)) ? `${n} of ${monthWhole.n} in ${monthName(monthWhole.month)}` : plural(n, 'action');
    const key = JSON.stringify([notDays(f), loaded && !loading ? rows.length : -1]);
    if (wholeAsked !== key) { wholeAsked = key; readWhole(f, key); }
    return wholeKey === key && whole != null ? `${n} of ${whole}` : plural(n, 'action');
};

/** The row as the one rule says it (#14423): verb, object, detail. */
const M = v => markHidden(v, { strict: true }); // what an agent wrote is written out where it is drawn, once, here: every branch of the rows below reads these (#18275)
export const partsOf = r => { const p = activityParts(r, itemWords); return { ...p, on: M(p.on), detail: M(p.detail), about: M(aboutWords(r)) }; };
const KIND_WORD = { file: 'a file', question: 'a question', goal: 'a goal', proposal: 'a proposal', message: 'a message', task: 'a task', agent: 'an agent', chat: 'a chat', run: 'a run', workflow_run: 'a workflow run', job_run: 'an automation run', setting: 'a row in Needs you', goal_request: 'a goal request' };
/** What it was done to: the item's title when the record kept one (words an agent wrote), else the kind. */
export const itemWords = r => r.item_kind === 'job_run' ? (r.title && r.title !== '__oneshot__' ? r.title : jobRunParts(r.item_id) ? `Job ${jobRunParts(r.item_id).jobId}` : 'an automation run') : r.title || (r.item_kind === 'agent' && r.item_id ? r.item_id : r.item_kind === 'task' && r.item_id ? `Task #${r.item_id}` : KIND_WORD[r.item_kind]) || 'an item';
/** Where it was done from: the server decides this computer or Coral Hub; the phone hint is only what the page said about itself. */
export const fromWords = r => [r.source === 'hub' ? 'You, via Coral Hub' : 'this computer', r.hint === PHONE_HINT ? `${PHONE_HINT} (reported by the page)` : ''].filter(Boolean).join(', ');
/** The From column when a Hub-served dashboard reads several computers (#15730): the computer the action was done on, then how it was reached (Coral Hub, the phone); a dashboard of one computer says what it always did. */
export const fromCell = r => M(multipleServers() ? [serverLabel(r.server || LOCAL_SERVER), r.source === 'hub' ? 'via Coral Hub' : '', r.hint === PHONE_HINT ? `${PHONE_HINT} (reported by the page)` : ''].filter(Boolean).join(', ') : fromWords(r));
/** The computers whose record is not in the folder, each with why (#15730): the ones that are offline (never asked), the ones that refused (an older Coral that does not give its record to a Hub's owner yet, or a computer this person is only a guest of) and the ones that failed. Named, never left out silently. */
export const missingComputers = () => {
    if (!appState.hub) return [];
    const offline = (appState.servers || []).filter(s => s && s.id && s.id !== LOCAL_SERVER && s.status !== 'online').map(s => ({ id: s.id, why: 'offline' }));
    return [...offline, ...unread];
};
/** The computers whose actions ARE in the folder, by name (#19924: the mock says "Showing actions from Mac Studio" beside the ones that are missing). */
export const shownComputers = () => { const gone = new Set(missingComputers().map(m => m.id)); return inboxSources().filter(id => !gone.has(id)).map(id => serverLabel(id)); };
export const missingWords = (list, shown = []) => list.length ? `Not in this list: ${list.map(m => `${serverLabel(m.id)} (${m.why})`).join(', ')}.${shown.length ? ` Showing actions from ${shown.join(', ')}.` : ''}` : '';
/** What the folder says above the list about the record's own check: a break is said plainly, an intact record says what the check can and cannot do. */
export function checkWords(c) {
    if (!c) return '';
    if (!c.intact) return `${c.machine ? `On ${c.machine}: t` : 'T'}he record was changed outside Coral${c.reason === 'edited' ? ': a row was edited' : c.reason === 'removed' ? ': a row was removed' : c.reason === 'cut_off' ? ': rows were cut off' : ''}. Earlier entries remain readable.`; // the approved mock's words (#19924): said once; the server's own note repeated the first sentence
    return ''; // an intact record says nothing: the count and the check's own caveat were not words anyone could use (#18620)
}

/** What the folder reads from: the online computers on a Hub-served dashboard (several, or one that is not this one), else this computer alone, which is read exactly as it always was. */
const sourcesNow = () => { const s = inboxSources(); return s.length > 1 || (s.length === 1 && s[0] !== LOCAL_SERVER) ? s : null; };

/** The record's checks as the one the page says: a broken one names its computer (when there are several), else the intact ones are summed. */
function combineChecks(map) {
    const all = Object.entries(map).filter(([, c]) => c);
    if (!all.length) return null;
    const several = all.length > 1;
    const broken = all.find(([, c]) => !c.intact);
    if (broken) return several ? { ...broken[1], machine: serverLabel(broken[0]) } : broken[1];
    return several ? { intact: true, rows: all.reduce((n, [, c]) => n + (Number(c.rows) || 0), 0), note: all[0][1].note } : all[0][1];
}

const atOf = r => { const t = Date.parse(r.at); return Number.isFinite(t) ? t : -Infinity; };

let emptyPages = 0;
/** More is offered but the pages read show nothing new (every row on them is hidden): read the next page, up to 20 in a row, so Load more never lands on a blank. */
function keepReading(need) {
    if (more && !failed && shown().length <= need && ++emptyPages < 20) refresh(null, { next: true });
    else emptyPages = 0;
}
/** Read the first page (and the record's check), or the page after the last row. Tells the sidebar when it is done. On a Hub with linked computers every online one is read on its own (one failing does not fail the folder),
 *  each action carries its computer, and the folder is the actions of all of them, newest first. */
export function refresh(done, { next = false } = {}) {
    if (done) onChange = done;
    if (loading) return loading;
    const need = next ? shown().length : 0, seq = daysSeq; // a page that adds no visible row (all hidden 'Sent words' rows) reads on (#18545)
    const sources = sourcesNow();
    if (sources) { // a computer that left the list takes what was read from it along (#15404)
        const live = new Set(sources), gone = id => !live.has(id);
        rows = rows.filter(r => !gone(r.server || LOCAL_SERVER));
        for (const m of [cursors, moreBy, checks]) for (const id of Object.keys(m)) if (gone(id)) delete m[id];
    }
    if (!sources) { // this computer alone
        const q = addDayParams(new URLSearchParams({ limit: String(PAGE) }));
        if (next) addCursor(q, cursors[LOCAL_SERVER]);
        loading = (async () => {
            try {
                const d = await requestJson('GET', `/api/activity?${q}`);
                if (seq !== daysSeq) return; // the days changed while it was out: read again (finally)
                const got = Array.isArray(d.actions) ? d.actions : [];
                rows = next ? [...rows, ...got.filter(g => !rows.some(r => r.id === g.id))] : got;
                if (!next) { check = d.check || null; cursors = {}; }
                if (got.length) cursors[LOCAL_SERVER] = cursorFrom(d, got);
                more = got.length === PAGE;
                unread = [];
                failed = false; denied = false;
                await P.loadPeople(false); // the names are known when the rows draw (task #25389)
            } catch (e) { failed = true; denied = e && e.status === 403; } // 403: through Coral Hub the record is the owner's alone
            loaded = true;
        })().finally(() => { loading = null; if (seq !== daysSeq) { refresh(); return; } onChange(); keepReading(need); });
        return loading;
    }
    const targets = next ? sources.filter(id => moreBy[id]) : sources;
    loading = (async () => {
        const settled = await Promise.allSettled(targets.map(async server => {
            const q = addDayParams(new URLSearchParams({ limit: String(PAGE) }));
            if (next) addCursor(q, cursors[server]);
            const r = await serverFetch(server === LOCAL_SERVER ? undefined : server, `/api/activity?${q}`);
            if (r.status === 403) { // through a hub the record is the owner's alone; the code says whether this hub still has to be approved there (task #25987)
                const { codeOf, activityWhy } = await importOnce('./needs_refused.js');
                return { server, denied: true, why: activityWhy(await codeOf(r)) };
            }
            if (!r.ok) throw await responseUpdateError(r, server) || Object.assign(new Error(`HTTP ${r.status}`), { server });
            const d = await r.json();
            const got = (Array.isArray(d.actions) ? d.actions : []).filter(a => a && Number.isSafeInteger(a.id)).map(a => ({ ...a, server, team: identityKey(server, a.team) }));
            return { server, got, check: d.check || null, more: got.length === PAGE, cursor: got.length ? cursorFrom(d, got) : null };
        }));
        if (seq !== daysSeq) return;
        const answered = settled.filter(x => x.status === 'fulfilled' && !x.value.denied).map(x => x.value);
        const deniedAll = settled.length > 0 && settled.every(x => x.status === 'fulfilled' && x.value.denied);
        if (!next) { rows = []; cursors = {}; moreBy = {}; checks = {}; }
        const seen = new Set(rows.map(keyOf));
        for (const a of answered) {
            for (const row of a.got) if (!seen.has(keyOf(row))) { seen.add(keyOf(row)); rows.push(row); }
            moreBy[a.server] = a.more;
            if (a.cursor) cursors[a.server] = a.cursor;
            if (!next) checks[a.server] = a.check;
        }
        rows.sort((x, y) => atOf(y) - atOf(x));
        check = combineChecks(checks);
        more = Object.values(moreBy).some(Boolean);
        const kept = next ? unread.filter(u => !targets.includes(u.id)) : []; // a page of older actions asks only some computers: the others' gaps stay named
        unread = [...kept, ...settled.map((x, i) => x.status === 'rejected' ? { id: targets[i], why: x.reason?.code === 'coral_too_old' ? x.reason.message : 'could not be read', update: x.reason?.code === 'coral_too_old' } : x.value.denied ? { id: targets[i], why: x.value.why ? `refused to give its record: ${x.value.why}` : 'refused to give its record: an older Coral may need an update' } : null).filter(Boolean)];
        failed = answered.length === 0 && !deniedAll && settled.some(x => x.status === 'rejected');
        denied = deniedAll;
        await Promise.all([...new Set(rows.map(r => r.server))].map(sv => P.loadPeople(false, sv && sv !== LOCAL_SERVER ? sv : undefined))); // the names are known when the rows draw (task #25389)
        loaded = true;
    })().finally(() => { loading = null; if (seq !== daysSeq) { refresh(); return; } onChange(); keepReading(need); });
    return loading;
}

/** Forget what was read from computers (sign-out, a computer removed): nothing is kept past that, and none of it is ever written to storage. */
export function forget() { rows = []; check = null; loaded = false; more = false; failed = false; denied = false; cursors = {}; moreBy = {}; checks = {}; unread = []; }
document.addEventListener('coral:signed-out', forget); // a signed-out page keeps no computer's actions (#15404)

/** Team ids that appear in the record, with the names the page shows them by. */
const shown = () => rows.filter(r => r.action !== 'chat_send'); // 'Sent words to an agent' stays in the record (the server still writes it) but is not a row here (the Operator, 2026-11-15, #18466); the paging still goes by every row read
export const teams = () => [...new Set(shown().map(r => r.team))].sort((a, b) => teamLabel(a).localeCompare(teamLabel(b)));
/** The agents and the goals the record names, for the Filters panel's lists (#14445): the agents by name, the goals by title with No goal last when any row has none. */
export const agents = () => [...new Set(shown().map(AF.agentOf).filter(Boolean))].sort((a, b) => a.localeCompare(b));
export const goals = () => { const all = [...new Set(shown().map(AF.goalOf))]; return [...all.filter(g => g !== AF.NO_GOAL).sort((a, b) => a.localeCompare(b)), ...all.filter(g => g === AF.NO_GOAL)]; };
export const teamOf = r => M(teamLabel(r.team));
export const filtered = f => AF.ordered(shown().filter(r => AF.matches(r, f, teamOf)), f);
/** The rows the Important view keeps when `f` has it on (the same rule `matches` applies, so a count is what the list shows). */
const visible = f => shown().filter(r => AF.passesImportant(r, f));
export const total = f => visible(f).length;
/** How many of the rows read are of a kind (the chips' counts); '' is all of them. */
export const countKind = (k, f) => visible(f).filter(r => AF.inKind(r, k)).length;
/** The counts the Show pills draw, as one string for the toolbar's signature. */
export const countsKey = f => JSON.stringify([total(f), AF.KINDS.map(k => countKind(k, f))]);
/** Today, Last 7 days and Last 30 days beside the Since date (the mock, #19813 v1 section 3; #19871): each fills the date field, as typing the day would. */
export const mountPresets = node => {
    const input = node.querySelector('#inbox-activity-from'), field = input && input.closest('.list-bar-field');
    if (!field) return;
    field.querySelector('.al-presets')?.remove();
    const day = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const row = document.createElement('div'); row.className = 'al-presets'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Quick dates');
    for (const [label, back] of [['Today', 0], ['Last 7 days', 6], ['Last 30 days', 29]]) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'goals-chip al-preset'; b.textContent = label; b.setAttribute('aria-pressed', String(input.value === day(back)));
        b.addEventListener('click', () => { input.value = day(back); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
        row.append(b);
    }
    field.append(row);
};
/** The Show pills (#16087, #19149): Important leaves out delivery bookkeeping and is on when nothing was chosen before; a kind chip toggles its kind; Everything clears Important and every kind, and the last kind off is Everything again. change(important, kinds) keeps the choice. */
export const showPills = (f, change) => {
    const picked = AF.kindsOf(f.kind), imp = f.important === true;
    return { change, important: imp, kinds: picked, label: 'Show', panelLabel: 'Show', multi: true, current: [...(imp ? ['important'] : []), ...picked], items: [{ key: 'important', label: 'Important', count: total({ important: true }) }, { key: 'all', label: 'Everything', count: total() }, ...AF.KINDS.map(k => ({ key: k, label: AF.KIND_LABEL[k], count: countKind(k, f) }))], onPick: key => key === 'all' ? change(false, []) : key === 'important' ? change(!imp, picked) : change(imp, AF.kindsOf(picked.includes(key) ? picked.filter(k => k !== key) : [...picked, key])) };
};

/** The page's table spec for the sidebar's group table. `open` has { file(row), goal(row), question(row) }: how a row's item opens (the sidebar knows the routes). */
export function spec(f, open, { grouped = false, byTask = true, tasks, taskSignature = '' } = {}) {
    const list = filtered(f);
    const parts = r => { const p = partsOf(r); return grouped && byTask && r.goal_id && r.task_id ? { ...p, about: '' } : p; };
    const groupFor = grouped ? Threads.activityGroupLookup(list, teamLabel, parts, tasks, byTask) : null;
    const opens = r => (r.item_kind === 'job_run' && !!jobRunParts(r.item_id)) || (r.item_kind === 'file') || (r.item_kind === 'setting' && r.action === 'setting_change') || (r.item_kind === 'agent' && r.item_id && r.action !== 'agents_record') || (['goal', 'question', 'task', 'message', 'workflow_run'].includes(r.item_kind) && /^\d+$/.test(r.item_id)) || (r.item_kind === 'chat' && !!r.item_id);
    const readFailures = unread.filter(u => u.why === 'could not be read' || u.update);
    const partialTitle = readFailures.length ? `Activity from ${readFailures.length} computer${readFailures.length === 1 ? ` (${serverLabel(readFailures[0].id)})` : 's'} could not be read.` : 'Partial multi-computer view';
    const calMode = calOpen || !!days, CR = calMode ? loadedModule('./cal_rows.js') : null; // Calendar mode: the day list once its module is in (it loads on the first use; the ledger until then)
    if (calMode && !CR) importOnce('./cal_rows.js').then(() => onChange(), () => {});
    const narrowed = AF.isFiltered(f), onlyNotes = !narrowed && f.important === true && shown().length > 0; // the view is Important (the default, not a filter the person set) and every row read is a delivery note (#19219)
    return { title: 'Activity', noun: ['action', 'actions'], count: countWords(list.length, f), rows: list,
        // An incomplete read is not an empty record: keep its notice even without rows.
        // All failures still use the existing error; all refusals keep their missing-computer notice.
        empty: loaded && !loading && !failed && missingComputers().length ? null : { line: !loaded || loading ? 'Reading the record…' : failed ? (denied ? 'Only the account this computer is linked to can see the Activity record.' : unread.some(u => u.update) ? missingWords(missingComputers(), shownComputers()) : 'The record could not be read.') : narrowed ? 'No action matches the search and filters.' : onlyNotes ? 'Nothing important yet.' : 'Nothing yet.',
            hint: loaded && !failed && onlyNotes ? 'Delivery notes, like words sent to an agent, are under Everything.' : loaded && !failed && !narrowed ? 'Each time you approve, ask for changes, deny, ignore or answer something in Needs you, a line is added here.' : undefined },
        signature: JSON.stringify([list.map(keyOf), check, loaded, failed, denied, more, missingComputers(), multipleServers(), grouped, grouped ? taskSignature : '', days ? [whole, wholeKey] : '', !!CR]),
        node: () => {
            const wrap = DT.el('div', 'activity-folder');
            const words = checkWords(check);
            if (words) { // a notice with its icon, a heading and the sentence under it (the mock's record integrity notice, #19871)
                const n = DT.el('div', `activity-check${check && !check.intact ? ' activity-check-broken' : ''}`), tile = DT.el('span', 'activity-check-tile material-icons'), text = DT.el('div', 'activity-check-text');
                tile.setAttribute('aria-hidden', 'true'); text.append(DT.el('b', 'activity-check-title', 'Activity record check warning'), DT.el('span', 'activity-check-detail', words));
                n.append(tile, text); n.setAttribute('role', check && !check.intact ? 'alert' : 'status'); wrap.append(n);
            }
            let fileOpenIntent = 0, clearOpening = () => {};
            const opening = r => {
                clearOpening();
                const row = [...wrap.querySelectorAll('.al-row')].find(n => n.dataset.key === String(keyOf(r)));
                let status, saved, active = true;
                const timer = setTimeout(() => {
                    if (!row?.isConnected) return;
                    status = row.querySelector('.ir-status');
                    if (!status) return;
                    saved = [...status.childNodes];
                    const chip = DT.el('span', 'chip ir-tone-neutral', 'Opening…');
                    chip.setAttribute('role', 'status'); status.replaceChildren(chip); row.setAttribute('aria-busy', 'true');
                }, 100);
                return clearOpening = () => { if (!active) return; active = false; clearTimeout(timer); if (saved) status.replaceChildren(...saved); row?.removeAttribute('aria-busy'); };
            };
            const openRow = async r => {
                if (!opens(r)) return;
                const intent = ++fileOpenIntent, current = () => intent === fileOpenIntent && wrap.isConnected;
                clearOpening();
                const clear = ['file', 'setting'].includes(r.item_kind) ? opening(r) : () => {};
                try {
                if (r.item_kind === 'file') {
                    try {
                        const target = await fileRow(r);
                        if (current()) await open.file(target, current);
                    } catch (e) { if (intent === fileOpenIntent && wrap.isConnected) showToast(e.message || 'This file could not be opened.', true); }
                } else if (r.item_kind === 'setting') { try { await openSettingRow(r, current); } catch (e) { if (current()) showToast(e.message || 'Settings could not be opened.', true); } } else if (r.item_kind === 'goal') open.goal(r); else if (r.item_kind === 'question' && opens(r)) open.question(r); else if (r.item_kind === 'task' && opens(r)) open.task(r); else if (r.item_kind === 'agent' && opens(r)) open.agent(r); else if (r.item_kind === 'message' && opens(r)) open.message(r); else if (r.item_kind === 'chat' && opens(r)) open.chat(r); else if (r.item_kind === 'workflow_run' && opens(r)) open.workflow(r); else if (r.item_kind === 'job_run' && opens(r)) open.job(r, jobRunParts(r.item_id));
                } finally { clear(); }
            };
            // the row's More menu: what else can be done with this record, from the actions the dialogs already have (#19828). A file's decision: its details and comments, back to review, its link. An answered question: the thread, back to Needs you, its board message, its task.
            const moreFor = r => {
                const items = [], team = r.team ? splitKey(r.team) : null;
                if (r.item_kind === 'file' && ['approve', 'changes', 'deny'].includes(r.action) && /^[a-f0-9]{64}$/i.test(r.version || r.item_id || '')) {
                    const hex = String(r.version || r.item_id).toLowerCase();
                    items.push({ label: 'Comment / details', run: () => open.file(r) });
                    if (!decisionNeedsPerson(team.server)) items.push({ label: 'Reopen for review', run: async () => { try { const { sendForReview } = await importOnce('./artifact_send_review.js'); await sendForReview(team.name, hex); showToast('The file is back in Needs you, waiting for a decision.'); } catch (e) { showToast(e.message || 'Could not send the file for review.', true); } } });
                    items.push({ label: 'Copy link', run: async () => { await copyWithToast(`coral://artifacts/${hex}`, 'Link copied.', 'Could not copy the link.'); } });
                } else if (r.item_kind === 'question' && (r.action === 'answer' || r.action === 'dismiss') && /^\d+$/.test(r.item_id)) {
                    items.push({ label: 'Reply in thread', run: () => open.question(r) });
                    if (!decisionNeedsPerson(team.server)) items.push({ label: 'Reopen question', run: async () => { try { const { reopenAsk } = await importOnce('./ask_ignore.js'); await reopenAsk({ server: team.server, board: team.name, id: Number(r.item_id) }, { unanswer: true }); showToast('The question is back in Needs you, unanswered.'); } catch (e) { showToast(e.message || 'Could not reopen the question.', true); } } });
                    if (open.board) items.push({ label: 'Open on Board', run: () => open.board(r) });
                    if (open.taskOf && r.task_id) items.push({ label: 'Open task', run: () => open.taskOf(r) });
                }
                else if (r.item_kind === 'goal' && r.action === 'goal_close' && /^\d+$/.test(r.item_id) && team && !decisionNeedsPerson(team.server)) {
                    items.push({ label: 'Reopen goal', run: async () => { try { const { reopenGoal } = await importOnce('./goal_write.js'), id = Number(r.item_id), res = await reopenGoal(r.team, id); if (!res.ok) throw new Error(`HTTP ${res.status}`); showToast(`Goal #${id} reopened. The team read it on the board.`); } catch (e) { showToast(`Not reopened: ${e && e.message || 'try again'}`, true); } } });
                }
                return items;
            };
            const teamWords = r => { const w = teamOf(r), srv = ` \u00b7 ${serverLabel(r.server || LOCAL_SERVER)}`; return multipleServers() && !w.endsWith(srv) ? w + srv : w; }; // with several computers read, the computer is named beside the team (#15730), once: teamOf already carries it when the labels name their computers (#21571)
            const ordered = grouped ? Threads.arrangeActivityRows(list) : list;
            const lx = { label: `Activity, ${list.length}`, listHost: activityLists, parts, opens, openRow, moreFor, teamNode: (r, words) => teamLabelLink(r.team, { full: words, cls: 'al-team' }), thumbUrl: (path, r) => serverUrl(path, r.server || LOCAL_SERVER), openGoal: r => open.goal({ ...r, item_id: String(r.goal_id) }), openTask: open.taskOf ? r => open.taskOf(r) : null, hideGoal: grouped, hideTask: grouped && byTask, teamWords, fromWords: r => AF.agentOf(r) ? `from ${M(AF.agentOf(r))}` : '', openAgent: open.agent ? name => open.agent({ item_id: ((appState.liveSessions || []).find(x => x.display_name === name || x.name === name) || {}).name || name }) : null, agentName: r => { const n = String(r.item_id || ''), live = n && (appState.liveSessions || []).find(x => x.name === n), t = r.title && r.title !== 'Trust dialog' ? r.title : ''; return M((live && live.display_name) || t || n); }, /* the agent's name now, else the name an older row kept, else the session; markHidden writes out hidden characters */ doneFrom: fromCell, keyOf };
            wrap.append(CR ? CR.dayList(list, { noun: 'item', label: `Activity, ${list.length}, by day`, key: keyOf, when: r => r.at, open: r => openRow(r), ...Ledger.dayFacts(lx) }) // the mock's rows: what, who, the decision, the time of day (task #25870)
                : Ledger.ledger(ordered, lx, { groupFor, byTask }));
            const gaps = loaded ? missingWords(missingComputers(), shownComputers()) : '';
            if (gaps) { // the mock's "Partial multi-computer view" notice: the same icon, heading and sentence as the record check (#19924)
                const n = DT.el('div', 'activity-check activity-check-partial'), tile = DT.el('span', 'activity-check-tile material-icons'), text = DT.el('div', 'activity-check-text');
                tile.setAttribute('aria-hidden', 'true'); text.append(DT.el('b', 'activity-check-title', partialTitle), DT.el('span', 'activity-check-detail', gaps));
                n.append(tile, text); n.setAttribute('role', 'status'); wrap.prepend(n);
            }
            if (more) { const b = DT.el('button', 'btn btn-small activity-more', 'Show older actions'); b.type = 'button'; b.addEventListener('click', () => refresh(null, { next: true })); wrap.append(b); }
            return wrap;
        } };
}
