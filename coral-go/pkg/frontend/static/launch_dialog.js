/* Moved out of modals.js as it was (#4684): The Launch dialog itself: choosing what to launch, opening it, the hub's server picker, the directory resets on a server change, Launch for an agent or a terminal, and the board select. No behaviour change. */
import { importOnce } from './import_once.js';
import { isSignedOut } from './overload.js';
import { isPhoneBar } from './phone_layout.js';
import { state } from './state.js';
import { showToast, escapeHtml, escapeAttr, boardNameProblem } from './utils.js';
import { blockedReason } from './hub_access.js';
import { loadLiveSessions } from './api.js';
import { recordRecentDir, setDirServerResolver, getRecentDirs } from './browser.js';
import { pinnedFolders } from './pinned_folders.js';
import { defaultAgentName } from './session_state.js';
import { serverFetch, identityKey, isHub, normServer, LOCAL_SERVER, keyLabel, noteBoardLabels } from './server_base.js';
import { pickerVisible, pickerOptions, serverLabel, coerceSelection, bareBoardName } from './launch_server.js';
const { launch } = await importOnce('./launch_state.js');
const { _effectiveServer, _loadServerSettings, _serverSettings, _settingsFor } = await importOnce('./launch_models.js');
const { defaultPermissionMode, syncDefaultPermissionMode, _normalizePermFlagsForAgent, _updatePermModeDescription, _hasPermFlag } = await importOnce('./permission_flags.js');
const { _checkAgentCLI } = await importOnce('./cli_check.js');
const { startingAgentType } = await importOnce('./launch_default_type.js');
const { checkTmuxForLaunch } = await importOnce('./prerequisites.js');
import { reportLaunchDialogOpened } from './dashboard_analytics.js';
import { sectionFocus } from './section_dialog.js';
import { loadStyles } from './lazy_styles.js';
import { showTeamAddress } from './team_form.js';
import { agentForm as folderForm, setAgentNameMode } from './agent_form.js';
const { checkNewAgentFolder } = await importOnce('./agent_new_folder.js');
const { _syncACFModelField, getAgentConfig, renderAgentConfigForm, cliWarningOf } = await importOnce('./agent_config_form.js');
const { _checkPermissionFlag } = await importOnce('./cli_dialogs.js');
const { _checkTeamGitDir, _initTeamForm, _loadExistingTeamBoards } = await importOnce('./team_dialogs.js');
const { _initAgentPresets, _selectAgentPreset } = await importOnce('./persona_io.js');
const { quietFocus } = await importOnce('./quiet_focus.js');
const { markFieldInvalid, _launchBlocked, _launchOn, _refreshAfterLaunch, _resetDirInputs, _showLaunchStep, _syncMobileLaunchSections, _withServerSettings, hideLaunchModal, setLaunchMore, setLaunchStage, LAUNCH_STAGES, launchStages } = await importOnce('./launch_core.js');
const { wireRecap, syncRecap } = await importOnce('./launch_recap.js');
const { offerSuggestion, syncSuggestionLine, usesSuggestion } = await importOnce('./folder_suggestion.js');

/** Step 1's folder check (#16351): a new folder typed inside one that exists is made at Launch, as the team dialog's is (create_new_folder); one that cannot be made is said under the field. */
const _checkAgentFolder = ({ validate = false } = {}) => checkNewAgentFolder({ input: document.getElementById('launch-dir'), line: document.getElementById('launch-dir-new'), server: _effectiveServer(launch.server), validate, invalid: markFieldInvalid });

/** New Agent's three steps (#7391): Next goes from the folder to the persona to the agent (a folder is needed first), Back returns. `arg` is a stage name, "next" or "back" (the old "details" is the persona step). Focus follows, and a screen reader hears which step. */
function _launchStage(arg) {
    const step = document.getElementById('launch-step-agent');
    const stages = launchStages(), cur = step?.dataset.stage || stages[0], at = Math.max(0, stages.indexOf(cur));
    const to = arg === 'details' ? 'persona' : arg === 'next' ? stages[Math.min(at + 1, stages.length - 1)] : arg === 'back' ? stages[Math.max(at - 1, 0)] : arg;
    if (!stages.includes(to)) return;
    const input = document.getElementById('launch-dir');
    if (to !== 'folder' && !launch.member && (!input || !input.value.trim())) { // a folder is the one thing a launch needs (a team member is not launched: it has none, #7861): said where it is, on the folder's own step
        setLaunchStage('folder');
        folderForm()?.validate({ focus: true }); _syncLaunchBlock(); // the folder is flagged under its field, and only there (#15891: not said again above the buttons)
        return;
    }
    if (cur === 'folder' && to !== 'folder' && !launch.member) _checkAgentFolder(); // a new folder inside one that exists: the next step says Coral makes it; Next itself never waits (#16351)
    const list = document.getElementById('dir-browser'); if (list) list.style.display = 'none'; // display-ok: the folder list is shown and hidden by style.display where it is opened (browser.js)
    const sub = setLaunchStage(to);
    if (to === 'persona' && !launch.member) suggestAgentName(document.getElementById('launch-agent-name-input')); // a role-like name, not the folder's (#11289)
    syncRecap(); _syncLaunchBlock();
    const live = document.getElementById('launch-stage-live');
    if (live) live.textContent = sub || '';
    const first = to === 'folder' ? input : to === 'persona' ? document.querySelector('#launch-step-agent .agent-preset-select') : sectionFocus(document.getElementById('launch-step-agent'));
    if (to === 'agent') quietFocus(document.getElementById('launch-modal')); // the selected tab takes the focus: no ring until a key is pressed (#7391)
    first?.focus();
}
window._launchStage = _launchStage;

/** Enter in a single-line field of a wizard step is that step's primary button: Next, and Launch on the last step (#11289; a form's Enter). Not in a multi-line field, a select, a button or the folder picker; not with a modifier; and not when the field's own Enter (the folder's) has already acted. */
function wireEnterAdvances(step) {
    if (!step || step.dataset.enterWired) return;
    step.dataset.enterWired = '1';
    step.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        const t = e.target;
        if (!(t instanceof HTMLInputElement) || !/^(text|search|number|url|email|tel|password)$/.test(t.type) || t.closest('.dir-browser, [role="listbox"], [role="combobox"]')) return;
        const go = [...step.querySelectorAll('.modal-actions .btn-primary')].find(b => !b.hidden && b.getClientRects().length > 0);
        if (!go) return;
        e.preventDefault();
        if (!go.disabled) go.click();
    });
}

/** A suggested role-like name for an agent whose name is left empty: Agent 1, Agent 2 (the next number not taken by a live agent), shown as the field's placeholder and used at launch when the field is empty; Save as persona still needs a typed name. The folder stays the context line (#11289). */
function suggestAgentName(input) {
    if (!input || input.value.trim()) return;
    const taken = new Set((state.liveSessions || []).map(x => String(x.display_name || x.name || '').trim().toLowerCase()));
    let n = 1; while (taken.has(`agent ${n}`)) n++;
    if (input.dataset.ownPlaceholder === undefined) input.dataset.ownPlaceholder = input.placeholder;
    input.dataset.suggestedName = `Agent ${n}`; input.placeholder = `Agent ${n}`;
}

/** Sets both Backend selects (Terminal step, New agent's hidden one) to what the server runs: a pty server must not show tmux (#16409). Nothing changes if the status does not answer. */
let _backendRequest = 0;
function _preselectBackend() {
    const server = _effectiveServer(launch.server), request = ++_backendRequest;
    serverFetch(server, '/api/system/terminal-backend').then(r => r.ok ? r.json() : null).then(st => {
        if (request !== _backendRequest || server !== _effectiveServer(launch.server)) return;
        const b = st && (st.forced ? st.running : (st.next || st.running));
        if (b !== 'tmux' && b !== 'pty') return;
        for (const id of ['launch-terminal-backend', 'launch-backend']) { const sel = document.getElementById(id); if (sel && [...sel.options].some(o => o.value === b)) sel.value = b; }
    }).catch(() => {});
}

function _selectLaunchType(type) {
    if (type === "back" && launch.member) { window.cancelTeamMember?.(); return; } // the arrow on a member goes back to the team form (#7861)
    if (type === "back" && document.getElementById('launch-step-agent')?.dataset.stage === 'details' && document.getElementById('launch-step-agent').style.display !== 'none') { _launchStage('folder'); return; } // the arrow goes back one step first
    if (type === "back" && isPhoneBar()) { // under 640 px the arrow is the one way back: one step, and on the first step it closes, as ✕ does (task #26287: the footer has no Back or Cancel there)
        const team = document.getElementById('launch-step-team'), agent = document.getElementById('launch-step-agent');
        const shown = el => !!el && el.style.display !== 'none';
        if (shown(team)) { document.getElementById(team.dataset.stage && team.dataset.stage !== 'team' ? 'launch-team-back' : 'launch-team-cancel')?.click(); return; }
        if (shown(agent)) { if (agent.dataset.stage && agent.dataset.stage !== launchStages()[0]) _launchStage('back'); else document.getElementById('launch-agent-cancel')?.click(); return; }
    }
    if (type === "back") {
        launch.mode = null; launch.pendingType = null; // a Which computer? step still loading is no longer wanted (#16445)
        _showLaunchStep("chooser");
        return;
    }
    if (_needsComputerStep(type)) { launch.pendingType = type; _showComputerStep(type); return; } // on a Hub the computer is the first step (#15014)
    if ((type === 'agent' || type === 'team') && !launch.member && !launch.addTo && !launch.setupChecked) { // #18752: with none of Claude, Codex or Antigravity installed, the set-up step comes first (once per dialog)
        launch.setupChecked = true; const wp = launch.welcomePrompt;
        const server = normServer(_effectiveServer(launch.server)), fresh = state.cliReady?.[server]; // the computer this agent is for, and its own answer (task #24929)
        const setup = m => { window.hideLaunchModal?.(); const resume = () => { showLaunchModal(undefined, false, wp); launch.setupChecked = true; _selectLaunchType(type); }; m.openSetupDialog({ onReady: resume, onSkip: resume, server }); };
        // The answer is already known (asked in the last 20 s, the same answer noneReady would give): with none ready the dialog opens and the form is never drawn. Drawn behind the dialog,
        // the form's folder, provider and CLI reads (13 cli-checks) ran for nothing and could land after the dialog's own checks (task #24912: setup_agent_browser flake).
        const known = fresh && Date.now() < fresh.until ? Object.values(fresh.ready).every(v => v === false) : null;
        if (known === true) { importOnce('./setup_agent.js').then(setup).catch(() => {}); return; }
        if (known === null) importOnce('./setup_agent.js').then(m => m.noneReady(false, server).then(none => { if (none) setup(m); })).catch(() => {});
    }
    launch.mode = type;
    if (type === "agent") importOnce('./agent_trust.js').then(m => m.mountAgentTrust()); // the Trust this folder tick (#19216)
    if (type === "agent") setLaunchMore(false); // New Agent always opens on step 1, the folder (#7391)
    wireEnterAdvances(document.getElementById('launch-step-agent')); wireEnterAdvances(document.getElementById('launch-step-team')); // Enter in a single-line field is Next, and Launch on the last step (#11289)
    { const ti = document.getElementById('launch-team-instead'); if (ti) ti.hidden = !!(launch.member || launch.addTo); } // the way to a team from the agent's first step: not for a team's own member or an agent added to a team
    _showLaunchStep(type);
    if (!launch.member) importOnce('./launch_where.js').then(m => m.mountLaunchWhere(type)).catch(() => {});
    _preselectBackend(); // the Backend select starts on the backend this server runs, not on its first option (#16409)
    if (type === "agent") {
        if (!launch.addTo && !launch.member) { // New Agent: its own title and no team (Add agent and a member set both below, #7778, #7861)
            document.getElementById('launch-modal')?.removeAttribute('data-add-to');
            setAgentNameMode(false); // a member's field is its Role, and a role is required
            const t = document.getElementById('launch-agent-title-text'); if (t) t.textContent = 'New agent';
        }
        _loadAgentBoardProjects();
        document.getElementById('agent-preset-selector')?.replaceChildren(); // a new dialog starts from Blank again (#7391)
        _initAgentPresets();
        { const row = document.getElementById('launch-skills-row'), park = document.getElementById('launch-advanced-extra'); if (row && park && !park.contains(row)) park.prepend(row); } // the form's panes are built again: the skills row goes back to the part that is kept, and is placed in the Agent section after (#12569)
        // Render agent config form
        renderAgentConfigForm('launch-agent-acf', {
            offerUseFullAccess: !launch.member, // the Operator's "Use Full access for this agent" (#14085): a launch has it; the member being edited for a team does not (a team launch carries no such field, so a box there would do nothing)
            showPreset: false,
            showName: false,
            cliSlot: 'launch-cli-slot', // a missing CLI is said under the provider, in the reserved note slot (#5835, #7391)
            sections: true, // step 3 is a sectioned dialog (#4950): Agent, Permissions, Advanced
            remindersPane: !launch.member && !launch.addTo, // New agent's Reminders tab (#21169): saved for the new session when it launches
            skillsPane: !!launch.member, // Edit member and Add member have a Skills section too (#18657): the member's own skills
            wizard: true, // the persona page for step 2 and three panes for step 3 (#7391)
            adopt: { persona: 'launch-persona-top', agent: 'launch-agent-provider', advanced: 'launch-advanced-extra' },
            adoptEnd: { agent: 'launch-note-slot' }, // the provider's notes have their room at the END of the Agent pane, under Thinking: nothing above it moves when a note appears (#8528)
            value: launch.member ? launch.member.value : { prompt: launch.welcomePrompt?.kind === 'agent' ? launch.welcomePrompt.text : '', agentType: startingAgentType(_settingsFor(_effectiveServer(launch.server)).default_agent_type, state.liveSessions, _effectiveServer(launch.server)) }, // a member's own values (#7861); a new agent starts on the default, else the newest agent's type (#596)
        });
        launch.reminders = null;
        { const host = document.querySelector('#launch-agent-acf .launch-rem-host'); if (host) importOnce('./launch_reminders.js').then(m => {
            const tab = () => document.querySelector('.settings-tab[data-section="reminders"] .settings-tab-name');
            launch.reminders = m.mountLaunchReminders(host, { who: () => document.getElementById('launch-agent-name-input')?.value.trim() || 'this agent', onChange: n => { const t = tab(); if (!t) return; t.querySelector('.launch-rem-count')?.remove(); if (n) t.append(Object.assign(document.createElement('span'), { className: 'launch-rem-count', textContent: String(n) })); } });
            const acf = document.getElementById('launch-agent-acf'), fill = ({ name, list }) => launch.reminders && launch.reminders.setSource(name, list);
            if (launch.personaReminders?.list.length) fill(launch.personaReminders);
            acf.addEventListener('persona-reminders', e => fill(e.detail));
        }).catch(() => {}); }
        { // the skills are the agent's own choice: they sit at the end of the Agent section (step 3's first), not behind the Advanced entry of the section list, which a phone shows as a dropdown nobody opens (#12569)
            const pane = document.querySelector(`#launch-agent-acf [data-section="${launch.member ? 'skills' : 'agent'}"]`), skills = document.getElementById('launch-skills-row'), slot = document.getElementById('launch-note-slot');
            if (pane && skills) pane.insertBefore(skills, !launch.member && slot && slot.parentNode === pane ? slot : null);
        }
        if (launch.welcomePrompt?.kind === 'agent') { const picker = document.getElementById('launch-persona-select'); if (picker) picker.value = 'Getting started'; _selectAgentPreset('Getting started'); }
        importOnce('./launch_signin_notice.js').then(m => m.mountLaunchSigninNotice({ types: ['pi'], slot: document.getElementById('launch-cli-slot'), before: document.getElementById('launch-agent-pick-label')?.parentElement, form: document.getElementById('launch-agent-acf'), server: _effectiveServer(launch.server) })).catch(e => console.error('sign-in notice', e)); // Claude not signed in is said here, with how (#11336)
        // The agent is chosen in this step, not only under More options (#6199): a radio group that follows the form's own select, the installed agents first.
        importOnce('./launch_provider_cards.js').then(m => m.buildProviderCards({ group: document.getElementById('launch-agent-pick'), form: document.getElementById('launch-agent-acf'), server: _effectiveServer(launch.server), implicitDefault: !_settingsFor(_effectiveServer(launch.server)).default_agent_type })).catch(() => {});
        folderForm()?.clearErrors();
        _wireDirNote(); _syncDirNote(); _syncLaunchBlock(); _renderDirRecents();
        if (!launch.member && !launch.addTo && !_settingsFor(_effectiveServer(launch.server)).default_working_dir) offerSuggestion(document.getElementById('launch-dir'), document.getElementById('launch-dir-suggest'), 'first-agent'); // a first agent has a folder to say yes to (#11258)
        wireRecap(); syncRecap(); _syncLaunchBlock();
        _checkTmuxHere(); // tmux missing: said once, Launch off (#6046)
        if (launch.member) _mountMemberSkills();
        if (launch.member) _applyMember(); else if (launch.addTo) _applyAddTo(); else document.getElementById('launch-dir')?.focus(); // the one thing most launches need: the folder
    } else if (type === "team") {
        launch.teamAddress = false;
        _renderServerPicker(); // the Machine list, with its address entry for a team (#7407)
        _initTeamForm();
        _checkTmuxHere();
        document.getElementById('team-board-name')?.focus();
    } else {
        _defaultTerminalDir();
        document.getElementById("launch-terminal-name").focus();
    }
}

/** A terminal opens in the folder the person keeps in their list, not in the home folder (#10077): the Settings default, else the first folder they opened. A folder they typed stays. */
function _defaultTerminalDir() {
    const input = document.getElementById('launch-terminal-dir');
    if (!input || _effectiveServer(launch.server) !== LOCAL_SERVER) return;
    const now = input.value.trim().replace(/[\\/]+$/, ''), root = (input.dataset.coralRoot || '').replace(/[\\/]+$/, '');
    if (now && now !== root) return;
    const pin = pinnedFolders().find(p => p.exists !== false && (!p.server || p.server === LOCAL_SERVER)); // this computer's pins: a folder on another computer is not a default here
    const dir = _settingsFor(LOCAL_SERVER).default_working_dir || (pin && pin.path) || '';
    if (dir) input.value = dir;
}
window._selectLaunchType = _selectLaunchType;

/**
 * Open the launch modal. `server` (hub mode) pre-selects a launch target; with
 * `lock` the dropdown is fixed to it (launches started from inside a remote
 * context). Default is the hub itself with a free choice.
 */
export function showLaunchModal(server, lock = false, welcomePrompt = null) {
    launch.welcomePrompt = welcomePrompt; launch.setupChecked = false;
    reportLaunchDialogOpened();
    launch.mode = null;
    launch.addTo = null; // a New Agent dialog is not an Add agent one (#7778)
    launch.member = null; // nor a member's (#7861)
    _serverSettings.clear();
    launch.serverLocked = !!lock && isHub();
    _hideComputerStep();
    launch.computerChosen = server !== undefined && server !== null && server !== ''; launch.pendingType = null; // a new dialog asks 'Which computer?' (#15014), unless a computer was named when it was opened (a computer's own Launch team / Launch agent)
    launch.server = _effectiveServer(coerceSelection(server, isHub(), state.servers));
    if (launch.serverLocked && normServer(server) !== LOCAL_SERVER) launch.server = normServer(server);
    _renderServerPicker();
    document.getElementById("launch-modal").style.display = "flex";
    _showLaunchStep("chooser");

    // Reset agent form
    const agentNameInput = document.getElementById("launch-agent-name-input");
    if (agentNameInput) { agentNameInput.value = ""; delete agentNameInput.dataset.suggestedName; if (agentNameInput.dataset.ownPlaceholder !== undefined) agentNameInput.placeholder = agentNameInput.dataset.ownPlaceholder; } // a new dialog: no suggestion yet (#11289)
    document.getElementById("launch-board-name").value = "";
    document.getElementById("launch-board-server").value = "";
    const agentBoardSelect = document.getElementById("launch-board-select");
    if (agentBoardSelect) agentBoardSelect.value = "";
    document.getElementById("launch-new-board-row").style.display = "none";
    document.getElementById("launch-board-server-row").style.display = "none";

    // Reset terminal form
    document.getElementById("launch-terminal-name").value = "";

    // Reset team form
    document.getElementById("team-agents-list").innerHTML = "";
    document.getElementById("team-board-name").value = "";
    const teamFlagsEl = document.getElementById("team-flags");
    if (teamFlagsEl) teamFlagsEl.value = "";
    const teamPermModeEl = document.getElementById("team-permission-mode");
    if (teamPermModeEl) {
        delete teamPermModeEl.dataset.pickedByPerson; // a new dialog: the default again, for the agent type the team starts with (#5836)
        const teamSettings = _settingsFor(_effectiveServer(launch.server));
        syncDefaultPermissionMode(teamPermModeEl, teamSettings, teamSettings.default_agent_type || 'claude');
        _updatePermModeDescription(teamPermModeEl);
    }

    // Pre-fill from the target server's settings (the hub's own when local)
    _resetLaunchDirs(launch.server);
    const s = _settingsFor(launch.server);
    const typeSelect = document.getElementById("launch-type");
    if (s.default_agent_type && typeSelect) {
        typeSelect.value = s.default_agent_type;
    }

    _syncMobileLaunchSections();
    _syncLaunchAccess();
    _mountSkills();
    if (launch.server !== LOCAL_SERVER) _onLaunchServerChange(launch.server, { force: true });
}

/** Edit member / Add member (#18657): the Skills section is the same pick list, ticked with the member's own skills, the team's shown beside them as "from the team". */
function _mountMemberSkills() {
    const m = launch.member, local = normServer(launch.server) === LOCAL_SERVER;
    importOnce('./launch_skills.js').then(mod => { m.skillsNow = () => mod.memberSkillIds(); return mod.mountLaunchSkills('launch-skills', local, { initial: m.skills || [], fromTeam: mod.launchSkillIds('team-skills') }); }).catch(() => {});
}

/** The approved skills, offered in New agent and New team for this computer's own launch only (#12104). */
function _mountSkills() {
    importOnce('./launch_skills.js').then(m => { const local = normServer(launch.server) === LOCAL_SERVER; m.mountLaunchSkills('launch-skills', local, launch.welcomePrompt?.kind === 'agent' ? 'getting-started-agent' : ''); m.mountLaunchSkills('team-skills', local, ''); /* the tour's guide is the Orchestrator's own skill (team_dialogs.js), not every member's (#18808) */ }).catch(() => {});
}

// ── Server picker (hub mode) ─────────────────────────────────────────────

/** Fill and show/hide a Server dropdown. Hidden unless hub mode has a usable remote. */
function _renderServerPicker() {
    const row = document.getElementById('launch-server-row');
    const sel = document.getElementById('launch-server');
    if (!row || !sel) return;
    const current = launch.server;
    const locked = launch.serverLocked;
    const show = isHub() && (locked ? current !== LOCAL_SERVER : pickerVisible(true, state.servers));
    if (!show) { row.style.display = 'none'; return; }
    const chip = document.getElementById('launch-computer-chip'), label = row.querySelector('label');
    const chosen = launch.computerChosen && !locked && (launch.mode === 'agent' || launch.mode === 'team'); // the step answered it: the row is a chip with Change, not a drop-down (#15014)
    if (chip) { chip.hidden = !chosen; if (chosen) document.getElementById('launch-computer-chip-name').textContent = launch.teamAddress ? 'another computer' : serverLabel(current, state.servers); }
    if (label) label.hidden = chosen; sel.hidden = chosen;
    let opts = pickerOptions(state.servers);
    if (!opts.some(o => o.id === current)) opts = [...opts, { id: current, label: current, disabled: false }];
    sel.innerHTML = opts.map(o =>
        `<option value="${escapeAttr(o.id)}"${o.disabled ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`).join('');
    // A team can also start on a computer that is not in the list: its last entry reveals the address field (#7407).
    if (launch.mode === 'team' && !locked) sel.insertAdjacentHTML('beforeend', `<option value="${escapeAttr(TEAM_ADDRESS)}">Another computer's address\u2026</option>`);
    sel.value = launch.mode === 'team' && launch.teamAddress ? TEAM_ADDRESS : current;
    sel.disabled = locked;
    row.style.display = 'flex';
}

const TEAM_ADDRESS = '__address__';

// ── The Hub's first step: Which computer? (#15014) ───────────────────────

/** On a Hub (self-hosted or Coral Hub) New agent and New team open on 'Which computer?': not for a locked launch (from inside a computer), a team member or Add agent, once answered, or where there is no choice to make. */
function _needsComputerStep(type) {
    return (type === 'agent' || type === 'team') && isHub() && !launch.serverLocked && !launch.member && !launch.addTo && !launch.computerChosen && pickerVisible(true, state.servers);
}

async function _showComputerStep(type) {
    await loadStyles('provider_cards.css').catch(() => {}); // the cards are styled before they are drawn: unstyled, a radio took the card's width (#16397)
    if (launch.pendingType !== type) return; // Back (or another step) was pressed while the styles loaded: the step is no longer wanted, and drawing it would show it over the chooser (#16445)
    const list = document.getElementById('launch-computer-list');
    if (!list) return;
    document.getElementById('launch-computer-sub').textContent = type === 'team' ? 'The team will launch on it and use its folders.' : 'The agent will run on it and use its folders.';
    const opts = pickerOptions(state.servers).map(o => ({ ...o, name: o.label.replace(/ \([^)]*\)$/, '') }));
    if (type === 'team') opts.push({ id: TEAM_ADDRESS, name: 'Another computer\u2019s address\u2026', other: true });
    const pick = opts.find(o => !o.disabled && o.id === launch.server) || opts.find(o => !o.disabled);
    // a card is the computer's name and state at the left and one Select button at the right (one computer is picked, so a button, not a switch, #16397); an offline one's Select is off and its reason stays in the text
    list.innerHTML = opts.map(o => `<div class="launch-computer-card" role="listitem"><span class="launch-computer-dot" data-state="${o.disabled ? 'off' : 'on'}" aria-hidden="true"></span><span class="launch-computer-text"><strong>${escapeHtml(o.name)}</strong><small>${escapeHtml(o.other ? 'Type the address of a computer that is not in the list' : o.disabled ? `Offline: ${o.reason}` : o.id === LOCAL_SERVER ? 'The hub, this computer \u00b7 Online' : 'Online')}</small></span><button type="button" class="btn launch-computer-pick" data-launch-computer="pick" data-computer="${escapeAttr(o.id)}" aria-label="Select ${escapeAttr(o.name)}"${o.disabled ? ' disabled' : ''}>Select</button></div>`).join('');
    _showLaunchStep('pickComputer'); document.getElementById('launch-step-computer').style.display = 'flex'; document.getElementById('launch-modal')?.setAttribute('aria-labelledby', 'launch-computer-title'); // display-ok: a step of the launch modal, shown here, hidden by _hideComputerStep
    const first = pick && [...list.querySelectorAll('.launch-computer-pick')].find(b => b.dataset.computer === pick.id && !b.disabled);
    (first || list.querySelector('.launch-computer-pick:not(:disabled)'))?.focus(); // the first computer that can be picked has the focus (the one in use, when it is there)
}
const _hideComputerStep = () => { document.getElementById('launch-step-computer').style.display = 'none'; }; // display-ok: a step of the launch modal
async function _computerGo(pick) {
    const type = launch.pendingType; if (!type || !pick) return;
    const wantAddress = pick === TEAM_ADDRESS;
    launch.computerChosen = true; _hideComputerStep();
    if (!wantAddress) await _onLaunchServerChange(pick, { force: true });
    _selectLaunchType(type);
    if (wantAddress) await _onLaunchServerChange(TEAM_ADDRESS);
    _renderServerPicker();
}
function _computerBack() { launch.pendingType = null; launch.mode = null; _hideComputerStep(); _showLaunchStep('chooser'); }
function _computerChange() { const type = launch.mode; if (type !== 'agent' && type !== 'team') return; launch.computerChosen = false; launch.mode = null; launch.pendingType = type; _showComputerStep(type); }
const _computerActs = { pick: b => _computerGo(b.dataset.computer), back: _computerBack, change: _computerChange };
document.getElementById('launch-modal')?.addEventListener('click', e => { const b = e.target.closest?.('[data-launch-computer]'); if (b) { e.preventDefault(); _computerActs[b.dataset.launchComputer]?.(b); } }); // the step's own buttons (no entry in the start's action map)
/** Show the address field when the Machine is "Another computer's address..." (the field is in step 1, in its own slot); nothing typed there survives another choice. */
function _syncTeamAddress(on) {
    launch.teamAddress = !!on;
    const input = document.getElementById('team-board-server');
    showTeamAddress(on);
    if (input) { input.disabled = !on; if (!on) input.value = ''; }
    if (on) input?.focus();
}

const _LAUNCH_DIR_IDS = ['launch-dir', 'launch-terminal-dir', 'launch-team-dir'];
const _LAUNCH_BROWSER_IDS = ['dir-browser', 'dir-browser-terminal', 'dir-browser-team'];


function _resetLaunchDirs(server, opts) {
    // The team dir is also filled by _initTeamForm; only touch it on a switch
    // or for a remote so local behaviour with hub off is unchanged.
    const ids = (opts && opts.switching) || server !== LOCAL_SERVER ? _LAUNCH_DIR_IDS : _LAUNCH_DIR_IDS.slice(0, 2);
    _resetDirInputs(ids, server, _settingsFor(server), opts);
    for (const id of _LAUNCH_BROWSER_IDS) {
        const b = document.getElementById(id);
        if (b) b.style.display = 'none';
    }
}

/** Reload everything that depends on the launch server after the dropdown changes. */
async function _onLaunchServerChange(value, { force = false } = {}) {
    queueMicrotask(_mountSkills); // another computer's launch has no skills row; this one's has
    if (value === TEAM_ADDRESS) { _syncTeamAddress(true); return; } // the machine stays; the address is typed
    if (launch.mode === 'team' && launch.teamAddress) _syncTeamAddress(false);
    const next = _effectiveServer(coerceSelection(value, isHub(), state.servers));
    if (next === launch.server && !force) return;
    const prev = launch.server;
    launch.server = next;
    _preselectBackend();
    _syncLaunchAccess();
    const note = document.getElementById('launch-server-note');
    if (note) note.textContent = next === LOCAL_SERVER ? '' : 'Loading…';
    // Nothing from the previous server may survive: directory, board server, board choice.
    _resetLaunchDirs(next, { switching: next !== prev || force });
    for (const id of ['launch-board-server', 'team-board-server']) {
        const el = document.getElementById(id);
        if (el) el.value = '';
    }
    let loadError = '';
    if (next !== LOCAL_SERVER) {
        try { await _loadServerSettings(next); } catch (e) { loadError = e.message || 'unreachable'; }
        if (launch.server !== next) return; // changed again while loading
    }
    if (note) note.textContent = loadError ? `Could not read ${serverLabel(next, state.servers)}: ${loadError}` : '';
    // Re-apply defaults from the (now loaded) settings, then the dependent option sources.
    _resetLaunchDirs(next, { switching: true });
    if (launch.addTo && launch.addTo.workDir) { const dir = document.getElementById('launch-dir'); if (dir) { dir.value = launch.addTo.workDir; _syncDirNote(); syncRecap(); } } // Add agent to a team keeps the team's folder over the remote's default (#11517)
    const s = _settingsFor(next);
    const typeSelect = document.getElementById('launch-type');
    if (s.default_agent_type && typeSelect) typeSelect.value = s.default_agent_type;
    if (launch.mode === 'agent' || launch.mode === 'team') _checkTmuxHere();
    if (launch.mode === 'agent') { _loadAgentBoardProjects(); _renderDirRecents(); }
    if (launch.mode === 'team') { _loadExistingTeamBoards(); _checkTeamGitDir(); }
    document.querySelectorAll('#launch-modal [data-acf-uid]').forEach(c => {
        if (c.querySelector('.acf-agent-type')) {
            _syncACFModelField(c);
            _checkAgentCLI(c.querySelector('.acf-agent-type').value || 'claude', cliWarningOf(c));
        }
    });
}
window._onLaunchServerChange = _onLaunchServerChange;

// Directory inputs belong to whichever server their form launches on.
setDirServerResolver(inputId => {
    if (!isHub()) return LOCAL_SERVER;
    if (inputId === 'resume-dir') return LOCAL_SERVER; // resume uses the hub's own session history
    return launch.server;
});


// Through the Coral Hub a machine at View (or Interact) refuses a launch: say so when the form opens, with the launch buttons dimmed, instead of after it is filled in (#4586).
// The buttons stay clickable; a click says the same reason in one toast (_launchBlocked).
function _syncLaunchAccess() {
    const modal = document.getElementById('launch-modal');
    if (!modal) return;
    const why = isHub() ? blockedReason(_effectiveServer(launch.server), 'launch') : '';
    const note = document.getElementById('launch-access-note');
    if (note) note.textContent = why; // always in the page, only its text changes (a status that appears with its words is often not read)
    for (const b of modal.querySelectorAll('[data-on-click="m-launch-session"], [data-on-click="m-launch-team"]')) {
        b.classList.toggle('hub-blocked', !!why);
        if (why) { b.setAttribute('aria-disabled', 'true'); b.title = why; } else { b.removeAttribute('aria-disabled'); b.removeAttribute('title'); }
    }
}
document.addEventListener('coral:server-access-loaded', () => { if (document.getElementById('launch-modal')?.style.display === 'flex') _syncLaunchAccess(); });

// A missing CLI is said once, under the folder, and Launch stays off until it is there (#5990); the message is the button's reason.
// The CLI's own line under the provider comes first: the setup check (launch_where.js) can block too, and which of the two is first in the page depends on which was drawn first, so the button named the wrong reason now and then (cli_first_run, task #24819).
const _cliBlock = () => document.querySelector('#launch-step-agent #launch-cli-slot [data-blocks-launch]') || document.querySelector('#launch-step-agent [data-blocks-launch]');
const _whyId = why => why.id ||= (document.getElementById('launch-cli-warning') ? 'launch-cli-slot-why' : 'launch-cli-warning'); // one id each: a second blocker named the same would describe the button by the other
function _syncLaunchBlock() {
    const go = document.getElementById('launch-agent-go'), next = document.getElementById('launch-agent-next');
    if (!go) return;
    const why = _cliBlock();
    go.disabled = !!why;
    // The reason Launch is off is its description (#7391): the missing CLI's line. A missing folder never turns a button off: pressing Next says it under the folder field.
    for (const b of [go, next]) {
        if (!b) continue;
        b.removeAttribute('aria-disabled');
        if (b === go && why) { b.setAttribute('aria-describedby', _whyId(why)); } else b.removeAttribute('aria-describedby');
    }
}
document.addEventListener('cli-blocks-launch', e => { if (e.target.closest && e.target.closest('#launch-step-agent')) _syncLaunchBlock(); });
// The tmux line is about this computer: a launch on another server (a local multi-server hub) is reported by that server's own launch (#6046).
const _launchIsLocal = () => _effectiveServer(launch.server) === LOCAL_SERVER;
function _checkTmuxHere() {
    const id = launch.mode === 'team' ? 'team-tmux-slot' : 'launch-tmux-slot';
    checkTmuxForLaunch(document.getElementById(id), { isLocal: _launchIsLocal });
}

// A team launch on a machine without tmux says it once too, and Launch Team stays off (#6046).
function _syncTeamBlock() {
    const go = document.getElementById('launch-team-go');
    if (!go) return;
    const why = document.querySelector('#launch-step-team [data-blocks-launch]');
    go.disabled = !!why; // an empty first-task box does not hold Launch team (task #24302: the Orchestrator introduces itself)
    // Launch team is described by the lines that say why it is off: the line above the buttons for a member's CLI (that warning is on a page this step does not show, #9945), and the tmux line itself when
    // tmux is what is missing (the line above the buttons does not carry that one: it is in its own slot, #6046). Both, when both hold it.
    const ids = [];
    if (document.querySelector('#launch-step-team [data-blocks-launch]:not(#team-tmux-slot)')) ids.push('team-recap');
    if (document.querySelector('#team-tmux-slot[data-blocks-launch]')) ids.push('team-tmux-slot');
    if (why && ids.length) go.setAttribute('aria-describedby', ids.join(' ')); else go.removeAttribute('aria-describedby');
}
document.addEventListener('cli-blocks-launch', e => { if (e.target.closest && e.target.closest('#launch-step-team')) _syncTeamBlock(); });
document.addEventListener('team-first-task-changed', _syncTeamBlock);
document.addEventListener('team-step-shown', _syncTeamBlock);

// A Recent folder that was picked and is gone has left the list (browser.js dropRecentIfGone; nothing is listed when the dialog opens, task #28237): redraw, and a person left with an empty field is
// offered the first-agent folder (#11336).
document.addEventListener('recent-dirs-changed', e => {
    if (e.detail?.server !== normServer(_effectiveServer(launch.server)) || !document.getElementById('launch-dir-recents')) return;
    _renderDirRecents();
    const f = document.getElementById('launch-dir');
    if (f && !f.value && !launch.member && !launch.addTo && !_settingsFor(_effectiveServer(launch.server)).default_working_dir) offerSuggestion(f, document.getElementById('launch-dir-suggest'), 'first-agent');
});

// The first step helps with the folder (#6370 item 3): the last three folders as buttons (a repeat launch is one click), and for a person who has used none, one line that says what to pick.
function _renderDirRecents() {
    const box = document.getElementById('launch-dir-recents'), hint = document.getElementById('launch-dir-hint');
    if (!box || !hint) return;
    const dirs = getRecentDirs(_effectiveServer(launch.server)).slice(0, 3);
    box.replaceChildren(...(dirs.length ? [Object.assign(document.createElement('span'), { className: 'launch-recent-label', textContent: 'Recent:' })] : []), ...dirs.map(d => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-small launch-dir-recent'; b.title = d; b.dataset.dir = d; b.setAttribute('data-on-click', 'launch-dir-recent');
        b.textContent = d.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || d;
        return b;
    }));
    hint.textContent = ''; // the Browse button and the field's own placeholder say it: no line under the label (#7064)
    hint.hidden = true;
}

// The home folder is a wide place to start an agent in: the person may choose it, and one line says what that means (#5990).
function _syncDirNote() {
    const input = document.getElementById('launch-dir'), note = document.getElementById('launch-dir-note');
    if (!input || !note) return;
    const v = input.value.trim().replace(/[\\/]+$/, '');
    const root = (input.dataset.coralRoot || '').replace(/[\\/]+$/, '');
    const on = !!(v && (v === '~' || (!input.dataset.dirServer && root && v === root)));
    // A note read when the person is at the Folder field, not a live region (#6656): it describes the field while it applies, so it is read with it and not announced from nowhere.
    if (note.hidden === on) note.hidden = !on;
    const ids = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(x => x && x !== 'launch-dir-note'); // the form's own error line stays in the description
    if (on) ids.push('launch-dir-note');
    if (ids.length) input.setAttribute('aria-describedby', ids.join(' ')); else input.removeAttribute('aria-describedby');
}
function _wireDirNote() {
    const input = document.getElementById('launch-dir');
    if (!input || input.dataset.noteWired) return;
    input.dataset.noteWired = '1';
    input.addEventListener('input', _syncDirNote); input.addEventListener('change', _syncDirNote);
    input.addEventListener('input', () => syncSuggestionLine(input, document.getElementById('launch-dir-suggest'))); input.addEventListener('change', () => syncSuggestionLine(input, document.getElementById('launch-dir-suggest')));
    input.addEventListener('input', () => { delete input.dataset.createNew; const nl = document.getElementById('launch-dir-new'); if (nl) nl.hidden = true; }); // a new folder is checked again for the path now typed (#16351)
    input.addEventListener('input', _syncLaunchBlock); input.addEventListener('change', _syncLaunchBlock); // Next and Launch say why they are off until there is a folder
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); _launchStage('next'); } }); // Enter is Next
}


/**
 * Add agent (#7778, the operator: "the same flow as New Agent"): New Agent's own dialog with the team (or the folder group) it starts from preset. The folder is the one the team or group works in, so the dialog starts
 * at the persona and has two steps, persona then the agent (Next, Back); the team is named in the title, joined by id as the Message Board field of step 3 would, and cannot be changed (the field is not shown).
 * With no folder (a team that has none) the folder step stays. `board` is the team's key ("@server/name" for a remote), '' for an agent of a folder group; `server` is the one the team or folder is on.
 */
export function showAddAgentFlow({ board = '', workDir = '', server } = {}) {
    server = _effectiveServer(server);
    if (_launchBlocked(server)) return;
    _serverSettings.delete(server);
    _withServerSettings(server, () => {
        showLaunchModal(server, true);
        launch.addTo = { board, workDir, skipFolder: !!workDir };
        _selectLaunchType('agent');
    });
}

/**
 * Add member / Edit member (#7861): the agent step of this dialog in a second mode, over the team form (team_dialogs.js showTeamAgentModal sets launch.member and asks for it). The member's values are loaded, the
 * persona step is the role and prompt (Back from the settings), and Save member (not Launch) writes the member into the team form; Cancel, the arrow and Escape return to the team form unchanged.
 */
function _applyMember() {
    const m = launch.member;
    if (!m) return;
    const wk = m.worker; // New team's Workers tab (task #25214): the same steps, worded for a worker, saved into the tab's list
    document.getElementById('launch-modal')?.setAttribute('data-member', m.row || wk?.existing ? 'edit' : 'add');
    const title = document.getElementById('launch-agent-title-text');
    if (title) title.textContent = wk ? (wk.existing ? 'Edit worker' : 'Add a worker') : m.row ? 'Edit member' : 'Add member';
    const name = document.getElementById('launch-agent-name-input');
    if (name) name.value = wk ? wk.existing?.name || '' : m.value.name || '';
    setAgentNameMode(true); // the role: Required, Save member needs it
    _syncLaunchBlock();
    _launchStage(m.row || wk?.existing ? 'agent' : 'persona'); // an existing member opens on its settings, a new one on its role
    if (!m.row && !wk?.existing) name?.focus(); // the role is the first thing a new member needs
    if (wk) { // a worker's persona is its role (Blank: none), and its dialog has the "What it is for" line
        const pick = document.getElementById('launch-persona-select');
        if (pick) pick.value = wk.existing && [...pick.options].some(o => o.value === wk.existing.role) ? wk.existing.role : '__blank__';
        wk.dress();
        return;
    }
    // A member that has its own role and prompt is not "Blank: no persona": the persona choice says Custom (#10314); a new member keeps Blank
    const pick = document.getElementById('launch-persona-select');
    if (pick && m.row && (m.value.name || m.value.prompt)) {
        if (!pick.querySelector('option[value="__custom__"]')) { const o = document.createElement('option'); o.value = '__custom__'; o.textContent = "Custom: this member's own role and prompt"; pick.options[0].after(o); }
        pick.value = '__custom__';
    }
}

/** The parts of Add agent that the dialog shows: the title, the folder, and where it starts. */
function _applyAddTo() {
    const a = launch.addTo;
    if (!a) return;
    document.getElementById('launch-modal')?.setAttribute('data-add-to', a.board ? 'team' : 'folder');
    const title = document.getElementById('launch-agent-title-text');
    if (title) title.textContent = a.board ? `Add agent to ${keyLabel(a.board)}` : 'Add agent';
    const dir = document.getElementById('launch-dir');
    if (dir && a.workDir) dir.value = a.workDir;
    _syncDirNote(); syncRecap(); _syncLaunchBlock();
    _launchStage(a.skipFolder ? 'persona' : 'folder');
}

export async function launchSession() {
    let dir, type, agentName, flagsStr, backend, permPick;
    if (launch.mode !== 'terminal' && _cliBlock()) return; // the CLI it needs is missing: the message under the folder says so

    if (launch.mode === "terminal") {
        dir = document.getElementById("launch-terminal-dir").value.trim();
        type = "terminal";
        agentName = document.getElementById("launch-terminal-name").value.trim();
        flagsStr = "";
        backend = document.getElementById("launch-terminal-backend")?.value;
    } else {
        dir = document.getElementById("launch-dir").value.trim();
        const config = getAgentConfig('launch-agent-acf');
        type = config.agentType || 'claude';
        agentName = document.getElementById("launch-agent-name-input")?.value.trim() || document.getElementById("launch-agent-name-input")?.dataset.suggestedName || config.name;
        flagsStr = config.flags;
        permPick = config.permissionMode;
        backend = document.getElementById("launch-backend")?.value;
    }

    if (!dir) {
        const agentForm = launch.mode !== "terminal";
        if (agentForm) setLaunchMore(false); // the folder is step 1: back to it, so the flagged field can take the focus
        if (agentForm) { folderForm().validate({ focus: true }); _syncLaunchBlock(); } else markFieldInvalid(document.getElementById("launch-terminal-dir"), "Working directory is required");
        return;
    }

    if (launch.mode !== 'terminal' && !launch.member && document.getElementById('launch-dir')?.dataset.createNew !== dir ) await _checkAgentFolder(); // Launch pressed without passing Next (Enter on a later step, a recent folder): the same check, so create_new_folder goes with it
    // Everything below (directory, CLI, defaults) is interpreted on this server.
    const server = _effectiveServer(launch.server);
    if (_launchBlocked(server)) return;

    // Permission flag check (skip for terminals)
    if (launch.mode !== "terminal") {
        const permResult = await _checkPermissionFlag(flagsStr, type, server, permPick);
        if (permResult === null) return;
        if (permResult === 'enable') {
            const mode = defaultPermissionMode(_settingsFor(server), type);
            flagsStr = _normalizePermFlagsForAgent(flagsStr, type, mode);
        }
    }

    const payload = { working_dir: dir, agent_type: type };
    Object.assign(payload, launch.where?.[launch.mode]); // a new worktree or another branch, from the Where step (launch_where.js)
    if (launch.mode !== 'terminal' && usesSuggestion(document.getElementById('launch-dir'))) payload.create_dir = true; // the folder Coral suggested: it makes it now (#11258)
    else if (launch.mode !== 'terminal' && document.getElementById('launch-dir')?.dataset.createNew === dir) payload.create_new_folder = true; // a new folder the person typed, which step 1 said Coral makes (#16351, #12833)
    { const t = document.getElementById('launch-agent-trust'); if (launch.mode !== 'terminal' && !isHub() && t?.checked && !document.getElementById('launch-agent-trust-row')?.hidden && t.dataset.trustFor === dir) payload.trust_folder = true; } // the person ticked Trust this folder for this path: an existing folder is trusted only then (#19216, #19176)
    // Default picked (and Keep Default in "Default mode waits for you") is Default: the form sends no flag for it, which the server cannot tell from "nothing chosen" (that starts in the saved default or Auto), so the request says it (#10362).
    if (launch.mode !== "terminal" && permPick === 'default' && !(flagsStr && _hasPermFlag(flagsStr))) payload.permission_mode = 'default';
    else if (launch.mode !== "terminal" && String(permPick).startsWith('custom:') && !(flagsStr && _hasPermFlag(flagsStr))) payload.permission_mode = permPick; // a custom mode (#15950) is named; the server adds its flags
    if (agentName) payload.display_name = agentName;
    if (backend && !launch.addTo) payload.backend = backend; // Add agent sends what it always sent: the server's own default backend (#7778)

    if (flagsStr) {
        payload.flags = flagsStr.split(/\s+/);
    }

    // Agent config from ACF (only for agent mode)
    if (launch.mode !== "terminal") {
        const config = getAgentConfig('launch-agent-acf');
        if (config.capabilities) payload.capabilities = config.capabilities;
        if (config.useFullAccess) payload.keep_full_access = true; // the Operator's "Use Full access for this agent": started with it and keeping it (#14085)
        if (config.prompt) payload.prompt = config.prompt;
        if (config.model) payload.model = config.model;
        if (config.thinking !== undefined) payload.thinking = config.thinking; // chosen on the form (#4969)
        const skillIds = (await importOnce('./launch_skills.js').catch(() => null))?.launchSkillIds('launch-skills') || []; // the approved skills ticked (#12104)
        if (skillIds.length) payload.skills = skillIds;

        const boardSelect = document.getElementById("launch-board-select");
        if (boardSelect && boardSelect.value) {
            if (boardSelect.value === "__new__") {
                const boardName = document.getElementById("launch-board-name").value.trim();
                if (boardName) {
                    const problem = boardNameProblem(boardName);
                    if (problem) { showToast(problem, true); markFieldInvalid(document.getElementById("launch-board-name"), problem); return; }
                    payload.board_name = boardName;
                }
            } else {
                // An existing board joins by its id (#3536); board_name is the same key, for a Coral
                // from before board ids.
                payload.board_id = payload.board_name = bareBoardName(boardSelect.value);
            }
            const boardServer = document.getElementById("launch-board-server").value.trim();
            if (boardServer) payload.board_server = boardServer;
        }
    }
    // The board select lists the target server's own boards (bare names).
    if (payload.board_name) payload.board_name = bareBoardName(payload.board_name);

    // Disable launch button to prevent double-clicks
    const stepId = launch.mode === "terminal" ? "launch-step-terminal" : "launch-step-agent";
    const launchBtn = launch.mode === "terminal" ? document.querySelector(`#${stepId} .btn-primary`) : document.getElementById('launch-agent-go');
    if (launchBtn) { launchBtn.disabled = true; launchBtn.textContent = 'Launching...'; }

    try {
        const reminders = launch.mode === 'agent' && launch.reminders ? launch.reminders.drafts() : []; // the Reminders tab's (#21169), saved for the new session below
        const dirInput = document.getElementById(launch.mode === "terminal" ? "launch-terminal-dir" : "launch-dir");
        const result = await _launchOn(server, "/api/sessions/launch", payload, type, { dirInput, retry: launchSession, nameInput: document.getElementById('launch-agent-name-input') }); // the Not Found dialog's Check again launches again, from this dialog's own fields
        if (result) {
            recordRecentDir(dir, server);
            // The agent as the list names it (its name, else its folder or CLI, or "Terminal"), not the session's raw id (#5895)
            const shown = agentName || (type === 'terminal' ? 'Terminal' : defaultAgentName(dir, type));
            const addedTo = launch.addTo && launch.addTo.board ? ` on board ${keyLabel(launch.addTo.board)}` : '';
            const added = !!(launch.addTo && launch.addTo.board); // Add agent to a team opens nothing: the person is on the team's page (#7778); one into a folder opens the new agent (#10077)
            if (added || normServer(server) !== LOCAL_SERVER) showToast(server === LOCAL_SERVER ? `Launched: ${shown}${addedTo}` : `Launched on ${serverLabel(server, state.servers)}: ${shown}${addedTo}`); // said where the chat does not open (a team's agent, another computer's); when the new chat opens, it is the answer and the toast would sit over its header (#11304)
            const opener = document.getElementById('launch-modal')._focusOpener || null; // where the keyboard was when the dialog opened: closing the dialog puts it back there (#10247)
            hideLaunchModal();
            importOnce('./alerts_offer.js').then(m => m.offerAlertsAfterLaunch()).catch(() => {}); // the first agent is when alerts make sense: once per browser (#10068)
            if (reminders.length && result.session_id) importOnce('./launch_reminders.js').then(m => m.saveReminders(reminders, result.session_id, server)).then(({ failed }) => { if (failed.length) showToast(`The agent started, but ${failed.length === 1 ? 'a reminder was' : `${failed.length} reminders were`} not saved. Add ${failed.length === 1 ? 'it' : 'them'} on the agent's page.`, true); }).catch(() => showToast("The agent started, but its reminders were not saved. Add them on the agent's page.", true));
            setTimeout(() => { if (!isSignedOut()) loadLiveSessions(); }, 2000); // a signed-out page makes no /api request (#12472)
            _refreshAfterLaunch(server, { sessionName: result.session_name, sessionId: result.session_id });
            if (!added) {
                // The new chat is the answer, on this computer or through the Hub (#11463 F12: a launch from the Hub opened nothing, so the person was left on the list to find the row); when it could not open, the toast says the agent started (#11304)
                _openLaunched(result, type, opener, { server }).then(opened => { if (!opened && normServer(server) === LOCAL_SERVER) showToast(`Launched: ${shown}`); });
            }
        }
    } catch (e) {
        showToast(`Could not start the agent: ${e?.message || 'no reason given'}. Check that the folder exists and that the agent is installed, then try again.`, true);
    } finally {
        if (launchBtn) { launchBtn.disabled = false; launchBtn.textContent = 'Launch'; }
        if (launch.mode !== 'terminal') _syncLaunchBlock();
    }
}

/** Open what was just launched (#5835): a person who pressed Launch expects to land in the new agent, not on the home screen with a row to find (the first run's biggest drop:
 *  launched, never prompted). The list is read first so the row exists; the composer is focused by selecting it. A failure leaves the toast and the row, as before. */
export async function _openLaunched(result, type, opener = null, { select = null, server = LOCAL_SERVER } = {}) { // select: a seam for the test of a chat that cannot open; server: the computer it was launched on (the Hub's launch, #11463); true when the new chat opened, false when it could not
    try {
        await loadLiveSessions();
        const selectLiveSession = select || (await importOnce('./sessions.js')).selectLiveSession;
        await selectLiveSession(result.session_name, type, result.session_id, server);
        // The keyboard goes into the new agent's message box, where the person types next: closing the dialog had put it back on the button that opened it (or, on a phone, where that button is gone, on the page).
        // Somewhere else, because the person moved it while the agent opened, it stays (#10247).
        const now = document.activeElement, box = document.getElementById('command-input');
        if ((!now || now === document.body || now === opener) && box && box.getClientRects().length > 0) box.focus();
    } catch { return false; /* the list row is still there; the caller says the agent launched */ }
    return true;
}

// ── Agent Board Select ────────────────────────────────────────────────────

async function _loadAgentBoardProjects() {
    const select = document.getElementById("launch-board-select");
    if (!select) return;
    select.innerHTML = '<option value="">None</option><option value="__new__">Create new board...</option>';
    importOnce('./team_picker.js').then(m => m.enhanceTeamSelect(select), () => {}); // the one team picker (task #26578)
    // Add agent (#7778): the team is the one it was opened from: it is the select's value, and the field is not shown (nor is anything that would change it).
    const preset = launch.addTo && launch.addTo.board ? bareBoardName(launch.addTo.board) : '';
    const label = select.closest('.form-row');
    if (label) label.hidden = !!(launch.addTo && launch.addTo.board) || !!launch.member;
    const serverRowEl = document.getElementById('launch-board-server-row'); if (serverRowEl) serverRowEl.hidden = false; // New Agent shows it as before (its own style decides)
    if (preset) {
        const opt = document.createElement('option');
        opt.value = preset;
        opt.textContent = keyLabel(launch.addTo.board);
        select.appendChild(opt);
        select.value = preset;
        _onAgentBoardChange();
        const serverRow = document.getElementById('launch-board-server-row'); if (serverRow) serverRow.hidden = true; // a team on this Coral: no remote server to name
    }
    try {
        // Boards that exist on the server the agent will launch on.
        const server = _effectiveServer(launch.server);
        const resp = await serverFetch(server, "/api/board/projects");
        const projects = await resp.json();
        if (!Array.isArray(projects) || server !== _effectiveServer(launch.server)) return;
        noteBoardLabels(projects, 'project', server);
        for (const p of projects) {
            if (p.archived) continue; // an archived team is not launched into (#21850)
            if (preset && p.project === preset) continue; // already the one option, and selected
            const opt = document.createElement("option");
            opt.value = p.project;
            opt.textContent = keyLabel(identityKey(server, p.project)); // its label, with a short id when two share it
            select.appendChild(opt);
        }
    } catch (_) {}
}

function _onAgentBoardChange() {
    const select = document.getElementById("launch-board-select");
    const newRow = document.getElementById("launch-new-board-row");
    const serverRow = document.getElementById("launch-board-server-row");
    const hasBoard = select.value && select.value !== "";
    newRow.style.display = select.value === "__new__" ? "" : "none";
    serverRow.style.display = hasBoard ? "" : "none";
    if (!hasBoard) document.getElementById("launch-board-server").value = "";
}
window._onAgentBoardChange = _onAgentBoardChange;
