/* A team's Needs you group (task #27984, the Operator: "Agents are stuck on needs me, but its not showing in the UI"). The team's "N needs you" counted items the rows never showed: an asleep agent's
 * question or wait (its row folded under Sleeping, its mark the moon), or an agent whose row sat under On a task. The desktop Teams list and the phone's team list and sheet list every item of that count
 * at the top of the team: each agent once, with what it needs, and the group's number is the count itself, so the two always agree. An item with no agent row (an access notice) is one line that opens the
 * team's Needs you. Loaded with the team lists; it reads the count's rows from inbox_sidebar.js, which the lists already wait for. */
import { loadedModule } from './import_once.js';
import { sessionStateInfo } from './session_state.js';

const isAgent = s => s.agent_type !== 'terminal';
/** What one item asks of the person, in a few words: an agent's question to the person, else its state and the words its wait carries ("Needs input · Sign in: This session belongs to another account"). */
export function needWords(r, s) {
    const sum = String(r.waiting_summary || '').trim();
    if (r.operatorAsk) return `Asks you: ${sum}`;
    const label = sessionStateInfo(r.session_id === s.session_id ? r : s).label;
    return sum && sum !== label ? `${label}: ${sum}` : label;
}
/** The team's needs: n, the count the team row says; by, each agent behind it with its items' words; loose, the items no agent row of the team stands for. */
export function teamNeeds(t) {
    const items = loadedModule('./inbox_sidebar.js')?.teamBlockedUnread?.(t.key) || [], by = new Map();
    let loose = 0;
    const who = r => t.agents.find(s => isAgent(s) && s.session_id === r.session_id) || (r.operatorAsk ? t.agents.find(s => isAgent(s) && !s.archived && (s.board_subscriber_id || s.name) === r.operatorAsk.asker) : null);
    for (const r of items) {
        const s = who(r);
        if (!s) { loose++; continue; }
        if (!by.has(s)) by.set(s, []);
        by.get(s).push(needWords(r, s));
    }
    return { n: items.length, by, loose };
}
