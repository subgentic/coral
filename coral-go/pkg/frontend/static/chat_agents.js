/* Agent-specific chat semantics.
 *
 * Transcript readers normalize every CLI into the same small message shape.
 * This layer handles the remaining differences that are presentation
 * semantics rather than transport concerns: whether assistant prose is an
 * in-progress update or a final reply, and how native tool names are shown.
 */

class ChatAgentAdapter {
    assistantPlacement(_message) { return "final"; }
    foldsToolPreamble() { return true; }

    toolView(tool) {
        return {
            name: tool.name || "Tool",
            icon: tool.name || "Tool",
            isQuestion: tool.name === "AskUserQuestion",
            questionLabel: "Question",
        };
    }
}

// Named adapters make agent selection explicit even while they share today's
// default behavior. Their overrides can evolve independently as each CLI's
// transcript gains richer semantics.
class ClaudeChatAdapter extends ChatAgentAdapter {}
class PiChatAdapter extends ChatAgentAdapter {}

class CodexChatAdapter extends ChatAgentAdapter {
    // Standalone Codex assistant messages (including phase: "commentary") stay
    // outside .work-group via the inherited "final" placement, matching Claude
    // and Pi (#28879); prose on a message that also carries tool_uses still
    // folds as a preamble in chat_messages.js.

    toolView(tool) {
        const sourceName = tool.name || "Tool";
        const raw = tool.operation || sourceName;
        const leaf = raw.split(/__|\./).pop();
        const views = {
            exec: ["Tools", "Bash"],
            exec_command: ["Command", "Bash"],
            shell: ["Command", "Bash"],
            apply_patch: ["Changes", "Edit"],
            view_image: ["Image", "Read"],
            imagegen: ["Image", "Write"],
            request_user_input: ["Question", "AskUserQuestion"],
            request_user_input_async: ["Question", "AskUserQuestion"], // Codex 0.180 (#29250)
            web__run: ["Web", "WebSearch"],
            web_search: ["Web", "WebSearch"],
            spawn_agent: ["Agent", "Agent"],
            send_message: ["Agent message", "Agent"],
            wait_agent: ["Agent", "Agent"],
        };
        const [name, icon] = views[raw] || views[leaf] || [leaf || raw, raw];
        return {
            name,
            icon,
            isQuestion: (/^request_user_input(_async)?$/.test(raw) || /^request_user_input(_async)?$/.test(leaf)) && Array.isArray(tool.questions),
            questionLabel: "Question",
        };
    }
}

class AgyChatAdapter extends ChatAgentAdapter {
    // AGY emits mid-turn progress updates and markdown summaries on the same
    // PLANNER_RESPONSE message as its tool_uses; keep that prose top-level (#28904).
    foldsToolPreamble() { return false; }

    toolView(tool) {
        const sourceName = tool.name || "Tool";
        const raw = tool.operation || sourceName;
        const leaf = raw.split(/__|\./).pop();
        const views = {
            run_command: ["Command", "Bash"],
            read_file: ["Read", "Read"],
            write_file: ["Write", "Write"],
            edit_file: ["Edit", "Edit"],
            view_file: ["View", "Read"],
            write_to_file: ["Write", "Write"],
            replace_file_content: ["Edit", "Edit"],
            ask_question: ["Question", "AskUserQuestion"],
            read_url_content: ["Web", "WebSearch"],
            search_web: ["WebSearch", "WebSearch"],
            invoke_subagent: ["Subagent", "Agent"],
            send_message: ["Message", "Agent"],
            manage_subagents: ["Subagents", "Agent"],
            schedule: ["Schedule", "Tool"],
            manage_task: ["Task", "Tool"],
            generate_image: ["Image", "Write"],
            define_subagent: ["Define Subagent", "Agent"],
        };
        const [name, icon] = views[raw] || views[leaf] || [leaf || raw, raw];
        return {
            name,
            icon,
            isQuestion: raw === "ask_question" || leaf === "ask_question" || raw === "AskUserQuestion" || leaf === "AskUserQuestion",
            questionLabel: "Question",
        };
    }
}

const DEFAULT_ADAPTER = new ChatAgentAdapter();
const agyAdapter = new AgyChatAdapter();
const ADAPTERS = new Map([
    ["claude", new ClaudeChatAdapter()],
    ["agy", agyAdapter],
    ["antigravity", agyAdapter],
    ["gemini", agyAdapter],
    ["codex", new CodexChatAdapter()],
    ["pi", new PiChatAdapter()],
]);

export function chatAgentAdapter(agentType) {
    return ADAPTERS.get(agentType) || DEFAULT_ADAPTER;
}
