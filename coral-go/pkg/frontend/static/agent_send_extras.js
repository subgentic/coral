/* Relocated agent send helpers (team reminder, starting instructions, message-board instructions).
 * Loaded lazily when invoked from the agent header ⋯ menu (#27640). */
import { state } from './state.js';
import { showToast } from './utils.js';
import { sleepingBlocked } from './control_runtime.js';
import { hubBlocked } from './hub_access.js';
import { sendCommand } from './controls.js';

const DEFAULT_TEAM_REMINDER_ORCHESTRATOR = "Remember to coordinate with your team and check the message board for updates";
const DEFAULT_TEAM_REMINDER_WORKER = "Remember to work with your team";

function isOrchestratorSession(session) {
    if (!session) return false;
    const name = (session.display_name || "").toLowerCase();
    const title = (session.board_job_title || "").toLowerCase();
    return name.includes("orchestrator") || title.includes("orchestrator");
}

export async function sendCommandWithTeam() {
    if (!state.currentSession || state.currentSession.type !== "live") {
        showToast("No live session selected", true);
        return;
    }

    if (sleepingBlocked() || await hubBlocked(state.currentSession)) return; // before the reminder is added to the draft
    const input = document.getElementById("command-input");
    const s = state.settings || {};
    const isOrch = isOrchestratorSession(state.currentSession);
    const reminder = isOrch
        ? (s.team_reminder_orchestrator || DEFAULT_TEAM_REMINDER_ORCHESTRATOR)
        : (s.team_reminder_worker || DEFAULT_TEAM_REMINDER_WORKER);

    const current = input.value.trim();
    input.value = current ? `${current}\n\n${reminder}` : reminder;
    await sendCommand();
}

const BOARD_PROTOCOL = `You have access to a shared message board for team communication. Use these commands:

- coral-board post "<message>" [--to "agent1,agent2"] — Post a message (--to auto-prepends @mentions)
- coral-board read — Read recent messages
- coral-board read --all — Read all messages

Guidelines:
- Post status updates so the team knows what you're working on
- When you have a new message, Coral will notify you
- Keep messages concise and actionable
- When done with a task, post your results to the board`;

export async function sendBoardProtocol() {
    if (!state.currentSession || state.currentSession.type !== "live") {
        showToast("No live session selected", true);
        return;
    }
    if (sleepingBlocked() || await hubBlocked(state.currentSession)) return; // before the protocol is added to the draft
    const input = document.getElementById("command-input");
    const current = input.value.trim();
    input.value = current ? `${current}\n\n${BOARD_PROTOCOL}` : BOARD_PROTOCOL;
    await sendCommand();
}

export async function resendInputPrompt() {
    if (!state.currentSession || state.currentSession.type !== "live") {
        showToast("No live session selected", true);
        return;
    }
    if (sleepingBlocked() || await hubBlocked(state.currentSession)) return; // before the prompt replaces the draft
    const s = state.currentSession;
    const boardName = s.board_project || "";
    if (!boardName) {
        showToast("No board found for this session", true);
        return;
    }
    const isOrch = isOrchestratorSession(s);
    let defaults = {};
    try {
        const res = await fetch("/api/settings/default-prompts");
        defaults = await res.json();
    } catch { /* use fallbacks below */ }
    const settings = state.settings || {};
    const promptTemplate = isOrch
        ? (settings.default_prompt_orchestrator || defaults.default_prompt_orchestrator || "")
        : (settings.default_prompt_worker || defaults.default_prompt_worker || "");
    if (!promptTemplate) {
        showToast("No default prompt configured", true);
        return;
    }
    const prompt = promptTemplate.replace(/\{board_name\}/g, boardName);
    const input = document.getElementById("command-input");
    input.value = prompt;
    await sendCommand();
}
