/* Creating a task: the dialog and its submit (moved out of tasks.js, #5082; no behaviour change). */
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { readTaskChoices } from './tasks_view.js';
import { closeOnBackdropAndEscape, releaseEscape } from './dialog_close.js';
import { boardFetch, serverFetch, sessionServer } from './server_base.js';
import { ensureBuilt } from './lazy_dom.js';
import { _getBoardProject, _isSoloAgent, agentTaskAssignee } from './task_board_context.js';
const { _renderDepPicker, _getSelectedDeps } = await importOnce('./task_dep_picker.js'); // not a startup module (task #25540): a retry-safe load
import { showToast } from './utils.js';
import { addPendingMessage } from './live_chat.js';
import { loadBoardTasks, loadAgentTasks } from './task_list.js';
import { readTaskGoalOptions, fillGoalSelect, chooseGoalLabel } from './task_goals.js';
import { mountSettingsView } from './settings_view.js'; // the dialog's fields (a startup module)

let _project = '', _dependencies, _created = null; // explicit page context, independent of the selected agent/team
let _requireGoal = false; // the board asks for a goal on every task: the Goal select has no empty choice to stay on
let soloSession = null;
let _solo = false;        // an agent without a board: the task goes to this agent, and the board's fields are not shown
let _goalShown = false;   // the board has open goals (or asks for one): the Goal select is shown
let pictureFields = [], picturesModule;
let view = null;          // the dialog's form (settings_view in form mode), drawn when the dialog is first opened

const PRIORITIES = [{ value: 'critical', label: 'Critical' }, { value: 'high', label: 'High' }, { value: 'medium', label: 'Medium' }, { value: 'low', label: 'Low' }];
const board = () => !_solo;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const names = text => String(text || '').split(',').map(s => s.trim()).filter(Boolean);

function taskFields() {
    return [
        { key: 'title', type: 'text', id: 'create-task-title', label: 'Title', required: true, requiredMessage: 'Title is required', placeholder: 'Task title' },
        { key: 'body', type: 'textarea', id: 'create-task-body', label: 'Description', rows: 3, placeholder: 'Optional description' },
        { key: 'priority', type: 'select', id: 'create-task-priority', label: 'Priority', default: 'medium', options: PRIORITIES },
        // Board tasks only (hidden for an agent that is not on a board)
        { key: 'assigned_to', type: 'select', id: 'create-task-assignee', label: 'Assigned to', default: '', options: [{ value: '', label: 'Unassigned' }], help: 'Unassigned: any agent on the team can claim it, and an idle one is told when it is ready. Choose an agent to hand it to them.', visibleWhen: board },
        { key: 'goal_id', type: 'select', id: 'create-task-goal', label: 'Goal', default: '', options: [], visibleWhen: () => board() && _goalShown, messageAsIs: true,
            validate: v => (board() && _goalShown && _requireGoal && !v ? `${chooseGoalLabel}: this board needs a goal on every task.` : '') },
        { key: 'draft', type: 'toggle', id: 'create-task-draft', label: 'Hold back as a draft', default: false, help: 'Agents do not see it until you publish it.', visibleWhen: board },
        // Agent without a board: the task goes to this agent
        { key: 'send', type: 'toggle', id: 'create-task-send', label: 'Tell the agent to claim it', default: true, help: 'A short prompt to run coral-agent task claim (queued if it is busy).', visibleWhen: () => _solo },
        { key: 'flow', type: 'heading', fold: true, id: 'create-task-flow', label: 'Order of work (advanced)' },
        { key: 'blocked_by', type: 'custom', id: 'create-task-deps-field', label: 'Blocked by', default: [], visibleWhen: board,
            render: slot => { const d = el('div', 'dep-picker'); d.id = 'create-task-deps'; slot.append(d); return { get: () => _getSelectedDeps('create-task-deps'), set: ids => _renderDepPicker('create-task-deps', (ids || []).map(Number), null, _dependencies) }; } },
        { key: 'condition', type: 'select', id: 'create-task-condition', label: 'Start once the tasks it waits for', default: 'success', visibleWhen: board,
            options: [{ value: 'success', label: 'Succeed' }, { value: 'failure', label: 'Fail' }, { value: 'termination', label: 'Finish (any outcome)' }] },
        { key: 'inputs', type: 'text', id: 'create-task-inputs', label: 'Required upstream artifacts', placeholder: 'build, test_report (comma separated)', default: '', visibleWhen: board },
        { key: 'workflow', type: 'text', id: 'create-task-workflow', label: 'Workflow', placeholder: 'Build -> Test -> Release', default: '', visibleWhen: board },
        { key: 'stage', type: 'text', id: 'create-task-stage', label: 'Stage', placeholder: 'Build, Test, or Release', default: '', visibleWhen: board },
        { key: 'outputs', type: 'text', id: 'create-task-outputs', label: 'Required completion artifacts', placeholder: 'build, test_report (comma separated)', default: '', visibleWhen: board },
        { key: 'instructions', type: 'textarea', id: 'create-task-instructions', label: 'Additional workflow instructions', rows: 3, placeholder: 'Project-specific checks and hand-off requirements', default: '', visibleWhen: board },
        { key: 'flow_note', type: 'notice', visibleWhen: board, render: slot => slot.append(el('p', 'sv-help', 'Coral adds default instructions to every task: consume the specified inputs, publish evidence, report failures honestly, and keep completed stages immutable.')) },
    ];
}

function taskView(modal) {
    if (view) return view;
    const footer = modal.querySelector('#create-task-footer');
    footer.replaceChildren();
    view = mountSettingsView(modal.querySelector('#create-task-form'), {
        mode: 'form', fields: taskFields(),
        form: { submit: 'Create', submitId: 'create-task-submit', cancel: 'Cancel', barHost: footer, onSubmit: submitValues, onCancel: hideCreateTaskModal },
    });
    modal.querySelector('#create-task-bar-back')?.addEventListener('click', hideCreateTaskModal); // a phone's form screen has its ← in the bar (it is not drawn on a wide screen)
    return view;
}

export async function showCreateTaskModal(preset = {}) {
    const modal = ensureBuilt('create-task-modal'); // built on first open (#4500)
    if (!modal) return;
    _project = typeof preset.project === 'string' ? preset.project : '';
    _created = typeof preset.onCreated === 'function' ? preset.onCreated : null;
    _dependencies = _project ? [] : undefined;
    const v = taskView(modal);

    // Solo agent: no board fields; offer to send the task to the agent
    _solo = !_project && _isSoloAgent();
    soloSession = _solo ? { ...state.currentSession } : null;
    _goalShown = false; _requireGoal = false;
    v.reset(); // a fresh task: every field at its default, the optional workflow part folded, no mark, an empty status line
    v.fold(false);
    const flow = document.getElementById('create-task-flow');
    if (flow) flow.hidden = _solo;
    const heading = document.getElementById('create-task-heading');
    if (heading) heading.textContent = _solo
        ? `New task for ${state.currentSession.display_name || state.currentSession.name}`
        : 'Create task';
    v.refresh();

    // Populate assignee dropdown from board subscribers
    const assigneeSelect = document.getElementById('create-task-assignee');
    assigneeSelect.replaceChildren(new Option('Unassigned', ''));
    const boardProject = _solo ? null : (_project || _getBoardProject());
    if (boardProject) {
        try {
            const resp = await boardFetch(boardProject, `/subscribers`);
            if (resp.ok) {
                const subs = await resp.json();
                (subs || []).forEach(s => {
                    const name = s.subscriber_id || s.name;
                    if (name) assigneeSelect.append(new Option(name, name));
                });
            }
        } catch { /* ignore */ }
    }
    assigneeSelect.value = preset.assigned_to ?? (_project ? '' : agentTaskAssignee());

    // The Goal select lists the board's open goals; it stays hidden when the board has none (and does not require one), so a board without goals sees no new control (#7253).
    if (boardProject) {
        const read = await readTaskGoalOptions(boardProject);
        _requireGoal = read.requireGoal;
        // exactly one open goal: the new task starts on it (#11258 item 5, the phone NUX pass); with a choice to make, or a preset's own goal (a duplicate, a goal's New task), nothing changes
        fillGoalSelect(document.getElementById('create-task-goal'), { goals: read.goals, requireGoal: read.requireGoal, selectedId: preset.goal_id ?? (read.goals.filter(g => !['done', 'dropped'].includes(g.state)).length === 1 ? read.goals.find(g => !['done', 'dropped'].includes(g.state)).id : undefined) });
        _goalShown = read.goals.length > 0 || read.requireGoal;
    }

    if (_project) {
        try {
            _dependencies = await readTaskChoices(_project);
        } catch { _dependencies = []; }
    }
    // A template or duplicate can supply workflow/prerequisites. Reveal those values.
    if (!_solo) {
        const deps = preset.blocked_by || [];
        v.set('blocked_by', deps.map(d => d.task_id));
        const workflow = preset.workflow || {};
        const values = { workflow: workflow.name, stage: workflow.stage,
            outputs: workflow.required_outputs?.join(', '), instructions: workflow.instructions,
            inputs: deps[0]?.required_artifacts?.join(', ') };
        for (const [field, value] of Object.entries(values)) if (value) v.set(field, value);
        const condition = deps[0]?.condition || preset.condition || 'success';
        v.set('condition', condition);
        v.fold(deps.length > 0 || condition !== 'success' || Object.values(values).some(Boolean));
    }
    v.refresh();
    for (const p of pictureFields) { p.destroy(); p.node.replaceWith(...p.node.querySelectorAll(':scope > label, :scope > textarea')); }
    pictureFields = [];
    if (boardProject || _solo) {
        picturesModule = await importOnce('./field_pictures.js');
        const draft = 'pictures-' + crypto.randomUUID();
        const fields = _solo ? [['create-task-body', 'body']] : [['create-task-body', 'description'], ['create-task-instructions', 'instructions']];
        pictureFields = fields.map(([id, field]) => picturesModule.mountFieldPictures(document.getElementById(id), { project: boardProject, server: sessionServer(soloSession || state.currentSession), scope: _solo ? 'instruction' : 'task', field, draft, hintWhenAdded: _solo }));
    }

    modal.style.display = '';
    document.getElementById('create-task-title').focus();

    closeOnBackdropAndEscape(modal, hideCreateTaskModal);
}

export function hideCreateTaskModal() {
    const modal = document.getElementById('create-task-modal');
    if (!modal) return;
    modal.style.display = 'none';
    for (const p of pictureFields) p.clear();
    releaseEscape(modal);
}

/** The form's values to the board's or the agent's task list (the dialog's Create). A refusal is thrown and said on the line beside the buttons; one the server names opens the workflow part. */
async function submitValues(values) {
    const title = String(values.title || '').trim();
    const body = String(values.body || '').trim();
    if (_solo) { await _createSoloAgentTask(title, body, values); return; }
    const boardProject = _project || _getBoardProject();
    if (!boardProject) throw new Error('No board project found');
    const goalId = _goalShown ? values.goal_id : '';
    const blockedBy = values.blocked_by || [];
    try {
        const payload = { title, body, priority: values.priority, assigned_to: values.assigned_to, created_by: 'Operator' };
        if (blockedBy.length > 0) payload.blocked_by = blockedBy.map(task_id => ({ task_id, condition: values.condition || 'success', required_artifacts: names(values.inputs) }));
        payload.workflow = { name: String(values.workflow || '').trim(), stage: String(values.stage || '').trim(), required_outputs: names(values.outputs), instructions: String(values.instructions || '').trim() };
        Object.assign(payload, picturesModule?.picturePayload(...pictureFields));
        if (values.draft) payload.draft = true;
        if (goalId) payload.goal_id = Number(goalId);
        const resp = await boardFetch(boardProject, `/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (!resp.ok) {
            const data = await resp.json().catch(() => ({}));
            throw new Error(await reasonOf(data, `HTTP ${resp.status}`));
        }
        const created = await resp.json();
        hideCreateTaskModal();
        if (_created) await _created();
        else await loadBoardTasks(boardProject);
        document.dispatchEvent(new CustomEvent('coral:task-created', { detail: { project: boardProject } })); // the team's Tasks page reads its own list again (it is not the dock's)
        showToast(picturesModule.savedWords(created, created.goal_reopened ? 'Task created; goal reopened' : 'Task created'), !!created.pictures_not_saved);
    } catch (e) {
        view.fold(true); // server validation can name a workflow or prerequisite field; keep all of them visible
        throw e;
    }
}

// A task for an agent without a board goes on the agent's task list in Coral
// (title and details). Unless unchecked, the agent gets a short prompt to
// claim it with `coral-agent task claim`, which marks it in progress and
// shows the details; `coral-agent task complete <id>` marks it done.
async function _createSoloAgentTask(title, body, values) {
    const session = soloSession;
    const notify = values.send !== false;
    // With notify, the server types the claim prompt into the agent's
    // terminal and returns it (see claimPrompt in routes/agent_tasks.go).
    const resp = await serverFetch(sessionServer(session), `/api/sessions/live/${encodeURIComponent(session.name)}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, priority: values.priority || 'medium', session_id: session.session_id, notify, ...picturesModule.picturePayload(...pictureFields) }),
    });
    const task = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(await reasonOf(task, `HTTP ${resp.status}`));
    if (task.notify_error) throw new Error(`The task was added, but telling the agent failed: ${task.notify_error}`);
    if (task.notified) addPendingMessage(session.session_id, task.notified);
    hideCreateTaskModal();
    await loadAgentTasks(session.name, session.session_id);
    showToast(task.pictures_not_added ? task.pictures_warning : picturesModule.savedWords(task, notify ? 'Task added; the agent was told to claim it' : 'Task added'), !!(task.pictures_not_added || task.pictures_not_saved));
}
