/* The robot on the agent page (#15152): "Copy for an agent" in the header's action slot, with the open agent's name and where in the docs to read (sessions). Loaded when an agent opens; the button stays across agents and reads the open one when pressed. */
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
// Load the agent-only features together before the compact phone chrome is shown.
const [{ firstTeamChat }, { agentCopyIn }] = await Promise.all([importOnce('./first_team_chat_state.js'), importOnce('./agent_copy_button.js'), loadStyles('phone_agent_bar.css'), importOnce('./phone_agent_chrome.js')]);
document.querySelector('#live-session-view .terminal-header')?.setAttribute('data-more', ''); // retain the legacy Details state; compact phone chrome owns its single row

/** Each time an agent opens: the robot is on its page, and an open Branches tab follows the agent (it moved here from sessions.js so the start path carries one lazy call, #15152). */
export function onAgent() {
    if (firstTeamChat()) importOnce('./first_team_ideas.js').then(m => m.resumeFirstChat()).catch(() => {});
    agentCopyIn(document.querySelector('#live-session-view .session-title-actions'), 'agent', () => {
        const s = state.currentSession;
        return s ? `Agent “${s.display_name || s.name}” (${s.agent_type || 'agent'}, session ${s.session_id}): coral-agent info shows its own state; its chat is GET /api/sessions/live/${s.name}/chat.` : 'A Coral agent page.';
    });
    if (document.getElementById('agentic-panel-branches')?.classList.contains('active')) importOnce('./branches_tab.js').then(m => m.loadBranches()).catch(() => {});
}
