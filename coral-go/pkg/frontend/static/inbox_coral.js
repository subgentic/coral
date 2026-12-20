const { computerUpdateError } = await importOnce('./computer_update_error.js');
/* Coral's side of the shared Inbox (#5754): the adapter that gives inbox_panel.js its tasks, task text, reply and saved-message read from this Coral's own routes, and the one mounted panel
 * (the Inbox tab's "Tasks for you" and the "Read the whole message" control of a Saved for later item). The component itself is inbox_panel.js; Coral Hub mounts the same file with its own adapter. */
import { nativeSavedSourceAllowed } from './server_status.js';
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { makeLinkPolicy } from './safe_markdown.js';
import { openTask, taskHref } from './task_navigation.js';
import { cleanArtifactName } from './artifact_names.js';
import { onAccountForgotten } from './local_store.js';
import { loadSafeMarkdown } from './vendor_loader.js';
import { keyLabel, splitKey, pathId, serverFetch, boardFetch, identityKey, noteBoardLabels, isCloud, savedExpandOn, personalInboxSources, personalInboxAllowed, inboxReplyOn, nativeTasks } from './server_base.js';
import { setInboxCount } from './inbox_tab.js'; // the count on the Tasks tab
const { mountInbox, clearInboxDrafts, INBOX_CONTRACT } = await importOnce('./inbox_panel.js'); // the component (shared with the hub); this file is the one that is Coral's

const replyContexts = new Map();
const rememberReply = (project, task) => {
    const key = `${project}#${task.id}`;
    replyContexts.set(key, { project, status: task.status, parked_reason: task.parked_reason, parked_until: task.parked_until });
    if (replyContexts.size > 1000) replyContexts.delete(replyContexts.keys().next().value);
};

const TASK_PATH = '/api/board/tasks?';
const OPEN_STATUSES = ['pending', 'in_progress', 'review_pending', 'blocked'];
const FIELDS = 'id,board_id,board_label,title,priority,status,created_by,created_at,updated_at,revision,goal_id,goal_title,artifact_count'; // updated_at and revision are the change stamp the panel keeps a drawn task by (#5803)

async function json(resp, server) {
    let data = {};
    try { data = await resp.json(); } catch { /* no body */ }
    if (!resp.ok) throw computerUpdateError(server, resp.status, data) || new Error((data && typeof data.error === 'string' && data.error) || `HTTP ${resp.status}`);
    return data;
}

/** The local Inbox spans the same online registered machines as Saved and Teams.
 * IDs are only unique on their source machine; qualify the team before any row is opened. */
// An update time as a number, each text parsed once: a busy list sends the same times on every read (task #28161).
const times = new Map();
const timeOf = text => { let t = times.get(text); if (t === undefined) { const n = Date.parse(text); t = Number.isFinite(n) ? n : -Infinity; if (times.size >= 4096) times.clear(); times.set(text, t); } return t; };
async function inboxRows(path, field, personal = false, follow = 0) { // follow: how many more pages to read per computer while it sends a next_cursor (the goal reads, #22180)
    const servers = personal && isCloud() ? personalInboxSources().filter(s => personalInboxAllowed(s.id)).map(s => s.id) : [...(isCloud() ? [] : ['local']), ...new Set(state.hub ? (state.servers || []).filter(s => s.id && s.id !== 'local' && s.status === 'online').map(s => s.id) : [])];
    const results = await Promise.allSettled(servers.map(async server => {
        let data = await json(await serverFetch(server, path), server);
        if (personal && !Array.isArray(data[field])) throw new Error('The task list was not usable.');
        const rows = Array.isArray(data[field]) ? (personal ? data[field].slice(0, 100) : data[field].slice()) : [];
        const totals = data && data.state_counts && typeof data.state_counts === 'object' ? data.state_counts : null;
        let more = !!(data && data.next_cursor);
        for (let n = 0; more && n < follow; n++) { // one request at a time, each after the last answered
            data = await json(await serverFetch(server, `${path}&cursor=${encodeURIComponent(data.next_cursor)}`), server);
            if (Array.isArray(data[field])) rows.push(...data[field]);
            more = !!(data && data.next_cursor);
        }
        Object.defineProperties(rows, { totals: { value: totals }, more: { value: more } });
        noteBoardLabels(rows, 'board_id', server);
        const out = rows.filter(row => !personal || (validTask(row) && personalInboxAllowed(server))).map(row => ({ ...row, server, board_id: identityKey(server, row.board_id) }));
        return Object.defineProperties(out, { totals: { value: totals }, more: { value: rows.more } });
    }));
    const updates = results.filter(r => r.status === 'rejected' && r.reason?.code === 'coral_too_old').map(r => r.reason.message);
    const failed = results.some(result => result.status === 'rejected'); // a read that failed or was refused is told to the caller, which backs off (#13389)
    // Each source is ordered independently; merge by update time, not server order.
    const all = results.flatMap(result => result.status === 'fulfilled' ? result.value : []), at = new Map(all.map(row => [row, timeOf(row.updated_at)])); // each row's time looked up once, not on every comparison (task #28161)
    const merged = all.sort((a, b) => at.get(a) === at.get(b) ? 0 : at.get(b) - at.get(a));
    const sums = results.filter(r => r.status === 'fulfilled' && r.value.totals).map(r => r.value.totals);
    const totals = sums.length ? sums.reduce((all, t) => { for (const [k, n] of Object.entries(t)) all[k] = (all[k] || 0) + (Number(n) || 0); return all; }, {}) : null; // each computer's true count per state, added up
    const more = results.some(r => r.status === 'fulfilled' && r.value.more);
    const missed = new Set(servers.filter((_, i) => results[i].status === 'rejected')); // the computers that gave no answer: the goal reads keep their last rows and take the rest
    return Object.defineProperties(merged, { failed: { value: failed }, updates: { value: updates }, totals: { value: totals }, more: { value: more }, missed: { value: missed } });
}

/** Open goals from this Coral and its registered machines, preserving team identity. */
let goalsFailed = false, doneCapped = false, allCapped = false, goalUpdates = [], goalTotals = null, goalsMissed = new Set();
const GOAL_PAGES = 20; // 20 more pages of 100 open goals per computer at the most
export const goalsUpdateNote = () => goalUpdates.join('. ');
const DONE_PAGE = 100;
/** Whether a computer sent a whole page of finished goals: there may be newer ones that are not listed (#14613); the Done list then says it shows the first ones. */
export const doneGoalsCapped = (kind = 'done') => kind === 'all' ? allCapped : doneCapped;
export const goalsReadFailed = () => goalsFailed;
/** The computers the last goals read got no answer from (one refusing computer must not blank the others' goals, #22362). */
export const goalsUnanswered = () => goalsMissed;
/** ONE read of the goals per call, as Security's conditions on the goals reader pin (#13389: one request in flight, one per gap): the open goals, or, with `finished`, the goals that are done (state=done, the first DONE_PAGE a computer sends, oldest first). The Goals folder asks for the finished ones only while its Done pill is picked (#14601, #14641: a second read on every gap broke the one-read-per-gap rule and the Hub's query census). */
export async function listInboxGoals(finished = false, archived = false, { background = false } = {}) { // finished: true or 'done' for the done goals, 'dropped' for the dropped ones (#16371), 'all' for the open ones and one page of the finished, false for the open ones
    const tail = archived ? '&include_archived=1' : '';
    const closedState = finished === 'dropped' ? 'dropped' : 'done';
    // The open goals are read to the last page (a computer's page is 100 at most, oldest first: the first page alone left a team's newer active goals off the list, #22180); the finished ones stay one capped page, as they were.
    const open = () => inboxRows('/api/goals?limit=100' + tail, 'goals', false, GOAL_PAGES);
    const closed = state => inboxRows(`/api/goals?state=${state}&limit=` + DONE_PAGE + tail, 'goals');
    const parts = [];
    if (finished === 'all') parts.push(...await Promise.all([open(), closed('done,dropped')]));
    else parts.push(finished ? await closed(closedState) : await open());
    const rows = Object.defineProperties(parts.flatMap(p => p), { failed: { value: parts.some(p => p.failed) }, updates: { value: parts.flatMap(p => p.updates || []) } });
    if (background) return rows; // a closed-goal sidebar read must not replace the foreground list's failure/totals state
    goalsFailed = !!rows.failed; goalUpdates = rows.updates || []; goalsMissed = new Set(parts.flatMap(p => [...(p.missed || [])]));
    goalTotals = parts.map(p => p.totals).find(Boolean) || goalTotals;
    const capped = rows => Object.values(rows.reduce((n, d) => (n[d.server] = (n[d.server] || 0) + 1, n), {})).some(n => n >= DONE_PAGE);
    const closedRows = finished === 'all' ? parts[1] : finished ? parts[0] : [];
    if (finished === 'all') allCapped = capped(closedRows);
    if (finished && finished !== 'all' && finished !== 'dropped') doneCapped = capped(closedRows);
    return rows;
}
/** The true number of goals in each state, from the last read that carried them (the server counts them all, not the page it sent): {proposed, active, blocked, done, dropped}, or null before any. */
export const goalStateTotals = () => goalTotals;
/** One small read for the totals alone (a page of one goal): the state menu asks it when it opens. */
export async function readGoalStateTotals(archived = false) {
    const rows = await inboxRows('/api/goals?limit=1' + (archived ? '&include_archived=1' : ''), 'goals');
    goalsFailed = !!rows.failed;
    if (rows.totals) goalTotals = rows.totals;
    return rows.totals;
}

const validTask = row => row && Number.isSafeInteger(row.id) && row.id > 0 && typeof row.board_id === 'string' && !!row.board_id.trim() && [...row.board_id].length <= 200 && !/[\u0000-\u001f\u007f-\u009f/\\%?#]/.test(row.board_id) && !row.board_id.includes('..') && !row.board_id.startsWith('.');
let taskReadFailed = false, tasksCapped = false;
let taskPager = null, taskPagerReady = null;
export const taskReadState = () => taskPager ? { failed: taskPager.taskPages().some(p => !!p.error), capped: taskPager.taskPages().some(p => p.has_more || p.truncated), pages: taskPager.taskPages() } : { failed: taskReadFailed, capped: tasksCapped, pages: [] };

const ARTIFACT_LINK_RE = /coral:\/\/artifacts\/([0-9a-f]{64})(?![0-9a-f])/g;
const ARTIFACT_LOOKUPS_MAX = 20;

/** The link policy for ONE render of `text`: each distinct lowercase 64-hex artifact id in it (at most ARTIFACT_LOOKUPS_MAX, one request each) is asked for at GET /api/artifacts/<hex>/meta, and
 *  only an answer of exactly 200 makes it a link. 403, 404, any other status and a network failure leave it as text; no path is built from text without that 200. Nothing is kept between renders. */
export async function artifactLinkPolicy(text, server) { // server: the one the text is from; through the Hub a bare /api path is the Hub's own (#12581)
    const ids = [...new Set([...String(text == null ? '' : text).matchAll(ARTIFACT_LINK_RE)].map(m => m[1]))].slice(0, ARTIFACT_LOOKUPS_MAX);
    const found = new Map(); // hex -> the name it was stored under ('' when none), for the link's text (#297)
    await Promise.all(ids.map(async hex => {
        try {
            const r = await serverFetch(server, `/api/artifacts/${hex}/meta`);
            if (r.status !== 200) return;
            let name = '';
            try { name = cleanArtifactName((await r.json()).name); } catch { /* no body: the short id */ }
            found.set(hex, name);
        } catch { /* text */ }
    }));
    return makeLinkPolicy({ artifactExists: hex => found.has(hex), artifactName: hex => found.get(hex) || '' });
}

/** The adapter for this Coral (the Operator's own, on this computer). */
export const coralInboxAdapter = {
    contract: INBOX_CONTRACT,
    async listTasks(options) {
        if (options) {
            taskPagerReady ||= importOnce('./inbox_task_pages.js').then(m => (taskPager = m.createTaskQueries((server, q, opts) => serverFetch(server, `${TASK_PATH}${q}`, opts)))).catch(error => { taskPagerReady = null; taskReadFailed = true; throw error; });
            return (await taskPagerReady).listTasks(options);
        }
        const hub = isCloud() && nativeTasks();
        const q = new URLSearchParams({ ...(hub ? {} : { assigned_to: 'Operator' }), fields: FIELDS + (hub ? ',assigned_to,parked_reason,parked_until' : ''), sort: 'updated_at', order: 'desc', limit: '100' });
        for (const s of [...OPEN_STATUSES, ...(hub ? ['draft'] : [])]) q.append('status', s);
        let rows = await inboxRows(`${TASK_PATH}${q}`, 'tasks', hub);
        taskReadFailed = !!rows.failed;
        tasksCapped = Object.values(rows.reduce((out, row) => (out[row.server] = (out[row.server] || 0) + 1, out), {})).some(n => n >= 100);
        if (hub) rows = rows.filter(t => String(t.assigned_to || '').replace(/^@/, '').toLowerCase() === 'operator' || t.status === 'review_pending');
        for (const task of rows) if (hub) rememberReply(task.board_id, task);
        return rows.map(t => ({ id: t.id, server: t.server, project: t.board_id, board: t.board_label || keyLabel(t.board_id), title: t.title, priority: t.priority, status: t.status,
            assigned_to: t.assigned_to, parked_reason: t.parked_reason, parked_until: t.parked_until, created_by: t.created_by, created_at: t.created_at, updated_at: t.updated_at, revision: t.revision, artifact_count: t.artifact_count,
            goal: Number.isSafeInteger(Number(t.goal_id)) && Number(t.goal_id) > 0 && t.goal_title ? { id: Number(t.goal_id), title: String(t.goal_title) } : null })); // the goal it serves, when the route sends one (#7302)
    },
    openGoal(task) { return importOnce('./task_goals.js').then(m => m.openGoalOnTeamPage(task.project, task.goal.id)); },
    async getTask(project, id) {
        const task = await json(await boardFetch(project, `/tasks/${pathId(id)}`), splitKey(project).server);
        if (isCloud()) rememberReply(project, { ...task, id: pathId(id) });
        return task;
    },
    async createPictureTray(task) { return (await importOnce('./field_pictures.js')).createFieldPictures({ project: task.project, field: 'content' }); },
    async replyToTask({ project, taskId, content, replyTo, images, images_draft }) {
        if (isCloud() && (!replyContexts.has(`${project}#${taskId}`) || !this.canReply(replyContexts.get(`${project}#${taskId}`)).ok)) throw new Error('Reply is not available for this computer.');
        const d = await json(await boardFetch(project, `/tasks/${pathId(taskId)}/reply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content, ...(images ? { images, images_draft } : {}), ...(Number(replyTo) > 0 ? { reply_to: Number(replyTo) } : {}) }) }));
        return { ok: !!d.ok, notified: d.notified || [], warnings: d.warnings || [], pictures_not_saved: d.pictures_not_saved, pictures_warning: d.pictures_warning };
    },
    async listTaskMessages(project, taskId) { // the task's conversation (#7703): the person's replies and the agents' answers posted with --task, oldest first
        const d = await json(await boardFetch(project, `/messages/all?task_id=${pathId(taskId)}&limit=200`), splitKey(project).server);
        return (Array.isArray(d) ? d : []).map(m => ({ id: m.id, from: m.hub_user || m.subscriber_id || '', mine: m.subscriber_id === 'Operator' && !m.hub_user, content: m.content, created_at: m.created_at }));
    },
    canReply(task) { return !isCloud() || (inboxReplyOn() && personalInboxAllowed(splitKey(task?.project).server, true) && ['pending', 'in_progress', 'blocked', 'draft'].includes(task?.status) && !task?.parked_reason && !task?.parked_until) ? { ok: true } : { ok: false, reason: 'Reply requires an owned computer in Interact or Launch mode and an available task.' }; }, // the Operator of this computer; a Coral Hub viewer's adapter says why not
    async readSavedMessage(item) {
        // GET /api/saved/{id}/message (Backend, #5753): the redacted, capped text of the stored item's source; reason says why there is none (gone, not_reachable, too_long)
        if (isCloud() && (!savedExpandOn() || !nativeSavedSourceAllowed(item.server))) throw new Error('This saved message is not available.');
        const d = await json(await serverFetch(item.server, `/api/saved/${pathId(item.id)}/message`), item.server);
        if (isCloud() && !nativeSavedSourceAllowed(item.server)) throw new Error('This saved message is no longer available.');
        return { text: typeof d.text === 'string' ? d.text : '', partial: !!d.partial, reason: typeof d.reason === 'string' ? d.reason : '' };
    },
    taskHref(task) { return taskHref(task.project, task.id); },
    openTask(task) { return openTask(task.project, task.id); },
    linkPolicy: makeLinkPolicy({}), // without a lookup, artifact links stay plain text
    // Before the text is drawn: the renderer is loaded on first use (a failed load leaves the text as plain text, renderSafe's own fallback), then the artifact lookups.
    async prepareLinks(text, server, project) { await loadSafeMarkdown().catch(() => {}); return artifactLinkPolicy(text, server || (project ? splitKey(project).server : undefined)); }, // a task opened from a team's page has its team key, not a server field
};

let _inbox = null;
onAccountForgotten(() => { clearInboxDrafts(); replyContexts.clear(); });

/** The mounted panel (made the first time it is asked for, in the Inbox tab's Tasks panel), or null where the page has no such host. */
function coralInbox() {
    if (_inbox) return _inbox;
    const host = document.getElementById('inbox-tasks-host');
    if (!host) return null;
    _inbox = mountInbox(host, coralInboxAdapter, { load: false, region: false, onCount: (n, high) => setInboxCount('tasks', n, high) });
    return _inbox;
}

/** Read the tasks again (the Tasks tab was opened). */
export function refreshTasks() { const i = coralInbox(); if (i) i.refresh(); }

/** The "Read the whole message" control for a saved item, or null. */
export function savedExpandFor(item, which, mode) { if (!savedExpandOn()) return null; const i = coralInbox(); return i ? i.savedExpand(item, which, mode) : null; }
