// The generic notice carries no scope. Matching it only selects a renderer.
// The gated record must also match the ask's computer, board and message ID.
export function requestHint(ask) {
    if (ask?.kind !== 'ask') return null;
    const match = /^Authorization request ([1-9]\d*) from .+ is waiting for the Operator's decision on its card\. This text is not the decision\.$/.exec(ask.text);
    return match ? Number(match[1]) : null;
}
