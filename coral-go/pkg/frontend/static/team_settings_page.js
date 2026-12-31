import { responseUpdateError } from './server_base.js';
import { settlePut, unconfirmedSave, unappliedSave } from './request_json.js';
// The team page's Settings tab (#7744): the page is a settings_view, so its nav, rows, help, errors and save bar are the component's; this module is what is the team's own: what it loads, the
// shapes it saves, the presets editor, the Health check and Messaging parts (their own forms and Saves, held by the bar) and the read-only prompt preview.
import { importOnce } from './import_once.js';
import { escapeHtml, copyText, showToast } from './utils.js';
import { splitKey, serverUrl, isCloud, isLocalServer, boardFetch, boardLabel } from './server_base.js';
import { rebaseChanges } from './settings_diff.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_settings_groups.css'); // the headings, the rail and the search box of this page: not in the start's stylesheet (#15058)
const { canGovernSharedTeam } = await importOnce('./server_access.js');
const { searchBox, groupRows } = await importOnce('./settings_search.js');
const { agentCopyButton } = await importOnce('./agent_copy_button.js'); // the robot on each section (#15063)
const { mountSettingsView } = await importOnce('./settings_view.js');
const { boardRenameControl } = await importOnce('./board_rename.js');
const { bindInfo } = await importOnce('./info_toggle.js');
const { refusalOf, answeredLocally } = await importOnce('./owner_refusal.js');
const { requireGoalSentence } = await importOnce('./task_goals.js');
const { createMessaging, XT_KEYS } = await importOnce('./team_cross_team_fields.js');
const { createOrchestratorGrant, OG_KEYS } = await importOnce('./team_orchestrator_grant.js');
const { createReviewSize, RS_KEYS } = await importOnce('./team_review_size.js'); // the review size guard group (#21027)
const { createTeamReminders } = await importOnce('./team_reminders.js'); // the agents' reminders group (#19288)
const { createGuideRoster, GR_KEYS } = await importOnce('./team_guide_roster.js');
const { healthFields, healthToValues, saveHealth, HEALTH_KEYS } = await importOnce('./team_health_fields.js');
const { approvalField, presetOf, wireApproval, APPROVAL_PRESET_KEYS, approvalPresetLock } = await importOnce('./team_approval_presets.js'); // how much the Operator approves: three names for the flags below (#11657)
const { mountFieldPictures, savedWords } = await importOnce('./field_pictures.js');
const { HEALTH_DEFAULTS } = await importOnce('./team_health_settings.js');
const { jsonError, presetNameText, presetInstructionsText, presetLabel, renderInspection } = await importOnce('./team_working_mode.js');
// A refused save through Coral Hub (403: the caller is not the owner or a Launch collaborator for this setting) says so in our words, from owner_refusal.js; any other answer keeps the server's own reason (task #29362)
const saveRefusal = async (response, fallback) => (isCloud() && response.status === 403 ? await refusalOf(response.clone(), false) : jsonError(response, fallback));

const GOVERNANCE_KEYS = ['require_goal', 'goal_requests', ...GR_KEYS];
const OWNER_KEYS = ['auth_request_notify', ...XT_KEYS, ...OG_KEYS, ...RS_KEYS, 'goals_need_approval', 'tasks_need_approval'];
const ownerReason = 'Only the owner of this computer can change this.';

function settingLock(st, key) {
    if (st.owner) return false;
    if (key === 'planning_approval') return approvalPresetLock(k => settingLock(st, k));
    if (OWNER_KEYS.includes(key)) return ownerReason;
    if (!st.governance && GOVERNANCE_KEYS.includes(key)) return 'Shared access requires Launch permission and a computer that supports team governance.';
    return false;
}

async function teamAccess(server) {
    if (!isCloud() || isLocalServer(server)) return { owner: true, governance: true };
    try {
        const response = await fetch('/api/servers', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        const row = response.ok ? ((await response.json()).servers || []).find(x => x && x.id === server) : null;
        const owner = Boolean(row && row.shared !== true);
        return { owner, governance: owner || canGovernSharedTeam(row) };
    } catch { return { owner: false, governance: false }; }
}

let _lastSection = 'workflow'; // the group the tab shows, kept when the page is drawn again (Cancel)
const MODE_KEYS = ['mode', 'dependency_guidance', 'asks_are_tasks', 'custom_instructions'];
const DEFAULT_MODES = [{ value: 'none', label: 'None' }, { value: 'shared_checkout', label: 'Shared checkout' }, { value: 'worktrees', label: 'Worktrees' }, { value: 'task_queue', label: 'Task queue' }];

const PRESET_EDITOR = `<details class="disclosure team-settings-section workflow-presets-section preset-editor">
  <summary>Edit presets</summary>
  <label>Preset<select name="preset"></select></label>
  <div class="workflow-preset-actions"><button type="button" class="btn preset-new">New preset</button><button type="button" class="btn preset-reset" hidden>Reset built-in</button></div>
  <label>Preset name<input name="preset_name" maxlength="80" autocomplete="off"></label>
  <label>Preset instructions<textarea name="preset_instructions" rows="5" maxlength="4096" placeholder="Instructions agents should follow"></textarea></label>
  <p class="sv-help preset-state"></p>
  <button type="button" class="btn preset-save">Save preset</button>
</details>`;

/** Draws the team's Settings tab into options.page. */
export async function showTeamSettingsPage(team, options = {}) {
    options.page?.querySelector('#team-settings-workspace')?.view?.destroy();
    const st = openSettingsState(team, options);
    // Gate refusal means no entry, including on every remote/cloud team.
    st.liveLinks = answeredLocally(team) ? await importOnce('./live_links.js').then(async m => { const l = await m.localLiveLinks(team); return l && m.liveTeamOpen() ? l : null; }).catch(() => null) : null;
    const opts = settingsViewOptions(st);
    st.view = mountSettingsView(st.page, opts);
    groupRows(st.page, opts.groups); // the large headings and the rails (#15058)
    const search = searchBox(st.page, { label: 'Search team settings', placeholder: 'Search team settings' });
    const head = st.page.closest('.team-settings-modal')?.querySelector('.modal-header'); // in the dialog the box is a compact one at the header's right, on the title's row (#16542); drawn on a page it stays above the form
    if (head) { head.classList.add('has-search'); head.append(search); } else st.page.querySelector('.sv-shell')?.before(search);
    wirePage(st);
    wireModeRow(st);
    wireApproval(st.view, st.host);
    wirePresetEditor(st);
    wirePromptPreview(st);
    wireAgentCopy(st);
    return st.view;
}

/** The robot on each section's heading: copies the team and the section, and where in the docs to read (#15063). */
function wireAgentCopy(st) {
    const SECTIONS = { workflow: ['Workflow', 'settings_workflow'], health: ['Health check', 'settings_health'], messaging: ['Messaging', 'settings_messaging'], orchestrator: ['Orchestrator access', 'settings_orchestrator'], guides: ['Guides', 'settings_guides'] };
    for (const pane of st.page.querySelectorAll('.settings-pane[data-section]')) {
        const [label, key] = SECTIONS[pane.dataset.section] || [];
        const title = pane.querySelector(':scope > .settings-pane-title');
        if (!key || !title || pane.querySelector(':scope > .agent-copy-hrow > .agent-copy')) continue; // only the heading's own robot counts: the Merge queue's robot deeper in Workflow must not hide it
        const b = agentCopyButton(key, () => `Team \u201c${splitKey(st.team).name}\u201d, settings: ${label}.`);
        const row = document.createElement('div'); row.className = 'agent-copy-hrow'; // the heading and its robot share a line, centred on each other
        title.replaceWith(row); row.append(title, b);
    }
}

function openSettingsState(team, options) {
    const host = options.page;
    const page = document.createElement('section');
    page.id = 'team-settings-workspace';
    page.className = 'team-settings-workspace team-settings-page';
    page.setAttribute('aria-label', 'Team settings');
    page.dataset.team = team; // which team this page is for: the tab keeps a page with unsaved changes when it is opened again
    host.replaceChildren(page);

    const { server: teamServer, name: teamName } = splitKey(team);
    const board = encodeURIComponent(teamName);
    const workingModeURL = serverUrl(`/api/board/${board}/working-mode`, teamServer);
    const presetsURL = serverUrl(`/api/board/${board}/working-mode/presets`, teamServer);
    const boardSettingsURL = serverUrl(`/api/board/${board}/settings`, teamServer);
    const inspectionURL = serverUrl(`/api/settings/prompt-inspection?board=${board}`, teamServer);
    const st = { team, options, host, page, board, teamServer, workingModeURL, presetsURL, boardSettingsURL, inspectionURL, presets: [], workingMode: null, healthMonitorOn: true, healthBase: null, view: null }; // what the page's parts share

    // One read of everything the tab shows, started now: the mode list and the load both wait for it.
    st.dataReady = Promise.all([fetch(workingModeURL), fetch(presetsURL), fetch('/api/settings'), fetch(inspectionURL), fetch(boardSettingsURL).catch(() => null)]);
    st.dataReady.catch(() => {});
    // The recipient list: the team's active members (just the default and the saved name when the list cannot be read).
    st.membersReady = boardFetch(team, '/subscribers').then(async r => (r.ok ? (await r.json()).filter(m => m.is_active !== 0) : [])).catch(() => []);
    st.xt = createMessaging(team); // the Messaging group: its fields, its lines and its save
    st.og = createOrchestratorGrant(team, () => st.membersReady); // the Orchestrator access group (#11432)
    st.rs = createReviewSize(team, () => st.membersReady); // the review size guard group (#21027)
    st.rem = createTeamReminders(team);
    st.gr = createGuideRoster(team); // the Guides group: the names agents see on a guide's messages (#11457)
    st.modeOptions = () => (st.presets.length ? st.presets.map(p => ({ value: p.id, label: presetNameText(p) })) : DEFAULT_MODES);
    st.modeSelect = () => st.view.host.querySelector('select[name="mode"]');
    st.q = sel => st.view.host.querySelector(sel);
    return st;
}

function settingsViewOptions(st) {
    return {
        mode: 'settings', 
        label: 'Team settings sections', groupLabel: 'Team settings group',
        lead: isCloud() ? 'Only the owner of this computer, or someone it gave Launch access, can change these.' : 'Only the Operator on this computer can change these.', // through Coral Hub the owner and a Launch server collaborator save here too (task #29362): the computer answers each save, and says in words when it refuses one
        readOnly: key => settingLock(st, key), // a collaborator's save never carries a field the computer would refuse whole (a read-only field is left out of the changes)
        group: st.options.section || _lastSection,
        onGroup: id => { _lastSection = id; },
        words: { failed: 'Could not save: ' },
        failure: m => m.replace(/^Could not save( the health check)?\.?\s*/i, '') || m,
        saveBar: { save: 'Save settings', cancel: 'Cancel', cancelAlways: !!st.options.closeDialog, onCancel: async () => { // every part back as it was read: the page is drawn again from the server (in the popout dialog Cancel always closes it, after dropping any change: a deliberate press, so no unsaved question)
            if (st.options.closeDialog) { st.options.closeDialog(); return; }
            await showTeamSettingsPage(st.team, st.options);
            const h = st.host.querySelector('.settings-pane:not([hidden]) .settings-pane-title'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } // the button that had the focus is gone: it goes to the open group's heading
        } },
        // not locked through Coral Hub any more (task #29362): the owner saves the goal rule through it (#7329) and a Launch collaborator the workers-only and planning switches (#28860); anyone else is refused by the computer on save, in words (owner_refusal.js)
        parts: () => st.picturePart ? [st.picturePart] : [],
        groups: settingsGroups(st),
        load: loadSettings(st),
        save: saveSettings(st),
    };
}

function settingsGroups(st) {
    // Reset to defaults: every health field takes the default and the bar says to save (the held-delivery rule only when the server has it).
    function resetHealth(v) {
        const d = { ...HEALTH_DEFAULTS }; if (!st.healthBase || !st.healthBase.held_notice) delete d.held_notice; if (!st.healthBase || !st.healthBase.auto_recommend) delete d.auto_recommend;
        for (const [k, val] of Object.entries(healthToValues(d))) v.set(k, val);
        v.say('The defaults are filled in. Save to apply them.');
        st.q('input[name="on"]')?.focus();
    }
    return [
        { id: 'workflow', label: 'Workflow', icon: 'account_tree', hint: 'How agents work on this team.', fields: [
            { key: 'wf_board', type: 'heading', level: 1, label: 'The board' },
            { key: 'board_name', type: 'custom', label: 'Board name', help: 'Only the label changes: its agents, tasks and history stay.',
                render: slot => { slot.append(boardRenameControl(st.team, { onRenamed: () => { document.getElementById('team-page-title') && importOnce('./team_page.js').then(m => m.refreshTeamHeader?.()).catch(() => {}); importOnce('./render.js').then(m => m.scheduleLiveSessionsRender()); } })); } },
            { key: 'home_folder', type: 'custom', label: 'Home folder', help: 'Where the team\'s agents start. Only the Operator on this computer can change it.',
                render: slot => { importOnce('./team_home_folder.js').then(m => slot.append(m.teamHomeFolderControl(st.team, { canChange: answeredLocally(st.team) }))).catch(() => { slot.textContent = 'The home folder could not be shown.'; }); } },
            { key: 'wf_mode', type: 'heading', level: 1, label: 'How agents work' },
            { key: 'mode', type: 'select', label: 'Working mode', id: 'tsr-mode',
                help: { text: 'Instructions are saved with each task when it is first claimed.', about: 'working modes', more: 'Tasks already claimed keep their instructions. This setting gives guidance; it does not create worktrees by itself.' },
                options: async () => { await st.dataReady.catch(() => {}); return st.modeOptions(); } },
            { key: 'dependency_guidance', type: 'toggle', label: 'Help with tasks that wait on others', help: 'Tells agents how to work when a task waits on another.' },
            { key: 'asks_are_tasks', type: 'toggle', label: 'Turn requests for work into tasks', help: 'When an agent needs another agent to do something, it creates a task. Plain posts are for questions and status.' },
            { key: 'roles_only', type: 'toggle', label: 'The Orchestrator starts only this team\'s workers', help: 'On: an agent of this team can start only the workers listed on the Agents tab, with coral-board worker launch. You can still start any agent. A team started with workers has it on.' }, // roles_only (task #25150, design #25133 slice 6)
            { key: 'wf_goals', type: 'heading', level: 1, label: 'Goals, tasks and approval' },
            approvalField({ id: 'tsr-approval' }),
            { key: 'auth_request_notify', type: 'toggle', label: 'Send authorization notices to worker terminals', help: 'After approval or denial, Coral sends a fixed notice at the worker’s idle prompt. The worker must still check the decision. Off by default.' },
            { key: 'require_goal', type: 'toggle', label: 'Require a goal', help: requireGoalSentence },
            { key: 'goal_requests', type: 'toggle', label: 'Accept goal requests', help: 'Allow other teams to send goal requests to this team.' },
            { key: 'max_open_goals', type: 'number', id: 'tsr-max-goals', label: 'Open goals', unit: 'at most (0 is no limit)', min: 0, max: 1000, step: 1, compact: true, attrs: { inputmode: 'numeric' }, help: 'A goal past the limit is refused. Goals waiting for your approval count.' },
            { key: 'goals_need_approval', type: 'toggle', label: 'New goals need my approval', help: 'An agent\'s new goal waits in Needs you until you approve it. Yours are never held.' },
            { key: 'tasks_need_approval', type: 'toggle', label: 'New tasks need my approval', help: 'An agent\'s new task waits in Needs you until you approve it. Yours are never held.' },
            { key: 'wf_instr', type: 'heading', level: 1, label: 'Instructions and presets' },
            { key: 'custom_instructions', type: 'textarea', label: 'Additional instructions', help: 'Team-specific conventions, given to each agent with each task it claims. A change reaches an agent at its next task.', wide: true, rows: 4, placeholder: 'Team-specific conventions' },
            { key: 'presets', type: 'custom', label: 'Presets', help: 'A preset saves with Save preset, not Save settings.', wide: true, render: slot => { slot.innerHTML = PRESET_EDITOR; } },
        ] },
        { id: 'health', domId: 'team-settings-health', label: 'Health check', icon: 'notifications', hint: 'When an agent that stopped working is noticed.', fields: healthFields({ members: () => st.membersReady, hasHeld: () => Boolean(st.healthBase && st.healthBase.held_notice), hasRecommend: () => Boolean(st.healthBase && st.healthBase.auto_recommend), monitorOff: () => !st.healthMonitorOn, onReset: resetHealth, openSettings: () => window.showSettingsModal?.('agents') }) },
        { id: 'messaging', domId: 'team-settings-messaging', label: 'Messaging', icon: 'chat', hint: 'How the team\'s messages reach its agents.', fields: st.xt.fields() },
        { id: 'orchestrator', domId: 'team-settings-orchestrator', label: 'Orchestrator access', icon: 'security', hint: 'What the Orchestrator may do to this team\'s agents.', fields: st.og.fields() },
        { id: 'review-size', domId: 'team-settings-review-size', label: 'Review size guard', icon: 'difference', hint: 'A warning on a review that is too big to read well.', fields: st.rs.fields() },
        { id: 'reminders', domId: 'team-settings-reminders', label: 'Agent reminders', icon: 'notifications', hint: 'Which agents have reminders, and a switch for each.', fields: st.rem.fields() },
        { id: 'guides', domId: 'team-settings-guides', label: 'Guides', icon: 'group', hint: 'The names agents see on a guide\'s messages.', fields: st.gr.fields() },
        ...(st.liveLinks ? [{ id: 'live', label: 'Coral Live', icon: 'public', hint: 'A public, read-only live view of this team.', render: slot => {
            importOnce('./live_controller.js').then(m => {
                if (!slot.isConnected) return;
                st.liveControls = m.mountLiveControls(slot, { team: st.team, teamLabel: splitKey(st.team).name, links: st.liveLinks });
                const destroy = st.view.destroy; st.view.destroy = () => { st.liveControls?.destroy(); destroy(); };
            }).catch(() => { slot.textContent = 'Coral Live could not be shown.'; });
        } }] : []),
        { id: 'prompts', label: 'Prompts', icon: 'description', hint: 'Read-only preview of the prompts agents get.', render: p => { p.innerHTML = '<div class="prompt-inspection-content" aria-live="polite">Loading prompt inspection\u2026</div>'; } },
    ];
}

function showGroupRefusal(st, id, label, refusal) {
    const pane = st.page.querySelector(`.settings-pane[data-section="${id}"]`);
    if (!pane) return;
    st.view.removeFields([...pane.querySelectorAll('.sv-row[data-key]')].map(r => r.dataset.key));
    pane.querySelectorAll('.ts-group-unavailable').forEach(e => e.remove());
    const p = document.createElement('p');
    p.className = 'sv-help ts-group-unavailable';
    p.setAttribute('role', 'status');
    p.textContent = `${label}: ${refusal || 'Unavailable'}`;
    pane.append(p);
}

function loadSettings(st) {
    return async () => {
        Object.assign(st, await teamAccess(st.teamServer));
        const [modeResponse, presetsResponse, settingsResponse, inspectionResponse, boardSettingsResponse] = await st.dataReady;
        const update = (await Promise.all([modeResponse, presetsResponse, inspectionResponse, boardSettingsResponse].filter(Boolean).map(r => responseUpdateError(r, st.teamServer)))).find(Boolean);
        if (update) throw update;
        if (!modeResponse.ok) throw new Error('Could not load working mode. Close and reopen to retry.');
        if (!presetsResponse.ok) throw new Error(await jsonError(presetsResponse, 'Could not load workflow presets.'));
        st.workingMode = await modeResponse.json();
        st.presets = (await presetsResponse.json()).presets || [];
        st.renderPresets();
        // The all-Coral health switch lives in Settings (#5128); this page only reads it, for the Health check note.
        if (settingsResponse.ok) st.healthMonitorOn = String((await settingsResponse.json()).settings?.board_health_monitor ?? '').trim().toLowerCase() !== 'false'; // a boolean is stored as "False"
        let boardSettings = null, xtValues = {};
        if (boardSettingsResponse?.ok) {
            boardSettings = await boardSettingsResponse.json();
            if (boardSettings.health && typeof boardSettings.health === 'object') st.healthBase = JSON.parse(JSON.stringify(boardSettings.health)); else st.view.removeGroup('health'); // only when the settings GET returned a "health" object: not through Coral Hub
            let crossTeam = null;
            { // the machine's own answer; through Coral Hub the route may not be served (then null and the switches stay as they were)
                const stateResponse = await fetch(serverUrl(`/api/board/${st.board}/cross-team-state`, st.teamServer)).catch(() => null);
                crossTeam = stateResponse?.ok ? await stateResponse.json().catch(() => null) : null;
            }
            xtValues = await st.xt.load({ state: crossTeam, settings: boardSettings }).catch(() => st.xt.load({}));
        } else {
            st.view.removeGroup('health');
            // The board settings could not be loaded: through Coral Hub the owner-only settings can be refused (#5323): the Messaging group says why, in our words (and the Health check is not drawn).
            xtValues = await st.xt.load({ refusal: boardSettingsResponse ? await refusalOf(boardSettingsResponse, answeredLocally(st.team)) : '' });
        }
        const remote = !answeredLocally(st.team);
        const orch = st.owner ? await st.og.load().catch(() => ({ values: null, refusal: 'Unavailable' })) : { refusal: "Only the account this computer is linked to can do that through Coral Hub." };
        if (!orch.values) {
            if (remote) showGroupRefusal(st, 'orchestrator', 'Orchestrator access', orch.refusal);
            else st.view.removeGroup('orchestrator');
        }
        if (!(await st.rem.load().catch(() => false))) st.view.removeGroup('reminders'); // the person's own: not served through Coral Hub (the group is then not drawn)
        const size = st.owner ? await st.rs.load().catch(() => ({ values: null, refusal: 'Unavailable' })) : { refusal: 'These settings are not available through Coral Hub.' };
        if (!size.values) {
            if (remote) showGroupRefusal(st, 'review-size', 'Review size guard', size.refusal && size.refusal !== 'Unavailable' ? size.refusal : 'These settings are not available through Coral Hub.');
            else st.view.removeGroup('review-size');
        }
        const guides = st.governance ? await st.gr.load().catch(() => ({ values: null, refusal: 'Unavailable' })) : { refusal: settingLock(st, 'gr_roster') };
        if (!guides.values) {
            if (remote) showGroupRefusal(st, 'guides', 'Guides', guides.refusal);
            else st.view.removeGroup('guides');
        }
        st.q('.prompt-inspection-content').innerHTML = inspectionResponse.ok ? renderInspection(await inspectionResponse.json(), st.workingMode, { id: splitKey(st.team).name, name: boardLabel(st.team) }) : `<p class="sv-help">Prompt inspection: ${escapeHtml(await refusalOf(inspectionResponse, answeredLocally(st.team)))}</p>`;
        return { mode: st.workingMode.mode || 'none', dependency_guidance: Boolean(st.workingMode.dependency_guidance), asks_are_tasks: Boolean(st.workingMode.asks_are_tasks), ...xtValues, custom_instructions: st.workingMode.custom_instructions || '', auth_request_notify: boardSettings?.auth_request_notify === true, require_goal: Boolean(boardSettings?.require_goal), goal_requests: Boolean(boardSettings?.goal_requests), roles_only: Boolean(boardSettings?.roles_only), max_open_goals: Number(boardSettings?.max_open_goals) || 0, goals_need_approval: Boolean(boardSettings?.goals_need_approval), tasks_need_approval: Boolean(boardSettings?.tasks_need_approval), planning_approval: presetOf({ goals_need_approval: boardSettings?.goals_need_approval, tasks_need_approval: boardSettings?.tasks_need_approval, require_goal: boardSettings?.require_goal }), ...(st.healthBase ? healthToValues(st.healthBase) : {}), ...(orch.values || {}), ...(size.values || {}), ...(guides.values || {}) };
    };
}

export function saveSettings(st) { // exported for put_settled_502.test.mjs
        // What changed since the page loaded (the working mode is saved whole: what the server has now, with only the fields changed here, #4423).
    return async (changes, { before, values }) => {
        const modeChanged = MODE_KEYS.some(k => k in changes);
        const pick = o => Object.fromEntries(MODE_KEYS.map(k => [k, o[k]]));
        const saved = []; const failures = []; const fieldErrors = {};
        if (modeChanged) {
            try {
                const current = await fetch(st.workingModeURL);
                if (!current.ok) throw new Error(await jsonError(current, 'Could not read the working mode to save it.'));
                const fresh = await current.json();
                const body = rebaseChanges(pick(before), pick(values), { mode: fresh.mode || 'none', dependency_guidance: Boolean(fresh.dependency_guidance), asks_are_tasks: Boolean(fresh.asks_are_tasks), custom_instructions: fresh.custom_instructions || '' });
                const response = await fetch(st.workingModeURL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                const settled = await settlePut(response, () => fetch(st.workingModeURL, { cache: 'no-store' }), j => (j.mode || 'none') === (body.mode || 'none') && Boolean(j.dependency_guidance) === Boolean(body.dependency_guidance) && Boolean(j.asks_are_tasks) === Boolean(body.asks_are_tasks) && (j.custom_instructions || '') === (body.custom_instructions || ''));
                if (settled.state === 'ok') { st.workingMode = await response.json(); saved.push(...MODE_KEYS); }
                else if (settled.state === 'confirmed') { st.workingMode = { ...st.workingMode, ...settled.saved }; saved.push(...MODE_KEYS); }
                else if (settled.state === 'different') failures.push(unappliedSave('the working mode'));
                else if (settled.state === 'unconfirmed') failures.push(unconfirmedSave('the working mode'));
                else failures.push(await jsonError(response, 'Could not save working mode.'));
            } catch (error) { failures.push(error.message); }
        }
        for (const [key, words] of [['auth_request_notify', 'authorization notices'], ['require_goal', 'require a goal'], ['goal_requests', 'goal requests'], ['roles_only', 'the workers-only switch']]) if (key in changes) {
            try {
                const response = await fetch(st.boardSettingsURL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: 'Operator', [key]: values[key] }) });
                const settled = await settlePut(response, () => fetch(st.boardSettingsURL, { cache: 'no-store' }), j => Boolean(j[key]) === Boolean(values[key]));
                if (settled.state === 'ok' || settled.state === 'confirmed') saved.push(key);
                else if (settled.state === 'different') failures.push(unappliedSave(words));
                else if (settled.state === 'unconfirmed') failures.push(unconfirmedSave(words));
                else failures.push(await saveRefusal(response, `Could not save ${words}.`));
            } catch (error) { failures.push(error.message); }
        }
        const PLAN_KEYS = ['max_open_goals', 'goals_need_approval', 'tasks_need_approval']; // the planning limits (#11389): the cap and the two approval switches, one save
        if (PLAN_KEYS.some(k => k in changes)) {
            try {
                const body = { subscriber_id: 'Operator' };
                for (const k of PLAN_KEYS) if (k in changes) body[k] = k === 'max_open_goals' ? Math.max(0, Math.min(1000, Math.round(Number(values[k]) || 0))) : Boolean(values[k]);
                const response = await fetch(st.boardSettingsURL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
                const settled = await settlePut(response, () => fetch(st.boardSettingsURL, { cache: 'no-store' }), j => PLAN_KEYS.filter(k => k in changes).every(k => k === 'max_open_goals' ? Number(j[k]) === body[k] : Boolean(j[k]) === body[k]));
                if (settled.state === 'ok' || settled.state === 'confirmed') saved.push(...PLAN_KEYS.filter(k => k in changes));
                else if (settled.state === 'different') failures.push(unappliedSave('the planning limits'));
                else if (settled.state === 'unconfirmed') failures.push(unconfirmedSave('the planning limits'));
                else failures.push(await saveRefusal(response, 'Could not save the planning limits.'));
            } catch (error) { failures.push(error.message); }
        }
        if (HEALTH_KEYS.some(k => k in changes)) {
            try {
                const kept = await saveHealth(st.team, st.healthBase, values);
                st.healthBase = JSON.parse(JSON.stringify(kept));
                for (const [k, val] of Object.entries(healthToValues(kept))) st.view.set(k, val); // the server clamps every value: the fields show what it kept
                saved.push(...HEALTH_KEYS);
            } catch (error) { failures.push(error.message); Object.assign(fieldErrors, error.fields); }
        }
        if (st.owner && XT_KEYS.some(k => k in changes)) {
            try { await st.xt.save(); saved.push(...XT_KEYS); } catch (error) { failures.push(error.message); }
        }
        if (OG_KEYS.some(k => k in changes)) {
            try { await st.og.save(values); saved.push(...OG_KEYS); } catch (error) { failures.push(error.message); }
        }
        if (RS_KEYS.some(k => k in changes)) {
            try { await st.rs.save(values); saved.push(...RS_KEYS); } catch (error) { failures.push(error.message); }
        }
        if (GR_KEYS.some(k => k in changes)) {
            try { const kept = await st.gr.save(); st.view.set('gr_roster', kept); saved.push(...GR_KEYS); }
            catch (error) {
                if (error.rosterReloaded) st.view.accept(GR_KEYS);
                failures.push(error.message);
            }
        }
        const approvalSynced = APPROVAL_PRESET_KEYS.every(k => !(k in changes) || saved.includes(k));
        if ('planning_approval' in changes && approvalSynced) saved.push('planning_approval'); // the row is a name for those switches: it is saved when they are
        const approvalRebase = approvalSynced && APPROVAL_PRESET_KEYS.some(k => saved.includes(k)) ? ['planning_approval'] : [];
        if (failures.length) throw Object.assign(new Error(failures[0]), { saved, fields: fieldErrors });
        // the note names what was saved: the working mode takes effect on first claim, the instructions at each agent's next task (an agent mid-task, or answering a chat request, keeps the ones it was given; #17675)
        const saidNow = [['mode', 'dependency_guidance', 'asks_are_tasks'].some(k => k in changes) && 'Working mode applies to tasks agents claim from now on; tasks already claimed keep how they were set.', 'custom_instructions' in changes && "Additional instructions reach each agent with the next task it claims."].filter(Boolean);
        return { note: saidNow.length ? 'Saved. ' + saidNow.join(' ') : null, rebase: [...saved.filter(k => HEALTH_KEYS.includes(k) || XT_KEYS.includes(k) || OG_KEYS.includes(k) || RS_KEYS.includes(k) || GR_KEYS.includes(k)), ...approvalRebase] };
    };
}

function wirePage(st) {
    st.page.view = st.view; // the page's settings_view (a test reads what changed through it)
    st.page.hasUnsaved = () => st.view.isDirty(); // read live by the leave-the-page question (team_working_mode.js)
    st.xt.bind(st.view);
    st.og.bind(st.view);
    st.rs.bind(st.view);
    st.view.say('Loading\u2026');
    st.view.ready.then(() => {
        if (!st.page.isConnected) return;
        st.syncModeDescription(); st.xt.drawn();
        const pictures = mountFieldPictures(st.q('textarea[name="custom_instructions"]'), { project: st.team, scope: 'instruction', field: 'custom_instructions', initial: st.workingMode.images?.custom_instructions || [], hintWhenAdded: true });
        pictures.listen(() => st.view.refresh());
        st.picturePart = { dirty: () => pictures.changed() || pictures.busy() || pictures.failed(), save: async () => {
            const payload = pictures.payload();
            if (!payload.images) return;
            const current = await fetch(st.workingModeURL);
            if (!current.ok) throw new Error(await jsonError(current, 'Could not read the working mode.'));
            const fresh = await current.json();
            const body = Object.fromEntries(MODE_KEYS.map(k => [k, fresh[k]]));
            const response = await fetch(st.workingModeURL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...payload }) });
            if (!response.ok) throw new Error(await jsonError(response, 'Could not save the pictures.'));
            st.workingMode = await response.json();
            if (st.workingMode.pictures_not_saved) throw new Error(savedWords(st.workingMode, ''));
            pictures.acceptSaved();
        } };
        const destroy = st.view.destroy; st.view.destroy = () => { pictures.destroy(); destroy(); };
        st.view.refresh();
    }).catch(() => {}); // the line under the list follows the mode the load set
    st.view.ready.catch(error => { st.view.say(error.message, true); const c = st.q('.prompt-inspection-content'); if (c) c.textContent = 'Prompt inspection could not be loaded.'; st.xt.load({}).then(() => st.xt.drawn()).catch(() => {}); });
}

function wireModeRow(st) {
    // -- the Working mode row: the line under it, the docs link in its Learn more --------------------------
    const modeRow = st.q('.sv-row[data-key="mode"]');
    const modeDesc = document.createElement('p');
    modeDesc.className = 'sv-help sv-row-notice working-mode-desc'; modeDesc.id = 'working-mode-desc';
    modeRow.querySelector('.sv-control').after(modeDesc); // under the select
    st.modeSelect().setAttribute('aria-describedby', `${st.modeSelect().getAttribute('aria-describedby') || ''} working-mode-desc`.trim());
    const more = modeRow.querySelector('.sv-more');
    if (more) { const p = document.createElement('p'); const a = document.createElement('a'); a.href = '#'; a.className = 'working-mode-docs-link'; a.dataset.doc = 'teams'; a.textContent = 'Team working modes'; p.append(a); more.append(p); }
    st.page.addEventListener('click', event => {
        const docLink = event.target.closest('.working-mode-docs-link');
        if (!docLink) return;
        event.preventDefault();
        if (window.switchNavTab) window.switchNavTab('docs');
        importOnce('./lazy_panels.js').then(l => l.loadDocs()).then(m => m.selectDoc(docLink.dataset.doc)).catch(() => {});
    });
    // One line under the Working mode list: what the chosen mode means, from the preset (the server's description; a team's own preset has none, and the line is empty).
    function syncModeDescription() {
        const preset = st.presets.find(p => p.id === st.modeSelect().value);
        modeDesc.textContent = (preset && preset.id === 'none') ? 'No extra guidance.' : ((preset && preset.description) || '');
        modeDesc.hidden = !modeDesc.textContent;
        mergeRobot.hidden = st.modeSelect().value !== 'merge_queue'; // the Merge queue mode: where in the docs an agent reads how it works (#15152)
    }
    const mergeRobot = agentCopyButton('merge_queue', () => `Team \u201c${splitKey(st.team).name}\u201d, Working mode: Merge queue (run coral-board queue to see what is waiting to land).`);
    modeDesc.after(mergeRobot); mergeRobot.hidden = true;
    st.modeSelect().addEventListener('change', syncModeDescription);

    st.syncModeDescription = syncModeDescription; // the load and the preset editor redraw the line
}

function wirePresetEditor(st) {
    // -- the preset editor: its own saves (POST, PUT, reset), not the bar's ------------------------------------
    const presetSelect = st.q('select[name="preset"]'), presetName = st.q('input[name="preset_name"]'), presetInstructions = st.q('textarea[name="preset_instructions"]');
    const presetState = st.q('.preset-state'), presetReset = st.q('.preset-reset'), presetSave = st.q('.preset-save');
    const selectedPreset = () => st.presets.find(p => p.id === presetSelect.value);
    function syncPresetForm() {
        const preset = selectedPreset();
        if (!preset) return;
        presetName.value = presetNameText(preset);
        presetInstructions.value = presetInstructionsText(preset);
        preset.openedForm = { name: presetName.value, instructions: presetInstructions.value }; // what the form opened with: Save applies only what the person changed to the preset as the server has it then
        // Through Coral Hub a preset can be created but not changed or reset (the Hub refuses the PUT and the reset, #4274): those buttons are not drawn, and an existing preset reads as read-only with the reason in its status line.
        const hubLocked = isCloud() && !preset.isNew;
        presetName.readOnly = Boolean(preset.builtin) || hubLocked;
        presetInstructions.readOnly = hubLocked;
        presetSave.hidden = hubLocked;
        presetReset.hidden = !preset.builtin || !preset.overridden || isCloud();
        presetSave.textContent = preset.builtin ? 'Save built-in override' : 'Save preset';
        presetState.textContent = hubLocked ? 'Through Coral Hub a preset can be added but not changed: edit it in Coral on that computer.' : '';
    }
    function renderPresets() {
        presetSelect.innerHTML = st.presets.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(presetLabel(p))}</option>`).join('');
        const select = st.modeSelect();
        st.presets.filter(p => ![...select.options].some(option => option.value === p.id)).forEach(p => select.add(new Option(presetNameText(p), p.id))); // the Working mode list names them all the same way: only the preset editor says which are built in (#6058 follow-up)
        if (st.workingMode?.mode && st.presets.some(p => p.id === st.workingMode.mode)) presetSelect.value = st.workingMode.mode;
        syncPresetForm();
        st.syncModeDescription();
    }
    presetSelect.onchange = () => {
        syncPresetForm();
        if (presetSelect.value) st.view.set('mode', presetSelect.value);
        st.syncModeDescription();
    };
    st.q('.preset-new').onclick = () => {
        const id = `custom-${Date.now().toString(36)}`;
        st.presets.push({ id, name: 'New preset', instructions: '', builtin: false, isNew: true });
        renderPresets();
        presetSelect.value = id;
        syncPresetForm();
        st.view.set('mode', id);
        st.syncModeDescription();
        presetName.focus();
    };
    presetSave.onclick = async () => {
        const preset = selectedPreset();
        if (!preset) return;
        const name = presetName.value.trim();
        const instructions = presetInstructions.value;
        if (!name) { st.view.say('Preset name is required.', true); return; }
        if (!preset.builtin && !instructions.trim()) { st.view.say('Preset instructions are required.', true); return; }
        presetSave.disabled = true;
        try {
            const isNew = Boolean(preset.isNew);
            const url = isNew ? st.presetsURL : `${st.presetsURL}/${encodeURIComponent(preset.id)}`;
            // A PUT replaces name and instructions together, so a field the person left alone would put back the value this form opened with over a change another client made meanwhile: read the preset again now and apply only what was changed here (#4423).
            let toSave = { name, instructions };
            if (!isNew && preset.openedForm) {
                try {
                    const again = await fetch(st.presetsURL);
                    const fresh = again.ok ? ((await again.json()).presets || []).find(p => p.id === preset.id) : null;
                    if (fresh) toSave = rebaseChanges(preset.openedForm, { name, instructions }, { name: presetNameText(fresh), instructions: presetInstructionsText(fresh) });
                } catch { /* save what the form holds */ }
            }
            const body = preset.builtin ? { name: toSave.name, instructions: toSave.instructions } : { id: preset.id, name: toSave.name, instructions: toSave.instructions };
            const response = await fetch(url, { method: isNew ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!response.ok) throw new Error(await jsonError(response, 'Could not save preset.'));
            const result = await response.json();
            const saved = result.preset || result;
            preset.isNew = false;
            if (preset.builtin) preset.overridden = true;
            Object.assign(preset, saved, { name: toSave.name, instructions: toSave.instructions, builtin: Boolean(saved.builtin ?? preset.builtin) });
            renderPresets(); presetSelect.value = preset.id; syncPresetForm();
            st.view.say('Workflow preset saved.');
        } catch (error) { st.view.say(error.message, true); }
        finally { presetSave.disabled = false; }
    };
    // Enter in the preset name box is "Save preset", not the page's Save.
    presetName.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        if (!presetSave.hidden) presetSave.click();
    });
    presetReset.onclick = async () => {
        const preset = selectedPreset();
        if (!preset?.builtin) return;
        presetReset.disabled = true;
        try {
            const response = await fetch(`${st.presetsURL}/${encodeURIComponent(preset.id)}/reset`, { method: 'POST' });
            if (!response.ok) throw new Error(await jsonError(response, 'Could not reset preset.'));
            const result = await response.json();
            Object.assign(preset, result.preset || result, { overridden: false });
            syncPresetForm(); st.view.say('Built-in preset reset to the shipped default.');
        } catch (error) { st.view.say(error.message, true); }
        finally { presetReset.disabled = false; }
    };

    st.renderPresets = renderPresets; // the load draws the presets once it has read them
}

function wirePromptPreview(st) {
    // -- the prompt preview: one role at a time, Copy takes the text of the one shown (UI audit #5589, finding 10) ----
    const inspection = st.q('.prompt-inspection-content');
    bindInfo(inspection);
    inspection.addEventListener('change', event => {
        if (!event.target.matches('.prompt-inspection-role')) return;
        for (const card of inspection.querySelectorAll('.prompt-inspection-card')) card.hidden = card.dataset.role !== event.target.value;
    });
    inspection.addEventListener('click', async event => {
        if (!event.target.closest('.prompt-inspection-copy')) return;
        const card = inspection.querySelector('.prompt-inspection-card:not([hidden])');
        if (!card) return;
        // Every text of the role, the folded ones too (innerText leaves out what a closed details hides).
        const parts = [card.querySelector('h4')?.textContent.trim() || ''];
        for (const fragment of card.querySelectorAll('.prompt-inspection-fragment')) parts.push(`${fragment.querySelector('h5, summary')?.textContent.trim() || ''}\n${fragment.querySelector('pre')?.textContent || ''}`);
        if (await copyText(parts.join('\n\n'))) showToast('Copied'); else showToast('Could not copy: select the text and copy it', true);
    });
}
