import { copyWithToast } from './copied_note.js';
import { responseUpdateError } from './server_base.js';
/* The right sidebar's Info tab (#13917, goals #217 and #218): everything the Info dialog showed, in a tab of the agent's page, and the MCP servers (#9769), the skills the agent loaded (#13209) and its instruction and memory files
 * under it. The fields come from the info route for any computer, as they did in the dialog; the three sections are this computer's own agents only (their routes are the Operator's and never through Coral Hub), and a
 * refusal, a failure or an unread CLI leaves a section out. Read-only: a memory file opens on a click, as text. The Info button (the agent row's menu) opens this tab (openInfoTab); there is no dialog any more.
 * Every look takes a generation before its first await and every answer checks it: an answer for an earlier look (another agent, another computer, the tab shown again) writes nothing. */
import { state } from './state.js';
import { showToast } from './utils.js';
import { setHidden, setText } from './dom_write.js';
import { serverFetch, currentServer, identityKey, keyLabel, isCloud, isLocalServer, sessionServer, sessionTeamKey, normServer } from './server_base.js';
import { importOnce } from './import_once.js';
import { keepInfo, keepEventMatches, modeLine } from './codex_mode.js';
import { revealTab } from './tab_customize.js';
import { loadStyles } from './lazy_styles.js';
import { sessionStateInfo, terminalDotClass } from './render.js';
import { modelDisplayName } from './model_names.js';
import { typeName } from './model_labels.js';
import { browserLocal } from './safe_storage.js';
await loadStyles('info_tab.css'); // not at start (page_weight): the tab's module loads when it is first shown, before it draws

/** The lines the Info tab shows for an agent's MCP servers (#9769): one per server, "name: transport, scope"; [] when the CLI is not one Coral reads, and one line saying none when it reads it and finds none. */
export function mcpLines(result) {
    if (!result || result.supported !== true || !Array.isArray(result.servers)) return [];
    if (!result.servers.length) return ['None set up'];
    const lines = result.servers.map(s => `${String(s.name)}: ${String(s.transport)}, ${String(s.scope)}`);
    if (result.truncated) lines.push('and more');
    return lines;
}

const ROWS = { mcp: ['info-mcp-label', 'info-mcp'], skills: ['info-skills-label', 'info-skills'] };
const $ = id => document.getElementById(id);
let backgroundJobs = null;
let tabGen = 0, focusRemindersFor = null, remindersOpener = null;
const getJson = async (server, path) => { try { const r = await serverFetch(server, path); return r.ok ? await r.json() : null; } catch { return null; } };

const FIELD_IDS = ['info-agent-name', 'info-agent-type', 'info-state', 'info-tmux-session', 'info-tmux-command', 'info-working-dir', 'info-folder', 'info-log-path', 'info-pane-title', 'info-git-branch', 'info-git-hash', 'info-git-commit', 'info-prompt', 'info-prompt-meta', 'info-mode', 'info-keep-text', 'info-reminders-count', 'info-reminders-action', 'info-instr-sub'];
const ROW_IDS = ['info-row-board', 'info-row-task', 'info-row-folder', 'info-row-branch', 'info-row-commit', 'info-row-perm', 'info-row-search', 'info-prompt-block', 'info-memory-block', 'info-memory-more', 'info-keep', 'info-keep-off', 'info-attach-note'];
/** Nothing of an earlier agent stays on screen while the next one is read: every field emptied and the whole body hidden (UI Reviewer, #13917). */
function clearFields() {
    backgroundJobs?.clearBackgroundJobs();
    $('info-reminders')?.replaceChildren(); // the reminders of the agent before
    for (const id of FIELD_IDS) { const el = $(id); if (el) el.textContent = ''; }
    for (const id of ROW_IDS) setHidden($(id), true);
    promptFor = null;
    $('info-board')?.replaceChildren(); $('info-task')?.replaceChildren(); $('info-memory')?.replaceChildren();
    setHidden($('info-tab-grid'), true);
}
function clearRows() {
    for (const [label, val] of Object.values(ROWS)) { $(val)?.replaceChildren(); setHidden($(label), true); }
}
function say(words) { const note = $('info-tab-note'); if (note) { setText(note, words); setHidden(note, !words); } }
const showGrid = () => setHidden($('info-tab-grid'), false);

async function loadMcp(name, sid, server, current) {
    const result = await getJson(server, `/api/sessions/live/${encodeURIComponent(name)}/mcp-servers?session_id=${encodeURIComponent(sid)}`);
    if (!current()) return;
    const lines = mcpLines(result);
    if (!lines.length) return;
    const [label, val] = ROWS.mcp;
    $(val).replaceChildren(...lines.map(l => Object.assign(document.createElement('div'), { textContent: l })));
    setHidden($(label), false);
}

/** A Claude agent's mode as the Permissions row says it: the hook's own report, else the launch mode. Auto and bypass work without asking, the rest ask first. Null when the row has neither. */
function claudeMode(row) {
    const raw = row && row.agent_type === 'claude' && [row.live_permission_mode, row.permission_mode].find(v => typeof v === 'string' && v);
    return raw ? { text: /^(auto|bypass|dontask)/i.test(raw) ? 'Works without asking' : 'Asks before commands', title: `Permission mode: ${raw}` } : null;
}

/** The Operator's "keep Full access when this agent restarts" (#14061): the Permissions row says the mode in words and whether it is kept, and the one-click Off is here. The row is the list's (the Operator's: an agent or a Hub viewer never gets the key, so nothing shows). */
function fillKeep(s, server) {
    const row = s && state.liveSessions.find(x => x.session_id === s.session_id && sessionServer(x) === server);
    const k = keepInfo(row);
    const m = modeLine(row) || claudeMode(row); // the chat bar no longer draws the plain mode (#23707): it is read here
    setHidden($('info-row-perm'), !m && !k);
    setText($('info-mode'), m ? (/full access|works without/i.test(m.text) ? 'Works without asking' : /^(read|default|plan|ask)/i.test(m.text) ? 'Asks before commands' : m.text) : '');
    if (m) $('info-mode').title = m.title;
    setHidden($('info-keep'), !k); setHidden($('info-keep-sep'), !m);
    const btn = $('info-keep-off');
    setHidden(btn, !k || !k.button);
    if (!k) return;
    setText($('info-keep-text'), k.on ? 'kept on restart' : 'not kept on restart'); $('info-keep').title = k.text;
    if (k.button) { setText(btn, k.button.label); btn.setAttribute('aria-label', k.button.aria); btn.dataset.mode = k.button.mode; btn.dataset.name = s.name; btn.dataset.agentType = s.agent_type || ''; btn.dataset.sessionId = s.session_id || ''; }
}
document.addEventListener('coral:keep-full-access-changed', e => { const s = state.currentSession; if ($('agentic-panel-info')?.classList.contains('active') && s && s.type === 'live' && keepEventMatches(e.detail, s.session_id, normServer(currentServer()))) fillKeep(s, currentServer()); }); // listener-ok: one for the page's life, like the agent-selected one below

const HOME = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[/\\]|$)/;
/** A folder as a person writes it: the home folder is "~". The whole path stays on hover and under Technical. */
export const shortPath = p => String(p || '').replace(HOME, '~');
/** "4 min": how long the agent has been in its state (the list row's staleness); '' when the row has none. */
export function sinceWords(sec) {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return '';
    return n < 60 ? 'under a minute' : n < 3600 ? `${Math.floor(n / 60)} min` : n < 86400 ? `${Math.floor(n / 3600)} h` : `${Math.floor(n / 86400)} d`;
}
function link(text, onClick) {
    const a = Object.assign(document.createElement('a'), { href: '#', className: 'info-link', textContent: text });
    a.addEventListener('click', e => { e.preventDefault(); onClick(a); }); // listener-ok: a link this tab makes for one value, gone when the fields are filled again
    return a;
}

function fillFields(info, server, s) {
    const row = (s && state.liveSessions.find(x => x.session_id === s.session_id && sessionServer(x) === server)) || s || {};
    const set = (id, v) => { $(id).textContent = v; }, show = (id, on) => setHidden($(id), !on);
    set('info-agent-name', info.agent_name || '');
    const st = sessionStateInfo(row), since = sinceWords(row.staleness_seconds);
    $('info-dot').className = `${terminalDotClass(row)} info-dot`; $('info-dot').setAttribute('aria-label', st.label); set('info-state', since ? `${st.label} · ${since}` : st.label);
    const model = modelDisplayName(info.model || row.model, row.model_display);
    set('info-agent-type', [info.agent_type === 'claude' ? 'Claude Code' : typeName(info.agent_type) || info.agent_type || '', model].filter(Boolean).join(' · '));
    set('info-tmux-session', info.tmux_session_name || ''); set('info-tmux-command', info.tmux_command || '');
    // Coral's own terminal (pty) has no tmux session to attach to: an empty code box says nothing, so the row says why and where tmux is chosen (#10291)
    const hasAttach = !!info.tmux_command;
    $('info-tmux-command').hidden = !hasAttach; $('info-copy-btn').hidden = !hasAttach; $('info-attach-note').hidden = hasAttach;
    set('info-working-dir', info.working_directory || ''); set('info-log-path', info.log_path || ''); set('info-pane-title', info.pane_title || '');
    show('info-row-folder', !!info.working_directory); set('info-folder', shortPath(info.working_directory)); $('info-folder').title = info.working_directory || '';
    const branch = info.git_repo && info.git_branch ? `${info.git_repo} : ${info.git_branch}` : (info.git_branch || '');
    show('info-row-branch', !!branch); set('info-git-branch', branch); // no git: no row, not a dash
    const hash = info.git_commit_hash ? info.git_commit_hash.substring(0, 8) : '';
    show('info-row-commit', !!hash); set('info-git-hash', hash); set('info-git-commit', hash ? (info.git_commit_subject || '') : '');
    // The prompt opens as the memory files do (task #28178, the Operator: "open the same way we open memory files, as md previews"): one row, its first line, that opens the whole prompt in the preview pane as Markdown, read-only.
    const promptShown = !!info.prompt, pr = $('info-prompt'), lines = promptShown ? info.prompt.split('\n').length : 0;
    promptFor = promptShown ? { text: info.prompt, label: `Prompt: ${info.agent_name || ''}`.replace(/: $/, '') } : null;
    pr.textContent = promptShown ? promptExcerpt(info.prompt) : ''; pr.setAttribute('aria-pressed', 'false');
    setText($('info-prompt-meta'), lines ? `${lines} line${lines === 1 ? '' : 's'}` : ''); setHidden($('info-prompt-block'), !promptShown);
    const boardShown = !!info.board_name, boardVal = $('info-board');
    show('info-row-board', boardShown); boardVal.replaceChildren();
    if (boardShown) boardVal.append(link(info.board_label || keyLabel(identityKey(server, info.board_name)), () => { if (window.selectBoardProject) window.selectBoardProject(identityKey(server, info.board_name)); }));
    const t = row.board_task, taskBoard = sessionTeamKey(row);
    show('info-row-task', true); $('info-task').replaceChildren();
    if (t && t.id) $('info-task').append(link(t.title || `Task ${t.id}`, a => importOnce('./task_navigation.js').then(m => m.openTask(taskBoard, String(t.id), a))), Object.assign(document.createElement('span'), { className: 'info-quiet', textContent: ` task #${Number(t.id)}` }));
    else $('info-task').textContent = 'No task';
    updateInstrSub();
}

/** The prompt's first line of words, without its Markdown marks or a front-matter block: the row's name for the prompt, whose whole text opens in the preview (task #28178). */
export function promptExcerpt(prompt) {
    const lines = String(prompt).split('\n'), rule = l => /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l);
    let i = 0;
    if (rule(lines[0])) { const end = lines.findIndex((l, j) => j > 0 && rule(l)); if (end > 0) i = end + 1; }
    for (; i < lines.length; i++) { const t = lines[i].replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+)/, '').trim(); if (t && !rule(t)) return t; }
    return 'Prompt';
}
let promptFor = null;

/** "1 prompt · 4 files" for the Instructions and memory heading, from what is shown. */
function updateInstrSub() {
    const files = $('info-memory')?.querySelectorAll('li').length || 0, prompt = !$('info-prompt-block')?.hidden;
    const parts = [prompt ? '1 prompt' : '', files && $('info-memory').querySelector('button') ? `${files} file${files === 1 ? '' : 's'}` : ''].filter(Boolean);
    if ($('info-instr-sub')) $('info-instr-sub').textContent = parts.join(' · ');
}

const FOLD_KEY = 'coral.info-sections', FOLD_DEFAULT = { reminders: true, instr: true, tools: true, tech: false };
const folds = () => { try { return { ...FOLD_DEFAULT, ...JSON.parse(browserLocal.getItem(FOLD_KEY) || '{}') }; } catch { return { ...FOLD_DEFAULT }; } };
function setFold(sec, open) {
    const btn = $(`info-sec-${sec}-toggle`); if (!btn) return;
    btn.setAttribute('aria-expanded', String(open)); setHidden($(`info-sec-${sec}-body`), !open);
}
/** Each section remembers whether it was open, for every agent (Technical starts closed, the others open). */
function applyFolds() { for (const [k, v] of Object.entries(folds())) setFold(k, v); }
document.addEventListener('click', e => { // listener-ok: one lazy listener for the tab's section heads
    const btn = e.target.closest?.('.info-sec-toggle'); if (!btn || !btn.closest('#info-tab')) return;
    const sec = btn.closest('.info-sec').dataset.sec, open = btn.getAttribute('aria-expanded') !== 'true';
    setFold(sec, open);
    try { browserLocal.setItem(FOLD_KEY, JSON.stringify({ ...folds(), [sec]: open })); } catch { /* storage off: the fold still works for this look */ }
});
applyFolds();

/** Fills the tab for the agent on screen. Called when the tab is shown and when another agent is picked while it is open. */
export async function showInfoTab() {
    const mine = ++tabGen, server = currentServer(), s = state.currentSession; // before any await: this look's agent and computer
    const current = () => mine === tabGen;
    clearRows(); clearFields(); say(''); // the grid stays hidden until THIS agent's answer is in
    if (!s || s.type !== 'live') { say('Pick an agent to see its info.'); return; }
    const name = s.name, sid = s.session_id;
    try {
        const params = new URLSearchParams();
        if (s.agent_type) params.set('agent_type', s.agent_type);
        if (sid) params.set('session_id', sid);
        const qs = params.toString() ? `?${params}` : '';
        const resp = await serverFetch(server, `/api/sessions/live/${encodeURIComponent(name)}/info${qs}`);
        const update = await responseUpdateError(resp, server);
        if (!current()) return;
        if (update) { say(update.message); return; }
        const info = await resp.json();
        if (!current()) return;
        if (info.error) { showToast(info.error, true); say(info.error); return; }
        say(''); fillFields(info, server, s); fillKeep(s, server); showGrid();
    } catch (e) {
        if (!current()) return;
        showToast('Failed to load session info', true); say('Could not load this agent\'s info.');
        console.error('showInfoTab exception:', e);
        return;
    }
    if (!sid || isCloud() || !isLocalServer(server)) return; // the three sections are this computer's own agents' only
    fillSearchAccess(s, server, current); // how far its search reaches, and the way to change it (task #26557): the Operator's, on this computer only
    const jobsReady = importOnce('./info_background_jobs.js').then(m => {
        if (!current()) return;
        backgroundJobs = m;
        return m.showBackgroundJobs({ name, sid, server, current, type: s.agent_type });
    }).catch(() => {});
    const { loadAgentSections } = await importOnce('./agent_info_sections.js'); // a lazy module loads the others through importOnce, so a failed load is retried
    if (!current()) return;
    if (s.agent_type !== 'terminal') await importOnce('./agent_reminders.js').then(async m => {
        const host = $('info-reminders'); if (!host || !current()) return;
        const box = document.createElement('div'); await m.mountAgentReminders(box, sessionTeamKey(s), { ...s, subscriber_id: s.board_subscriber_id || s.subscriber_id }, { count: $('info-reminders-count'), action: $('info-reminders-action'), labelledBy: 'info-sec-reminders-toggle' }).catch(() => null);
        if (current() && box.firstChild) {
            host.replaceChildren(box.firstChild);
            if (focusRemindersFor === s) {
                focusRemindersFor = null;
                setFold('reminders', true);
                const title = $('info-sec-reminders-toggle');
                title.scrollIntoView({ block: 'start' }); title.focus({ preventScroll: true });
            }
        }
    }).catch(() => {});
    await Promise.all([jobsReady, loadMcp(name, sid, server, current), loadAgentSections({ name, sid, server, current, fetchJson: getJson, rows: { skills: ROWS.skills } })]);
    if (current()) { updateInstrSub(); showFiles(false); }
}

/** Another agent (or computer) was picked: what is on screen or still on its way belongs to the one before, so it is dropped now, and the tab, when it is the open one, reads the new agent. showInfoTab is not called only by switching to the tab (UI Reviewer, #13917). */
export function onAgentSelected() {
    remindersOpener = null; focusRemindersFor = null;
    tabGen++; clearRows(); clearFields(); say('');
    if ($('agentic-panel-info')?.classList.contains('active')) showInfoTab();
}
document.addEventListener('coral:agent-selected', onAgentSelected); // listener-ok: this module loads when the tab is first shown, and stays; one listener for the page's life

/** The "Search access" row: the level the Operator gave this agent, and Change… (the dialog of the Teams page). Shown for an agent on a board, on this computer; not through the Hub and not for a job. */
async function fillSearchAccess(s, server, current) {
    const row = $('info-row-search'); if (!row || !s.board_project || s.is_job || !s.session_id) return;
    const { agentSearchAccess, LEVELS } = await importOnce('./search_access.js');
    const team = sessionTeamKey(s), found = await agentSearchAccess(team, { name: s.display_name || s.name, session_id: s.session_id });
    if (!current() || !found) return;
    const word = (LEVELS.find(l => l[0] === found.level) || LEVELS[0])[1];
    $('info-search-level').textContent = word;
    searchAccessFor = { s, team, found };
    setHidden(row, false);
}
let searchAccessFor = null;
async function openSearchAccessDialog(button) {
    const cur = searchAccessFor; if (!cur) return;
    const { openSearchAccess } = await importOnce('./search_access.js');
    openSearchAccess({ name: cur.s.display_name || cur.s.name, team: cur.team, ...cur.found }, { opener: button, onChanged: () => showInfoTab() });
}

/** The Info button: the dock open (a phone's is a sheet) on the Info tab, which fills itself. */
export function openInfoTab() {
    window.toggleAgenticPanel?.(true);
    window.switchAgenticTab?.('info', 'top');
}

const copy = text => copyWithToast(text, 'Copied to clipboard', 'Failed to copy');
/** The tab's small actions (data-act on a button): Copy command, Copy folder, Copy log path, Open log, and the two Show more / Show all toggles. */
export function infoAction(el) {
    const act = el.dataset.act, text = id => $(id).textContent;
    if (act === 'command') copy(text('info-tmux-command'));
    else if (act === 'folder') copy($('info-working-dir').textContent);
    else if (act === 'log') copy(text('info-log-path'));
    else if (act === 'open-log') importOnce('./preview_pane.js').then(m => m.openPreviewTab(text('info-log-path')));
    else if (act === 'prompt' && promptFor) { const { text: body, label } = promptFor; importOnce('./memory_tab.js').then(m => m.openMemoryFile(label, async () => ({ text: body, ok: true }), [el], el, true)); }
    else if (act === 'search') openSearchAccessDialog(el);
    else if (act === 'files') { const open = el.getAttribute('aria-expanded') !== 'true'; el.setAttribute('aria-expanded', String(open)); showFiles(open); }
}
const FILES_SHOWN = 6;
/** More than six files: the first six, then "Show all N". */
function showFiles(all) {
    const lis = [...$('info-memory').children], more = $('info-memory-more');
    lis.forEach((li, i) => { li.hidden = !all && i >= FILES_SHOWN; });
    setHidden(more, lis.length <= FILES_SHOWN); more.textContent = all ? 'Show fewer' : `Show all ${lis.length}`;
    more.setAttribute('aria-expanded', String(all));
}

/** The header and /reminders open the same shared section, including team agents. */
export function openReminders() {
    const s = state.currentSession;
    if (!s?.session_id || s.agent_type === 'terminal' || isCloud() || !isLocalServer(sessionServer(s))) return false;
    revealTab('info'); // a direct shortcut works even when Info was hidden in Customize tabs
    remindersOpener = document.getElementById(innerWidth < 640 && document.getElementById('phone-agent-more-btn') ? 'phone-agent-more-btn' : 'agent-reminders-open');
    focusRemindersFor = s;
    openInfoTab();
    return true;
}

// This shortcut owns its return focus; other ways into Info keep their existing behavior.
document.addEventListener('coral:dock-changed', () => {
    if (remindersOpener && document.body.dataset.dockOpen === '0') {
        const opener = remindersOpener; remindersOpener = null; focusRemindersFor = null;
        if (opener.isConnected && !opener.hidden) opener.focus();
    }
}); // listener-ok: one lazy Info listener for the shortcut's close/return path
document.addEventListener('keydown', e => {
    if (!remindersOpener || e.key !== 'Escape' || e.defaultPrevented || !e.target.closest?.('#agentic-state') || e.target.closest('dialog')) return;
    e.preventDefault(); window.toggleAgenticPanel?.(false);
}); // listener-ok: one lazy Info listener; only the shortcut's own panel handles Escape
