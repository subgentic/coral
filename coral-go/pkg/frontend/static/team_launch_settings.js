/* The team launch dialog's step 3: Start, Workflow, Health check and Messaging as one settings_view (#8455; the tabs were #7407). They are the board's settings, and the board does not exist until the launch answers: the working mode, its guidance and
 * the health check being on go in the launch request (it takes working_mode and health_monitor); the rest (Require a goal, the health check's numbers and rules, the two messaging switches) are held here and
 * applied with one PUT /api/board/<id>/settings, the route Team settings uses, once the launch has made the board. */
import { importOnce } from './import_once.js';
import { boardFetch } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
const { mountSettingsView } = await importOnce('./settings_view.js');
const { healthFields, healthToValues, valuesToHealth } = await importOnce('./team_health_fields.js');
const { HEALTH_DEFAULTS } = await importOnce('./team_health_settings.js');
const { requireGoalSentence } = await importOnce('./task_goals.js');
const { XT_SWITCHES, HERE_NOT_YET } = await importOnce('./team_cross_team_fields.js'); // the two switches and the words about this computer's teams: the same list as Team settings (#11788)
const { approvalField, presetFlags, wireApproval, NEW_TEAM_APPROVAL } = await importOnce('./team_approval_presets.js'); // how much the Operator approves: a new team starts on 'Operator approves goals' (#11657)

const ASKS_ARE_TASKS_HINT = 'When an agent needs another agent to do something, it creates a task. Plain posts are for questions and status.';
const WORKFLOW_HINT = 'Guidance the agents get on how to share the folder. It does not create worktrees.';

let _view = null;
let _listening;
let _defaultExtra = {};
let _defaultMode = 'none'; // the working mode a new team starts with: 'none', or the one the chosen team template names (#8919)

// What a new team starts with: nothing from the last team stays.
const startValues = () => ({ first_task: '', save_goal: true, custom_instructions: '', mode: _defaultMode, dependency_guidance: false, asks_are_tasks: true, planning_approval: NEW_TEAM_APPROVAL, require_goal: true, ...healthToValues(HEALTH_DEFAULTS), cross_team_messaging: true, cross_team_artifacts: true, ..._defaultExtra });

// The health check's own rows, less who gets it: at launch that is the Orchestrator (a list of one is noise); another recipient is in Team settings.
const healthRows = () => healthFields({
    members: () => Promise.resolve([]), hasHeld: () => false, hasRecommend: () => false, monitorOff: () => false, openSettings: () => {},
    onReset: view => { for (const [k, v] of Object.entries(healthToValues(HEALTH_DEFAULTS))) view.set(k, v); },
}).filter(f => f.key !== 'recipient' && !f.key.endsWith('_nudge')); // no members to pick from yet

/** What each tab of the side list is, in a short plain line: its tooltip, and what a screen reader hears after the state (#10719). The visible words do not grow. */
const TIPS = {
    start: 'The first task for the team and any extra instructions.',
    workflow: 'How the agents share the folder. It is guidance only: no worktrees are created.',
    health: 'Checks on stuck or idle agents. Uses tokens each time.',
    messaging: 'Lets this team message and share files with teams on other computers, through Coral Hub.',
};

const MODE_WORDS = { shared_checkout: 'Shared checkout', worktrees: 'Worktrees', task_queue: 'Task queue' };

/** What each menu item holds, said under its name (Start: none, Health check: on), so nobody opens one to find out (#9971). */
function menuStates(v) {
    return {
        start: v.first_task || v.custom_instructions ? 'set' : 'needed', // Launch team waits for the first task (task #22821)
        workflow: MODE_WORDS[v.mode] || (v.planning_approval === 'tasks' ? 'you approve tasks' : v.planning_approval === 'goals' ? 'you approve goals' : v.dependency_guidance ? 'guidance' : 'no extra rules'), // a new team starts on 'you approve goals' (#11657)
        health: valuesToHealth(v, HEALTH_DEFAULTS).on ? 'on' : 'off: no stuck-agent checks', // an "off" alone told a newcomer nothing (#11368, QA's walk): the word says what is off
        messaging: v.cross_team_messaging || v.cross_team_artifacts ? 'on: other computers' : 'off: this team only',
    };
}
function syncMenuStates() {
    if (!_view) return;
    const states = menuStates(_view.values());
    for (const [id, word] of Object.entries(states)) {
        const name = document.querySelector(`#team-start-host .settings-tab[data-section="${id}"] .settings-tab-name`);
        if (!name) continue;
        let s = name.querySelector('.menu-item-state');
        if (!s) {
            // the tab keeps its name (the state is its description, said after it), so a screen reader and the suites find "Start", not "Start none"
            s = document.createElement('small'); s.className = 'menu-item-state'; s.id = `team-start-state-${id}`; name.append(s);
            const tab = name.closest('.settings-tab');
            if (!tab.hasAttribute('aria-label')) tab.setAttribute('aria-label', name.firstChild.textContent);
            const tip = document.createElement('span'); tip.hidden = true; tip.id = `team-start-tip-${id}`; tip.textContent = TIPS[id] || ''; document.getElementById('team-start-host').append(tip); // a hidden description, said after the state: the tab's own words do not grow
            tab.title = TIPS[id] || '';
            tab.setAttribute('aria-describedby', `${s.id} ${tip.id}`);
        }
        if (s.textContent !== word) s.textContent = word;
    }
}

/** Draw the step with a new team's own values (every time the team dialog opens: nothing from the last team stays). */
export function mountTeamLaunchSettings(saveGoal = true) {
    const host = document.getElementById('team-start-host');
    if (!host) return;
    if (_view) _view.destroy();
    _listening?.abort(); // #17339 F12
    _listening = new AbortController();
    const on = { signal: _listening.signal };
    _defaultMode = 'none'; _defaultExtra = {};
    host.replaceChildren();
    _view = mountSettingsView(host, {
        mode: 'settings', saveBar: false, group: 'start', label: 'Team settings sections', groupLabel: 'Team settings section', groupPickText: 'Jump to a section',
        load: async () => ({ ...startValues(), first_task: '', save_goal: saveGoal }), // the box opens empty (task #22821): "Teach me Coral instead" fills the tutorial
        groups: [
            { id: 'start', label: 'Start', icon: 'play_arrow', fields: [
                { key: 'first_task', type: 'textarea', id: 'team-goal', label: 'What should the team work on?', help: 'It goes to the Orchestrator as the first task. Templates do not save goals or the first task.', wide: true, rows: 4, placeholder: 'e.g. Build a small invoice calculator with tests and a README', attrs: { maxlength: '2000' } },
                { key: 'save_goal', type: 'toggle', id: 'team-save-goal', label: "Also save this as the team's goal", help: 'The first task is then listed under that goal on the Goals tab.' },
                { key: 'custom_instructions', type: 'textarea', id: 'team-custom-instructions', label: 'Additional instructions', help: 'Optional.', wide: true, rows: 4, placeholder: 'Team-specific conventions' },
            ] },
            { id: 'workflow', label: 'Workflow', icon: 'account_tree', fields: [
                { key: 'mode', type: 'select', label: 'Working mode', help: WORKFLOW_HINT, options: [{ value: 'none', label: 'None' }, { value: 'shared_checkout', label: 'Shared checkout' }, { value: 'worktrees', label: 'Worktrees' }, { value: 'task_queue', label: 'Task queue' }] },
                { key: 'dependency_guidance', type: 'toggle', label: 'Help with tasks that wait on others' },
                { key: 'asks_are_tasks', type: 'toggle', label: 'Turn requests for work into tasks', help: ASKS_ARE_TASKS_HINT },
                approvalField({ custom: false, id: 'team-approval' }),
                { key: 'require_goal', type: 'toggle', label: 'Require a goal', help: requireGoalSentence, disabledWhen: v => (v.planning_approval === 'auto' ? false : 'The approval choice above needs it: without a goal on every task, an agent could add tasks that skip the gate.') },
            ] },
            { id: 'health', label: 'Health check', icon: 'health_and_safety', fields: healthRows() },
            { id: 'messaging', label: 'Messaging', icon: 'forum', fields: [
                ...XT_SWITCHES.map(sw => ({ ...sw, type: 'toggle' })),
                { key: 'xt_here', type: 'notice', render: slot => { slot.innerHTML = `<p class="xt-reach xt-reach-here">${HERE_NOT_YET} Allow it in the team's settings once the team has started.</p>`; } },
            ] },
        ],
    });
    // the line above the open pane, inside the scrolling panes (the host lays its view out as a row: a sibling would take a column of it)
    host.querySelector('.settings-panes')?.prepend(Object.assign(document.createElement('p'), { className: 'team-start-lead', textContent: 'Write what the team should work on to launch it. The rest of this step is optional: the team starts with the settings shown here.' }));
    wireApproval(_view, host, { flagKeys: ['require_goal'], follow: false, autoClearsRequireGoal: true }); // a choice sets Require a goal as it needs; the two approval switches are Team settings'
    host.addEventListener('input', syncMenuStates, on); host.addEventListener('change', syncMenuStates, on);
    // the goal switch's state in words, so ticking it twice is seen (#11336: a newcomer clicks it to "tick" it and turns it off)
    const state = document.createElement('p'); state.className = 'sv-hint team-goal-state'; state.id = 'team-goal-state'; state.setAttribute('role', 'status');
    const syncGoalState = () => {
        const sw = document.getElementById('team-save-goal'), task = document.getElementById('team-goal');
        if (!sw || on.signal.aborted) return; // a replaced mount's late ready must not draw its line again
        if (!state.isConnected) (sw.closest('.sv-row') || sw.parentNode).after(state);
        sw.setAttribute('aria-describedby', state.id);
        const needsGoal = !!_view?.values().require_goal; // Require a goal (Workflow) makes one for the first task anyway (team_dialogs.js addFirstTask, #20019): the Off line says so (task #23419, walk 7 S10)
        state.textContent = !sw.checked ? (needsGoal ? "Off, but this team requires a goal for every task (Workflow > Require a goal), so the first task still gets one." : "Off: the first task will not be saved as a goal.") : task && task.value.trim() ? "On: the first task will also be the team's goal." : "On: a first task, once you write one, will also be the team's goal.";
    };
    host.addEventListener('input', syncGoalState, on); host.addEventListener('change', syncGoalState, on);
    // the first task gates Launch team (launch_dialog.js, team_dialogs.js listen); the link under the box writes the Getting started tutorial into it for a person who wants it
    const announce = () => document.dispatchEvent(new CustomEvent('team-first-task-changed'));
    host.addEventListener('input', e => { if (e.target?.id === 'team-goal') announce(); }, on);
    const teach = () => {
        const task = document.getElementById('team-goal'); if (!task || on.signal.aborted || task.parentNode.querySelector('.team-teach-link')) return;
        loadStyles('team_teach_link.css'); const link = document.createElement('button'); link.type = 'button'; link.className = 'team-teach-link'; link.textContent = 'Teach me Coral instead';
        link.addEventListener('click', async () => { const { GETTING_STARTED_PROMPTS } = await importOnce('./getting_started_prompts.js'); const box = document.getElementById('team-goal'); if (!box) return; box.value = GETTING_STARTED_PROMPTS.team; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); });
        (task.closest('.sv-row') || task.parentNode).append(link);
    };
    _view.ready.then(() => { teach(); announce(); });
    _view.ready.then(syncGoalState);
    _view.ready.then(syncMenuStates);
}

/**
 * What the step says: { working_mode, health_monitor, board, problem }. `working_mode` and `health_monitor` go in the launch request; `board` (null when nothing differs from a new team's
 * settings) is the PUT after it. `problem` is { text } for a field out of its range, with its tab open and the field focused.
 */
export function readTeamLaunchSettings() {
    const out = { working_mode: null, health_monitor: undefined, board: null, problem: null, save_goal: true };
    if (!_view) return out;
    const check = _view.validate({ focus: true });
    if (!check.ok) { out.problem = { text: document.querySelector('#team-start-host .sv-error:not([hidden])')?.textContent?.trim() || 'Check the settings of this step.' }; return out; }
    const v = _view.values();
    const wm = { mode: v.mode || 'none', dependency_guidance: !!v.dependency_guidance, asks_are_tasks: !!v.asks_are_tasks, custom_instructions: String(v.custom_instructions || '').trim() };
    if (wm.mode !== 'none' || wm.dependency_guidance || wm.asks_are_tasks || wm.custom_instructions) out.working_mode = wm; // a new team has Turn requests for work into tasks on: it is sent unless the person turned it off
    out.save_goal = !!v.save_goal; // the first task's goal (team_dialogs.js): on by default
    const board = {};
    if (v.require_goal) board.require_goal = true;
    const flags = presetFlags(v.planning_approval) || {}; // the choice is a name for the team's flags: they are what is saved, never the name
    if (flags.goals_need_approval) board.goals_need_approval = true;
    if (flags.tasks_need_approval) board.tasks_need_approval = true;
    const h = valuesToHealth(v, HEALTH_DEFAULTS);
    if (!h.on) out.health_monitor = false; // on is what a new team has (#14091): nothing to send; unticked says so, and the server keeps a stored choice
    if (JSON.stringify(h) !== JSON.stringify(HEALTH_DEFAULTS)) board.health = h;
    if (!v.cross_team_messaging) board.cross_team_messaging = false;
    if (!v.cross_team_artifacts) board.cross_team_artifacts = false;
    if (Object.keys(board).length) out.board = board;
    return out;
}

/** The working mode a team template names becomes the step's choice (and what it starts with if the step is still loading); the person can change it. */
export function setTeamLaunchMode(mode, wm) {
    _defaultMode = mode;
    _defaultExtra = wm ? { custom_instructions: wm.custom_instructions || '', dependency_guidance: !!wm.dependency_guidance, asks_are_tasks: wm.asks_are_tasks !== false } : {};
    if (_view) { _view.set('mode', mode); for (const [k, v] of Object.entries(_defaultExtra)) _view.set(k, v); syncMenuStates(); }
}

/** Apply the held board settings to the launched team. Returns '' when it worked (or there was nothing), else a sentence for the toast. */
export async function applyTeamBoardSettings(teamKey, board) {
    if (!board) return '';
    try {
        const resp = await boardFetch(teamKey, '/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Operator', launch: true, ...board }) });
        if (resp.ok) return '';
        const names = { require_goal: 'Require a goal', goals_need_approval: 'goal approval', tasks_need_approval: 'task approval', health: 'the health check', cross_team_messaging: 'messaging', cross_team_artifacts: 'file sharing' };
        return `The team started, but these settings were not saved: ${Object.keys(board).map(k => names[k] || k).join(', ')}. Set them in Team settings.`;
    } catch {
        return 'The team started, but its settings were not saved. Set them in Team settings.';
    }
}
