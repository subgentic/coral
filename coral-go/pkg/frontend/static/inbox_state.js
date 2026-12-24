// The Inbox's remembered choices (audit FE 4, step 1): a leaf module like launch_state.js, so the folders that split out of inbox_sidebar.js read one object and never import the sidebar back.
// Each choice is kept in this browser under the same key as before; the setters here only persist. The sidebar's own setters add the redraw.
import { browserLocal } from './safe_storage.js';

export const NEEDS_TAB_KEY = 'coral-inbox-needs-tab';
export const AGENT_STATE_KEY = 'coral-inbox-agent-state', AGENT_GROUP_KEY = 'coral-inbox-agent-group';
export const GROUP_REVIEW_KEY = 'coral-inbox-group-review-goal', GROUP_MODE_KEY = 'coral-inbox-group-mode', ACTIVITY_GROUP_MODE_KEY = 'coral-inbox-activity-group-mode';
export const GROUP_MODES = ['none', 'goal', 'task'];
export const SHOW_TASKS_KEY = 'coral-inbox-needs-show-tasks';
export const SAVED_KINDS = [['all', 'All'], ['file', 'Files'], ['message', 'Messages']], SAVED_KIND_KEY = 'coral-inbox-saved-kind';

const groupMode = GROUP_MODES.includes(browserLocal.get(GROUP_MODE_KEY)) ? browserLocal.get(GROUP_MODE_KEY) : (browserLocal.get(GROUP_REVIEW_KEY) === 'true' ? 'task' : 'none');
const fresh = browserLocal.get(GROUP_MODE_KEY) === null && browserLocal.get(GROUP_REVIEW_KEY) === null; // #22094: a fresh Needs you opens grouped by Goal; an explicit None stays
export const inbox = {
    needsTab: browserLocal.get(NEEDS_TAB_KEY) === 'agent' ? 'agent' : 'you', // the two tabs of Needs you (#19904): Waiting on you, Waiting on an agent
    agentState: ['awake', 'asleep', 'archived'].includes(browserLocal.get(AGENT_STATE_KEY)) ? browserLocal.get(AGENT_STATE_KEY) : '',
    agentGroup: browserLocal.get(AGENT_GROUP_KEY) === 'agent',
    agentGoal: !['agent', 'none'].includes(browserLocal.get(AGENT_GROUP_KEY)), // Goal until the person picks, as Waiting on you (mock v3, task #23162)
    groupMode: fresh ? 'goal' : groupMode, // Group by (#14729): None, Goal, Goal and task. Old checkbox 'on' maps to Goal and task.
    groupReviews: fresh || groupMode !== 'none',
    byTask: !fresh && groupMode === 'task',
    // Activity keeps a Group by of its own (#22043): the first load after the split copies Needs you's choice into Activity's key once, then each page reads and saves only its own.
    activityGroupMode: (() => { const own = browserLocal.get(ACTIVITY_GROUP_MODE_KEY); if (GROUP_MODES.includes(own)) return own; browserLocal.set(ACTIVITY_GROUP_MODE_KEY, groupMode); return groupMode; })(),
    needsShowTasks: browserLocal.get(SHOW_TASKS_KEY) !== 'off', // Show tasks (goal #347, task #22404): with Group by Goal, a task's row over its items; On unless turned Off
    savedKind: (k => (SAVED_KINDS.some(([key]) => key === k) ? k : 'all'))(browserLocal.get(SAVED_KIND_KEY)),
};

export function pickNeedsTab(tab) { inbox.needsTab = tab; browserLocal.set(NEEDS_TAB_KEY, tab); }
export function pickAgentState(v) { inbox.agentState = v; browserLocal.set(AGENT_STATE_KEY, v); }
export function pickAgentGroup(v) { inbox.agentGroup = v === 'agent'; inbox.agentGoal = v === 'goal'; browserLocal.set(AGENT_GROUP_KEY, inbox.agentGroup || inbox.agentGoal ? v : 'none'); }
export function pickGroupMode(mode) {
    inbox.groupMode = GROUP_MODES.includes(mode) ? mode : 'none'; inbox.groupReviews = inbox.groupMode !== 'none'; inbox.byTask = inbox.groupMode === 'task';
    browserLocal.set(GROUP_MODE_KEY, inbox.groupMode); browserLocal.set(GROUP_REVIEW_KEY, String(inbox.groupReviews));
}
export function pickActivityGroupMode(mode) { inbox.activityGroupMode = GROUP_MODES.includes(mode) ? mode : 'none'; browserLocal.set(ACTIVITY_GROUP_MODE_KEY, inbox.activityGroupMode); }
export function pickShowTasks(on) { inbox.needsShowTasks = !!on; browserLocal.set(SHOW_TASKS_KEY, on ? 'on' : 'off'); }
export function pickSavedKind(key) { inbox.savedKind = key; browserLocal.set(SAVED_KIND_KEY, key); }
