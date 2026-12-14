/* The words of a search that a list's state filter hides matches of (task #26570, walk #26565 MUST 2): the Goals list (the Inbox folder and the team tab) and a goal's Tasks tab say what the other states hold, with one click to All.
 * Pure, lazy (its pages are), off the start path. */
/** A search the State filter hides matches of (task #26570, walk #26565): "No active goal matches. 2 done or dropped goals match." with nothing shown, "1 more done goal matches." under the shown ones; '' when no other state matches. `others` is { state: count }. */
export function otherStatesText(which, shown, others, noun = 'goal') {
    const keys = Object.keys(others).filter(k => others[k] > 0), n = keys.reduce((a, k) => a + others[k], 0), say = k => (k === 'proposed' ? 'backlog' : k);
    if (!n) return '';
    const states = keys.length > 1 ? `${keys.slice(0, -1).map(say).join(', ')} or ${say(keys[keys.length - 1])}` : say(keys[0]), them = `${states} ${noun}${n === 1 ? ' matches' : 's match'}.`;
    return shown ? `${n} more ${them}` : `No ${say(which)} ${noun} matches. ${n} ${them}`;
}
/** Its button: one click to every state. */
export const otherStatesAction = (others) => (Object.values(others).reduce((a, b) => a + b, 0) === 1 ? 'Show it' : 'Show them');
