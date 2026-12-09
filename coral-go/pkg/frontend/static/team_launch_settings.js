/* The team launch dialog's step 3: Start, Workflow, Health check, Messaging, Skills and Workers as one settings_view (#8455; the tabs were #7407). They are the board's settings, and the board does not exist until the launch answers: the working mode, its guidance and
 * the health check being on go in the launch request (it takes working_mode and health_monitor); the rest (Require a goal, the health check's numbers and rules, the two messaging switches) are held here and
 * applied with one PUT /api/board/<id>/settings, the route Team settings uses, once the launch has made the board. */
import { importOnce } from './import_once.js';
import { boardFetch } from './server_base.js';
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
let _templateInstructions = ''; // a template's own instructions go with the launch as before; the box to write more was removed (task #24302: they are given to the Orchestrator in chat)
let _wk = null; // team_workers.js once the Workers tab has drawn (task #25214)
let _defaultMode = 'none'; // the working mode a new team starts with: 'none', or the one the chosen team template names (#8919)

// What a new team starts with: nothing from the last team stays.
const startValues = () => ({ first_task: '', mode: _defaultMode, dependency_guidance: false, asks_are_tasks: true, planning_approval: NEW_TEAM_APPROVAL, require_goal: true, ...healthToValues(HEALTH_DEFAULTS), cross_team_messaging: true, cross_team_artifacts: true, roles_only: false, ..._defaultExtra });

// Goal completion belongs in Team settings. The health check's other rows, less who gets it: at launch that is the Orchestrator (a list of one is noise); another recipient is in Team settings.
const healthRows = () => healthFields({
    members: () => Promise.resolve([]), hasHeld: () => false, hasRecommend: () => false, monitorOff: () => false, openSettings: () => {},
    onReset: view => { for (const [k, v] of Object.entries(healthToValues(HEALTH_DEFAULTS))) view.set(k, v); },
}).filter(f => f.key !== 'recipient' && f.key !== 'goal_done_action' && !f.key.endsWith('_nudge')); // no members to pick from yet

/** What each tab of the side list is, in a short plain line: its tooltip, and what a screen reader hears (#10719). The visible words do not grow; the status words under the tabs are gone (task #24302), the tips stay. */
const TIPS = {
    start: 'The first task for the team, if you have one.',
    workflow: 'How the agents share the folder. It is guidance only: no worktrees are created.',
    health: 'Checks on stuck or idle agents. Uses tokens each time.',
    messaging: 'Lets this team message and share files with teams on other computers, through Coral Hub.',
    skills: 'Reusable instructions every member of the team starts with.',
    workers: 'Agents the Orchestrator can start when a task needs one.',
};

/** Draw the step with a new team's own values (every time the team dialog opens: nothing from the last team stays). */
export function mountTeamLaunchSettings() {
    const host = document.getElementById('team-start-host');
    if (!host) return;
    if (_view) _view.destroy();
    _listening?.abort(); // #17339 F12
    _listening = new AbortController();
    const on = { signal: _listening.signal };
    _defaultMode = 'none'; _defaultExtra = {}; _templateInstructions = '';
    _wk?.resetTeamWorkers(); // a new team starts with none (the Operator: "for now empty")
    const park = document.getElementById('team-skills-park'), skillsRow = document.getElementById('team-skills-row'); if (park && skillsRow) park.append(skillsRow); // the row is not lost with the old pane
    host.replaceChildren();
    _view = mountSettingsView(host, {
        mode: 'settings', saveBar: false, group: 'start', label: 'Team settings sections', groupLabel: 'Team settings section', groupPickText: 'Team options',
        load: async () => ({ ...startValues(), first_task: '' }), // the box opens empty; Launch team is on without it (task #24302)
        groups: [
            { id: 'start', label: 'First task', icon: 'play_arrow', fields: [
                { key: 'first_task', type: 'textarea', id: 'team-goal', label: 'What should the team work on?', optional: true, wide: true, rows: 4, placeholder: 'e.g. Build a small invoice calculator with tests and a README', attrs: { maxlength: '2000' } }, // task #24302: no help line; empty is fine, the Orchestrator introduces itself
            ] },
            { id: 'workflow', label: 'How agents work', icon: 'account_tree', fields: [
                { key: 'mode', type: 'select', label: 'Working mode', help: WORKFLOW_HINT, options: [{ value: 'none', label: 'None' }, { value: 'shared_checkout', label: 'Shared checkout' }, { value: 'worktrees', label: 'Worktrees' }, { value: 'task_queue', label: 'Task queue' }] },
                { key: 'dependency_guidance', type: 'toggle', label: 'Help with tasks that wait on others' },
                { key: 'asks_are_tasks', type: 'toggle', label: 'Turn requests for work into tasks', help: ASKS_ARE_TASKS_HINT },
                approvalField({ custom: false, id: 'team-approval' }),
                { key: 'require_goal', type: 'toggle', label: 'Require a goal', help: requireGoalSentence, disabledWhen: v => (v.planning_approval === 'auto' ? false : 'The approval choice above needs it: without a goal on every task, an agent could add tasks that skip the gate.') },
            ] },
            { id: 'health', label: 'Check on agents', icon: 'health_and_safety', fields: healthRows() },
            { id: 'messaging', label: 'Share with other teams', icon: 'forum', fields: [
                ...XT_SWITCHES.map(sw => ({ ...sw, type: 'toggle' })),
                { key: 'xt_here', type: 'notice', render: slot => { slot.innerHTML = `<p class="xt-reach xt-reach-here">${HERE_NOT_YET} Allow it in the team's settings once the team has started.</p>`; } },
            ] },
            { id: 'skills', label: 'Reusable instructions', icon: 'auto_awesome', fields: [
                // Skills for every member (task #24302: it was step 1's last row): the row stays the page's own, so its mount and launchSkillIds('team-skills') read it where they always did
                { key: 'skills', type: 'custom', wide: true, label: ' ', render: slot => { const row = document.getElementById('team-skills-row'); const none = document.createElement('p'); none.className = 'team-skills-none sv-help'; none.textContent = 'No approved skills to choose from.'; slot.append(...(row ? [row] : []), none); } },
            ] },
            { id: 'workers', label: 'Workers', icon: 'group', fields: [ // task #25214 (mock v2): the team's roles, empty at first; the switch is off unless the Operator turns it on
                { key: 'workers', type: 'custom', wide: true, label: ' ', help: 'Agents the Orchestrator can start when a task needs one. Nothing starts at launch.', render: slot => { slot.classList.add('tlw-slot'); importOnce('./team_workers.js').then(m => { _wk = m; m.renderWorkersPane(slot); }).catch(() => {}); } },
                { key: 'roles_only', type: 'toggle', label: 'The Orchestrator starts only these workers', help: 'The same switch as in Team settings; you can still start any agent yourself.' },
            ] },
        ],
    });
    _view.ready.then(() => { // a tip on each tab: its tooltip, and a hidden description a screen reader says after the name
        for (const [id, text] of Object.entries(TIPS)) {
            const tab = host.querySelector(`.settings-tab[data-section="${id}"]`); if (!tab) continue;
            tab.title = text;
            const tip = document.createElement('span'); tip.hidden = true; tip.id = `team-start-tip-${id}`; tip.textContent = tab.title; host.append(tip); // a hidden description, said after the name
            tab.setAttribute('aria-describedby', tip.id);
        }
    });
    const badge = () => { const tab = host.querySelector('.settings-tab[data-section="workers"]'); if (!tab) return; let c = tab.querySelector('.tlw-count'); const n = teamWorkerCount(); const opt0 = host.querySelector('.settings-group-pick select option[value="workers"]'); if (!n) { c?.remove(); if (opt0) opt0.textContent = 'Workers'; return; } if (!c) { c = document.createElement('span'); c.className = 'tlw-count'; tab.append(c); } c.textContent = String(n); const opt = host.querySelector('.settings-group-pick select option[value="workers"]'); if (opt) opt.textContent = n ? `Workers (${n})` : 'Workers'; }; // the tab says how many (mock v2), and so does a phone's section picker
    _view.ready.then(badge); document.addEventListener('team-workers-changed', badge, on);
    // the Advanced divider (task #24302): Start is alone above it; Workflow, Health check, Messaging and Skills sit under it
    _view.ready.then(() => { const tabs = host.querySelector('.settings-tabs'), first = tabs?.querySelector('.settings-tab[data-section="workflow"]'); if (!tabs || !first || tabs.querySelector('.team-advanced-divider')) return; const d = document.createElement('div'); d.className = 'team-advanced-divider'; d.setAttribute('role', 'presentation'); d.textContent = 'Advanced'; tabs.insertBefore(d, first); });
    wireApproval(_view, host, { flagKeys: ['require_goal'], follow: false, autoClearsRequireGoal: true }); // a choice sets Require a goal as it needs; the two approval switches are Team settings'
    // the first task gates Launch team (launch_dialog.js, team_dialogs.js listen); the link under the box writes the Getting started tutorial into it for a person who wants it
    const announce = () => document.dispatchEvent(new CustomEvent('team-first-task-changed'));
    host.addEventListener('input', e => { if (e.target?.id === 'team-goal') announce(); }, on);
    _view.ready.then(announce);
}

/**
 * What the step says: { working_mode, health_monitor, board, problem }. `working_mode` and `health_monitor` go in the launch request; `board` (null when nothing differs from a new team's
 * settings) is the PUT after it. `problem` is { text } for a field out of its range, with its tab open and the field focused.
 */
export function readTeamLaunchSettings() {
    const out = { working_mode: null, health_monitor: undefined, board: null, problem: null, save_goal: true, workers: _wk ? _wk.teamWorkers() : [], roles_only: false }; // a first task is always the team's goal (task #24302)
    if (!_view) return out;
    const check = _view.validate({ focus: true });
    if (!check.ok) { out.problem = { text: document.querySelector('#team-start-host .sv-error:not([hidden])')?.textContent?.trim() || 'Check the settings of this step.' }; return out; }
    const v = _view.values();
    out.roles_only = !!v.roles_only && out.workers.length > 0; // the switch holds the team to its workers: with none it means nothing
    const wm = { mode: v.mode || 'none', dependency_guidance: !!v.dependency_guidance, asks_are_tasks: !!v.asks_are_tasks, custom_instructions: _templateInstructions };
    if (wm.mode !== 'none' || wm.dependency_guidance || wm.asks_are_tasks || wm.custom_instructions) out.working_mode = wm; // a new team has Turn requests for work into tasks on: it is sent unless the person turned it off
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
    _templateInstructions = wm ? String(wm.custom_instructions || '').trim() : '';
    _defaultExtra = wm ? { dependency_guidance: !!wm.dependency_guidance, asks_are_tasks: wm.asks_are_tasks !== false } : {};
    if (_view) { _view.set('mode', mode); for (const [k, v] of Object.entries(_defaultExtra)) _view.set(k, v); }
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

/** How many workers the Workers tab holds (the footer line says them, task #25214). */
export function teamWorkerCount() { return _wk ? _wk.teamWorkers().length : 0; }
