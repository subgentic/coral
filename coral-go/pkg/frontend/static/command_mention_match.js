// Slash matching and the local reminder command load only when a slash is typed.
import { highlightRuns } from './mention_list.js';
import { isCloud, isLocalServer, sessionServer } from './server_base.js';
import { importOnce } from './import_once.js';
export function reminderCommands(current, s) {
    const commands = Array.isArray(current) ? [...current] : [];
    if (s?.type === 'live' && s.session_id && s.agent_type !== 'terminal' && !isCloud() && isLocalServer(sessionServer(s))) commands.push({ name: 'reminders', command: '/reminders', description: 'Reminders for this agent', reminders: true });
    return commands;
}
export function openReminderCommand(input, start, cursor) {
    input.value = input.value.slice(0, start) + input.value.slice(cursor);
    input.selectionStart = input.selectionEnd = start;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    importOnce('./info_tab.js').then(m => m.openReminders());
}
export function fuzzyFilter(commands, query) {
    if (!Array.isArray(commands)) return [];
    if (!query) return commands.slice();

    const qLower = query.toLowerCase();
    const scored = [];

    for (const cmd of commands) {
        const searchText = (cmd.name + " " + (cmd.description || "")).toLowerCase();
        const matchResult = fuzzyMatch(searchText, qLower);
        if (matchResult !== null) {
            scored.push({ cmd, score: matchResult });
        }
    }

    // Sort by score (lower = better match)
    scored.sort((a, b) => a.score - b.score);
    return scored.map(s => s.cmd);
}

function fuzzyMatch(text, query) {
    // Walk text left-to-right matching query chars in order
    // Returns a score (lower is better) or null if no match
    let qi = 0;
    let score = 0;
    let lastMatchPos = -1;

    for (let ti = 0; ti < text.length && qi < query.length; ti++) {
        if (text[ti] === query[qi]) {
            // Bonus for consecutive matches
            if (lastMatchPos === ti - 1) {
                score -= 1;
            }
            // Bonus for matching at word boundaries
            if (ti === 0 || text[ti - 1] === ' ' || text[ti - 1] === '-' || text[ti - 1] === '/') {
                score -= 2;
            }
            lastMatchPos = ti;
            score += ti; // Penalize matches later in the string
            qi++;
        }
    }

    // All query chars must match
    if (qi < query.length) return null;
    return score;
}

export function highlightParts(command, query) {
    if (!query) return [command];
    // The query is matched against name (without /), but we display the full /command
    // Strip the leading / from command for matching purposes
    const cmdBody = command.startsWith("/") ? command.slice(1) : command;
    const lower = cmdBody.toLowerCase();
    const qLower = query.toLowerCase();

    const matched = new Set();
    let qi = 0;
    for (let fi = 0; fi < lower.length && qi < qLower.length; fi++) {
        if (lower[fi] === qLower[qi]) {
            matched.add(fi + 1); // +1 to account for the leading /
            qi++;
        }
    }
    return highlightRuns(command, matched);
}

