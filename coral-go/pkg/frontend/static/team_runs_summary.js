/* New team step 2: the line under "Workers run as" and "Orchestrators run as", in plain words (task #22822): who runs on which model, and who was set by hand. */
const names = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
/** members: [{ kind: 'worker' | 'orch', name, hand, model }] -> "Lead Dev and QA run on Sonnet 5.5. The Orchestrator runs on Opus 5.5. QA: Haiku 5.5, set by hand." */
export function runsSummary(members) {
    const out = [];
    for (const kind of ['worker', 'orch']) {
        const groups = new Map();
        for (const m of members) if (m.kind === kind && !m.hand) groups.set(m.model, [...(groups.get(m.model) || []), m.name]);
        for (const [model, list] of groups) {
            const lone = list.length === 1, who = lone && list[0] === 'Orchestrator' ? 'The Orchestrator' : names(list);
            out.push(`${who} run${lone ? 's' : ''} on ${model}.`);
        }
    }
    for (const m of members) if (m.hand) out.push(`${m.name}: ${m.model}, set by hand.`);
    return out.join(' ');
}
