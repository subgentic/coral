/* "Goal #N closed as done by <agent>" (#15257, Beta walk 12 H1): a goal an agent closed is a row of Needs you with Reopen, so the person sees it and can undo it in one tap. It was first listed and not counted (the welcome notes' rule,
 * #11622): it is no alarm, and the server's needs-you count, the phone push and the Hub projection know nothing of it. A goal the person made is COUNTED in the badge and the sidebar until they dismiss or reopen it (#16753, the
 * Operator: "put it into the needs you"); one an agent proposed is listed only. Dismiss is kept in this browser, keyed by the goal and the time it was closed, so a goal
 * that is reopened and closed again shows again. Lives in its own module: the Inbox sidebar imports it when it is built, never at start. */
import { browserLocal } from './safe_storage.js';
import { boardFetch, pathId } from './server_base.js';
import { visibleName } from './artifact_names.js'; // the name as the file lists show it, without the characters that hide or reorder it (not artifact_item.js: this module loads with the Inbox)
const KEY = 'coral_goal_closed_dismissed', WINDOW_MS = 14 * 864e5, MAX = 100;
const keyOf = (team, g) => `${team}|${g.id}|${g.closed_at || ''}`;
const read = () => { try { const v = JSON.parse(browserLocal.get(KEY) || '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } };
const write = list => browserLocal.set(KEY, JSON.stringify(list.slice(-MAX)));

/** Whether the goal was closed as done by an agent (not by the Operator, not unknown) within the last 14 days. */
export const closedByAgent = (g, now = Date.now()) => {
    const by = String((g && g.closed_by) || '').trim(), at = Date.parse(g && g.closed_at);
    return String((g && g.state) || '').toLowerCase() === 'done' && !!by && by !== 'Operator' && Number.isFinite(at) && now - at < WINDOW_MS && now >= at - 6e4;
};

/** Whether the person made the goal (the Operator, or a Hub user): only such a close is counted in Needs you (#16753); an agent closing a goal an agent proposed is listed only. */
export const madeByPerson = g => /^(Operator|hub-user-)/i.test(String((g && g.created_by) || '').trim());

/* What was made (task #25094, walk M4: after the last approval the Inbox only said "You're all caught up"): a goal the person started that an agent closed names its newest file, and the row's button opens it.
 * Read once per goal and close (keyed as Dismiss is), only for the rows that are shown. */
const results = new Map();
const fileName = item => { const n = visibleName(item.name); return n && !/^(?:coral:\/\/artifacts\/)?[a-f0-9]{64}(?:\.[a-z0-9]+)?$/i.test(n) ? n : visibleName(item.task_title) || 'a file'; };
/** Reads the newest file on each shown row's goal; true when one was found since the last call (the caller redraws). */
export async function readResults(goals, teamOf, now = Date.now()) {
    const gone = new Set(read()), want = (goals || []).filter(g => closedByAgent(g, now) && madeByPerson(g) && teamOf(g) && !gone.has(keyOf(teamOf(g), g)) && !results.has(keyOf(teamOf(g), g)));
    const found = await Promise.all(want.map(async g => {
        const key = keyOf(teamOf(g), g);
        try {
            const r = await boardFetch(teamOf(g), `/artifacts?goal=${pathId(g.id)}&versions=newest&sort=newest&limit=1`);
            if (!r.ok) return false; // not kept: read again next time
            const item = ((await r.json()) || {}).artifacts?.[0] || null;
            results.set(key, item); return !!item;
        } catch { return false; }
    }));
    return found.some(Boolean);
}
/** The newest file read for the goal, or null. */
export const resultOf = (team, g) => results.get(keyOf(team, g)) || null;

/** The rows: one per such goal not dismissed here. reopen(g) puts the goal back to active; the caller redraws after both it and a dismiss. open(g, item) opens the goal's result: a goal the person
 * started whose newest file is known says "Result: <file>" and its button is Open result, with Reopen goal in its menu. */
export function closedGoalRows(goals, teamOf, { reopen, open, dismissed = () => {}, now = Date.now() } = {}) {
    const gone = new Set(read());
    return (goals || []).filter(g => closedByAgent(g, now) && teamOf(g) && !gone.has(keyOf(teamOf(g), g))).map(g => {
        const team = teamOf(g), title = `Goal closed as done by ${String(g.closed_by).trim()}: ${String(g.title || '').trim() || 'untitled'}` /* no #N in the Inbox (task #23888) */;
        const item = open && madeByPerson(g) ? resultOf(team, g) : null, made = item ? `Result: ${fileName(item)}` : '';
        const text = made || String(g.closed_reason || '').trim() || String(g.title || '');
        const welcome = { id: `goalclosed:${team}:${g.id}`, title, text, go: item ? 'Open result' : 'Reopen', dismiss: true, run: item ? () => open(g, item) : () => reopen(g), onDismiss: () => { write([...read(), keyOf(team, g)]); dismissed(g); }, onUndo: () => { write(read().filter(k => k !== keyOf(team, g))); dismissed(g); } };
        if (item) { welcome.open = () => open(g, item); welcome.more = [{ label: 'Reopen goal', title: 'Put the goal back to active; the team reads it on the board', run: () => reopen(g) }]; }
        return { goalClosed: g, welcome, session_id: `goal_closed:${team}:${g.id}`, display_name: title, board_project: '', server: '', waiting_kind: 'goal_done', waiting_summary: text, waiting_since: '' };
    });
}
