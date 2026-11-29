import { responseUpdateError } from './server_base.js';
/* The Branches tab (goal #11): the worktrees of the repository the agent works in, and on a team's page those of every repository its agents work in. Read-only, from the git poller's snapshot
 * (GET .../branches, GET /api/board/<team>/branches: no git runs for this page). Every text from the repository or GitHub (a branch name, the base, the remote) is set with textContent;
 * nothing is a link, and no folder path is shown. A tab reads only while it is open. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { serverFetch, serverForSession, boardFetch, splitKey, sessionServer } from './server_base.js';
import { emptyState } from './dom_write.js';
import { copyText, showToast } from './utils.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('branches.css'); // the tab's rules load with it, not at start (#17746)

const REFRESH_MS = 60000; // the snapshot is read again at most once a minute on the server
const FIRST_READ_STEPS = [2000, 4000, 8000, 15000]; // a repository is first read when the tab asks (the server starts a pass then): look again soon, then less often
const FIRST_READ_MS = 15000; // the team's page asks again this soon while none of its repositories is read
const FIRST_READ_LIMIT_MS = 60000; // past this with nothing read, the tab says so instead of 'reading'
let waiting = { session: '', since: 0, tries: 0 }; // how long the open agent's repository has been asked for without an answer
let generation = 0;
let timer = null;
const NOT_GIT_AGENT = "This agent's folder is not a git repository, so there are no branches to show. To see them, run git init in that folder, or start the agent in a folder that is a repository.";
const NOT_GIT_TEAM = "None of this team's agents works in a git repository, so there are no branches to show. To see them, run git init in an agent's folder, or start an agent in a folder that is a repository.";
const panel = () => document.getElementById('agentic-panel-branches');

/** Reads and draws the agent's open tab; does nothing while it is not the open one. */
export async function loadBranches() {
    const el = panel();
    clearTimeout(timer);
    if (!el || !el.classList.contains('active')) return;
    const s = state.currentSession;
    if (!s || s.type !== 'live' || !s.name) { emptyState(el, 'Branches show for a live agent.'); return; }
    const mine = ++generation, server = sessionServer(s);
    let data = null, update = '';
    try {
        const qs = new URLSearchParams({ session_id: s.session_id || '', agent_type: s.agent_type || '' });
        const resp = await serverFetch(server, `/api/sessions/live/${encodeURIComponent(s.name)}/branches?${qs}`);
        if (resp.status === 409) update = (await responseUpdateError(resp, server))?.message || '';
        if (resp.ok) data = await resp.json();
    } catch { /* drawn as unavailable below */ }
    if (mine !== generation || state.currentSession?.session_id !== s.session_id || sessionServer(state.currentSession) !== server) return; // another agent was chosen meanwhile
    if (update) { emptyState(el, update); return; }
    const notGit = !!data && data.available !== false && !data.found && data.not_git === true; // no .git in the folder or above it: said at once, with the next step (#17483)
    const notYet = !!data && data.available !== false && !data.found && !notGit;
    if (!notYet) waiting = { session: '', since: 0, tries: 0 };
    else if (waiting.session !== s.session_id) waiting = { session: s.session_id, since: Date.now(), tries: 0 };
    const overdue = notYet && Date.now() - waiting.since > FIRST_READ_LIMIT_MS;
    if (!data || data.available === false) emptyState(el, 'Branches are not available from this computer.');
    else if (notGit) emptyState(el, NOT_GIT_AGENT);
    else if (!data.found) emptyState(el, waitingText(overdue, waiting.since));
    else { const repo = await drawRepo(data, s.session_id, { name: s.name, session_id: s.session_id, agent_type: s.agent_type || '' }, s.board_project || '', serverForSession(s.name, s.session_id)); if (mine === generation) el.replaceChildren(repo); }
    if (mine !== generation) return; // superseded while drawing: the newer pass owns the timer
    // past the limit the folder is likely not a repository: ask once a minute, so an open tab on it does not start a pass every 15 s (Security's INFO on #531)
    timer = setTimeout(loadBranches, notYet && !overdue ? FIRST_READ_STEPS[Math.min(waiting.tries++, FIRST_READ_STEPS.length - 1)] : REFRESH_MS);
}

let teamTimer = null;
let teamSeq = 0;
let teamWaiting = { team: '', since: 0 }; // how long the team's page has asked without a repository read

/** The team page's Branches tab: every repository the team's agents work in, one section each. Reads again every minute while host is on the page. */
export async function showTeamBranches(host, team) {
    clearTimeout(teamTimer);
    const mine = ++teamSeq;
    let data = null, update = '';
    try {
        const resp = await boardFetch(team, '/branches');
        if (resp.status === 409) update = (await responseUpdateError(resp, splitKey(team).server))?.message || '';
        if (resp.ok) data = await resp.json();
    } catch { /* drawn as unavailable below */ }
    if (mine !== teamSeq || !host.isConnected) return; // another team or tab was opened meanwhile
    if (update) { emptyState(host, update); return; }
    if (!data || data.available === false) emptyState(host, 'Branches are not available from this computer.');
    const notGit = !!data && data.available !== false && !(data.repos || []).length && data.not_git === true;
    const none = !!data && data.available !== false && !(data.repos || []).length && !notGit;
    if (!none) teamWaiting = { team: '', since: 0 };
    else if (teamWaiting.team !== team) teamWaiting = { team, since: Date.now() };
    const overdue = none && Date.now() - teamWaiting.since > FIRST_READ_LIMIT_MS;
    if (update) { emptyState(host, update); return; }
    if (!data || data.available === false) emptyState(host, 'Branches are not available from this computer.');
    else if (notGit) emptyState(host, NOT_GIT_TEAM);
    else if (none) emptyState(host, overdue
        ? "Coral has not read a repository for this team's agents. Their folders may not be in git repositories, or a slow read is paused for a few minutes."
        : `Reading the repositories this team's agents work in${Math.round((Date.now() - teamWaiting.since) / 1000) >= 5 ? `, ${Math.round((Date.now() - teamWaiting.since) / 1000)} s so far` : ''}: the first read takes a few seconds, and a large repository can take a minute.`);
    else await drawTeamRepos(host, team, data.repos, mine);
    if (mine !== teamSeq) return; // superseded while drawing: the newer pass owns the timer
    // past the limit, ask once a minute like the agent's tab, so a page left open on folders that are not repositories does not start a pass every 15 s (Security's INFO on #531)
    teamTimer = setTimeout(() => { if (host.isConnected && host.offsetParent !== null) showTeamBranches(host, team); }, none && !overdue ? FIRST_READ_MS : REFRESH_MS);
}

const gitIcon = () => { const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v); p.setAttribute('d', 'M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6zm12-6a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 0c0 4-6 3-12 6'); s.append(p); return s; };

function text(tag, className, value) {
    const e = document.createElement(tag);
    e.className = className;
    e.textContent = value;
    return e;
}

/** A worktree's changed files, as words: not read at all when it is not on a local drive, and "not counted" (not 0) when the untracked scan did not finish. */
function changes(w) {
    if (w.not_local) return 'not on a local drive: not read';
    if (w.unreadable) return 'changes not readable';
    const untracked = w.untracked_unknown ? 'untracked not counted' : `${w.untracked}${w.untracked_more ? '+' : ''} untracked`;
    return `${w.changed} changed, ${untracked}`;
}

/** The pull request's part of a row's line: 'PR #418 approved', 'draft' for an open draft; nothing when the PR has no review state yet. */
function prWords(pr) {
    if (!pr) return '';
    if (pr.draft && pr.state === 'open') return 'draft';
    const word = ({ approved: 'approved', changes_requested: 'changes requested', review_required: 'review required' })[pr.review];
    return word ? `PR\u00a0#${pr.number} ${word}` : ''; // the PR number never breaks from its PR
}

/** The numbers of one worktree, as words. */
function numbers(w, base) {
    if (!base) {
        const count = w.commit_count;
        const history = w.not_local ? 'Commit history not counted for this folder' : Number.isInteger(count) && count >= 0
            ? `${count > 1000 ? '1000+' : count} ${count === 1 ? 'commit' : 'commits'} in branch history`
            : '';
        return [history, changes(w)].filter(Boolean).join(' · ');
    }
    // mock v4: '3 commits ahead · 2 uncommitted', a part that is zero left out; a branch with nothing to say reads '0 commits ahead · clean working tree'
    const parts = [];
    if (w.ahead) parts.push(`${w.ahead} ${w.ahead === 1 ? 'commit' : 'commits'} ahead`);
    if (w.behind) parts.push(`${w.behind} behind`);
    if (w.not_local) parts.push('not on a local drive: not read');
    else if (w.unreadable) parts.push('changes not readable');
    else {
        const n = w.changed + w.untracked;
        if (n) parts.push(`${n}${w.untracked_more ? '+' : ''} uncommitted`);
        if (w.untracked_unknown) parts.push('untracked not counted');
        if (!parts.length) parts.push('0 commits ahead', 'clean working tree');
    }
    return parts.join(' · ');
}

/** What the tab says while its repository has not been read: the first read takes seconds (the tab's ask starts a pass on the server); past a minute it says it has not read one. */
function waitingText(overdue, since = 0) {
    const secs = since ? Math.round((Date.now() - since) / 1000) : 0; // the cause and the time so far, not a silent 'reading' (#17433)
    return overdue
        ? "Coral has not read a repository for this agent's folder. Its folder may not be in a git repository, or git took too long and the read is paused for a few minutes."
        : `Reading this agent's repository${secs >= 5 ? `, ${secs} s so far` : ''}: the first read takes a few seconds, and a large repository can take a minute.`;
}

let detailId = 0;
const teamViews = new Map();
async function drawTeamRepos(host, team, repos, mine) {
    if (!teamViews.has(team)) { if (teamViews.size >= 100) teamViews.delete(teamViews.keys().next().value); teamViews.set(team, { query: '', filter: 'all' }); }
    const view = teamViews.get(team), all = repos.flatMap(r => r.worktrees || []), toolbar = text('div', 'toolbar branches-tools', ''), content = text('div', 'branches-repositories', '');
    const search = document.createElement('input'); search.type = 'search'; search.className = 'field branches-search'; search.placeholder = 'Search branches'; search.setAttribute('aria-label', 'Search branches'); search.value = view.query;
    const filters = text('div', 'goals-chips branches-filters', ''); filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', 'Filter branches');
    const matches = w => (view.filter === 'all' || view.filter === 'pr' && w.pr?.state === 'open' || view.filter === 'dirty' && (w.changed > 0 || w.untracked > 0)) && (w.name_hidden ? '' : w.branch || w.head || '').toLowerCase().includes(view.query.toLowerCase());
    let pass = 0;
    const draw = async () => { const current = ++pass; const sections = await Promise.all(repos.map(r => drawRepo(r, '', r.ask, splitKey(team).name, splitKey(team).server, matches))); if (current !== pass || mine !== teamSeq) return; content.replaceChildren(...sections); if (!all.some(matches)) content.append(text('p', 'branches-note', 'No branches match these filters.')); };
    for (const [key, label, count] of [['all', 'All', all.length], ['pr', 'Active PRs', all.filter(w => w.pr?.state === 'open').length], ['dirty', 'Uncommitted', all.filter(w => w.changed > 0 || w.untracked > 0).length]]) {
        const b = text('button', 'goals-chip', `${label} ${count}`); b.type = 'button'; b.dataset.filter = key; b.setAttribute('aria-pressed', String(view.filter === key));
        b.addEventListener('click', () => { view.filter = key; for (const n of filters.children) n.setAttribute('aria-pressed', String(n === b)); draw(); }); filters.append(b);
    }
    search.addEventListener('input', () => { view.query = search.value; draw(); });
    const refresh = text('button', 'btn btn-small branches-refresh', 'Refresh'); refresh.type = 'button'; refresh.addEventListener('click', () => showTeamBranches(host, team));
    toolbar.append(search, filters, refresh); await draw(); if (mine === teamSeq) host.replaceChildren(toolbar, content);
}

/** A branch's detail: the commits it has over the base and the files they change, read when the row's button is pressed (GET .../branches/detail), set with textContent only (#17543).
 * The author is what git records, the machine's git user: Coral does not know which agent made a commit, so the agents working in the branch are named on the row. */
function detailView(ask, w, base) {
    const body = document.createElement('div');
    body.className = 'branches-detail-body'; body.id = `branches-detail-${++detailId}`; body.hidden = true; body.setAttribute('role', 'region'); body.setAttribute('aria-label', 'Commits and files of this branch');
    let loaded = false;
    const toggle = async open => {
        body.hidden = !open;
        if (!open || loaded) return;
        body.replaceChildren(text('div', 'branches-meta', 'Reading the branch...'));
        let d = null, failed = '';
        try {
            const qs = new URLSearchParams({ session_id: ask.session_id || '', agent_type: ask.agent_type || '', head: w.head });
            const resp = await serverFetch(serverForSession(ask.name, ask.session_id), `/api/sessions/live/${encodeURIComponent(ask.name)}/branches/detail?${qs}`);
            if (resp.ok) d = await resp.json(); else if (resp.status === 404) failed = 'This branch has moved since the last read. Close this and open it again in a minute.';
        } catch { /* said below */ }
        if (!d) { body.replaceChildren(text('div', 'branches-meta', failed || 'Could not read this branch. Close this and open it again to retry.')); return; }
        loaded = true;
        const parts = [];
        if (!d.commits.length) parts.push(text('div', 'branches-meta', `No commits over ${base}.`));
        else { // mock v4: one bordered list, a row per commit (short id, subject, +N -N)
            const log = document.createElement('ul'); log.className = 'branches-commits'; log.setAttribute('aria-label', `Commits over ${base}`);
            for (const c of d.commits) { const li = document.createElement('li'); li.append(text('span', 'branches-sha', c.id.slice(0, 7)), text('span', 'branches-subject', c.subject), fileStats(c)); log.append(li); }
            parts.push(log);
            if (d.more_commits) parts.push(text('div', 'branches-meta', `Only the newest ${d.commits.length} commits are listed.`));
        }
        body.replaceChildren(...parts);
    };
    return { body, toggle };
}

/** One repository's section: its remote and base, then a row per worktree. currentSid marks the asking agent's own worktree ('' on the team's page). */
async function drawRepo(data, currentSid, ask, team, server, matches = () => true) {
    const box = document.createElement('section');
    box.className = 'branches-repo';
    const heading = text('div', 'branches-heading', ''), remote = text('h3', 'branches-remote', data.remote ? '' : data.remote_unknown ? 'unknown remote' : 'Repository');
    if (data.remote) remote.append(text('span', 'branches-owner', `${data.remote.owner}/`), data.remote.name); // mock v4: the repository's name at 1280, owner/name on a phone (the host is not shown)
    heading.append(remote); box.append(heading);
    if (data.unreadable) { box.append(text('p', 'branches-note', 'Coral could not read this repository.')); return box; }
    const baseLine = text('span', 'branches-base', ''); // 'Counted against origin/main' at 1280, 'vs origin/main' on a phone
    if (data.base) baseLine.append(text('span', 'branches-base-long', 'Counted against '), text('span', 'branches-base-short', 'vs '), data.base); else baseLine.textContent = 'No comparison branch found. Saved commits and uncommitted files are shown below.';
    heading.append(baseLine, text('span', 'branches-count', `${(data.worktrees || []).filter(matches).length} worktrees`));
    if (data.pr_note) box.append(text('p', 'branches-note', data.pr_note));
    const { rowList, rowOf, parts } = await importOnce('./inbox_row.js'); // a worktree is a row of the shared library (task #22432, mock v4): branch name, git numbers and marks under it, the PR's checks as its status, the agents as a stack; commits and files expand under it
    const list = rowList({ label: 'Worktrees', cls: 'branches-list', fold: true });
    (data.worktrees || []).forEach((w, n) => {
        if (!matches(w)) return;
        const name = w.name_hidden ? 'a branch whose name has hidden characters' : (w.detached || !w.branch ? `detached at ${w.head}` : w.branch);
        const members = [...(w.agents || [])];
        if (w.current && !members.some(a => a.session_id === currentSid) && state.currentSession?.session_id === currentSid) members.unshift(state.currentSession);
        const marks = [w.current && 'this agent', w.nothing_to_merge && 'no commits left to merge', w.upstream_gone && 'upstream branch deleted', w.quiet && 'no commit in 14 days'].filter(Boolean);
        const stack = document.createElement('span'); stack.className = 'branches-stack'; stack.setAttribute('role', 'img'); stack.setAttribute('aria-label', members.map(a => a.display_name || a.name).join(', '));
        for (const a of members.slice(0, 3)) { const d = parts.agentNode({ name: a.display_name || a.name, run: () => {} }).firstChild, c = text('span', 'ir-agent', ''); d.setAttribute('aria-hidden', 'true'); c.setAttribute('role', 'img'); c.setAttribute('aria-label', a.display_name || a.name); c.title = a.display_name || a.name; c.append(d); stack.append(c); } // each passive avatar names its agent accessibly
        if (members.length > 3) stack.append(text('span', 'branches-mark', `+${members.length - 3}`));
        const detail = ask && data.base && w.head && !w.not_local && !w.unreadable ? detailView(ask, w, data.base) : null;
        const check = w.pr && ({ passing: ['Checks passing', 'green'], failing: ['Checks failing', 'red'], pending: ['Checks running', 'amber'] })[w.pr.checks];
        const view = members.length && { label: 'View changes', title: `View changes on ${name}: ${numbers(w, data.base)}`, run: async btn => { btn.disabled = true; try { (await importOnce('./branch_changes.js')).openBranchChanges(w, members, team, server); } catch { btn.textContent = 'Could not open changes. Try again.'; } finally { btn.disabled = false; } } };
        const status = w.pr?.draft && w.pr.state === 'open' ? ['Draft PR', 'blue'] : check || (!w.not_local && !w.unreadable && !w.changed && !w.untracked && !w.untracked_unknown ? ['Clean', 'neutral'] : null);
        const tone = w.pr?.checks === 'failing' ? 'red' : w.pr?.draft ? 'blue' : w.pr?.checks === 'passing' ? 'green' : w.changed || w.untracked ? 'blue' : 'neutral';
        const badge = w.pr ? `${w.pr.draft && w.pr.state === 'open' ? 'Draft PR' : 'PR'} #${w.pr.number}` : w.main ? 'original folder' : '';
        const { row } = rowOf({ kind: 'branch', kindLabel: 'Branch', key: `wt:${n}:${w.head || name}`, cls: `branches-row branches-tone-${tone}`, icon: gitIcon(), title: name, badges: badge ? [{ text: badge, tone: 'neutral' }] : [], context: [numbers(w, data.base), prWords(w.pr), ...marks, w.current && w.changed && 'The Files tab lists the changes.'].filter(Boolean),
            time: w.last_commit ? { at: w.last_commit } : undefined, status: status ? { text: status[0], tone: status[1] } : undefined, agent: members.length ? { name: members[0].display_name || members[0].name, node: stack } : undefined, actions: [...(view ? [view] : []), { label: 'Copy', run: async () => { if (await copyText(name)) showToast('Branch name copied'); } }],
            fold: detail ? { open: false, controls: detail.body.id, onToggle: detail.toggle } : undefined });
        if (detail) row.append(detail.body);
        if (w.current) row.setAttribute('aria-current', 'true');
        if (!data.base && !w.not_local && Number.isInteger(w.commit_count) && w.commit_count >= 0) row.querySelector('.ir-context')?.setAttribute('title', 'Includes commits inherited from earlier branches.');
        list.append(row);
    });
    box.append(list);
    if (data.more) box.append(text('p', 'branches-note', `${data.more} more worktrees are not shown.`));
    return box;
}

function fileStats(f) { const stats = text('span', 'branches-stats', ''); if (f.binary) stats.textContent = 'binary'; else stats.append(text('span', 'branches-add', `+${f.added}`), ' ', text('span', 'branches-del', `−${f.removed}`)); return stats; }
