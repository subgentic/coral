/* First-team chat (#24474): resume its three suggestions until an answer, and
 * make this first open a chat alone, with the provider named in its header. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { toggleAgenticPanel } from './sidebar.js';
import { browserLocal } from './safe_storage.js';
import { dockKey, dockKind, dockOpenByDefault } from './dock_page.js';
import { isPhoneLayout } from './phone_layout.js';
import { loadStyles } from './lazy_styles.js';
import { build, liveRoute } from './routes.js';
import { sessionServer } from './server_base.js';
import { showTerminalView } from './live_view_mode.js';
const { firstTeamChat, rememberFirstTeamChat, updateFirstTeamChat, isFirstTeamChat } = await importOnce('./first_team_chat_state.js');
export { rememberFirstTeamChat };
export const IDEAS = ['Build a small to-do web app', 'Work on a project I already have', 'Show me how a team works'];
const STUCK_AFTER_S = 90; // as chat_prompt_empty.js's CHECK_AFTER_S
let watch = null, headerWatch = null, preparingWatch = null, generation = 0, temporaryDock = false;

// The welcome chat's layout is not the person's saved layout for every agent.
function showDockWithoutSaving(open) {
    const key = dockKey('coral-agentic-collapsed'), saved = browserLocal.get(key);
    toggleAgenticPanel(open);
    if (saved === null) browserLocal.remove(key);
    else browserLocal.set(key, saved);
}
function restoreDock() {
    if (!temporaryDock) return;
    temporaryDock = false;
    if (dockKind() !== 'agent' || isPhoneLayout()) return;
    const saved = browserLocal.get(dockKey('coral-agentic-collapsed'));
    showDockWithoutSaving(saved === null ? dockOpenByDefault() : saved !== 'true');
}

function stopIdeas() {
    watch?.disconnect(); watch = null;
    document.getElementById('first-team-ideas')?.remove();
}
function decorateHeader() {
    if (!isFirstTeamChat()) return;
    const s = state.currentSession, team = document.getElementById('terminal-header-team');
    const provider = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }[s.agent_type];
    if (!team || !provider) return;
    const text = `${s.board_label || 'demo-team'} · ${provider}`;
    if (team.textContent !== text) team.textContent = text;
    document.getElementById('terminal-header-context')?.removeAttribute('hidden');
}

// This first chat already watches its transcript for suggestions. Keep preparation here too,
// so ordinary chats and the startup graph need no first-team dependency.
function syncPreparing(chat) {
    const row = state.liveSessions.find(s => s.session_id === state.currentSession?.session_id) || state.currentSession;
    const preparing = isFirstTeamChat() && !row?.sleeping && !row?.not_started && !chat.querySelector('.assistant, .chat-needs-input, .chat-load-error');
    let empty = chat.querySelector(':scope > .chat-empty');
    if (!preparing) {
        if (empty?.querySelector('.chat-empty-title')?.textContent === 'Your Orchestrator is getting ready…') empty.remove();
        return;
    }
    if (!empty) {
        empty = document.createElement('div'); empty.className = 'chat-empty'; empty.setAttribute('role', 'status');
        empty.innerHTML = '<div class="chat-empty-title"></div><div class="chat-empty-hint"></div>';
        chat.append(empty);
    }
    const title = empty.querySelector('.chat-empty-title'), hint = empty.querySelector('.chat-empty-hint');
    if (title.textContent !== 'Your Orchestrator is getting ready…') title.textContent = 'Your Orchestrator is getting ready…';
    // A CLI that has sent no first event for 90 s (task #25092, the phone walk: 488 s counted and nothing said what to check): the words every agent's chat says then, and a Restart.
    const cli = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' }[row?.agent_type] || 'the agent';
    const stuck = row?.starting === true && Date.now() - Date.parse(row.created_at || '') >= STUCK_AFTER_S * 1000;
    const stuckWords = stuck ? `Still not ready after ${STUCK_AFTER_S} s. Check that ${cli} is installed and signed in, then open the terminal to see what it says, or restart it.` : '';
    if (hint.textContent !== stuckWords) hint.textContent = stuckWords;
    // The empty-state timer rewrites hint text. Keep the focused link outside that node.
    let terminal = empty.querySelector(':scope > .first-team-terminal');
    if (!terminal) {
        terminal = document.createElement('a'); terminal.className = 'first-team-terminal';
        terminal.textContent = 'See terminal…';
        terminal.addEventListener('click', e => {
            if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault(); showTerminalView();
        });
        hint.after(terminal);
    }
    const href = build(liveRoute(sessionServer(state.currentSession), state.currentSession.session_id)) + '?view=terminal';
    if (terminal.getAttribute('href') !== href) terminal.setAttribute('href', href);
    let restart = empty.querySelector(':scope > .first-team-restart');
    if (!restart) {
        restart = document.createElement('button'); restart.type = 'button'; restart.className = 'btn btn-small first-team-restart';
        restart.textContent = 'Restart'; restart.title = 'Starts a fresh conversation; the instructions are sent again';
        restart.dataset.onClick = 'agent-restart-same'; // the row menu's Restart, same settings
        terminal.after(restart);
    }
    const who = { name: row.name || '', agentType: row.agent_type || '', sessionId: row.session_id }; // the live row's: its name can change after the launch (the team's name)
    if (Object.keys(who).some(k => restart.dataset[k] !== who[k])) Object.assign(restart.dataset, who);
    if (restart.hidden === stuck) restart.hidden = !stuck;
    const standing = empty.querySelector('.chat-standing');
    if (standing) { standing.hidden = true; standing.querySelector('button')?.removeAttribute('data-session-id'); }
}

export async function resumeFirstChat() {
    const mine = ++generation;
    preparingWatch?.disconnect(); preparingWatch = null;
    headerWatch?.disconnect(); headerWatch = null;
    if (!isFirstTeamChat()) { restoreDock(); stopIdeas(); return; }
    await loadStyles('first_team.css');
    if (mine !== generation || !isFirstTeamChat()) return;
    const chat = document.getElementById('live-history-messages');
    if (chat) { syncPreparing(chat); preparingWatch = new MutationObserver(() => syncPreparing(chat)); preparingWatch.observe(chat, { childList: true, subtree: true, characterData: true }); }
    decorateHeader();
    const header = document.getElementById('terminal-header-context');
    if (header) { headerWatch = new MutationObserver(decorateHeader); headerWatch.observe(header, { childList: true, subtree: true, characterData: true }); }
    if (!firstTeamChat().opened) {
        if (mine !== generation || !isFirstTeamChat()) return;
        showDockWithoutSaving(false);
        temporaryDock = !isPhoneLayout();
        updateFirstTeamChat({ opened: true });
    }
    if (mine !== generation || !isFirstTeamChat()) return;
    if (firstTeamChat().pending) await offerIdeas(state.currentSession.session_id);
    else stopIdeas();
}

export async function offerIdeas(sessionId) {
    await loadStyles('first_team.css');
    if (!isFirstTeamChat() || state.currentSession.session_id !== sessionId) return;
    const input = document.getElementById('command-input'), chat = document.getElementById('live-history-messages');
    if (!input || !chat) return;
    stopIdeas();
    const done = () => { updateFirstTeamChat({ pending: false }); stopIdeas(); };
    if (chat.querySelector('.chat-bubble.human')) { done(); return; }
    const row = document.createElement('div'); row.id = 'first-team-ideas'; row.className = 'first-team-ideas'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Suggestions');
    for (const idea of IDEAS) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small'; b.textContent = idea;
        b.addEventListener('click', () => { input.value = idea; input.dispatchEvent(new Event('input', { bubbles: true })); done(); input.focus(); importOnce('./controls.js').then(m => m.sendCommand()).catch(() => {}); });
        row.append(b);
    }
    chat.append(row);
    watch = new MutationObserver(() => {
        if (!isFirstTeamChat() || state.currentSession.session_id !== sessionId) return;
        if (chat.querySelector('.chat-bubble.human')) { done(); return; }
        if (!row.isConnected) chat.append(row);
    });
    watch.observe(chat, { childList: true, subtree: true });
}
