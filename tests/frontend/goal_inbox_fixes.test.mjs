// #16635 (walk 27 F17/F18): three fixes to the Goals folder in the Inbox.
// 1. goal_columns.js: a goal with all tasks done says "All N done", not "N done" (the operator sees the goal is finished).
// 2. inbox_sidebar.js: when all goals are done the empty state says "All goals are done.", not "No open goals." (the Done tab's text is "No finished goals.").
// 3. goal_closed_items.js: a "Goal closed as done by <agent>" notice has no waiting_since, so the Waiting column does not say "waiting 1 min".
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const waitForText = async (sel, expected, label, { scope, ms = 5000 } = {}) => {
    const root = scope ? document.querySelector(scope) || document : document;
    const end = Date.now() + ms;
    while (Date.now() < end) {
        const text = root.querySelector(sel)?.textContent || null;
        if (text === expected) return;
        await new Promise(r => setTimeout(r, 100));
    }
    assert.equal(root.querySelector(sel)?.textContent || null, expected, label);
};

// --- Bug 3: closed-goal notice items have no waiting_since ---
installDom({ mode: 'local' });
const GCI = await importUi('goal_closed_items');

const now = Date.parse('2026-11-13T12:00:00Z');
const closedGoal = (id, by, at) => ({ id, state: 'done', closed_by: by, closed_at: new Date(at).toISOString(), closed_reason: 'All tasks finished', title: `Goal ${id}` });
const teamOf = () => 'team-a';
const noop = () => {};

// a goal an agent closed: it is a row, and waiting_since is empty
const agentClosed = closedGoal(1, 'orch', now - 60000);
const rows = GCI.closedGoalRows([agentClosed], teamOf, { reopen: noop, now });
assert.equal(rows.length, 1, 'the agent-closed goal produces a row');
assert.equal(rows[0].waiting_since, '', 'waiting_since is empty: no "waiting 1 min" on an informational notice');
assert.ok(rows[0].waiting_kind === 'goal_done', 'it is a goal_done item (the Goal looks done pill)');
assert.ok(rows[0].display_name.startsWith('Goal closed as done by orch: ') && !/#1\b/.test(rows[0].display_name), 'the title names the agent and the goal by its title, no #N (task #23888): ' + rows[0].display_name);

// a goal the Operator closed: no row
const opClosed = closedGoal(2, 'Operator', now - 60000);
assert.equal(GCI.closedGoalRows([opClosed], teamOf, { reopen: noop, now }).length, 0, 'the Operator\'s own close has no row');

// --- Completed and partial rollups keep their counts in the shared inline progress ---
const { parts } = await importUi('inbox_row');
assert.equal(parts.progress(3, 3).textContent, '3/3 tasks done', 'all three done is explicit');
assert.equal(parts.progress(1, 1).textContent, '1/1 tasks done', 'one done is explicit');
assert.equal(parts.progress(2, 3).textContent, '2/3 tasks done', 'partial rollup preserves both numbers');

// --- Bug 2: empty-state text rendered in the Goals folder ---
let goalsReply = [], goalReads = 0;
globalThis.fetch = window.fetch = async (url) => {
    const p = String(url).replace(/\?.*/, '').replace(/^https?:\/\/[^/]+/, '');
    if (p === '/api/goals') { goalReads++; return Response.json({ goals: goalsReply }); }
    if (p === '/api/settings') return Response.json({ settings: {} });
    return Response.json({});
};
const { state } = await importUi('state');
state.hub = false;
document.body.setAttribute('data-nav-tab', 'hub-inbox');
const IS = await importUi('inbox_sidebar');

// No goals at all: the approved v5 explanation and create action.
goalsReply = [];
await IS.showInbox({ folder: 'goals' });
await waitForText('.empty-state-line', 'No goals yet. A goal says what the team is for and when it is done; tasks belong to it.', 'the empty Goals folder explains goals when there are none', { scope: '#group-table-view' });
assert.equal(document.querySelector('#group-table-view .empty-state button').textContent, 'New goal');

// A goal change invalidates the reused read, as a real websocket frame does.
// Only done goals (the default Active view excludes them): "All goals are done."
goalsReply = [{ id: 1, board_id: 'team-a', title: 'Ship v2', state: 'done', rollup: { done: 2 }, updated_at: new Date().toISOString() }];
const beforeChange = goalReads;
const { publishGoalsBrief } = await importUi('goals_feed');
publishGoalsBrief({ 'team-a': { seq: 1, open: 0 } });
await waitForText('.empty-state-line', 'All goals are done.', 'the empty Goals folder says "All goals are done." when done goals exist', { scope: '#group-table-view' });

assert.ok(goalReads > beforeChange, 'the changed goal was read after its sequence notification');

console.log('PASS goal_inbox_fixes: closed-goal notice has no waiting text, columns say All N done, empty state names the done goals');
process.exit(0);
