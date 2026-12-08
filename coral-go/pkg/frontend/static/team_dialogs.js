/* Moved out of modals.js as it was (#4684): The AI team wizard, the team-agent dialog, and the Launch dialog's team form: its agents, templates and Launch Team. No behaviour change. */
import { importOnce } from './import_once.js';
import { isSignedOut } from './overload.js';
import { isPhoneLayout } from './phone_layout.js';
import { scrollBehavior } from './motion.js';
const { openWhere, useNewFolder, teamWhereMode, isTeamBase, drawRecentFolders, renderWhere, wireWhere } = await importOnce('./team_folder_choice.js');
const { checkTeamProviders, templateMemberProvider } = await importOnce('./team_provider.js');
import { showToast, escapeHtml, escapeAttr, boardNameProblem, OPERATOR_ID } from './utils.js';
import { loadLiveSessions } from './api.js';
import { state } from './state.js';
import { recordRecentDir, pruneMissingRecents } from './browser.js';
import { onBuilt } from './lazy_dom.js';
import { teamForm, showTeamWorktree, showTeamDescribe, syncSuggestionExists, trustTicked, resetFolderTrust, scheduleFolderTrust } from './team_form.js';
import { agentNameForm } from './agent_form.js';
const { cliPathButton } = await importOnce('./prerequisites.js');
import { serverFetch, boardFetch, identityKey, LOCAL_SERVER, isHub } from './server_base.js';
const { launch } = await importOnce('./launch_state.js');
const { goalWrite } = await importOnce('./goal_write.js');
const { _acfServer, _effectiveServer, _settingsFor } = await importOnce('./launch_models.js');
const { customModeById, defaultPermissionMode, trackPermissionPick, _getPermissionFlagsForAgentMode, _normalizePermFlagsForAgent, _updatePermModeDescription, _hasPermFlag, modeOffered, permissionDescription } = await importOnce('./permission_flags.js');
const { _findPersona, _getSavedTeamTemplates, _upsertSavedTeamTemplates } = await importOnce('./persona_store.js');
const { getAgentConfig, renderAgentConfigForm, setAgentConfig, resetProviderChoices } = await importOnce('./agent_config_form.js');
const { markFieldInvalid, _launchBlocked, _launchOn, _onServerSuffix, _refreshAfterLaunch, _resetDirInputs, _showLaunchStep, hideLaunchModal, showTeamLaunchFailures } = await importOnce('./launch_core.js');
const { _syncFlagButtons } = await importOnce('./flag_shortcuts.js');
const { showSettingsModal } = await importOnce('./settings_dialog.js');
const { modelName, levelName } = await importOnce('./model_labels.js');
const { launchedMode } = await importOnce('./preset_enforcement.js');
const { chosenTemplateLabel, BUILTIN_TEAM_TEMPLATES, DEFAULT_TEAM_MEMBERS, DEFAULT_TEAM_KEY, GENERATED_TEAM_KEY, _renderTeamTemplateSelector, _syncTemplateMenu, markTeamTemplate, resetTeamTemplatePicker } = await importOnce('./team_templates_ui.js');
const { showTeamStep, currentTeamStep, TEAM_STEPS } = await importOnce('./team_steps.js');
const { mountTeamLaunchSettings, readTeamLaunchSettings, applyTeamBoardSettings, setTeamLaunchMode, teamWorkerCount } = await importOnce('./team_launch_settings.js');
const { offerCreateFolder, syncSuggestionLine, usesSuggestion, tildeFolder } = await importOnce('./folder_suggestion.js');
onBuilt('launch-modal', modal => { const slot = modal.querySelector('#team-where-slot'); if (slot && !slot.firstChild) renderWhere(slot); wireWhere(modal); }); // step 1's folder choice: two choices, not a path field (team_folder_choice.js)


const _modeLabel = v => [...(document.getElementById('team-permission-mode')?.options || [])].find(o => o.value === v)?.textContent || v;

// A member counts as the Orchestrator when its role is exactly the word, in any case and with spaces round it: the server reads it the same way (#7407).
const isOrchestrator = name => String(name || '').trim().toLowerCase() === 'orchestrator';
const teamRows = () => [...document.querySelectorAll('#team-agents-list .team-agent-row')];
const rowRole = row => ((row.dataset.acfId ? getAgentConfig(row.dataset.acfId).name : '') || '').trim();
const hasOrchestrator = () => teamRows().some(r => isOrchestrator(rowRole(r)));
/** The row that gets the first task: the Orchestrator, else the first member (what _openLaunchedTeam posts to). */
const leadRow = () => teamRows().find(r => isOrchestrator(rowRole(r))) || teamRows()[0] || null;

// A member follows the team's provider unless it was given one (a template's own, or one picked in the dialog): the form's select is set from the team's, so the launch sends it.
function _followTeamType() {
    const type = document.getElementById('team-agent-type')?.value;
    if (!type) return;
    for (const row of document.querySelectorAll('#team-agents-list .team-agent-row[data-follows-team-type="1"]')) {
        const sel = document.getElementById(row.dataset.acfId)?.querySelector('.acf-agent-type');
        if (sel && sel.value !== type) { sel.value = type; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    }
}

/** "Everyone runs as" (LT1, #15892): what the workers that were not set by hand take. Provider and Mode are the team's own fields; Model and Thinking are kept here ('' is each provider's default). */
const _everyone = { model: '', thinking: '' };
/** Whether a member's Mode was set by hand: else it follows the team's Mode (#16147: that includes the built-in Orchestrator). */
const _ownMode = row => row.dataset.permissionExplicit === '1' || (document.getElementById(row.dataset.acfId || '')?.querySelector('.acf-permission-mode')?.value || 'default') !== 'default';
/** The things a member holds that differ from Everyone runs as AND were set by hand: a value that merely equals it is not a difference. */
function _differsFromEveryone(row, config, type, mode) {
    const out = [];
    if (row.dataset.followsTeamType !== '1' && type !== (document.getElementById('team-agent-type')?.value || '')) out.push('provider');
    if (row.dataset.modelHand === '1' && (config.model || '') !== _everyone.model) out.push('model');
    if (row.dataset.thinkingHand === '1' && (config.thinking || '') !== _baseThinking(row)) out.push('thinking');
    if (_ownMode(row) && mode !== (document.getElementById('team-permission-mode')?.value || 'default')) out.push('mode');
    return out;
}

// One quiet line under the role: "Claude · default model · default mode"; what the member changed is bold ("Claude · Opus 5.5 · High thinking · Plan mode").
function _updateTeamAgentSummary(row) {
    if (!row) return;
    const acfId = row.dataset.acfId;
    const config = acfId ? getAgentConfig(acfId) : {};
    const name = config.name || 'New member';
    const typeSelect = document.getElementById('team-agent-type');
    const typeLabel = v => [...(typeSelect?.options || [])].find(o => o.value === v)?.textContent.replace(/ \(.*\)$/, '') || v;
    const type = config.agentType || typeSelect?.value || 'claude';
    const parts = []; // [text, changed]
    parts.push([typeLabel(type), false]);
    const server = _effectiveServer(launch.server);
    const modelId = config.model || _settingsFor(server)['default_model_' + type] || '';
    const picker = acfId && document.getElementById(acfId)?.querySelector('.acf-model-select');
    const defaultLabel = picker?.querySelector('option[value=""]')?.textContent || 'default model';
    parts.push([modelId ? modelName(type, modelId, server) : defaultLabel, !!modelId && modelId !== _settingsFor(_effectiveServer(launch.server))['default_model_' + type]]);
    if (config.thinking) parts.push([`${levelName(config.thinking)} thinking`, true]);
    // What launches (#6425): the member's own Mode, else the team's, is applied; for Codex and Antigravity the capabilities may only narrow it, and with no Mode they decide.
    const acf = acfId ? document.getElementById(acfId) : null;
    const ownMode = acf?.querySelector('.acf-permission-mode')?.value || 'default';
    const teamMode = document.getElementById('team-permission-mode')?.value || 'default';
    const mode = ownMode !== 'default' ? ownMode : (row.dataset.permissionExplicit === '1' ? 'default' : teamMode);
    const selectedMode = acf?.querySelector('.acf-permission-mode')?.selectedOptions[0];
    const modeLabel = selectedMode?.value === mode ? selectedMode.textContent : _modeLabel(mode);
    const lm = launchedMode(type, mode, config.capabilities);
    parts.push([lm.narrowed ? lm.text : `${modeLabel} mode`.replace(/^Default mode$/, 'default mode'), mode !== 'default' || !!lm.narrowed, !!lm.warn]);
    const differs = isOrchestrator(name) ? [] : _differsFromEveryone(row, config, type, mode); // the Orchestrator is on its own line, not one of everyone
    const main = row.querySelector('.team-agent-main');
    if (main) { // a member set by hand says so, and in what (the rest follow "Everyone runs as")
        let chip = main.querySelector('.team-agent-differs');
        if (differs.length && !chip) { chip = document.createElement('span'); chip.className = 'chip team-agent-differs'; main.append(chip); }
        if (chip) { chip.hidden = !differs.length; chip.textContent = `Set by hand: ${differs.join(', ')}`; }
    }
    const line = row.querySelector('.team-agent-summary');
    if (line) {
        line.replaceChildren();
        parts.forEach(([text, changed, warn], i) => {
            if (i) line.append(' · ');
            const el = document.createElement(changed ? 'b' : 'span');
            el.textContent = text;
            if (warn) el.className = 'team-mode-warn';
            line.append(el);
        });
    }
    const roleEl = row.querySelector('.team-agent-role-name');
    if (roleEl) roleEl.textContent = name;
    const summaryText = parts.map(p => p[0]).join(', ');
    row.querySelector('.team-agent-edit-btn')?.setAttribute('aria-label', `Edit ${name}`); // the row's one button; the summary is its description (aria-describedby)
}

/** The things that follow the list of members: each row's summary, the badge on the one that gets the first task, the Orchestrator's own limits, the buttons of the ends, the line above the list, and the gate. */
function _syncTeamMembers() {
    const rows = teamRows(), lead = leadRow();
    rows.forEach((row, i) => {
        _updateTeamAgentSummary(row);
        const orch = isOrchestrator(rowRole(row));
        const badge = row.querySelector('.team-agent-badge'); if (badge) badge.hidden = row !== lead;
        row.dataset.orchestrator = orch ? '1' : '';
    });
    const empty = document.querySelector('#team-panel-members .empty-state.empty-state-tight'); if (empty) empty.hidden = rows.length > 0;
    const count = document.getElementById('team-agents-count');
    if (count) count.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? 'member' : 'members'}` : '';
    const line = document.getElementById('team-orchestrator-line'); if (line) line.hidden = hasOrchestrator();
    showTeamRuns(rows.some(r => _kindOf(r) === 'worker'), rows.some(r => _kindOf(r) === 'orch'));
    _fillRuns(); // the two rows show what the workers and the Orchestrators hold
    _applyOrchNew();
    _syncRunsSummary();
    _syncTeamGate();
}

let _teamStepPressed = false; // Next was pressed with step 1 wrong: only then does the line under the buttons name the first thing wrong (nothing is said before the first press)
let _membersPressed = false; // the same for step 2: Next was pressed with no Orchestrator

/** Why Launch team is off on the last step, in words and with the fix: a member's CLI that is missing or cannot run holds it (launch_dialog.js _syncTeamBlock), and that member's own warning is on the Members page, which this step does not show (#9945). tmux's line is above the buttons already. */
// The blocker the line names: a member's CLI first, and the Setup check (launch_where.js, whose first span is its own "N to fix" chip, not a CLI's words) only when no CLI holds Launch. Document order is not the rule (task #24435): the check draws when its folder reads land, which can be before or after the CLI's warning, and the line must not change with that.
const _firstLaunchBlocker = () => document.querySelector('#launch-step-team [data-blocks-launch]:not(#team-tmux-slot):not([data-where-blocks])') || document.querySelector('#launch-step-team [data-blocks-launch]:not(#team-tmux-slot)');
function _launchBlockReason() {
    const blocker = _firstLaunchBlocker();
    if (!blocker) return '';
    const what = (blocker.querySelector('span')?.textContent || '').trim().replace(/\.$/, '') || 'An agent CLI is missing';
    return /not found$/.test(what) ? `${what}: install it or set its path in Settings` : `${what}: set the right path in Settings`;
}

/** What is wrong on this step, in words, and Next (or Launch team) cannot go on; '' when it can. Steps 1 and 2 say it only after Next was pressed, and Next is never off there. */
function _teamGateReason() {
    const step = currentTeamStep();
    if (step === 'start') return _launchBlockReason();
    if (step === 'team') {
        if (!_teamStepPressed) return '';
        const name = (document.getElementById('team-board-name')?.value || '').trim(), dir = (document.getElementById('launch-team-dir')?.value || '').trim();
        if (!name) return 'Team name is required';
        if (boardNameProblem(name)) return 'Fix the team name to continue'; // the field above says what is wrong, once
        if (!dir) return 'Choose a folder for the team';
    } else if (step === 'members') {
        if (_membersPressed && !hasOrchestrator()) return 'Add an Orchestrator to continue';
    }
    return '';
}

/** The line above the buttons: the reason the next button is off, else (from step 2) the recap "<team>: N members, <folder>". Always in the page, only its text changes. */
function _syncTeamGate() {
    const step = currentTeamStep();
    const reason = _teamGateReason();
    const next = document.getElementById('launch-team-next'), go = document.getElementById('launch-team-go');
    const recap = document.getElementById('team-recap');
    _syncRunsPending(); // Next waits only while run-setting changes are staged on step 2
    for (const b of [next]) {
        if (!b) continue;
        if (reason && step !== 'team' && step !== 'members') { b.setAttribute('aria-disabled', 'true'); b.setAttribute('aria-describedby', 'team-recap'); } else { b.removeAttribute('aria-disabled'); b.removeAttribute('aria-describedby'); }
    }
    if (go && !go.disabled) go.removeAttribute('aria-disabled');
    if (!recap) return;
    importOnce('./launch_footer.js').then(m => m.fitFooter('launch-step-team')).catch(() => {}); // desktop: the line sits at the left of the buttons (#18795)
    recap.classList.toggle('launch-recap-warn', !!reason && step !== 'team' && step !== 'members');
    recap.classList.toggle('launch-recap-error', !!reason && (step === 'team' || step === 'members')); // steps 1 and 2: one red line naming the first thing wrong (step 1: the field errors are under the fields)
    const line = document.createDocumentFragment(); // built apart: a polite live region that is rewritten with the same words is said again, so an unchanged line is left alone (#10693)
    const put = hasButton => { const same = document.createElement('div'); same.append(line.cloneNode(true)); if (!hasButton && same.innerHTML === recap.innerHTML) return; recap.replaceChildren(line); };
    if (reason) {
        line.append(reason);
        const blocked = step === 'start' ? (_firstLaunchBlocker()?.textContent || '').trim().match(/^(claude|codex|agy|antigravity|gemini|pi)\b/i) : null; // a member's CLI blocks Launch team: the fix is one tap away, on this line (#10013)
        const setPath = blocked && cliPathButton(blocked[1].toLowerCase(), () => document.querySelectorAll('#launch-step-team [data-blocks-launch]:not(#team-tmux-slot) button:not(.cli-set-path)').forEach(b => b.click()), () => !!document.querySelector('#launch-step-team [data-blocks-launch]:not(#team-tmux-slot)')); // when Settings closes: every blocked member's own Check again (a team has one warning per member), again while it is still blocked
        if (setPath) line.append(' ', setPath);
        put(!!setPath);
        return;
    }
    if (step === 'team') { put(false); return; }
    const name = (document.getElementById('team-board-name')?.value || '').trim(), dir = (document.getElementById('launch-team-dir')?.value || '').trim(), n = teamRows().length;
    const b = document.createElement('b'); b.textContent = name || 'unnamed';
    if (step === 'members') { // step 2 (mock v5, task #23237): the team and its count, then the starting team that filled it; the folder is in the step line, not repeated here
        b.append(` \u00b7 ${n} ${n === 1 ? 'member' : 'members'}`); const sm = document.createElement('small'); sm.className = 'team-recap-start'; sm.textContent = chosenTemplateLabel(); line.append(b, sm); put(false); return;
    }
    const nw = teamWorkerCount(); // the Workers tab's (task #25214): said only when there are some
    line.append(b, `: ${n} ${n === 1 ? 'member' : 'members'}${nw ? `, ${nw} ${nw === 1 ? 'worker' : 'workers'}` : ''}`);
    if (dir) { line.append(', '); const d = document.createElement('b'); d.textContent = tildeFolder(document.getElementById('launch-team-dir')?.dataset.coralRoot, dir); d.title = dir; line.append(d); }
    put(false);
}
document.addEventListener('team-step-shown', _syncTeamGate);
document.addEventListener('team-workers-changed', _syncTeamGate);
document.addEventListener('acf-synced', e => { const row = e.target.closest?.('#team-agents-list .team-agent-row'); if (row) _updateTeamAgentSummary(row); });
document.addEventListener('cli-blocks-launch', e => { if (e.target.closest?.('#launch-step-team')) _syncTeamGate(); });
document.addEventListener('team-first-task-changed', _syncTeamGate); // a CLI check that answers while step 3 shows
document.addEventListener('team-page-open', e => { const page = e.target.closest && e.target.closest('.team-page'); if (page && page.dataset.page) showTeamStep(page.dataset.page); });
document.addEventListener('change', e => { if (e.target?.id === 'launch-team-dir') scheduleFolderTrust(e); });
let _teamFolderGeneration = 0;
document.addEventListener('input', e => { if (e.target && ['team-board-name', 'launch-team-dir'].includes(e.target.id)) _teamFolderGeneration++; if (e.target?.id === 'team-board-name' && _effectiveServer(launch.server) === LOCAL_SERVER && (teamWhereMode() === 'new' || isTeamBase())) useNewFolder(); /* a new folder follows the team's name (task #24302) */ if (e.target && (e.target.id === 'team-board-name' || e.target.id === 'launch-team-dir')) _syncTeamGate(); if (e.target && e.target.id === 'launch-team-dir') { scheduleFolderTrust(e); teamForm()?.refresh(); syncSuggestionExists(); } }); // the folder decides which trust row shows (#11889)

// Remove keeps the row aside for Undo (one removal back); a new removal, a template or a closed dialog makes the last one final.
let _removedTeamAgent = null;
function _clearTeamUndo() {
    _removedTeamAgent = null;
    const line = document.getElementById('team-undo');
    if (line) line.textContent = ''; // always in the page, only its text changes
}
function _removeTeamAgent(row) {
    if (!row) return;
    if (isOrchestrator(rowRole(row))) return; // the Orchestrator is not removed (#7407)
    const name = row.querySelector('.team-agent-role-name')?.textContent || 'Member';
    _removedTeamAgent = { row, next: row.nextElementSibling, list: row.parentElement };
    row.remove();
    _syncTeamMembers();
    const line = document.getElementById('team-undo');
    if (!line) return;
    line.textContent = '';
    line.append(`Removed ${name}. `);
    const undo = document.createElement('button');
    undo.type = 'button'; undo.className = 'btn-link'; undo.setAttribute('data-on-click', 'team-agent-undo'); undo.textContent = 'Undo';
    line.append(undo);
    document.querySelector('#launch-step-team .team-add-agent-btn')?.focus(); // the row the focus was in is gone
}
function _undoTeamAgentRemoval() {
    const r = _removedTeamAgent;
    if (!r) return;
    r.list.insertBefore(r.row, r.next && r.next.parentElement === r.list ? r.next : null);
    _clearTeamUndo();
    _syncTeamMembers();
    r.row.querySelector('.team-agent-edit-btn')?.focus();
}

// Next needs what this step needs; on a step that is not met, it says so where the person looks (the field, or the line that says what is missing) and does not go on.
async function teamStepMove(dir) {
    const step = currentTeamStep();
    const i = TEAM_STEPS.indexOf(step);
    if (dir > 0 && step === 'team') {
        if (!teamForm().validate({ focus: true }).ok) { _teamStepPressed = true; _syncTeamGate(); return; } // the first field that is wrong takes the focus and says what is missing
        const generation = ++_teamFolderGeneration;
        if (!await _checkNewTeamFolder({ validate: true }) || generation !== _teamFolderGeneration || currentTeamStep() !== 'team') return;
    }
    if (dir > 0 && step === 'members' && !hasOrchestrator()) { _membersPressed = true; document.getElementById('team-add-orchestrator')?.focus(); _syncTeamGate(); return; } // the button that fixes it takes the focus, and the one red line says what is missing
    const to = TEAM_STEPS[Math.min(TEAM_STEPS.length - 1, Math.max(0, i + dir))];
    if (to === 'members') _syncTeamMembers();
    showTeamStep(to, { focus: true });
}

const _teamModeFlags = agentType => _getPermissionFlagsForAgentMode(agentType || document.getElementById('team-agent-type')?.value || 'claude', document.getElementById('team-permission-mode')?.value || 'default');

function _defaultTeamAgentModalConfig() {
    const agentType = document.getElementById('team-agent-type')?.value || '';
    return {
        name: '',
        prompt: '',
        agentType,
        model: '',
        capabilities: null,
        flags: _teamModeFlags(agentType), // a new member starts at the saved default Mode, not Auto (#6412)
    };
}

// Add member / Edit member (#7861, the operator's "same flow as New Agent"): the agent step of the Launch dialog in a second mode, over the team form. The member's values are loaded (a new one
// starts at the team's provider and default Mode), its role and prompt are the persona step, Save member (not Launch) writes it into the team form and launches nothing; its changes are held until
// Save member, and Cancel, the arrow and Escape return to the team form without them. The dialog code is New Agent's (launch_dialog.js _selectLaunchType, _applyMember).
function showTeamAgentModal(row = null, { role = '' } = {}) {
    const acfValue = row?.dataset.acfId ? getAgentConfig(row.dataset.acfId) : { ..._defaultTeamAgentModalConfig(), name: role };
    // A member with no Mode of its own launches with the saved default Mode: the dialog shows that Mode (saving it unchanged keeps the member following it, see saveTeamAgentFromModal).
    if (row && row.dataset.permissionExplicit !== '1' && !/--permission-mode|--mode|--sandbox|--full-auto|--dangerously/.test(acfValue.flags || '')) acfValue.flags = [acfValue.flags, _teamModeFlags(acfValue.agentType)].filter(Boolean).join(' ');
    const dialog = document.getElementById('launch-modal');
    if (dialog && getComputedStyle(dialog).display === 'none') { dialog.style.display = 'flex'; launch.mode = 'team'; _showLaunchStep('team'); } // display-ok: the member is a step of the Launch dialog, which is open when a person is in the team form; opened as it is when something else asks (the team form is kept, not reset)
    launch.member = { row, returnTo: currentTeamStep(), value: acfValue, skills: rowSkills(row) }; // the member's own skills (#18657)
    window._selectLaunchType('agent');
    _syncMemberMoveButtons();
}
window.showTeamAgentModal = showTeamAgentModal;

/** Back to the team form from a member: its step, the Launch dialog's team panels (the member's changes, if any, are saved by the caller first). */
function _leaveMember() {
    launch.member?.worker?.undress(); // a New team worker's words go with it (task #25214)
    const back = launch.member?.returnTo || 'members';
    launch.member = null;
    launch.mode = 'team';
    document.getElementById('launch-modal')?.removeAttribute('data-member');
    _showLaunchStep('team');
    showTeamStep(back);
}

/** Remove from team, in the Edit member dialog (#10836): back to the team form, then the member is removed aside for Undo as before. The Orchestrator is not removed. */
function _removeMemberFromDialog() {
    const row = launch.member?.row;
    if (!row || isOrchestrator(rowRole(row))) return;
    _leaveMember();
    _removeTeamAgent(row);
}

function cancelTeamMember() {
    const row = launch.member?.row;
    _leaveMember();
    (row?.querySelector('.team-agent-edit-btn') || document.querySelector('#launch-step-team .team-add-agent-btn'))?.focus();
}
window.cancelTeamMember = cancelTeamMember;

/** A member row's own skill ids (#18657): kept on the row, since the member's form has no field for them; none for a row made before they existed. */
/** Try a team (#18808, the Operator: "should this go for every member?"): getting-started-team is how an Orchestrator guides a new person, so it is the Orchestrator's own skill, not ticked for every member. */
async function giveOrchestratorTheTour() {
    const mod = await importOnce('./launch_skills.js').catch(() => null), id = mod ? await mod.skillIdByName('getting-started-team') : '';
    const row = id && teamRows().find(r => isOrchestrator(rowRole(r)));
    if (row) { setRowSkills(row, [...new Set([...rowSkills(row), id])]); _updateTeamAgentSummary(row); }
}
function rowSkills(row) {
    try { const v = JSON.parse(row?.dataset.skills || '[]'); return Array.isArray(v) ? v.filter(id => typeof id === 'string') : []; } catch { return []; }
}
function setRowSkills(row, ids) { if (!row) return; if (ids.length) row.dataset.skills = JSON.stringify(ids); else delete row.dataset.skills; }

function saveTeamAgentFromModal() {
    const m = launch.member;
    if (!m) return;
    if (m.worker) { m.worker.save(); return; } // Save worker: into the Workers tab's list (task #25214)
    const config = getAgentConfig('launch-agent-acf');
    config.name = (document.getElementById('launch-agent-name-input')?.value || '').trim() || config.name; // the role is the persona step's name field
    if (!config.name) {
        window._launchStage?.('persona');
        agentNameForm().validate({ focus: true }); // the role is flagged under its field, and only there (#15891)
        return;
    }

    // The Mode left at the default is not the member's own: it keeps following the saved default, which the launch needs (an own Mode beats it, #6440).
    const modalMode = document.querySelector('#launch-agent-acf .acf-permission-mode')?.value;
    if (modalMode && modalMode === (document.getElementById('team-permission-mode')?.value || 'default')) config.flags = _normalizePermFlagsForAgent(config.flags, config.agentType, 'default');
    const followsType = config.agentType === document.getElementById('team-agent-type')?.value; // a provider left at the default keeps following it
    const opener = m.row;
    const skillIds = m.skillsNow ? m.skillsNow() : m.skills || []; // what the Skills section says now (#18657), else what the member had
    if (opener?.dataset.acfId) {
        opener.dataset.followsTeamType = followsType ? '1' : '';
        const prevCfg = getAgentConfig(opener.dataset.acfId), prevMode = document.getElementById(opener.dataset.acfId)?.querySelector('.acf-permission-mode')?.value || '';
        if ((config.model || '') !== (prevCfg.model || '')) opener.dataset.modelHand = (config.model || '') !== _baseModel(opener) ? '1' : ''; // changed here: by hand unless it is what its row says
        if (isOrchestrator(config.name) && modalMode && modalMode !== prevMode) opener.dataset.modeHand = modalMode !== _baseMode(opener) ? '1' : '';
        opener.dataset.thinkingHand = (config.thinking || '') !== _baseThinking(opener) ? '1' : ''; // what its row (Orchestrator or Workers) gives it is not by hand
        setAgentConfig(opener.dataset.acfId, config);
        setRowSkills(opener, skillIds);
        opener.dataset.permissionExplicit = modalMode === 'default' || modalMode !== document.getElementById('team-permission-mode')?.value ? '1' : '';
        if (!opener.dataset.permissionExplicit) delete document.getElementById(opener.dataset.acfId)?.querySelector('.acf-permission-mode')?.dataset.pickedByPerson;
    } else {
        const added = _addTeamAgent(config.name, config.prompt, config.capabilities, followsType ? '' : config.agentType, config.model, config.flags, { reveal: true, thinking: config.thinking });
        setAgentConfig(added.dataset.acfId, config);
        setRowSkills(added, skillIds);
        if (config.model && config.model !== _baseModel(added)) added.dataset.modelHand = '1';
        if (isOrchestrator(config.name)) { added.dataset.runsApplied = '1'; if (modalMode && modalMode !== _baseMode(added)) added.dataset.modeHand = '1'; }
        added.dataset.permissionExplicit = modalMode === 'default' || modalMode !== document.getElementById('team-permission-mode')?.value ? '1' : '';
        // A member added with the Mode the team runs is not one with its own: its form's select was set by setAgentConfig, which counts as a pick, so the launch named Default for it and it ignored
        // "Workers run as" (task #23419, walk 7 S3: "Not in auto mode: Writer (Default), Editor (Default)"). As an edited member's is, the mark is taken away.
        if (!added.dataset.permissionExplicit) delete document.getElementById(added.dataset.acfId)?.querySelector('.acf-permission-mode')?.dataset.pickedByPerson;
    }
    _leaveMember();
    _syncTeamMembers(); // a rename can make or lose the Orchestrator
    (opener || document.querySelector('#team-agents-list .team-agent-row:last-child'))?.querySelector('.team-agent-edit-btn')?.focus();
}
window.saveTeamAgentFromModal = saveTeamAgentFromModal;

// ── Agent Team ────────────────────────────────────────────────────────────


/** Apply a preset to a specific AgentConfigForm by container ID */
function _applyACFPresetFor(containerId, name) {
    const persona = name ? _findPersona(name) : null;
    const current = getAgentConfig(containerId);
    if (persona) {
        setAgentConfig(containerId, {
            name: persona.name,
            prompt: persona.prompt,
            flags: persona.flags || current.flags,
            agentType: persona.agentType || persona.agent_type || current.agentType,
            model: persona.model || current.model,
            capabilities: persona.capabilities,
            capabilitiesAreDefaults: true, // a role's tools are a starting point, not a Codex Default choice (#21363)
        });
    } else {
        setAgentConfig(containerId, {
            agentType: _settingsFor(_acfServer(document.getElementById(containerId))).default_agent_type || current.agentType,
        });
    }
}

// Default team: the generic Orchestrator / Lead / Reviewer (DEFAULT_TEAM_MEMBERS)

/** Step 1 checks the chosen folder before Next advances. A missing local folder can be made at Launch only when its parent is accessible and does not list it. Suggested folders use their existing create_dir path; remote folders are checked without requesting creation. */
/** One quiet line when another live agent or team already works in the chosen folder (#17196 item 5, walk 51): both can change the same files; a warning, never a block. */
const _sameDir = d => String(d || '').trim().replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
export function sharedFolderWords(dir, sessions) {
    const want = _sameDir(dir); if (!want) return '';
    const here = (Array.isArray(sessions) ? sessions : []).filter(s => s && s.working_directory && _sameDir(s.working_directory) === want);
    if (!here.length) return '';
    const byTeam = here.every(s => s.board_project);
    const names = [...new Set(here.map(s => byTeam ? s.board_project : (s.display_name || s.name || 'An agent')))];
    const who = names.length > 2 ? `${names[0]} and ${names.length - 1} others` : names.join(' and ');
    return `${who} also ${names.length === 1 ? 'works' : 'work'} in this folder; both can change the same files.`;
}
function _syncSharedFolderLine() {
    const input = document.getElementById('launch-team-dir'), line = document.getElementById('launch-team-dir-shared'); if (!input || !line) return;
    const words = _effectiveServer(launch.server) === LOCAL_SERVER ? sharedFolderWords(input.value, state.liveSessions) : '';
    if (line.textContent !== words) line.textContent = words;
    line.hidden = !words;
}
const NEW_FOLDER_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
async function _checkNewTeamFolder({ validate = false } = {}) {
    const input = document.getElementById('launch-team-dir'), line = document.getElementById('launch-team-dir-new');
    if (!input || !line) return false;
    const dir = input.value.trim(), server = _effectiveServer(launch.server);
    const clear = () => { delete input.dataset.createNew; if (!line.hidden) line.hidden = true; teamForm()?.refresh(); };
    if (!dir) { clear(); return false; }
    if (usesSuggestion(input)) { clear(); return true; } // the server makes only its own safe suggestion
    const m = /^(.*[\\/])([^\\/]+)[\\/]*$/.exec(dir);
    const canCreate = !!m && server === LOCAL_SERVER && !input.dataset.dirServer && NEW_FOLDER_NAME.test(m[2]) && !/(^|[\\/])\.\.([\\/]|$)/.test(dir);
    const parent = m && (m[1].length > 1 ? m[1].replace(/[\\/]+$/, '') : m[1]);
    const stillCurrent = () => input.value.trim() === dir && server === _effectiveServer(launch.server);
    const refuse = words => { if (!stillCurrent()) return false; clear(); if (validate) markFieldInvalid(input, words); return false; };
    try {
        // check=1: a folder that is not there is the answer missing, not a 403 the browser logs on every launch into a new folder (task #25090); another computer on an older Coral still answers 403 or 404
        const response = await serverFetch(server, `/api/filesystem/list?path=${encodeURIComponent(dir)}&check=1`);
        if (!stillCurrent()) return false;
        let missing = [403, 404].includes(response.status);
        if (response.ok) { const data = await response.json(); if (!stillCurrent()) return false; if (data.missing) missing = true; else { if (data.error) return refuse('The folder cannot be read. Choose an accessible folder.'); clear(); return true; } }
        if (!missing) return refuse('The folder could not be checked. Check the computer and try again.');
        if (!canCreate) return refuse('Folder not found. Choose an existing folder or a new folder inside one that exists.');
        const parentResponse = await serverFetch(server, `/api/filesystem/list?path=${encodeURIComponent(parent)}&check=1`);
        if (!stillCurrent()) return false;
        if (!parentResponse.ok) return refuse('The parent folder could not be found or checked. Choose an existing parent folder.');
        const parentData = await parentResponse.json();
        if (!stillCurrent()) return false;
        if (parentData.missing) return refuse('The parent folder could not be found or checked. Choose an existing parent folder.');
        if (parentData.error || !Array.isArray(parentData.entries)) return refuse('The parent folder cannot be read. Choose an accessible parent folder.');
        if (parentData.entries.includes(m[2])) return refuse('This folder exists but cannot be read. Choose an accessible folder.');
    } catch { return refuse('The folder could not be checked. Check the computer and try again.'); }
    input.dataset.createNew = dir;
    line.textContent = 'Coral creates this folder.';
    line.hidden = false;
    teamForm()?.refresh();
    return true;
}

/** Worktree option is offered when the working directory is a git repo ON THE TARGET SERVER. */
async function _checkTeamGitDir() {
    const server = _effectiveServer(launch.server);
    const dirInput = document.getElementById("launch-team-dir");
    const dir = dirInput ? dirInput.value.trim() : '';
    if (!dir || !teamForm()) return;
    const stillHere = () => server === _effectiveServer(launch.server) && (document.getElementById("launch-team-dir")?.value || '').trim() === dir; // the folder and computer this answer was asked for are still the ones in the dialog
    try {
        const resp = await serverFetch(server, `/api/filesystem/is-git?path=${encodeURIComponent(dir)}`);
        const data = await resp.json();
        if (server !== _effectiveServer(launch.server)) return;
        if (!stillHere()) return; // the folder changed while the server answered: the answer for the one typed since is on its way, and this older one must not overwrite it (task #24455: a slow answer for the first folder turned the worktree option on for a folder that is no repository)
        showTeamWorktree(!!data.is_git);
        // Base Branch starts as the repo's own current branch (the answer's `branch`), not a guess ("main" in a repo that has master, #6707), until the person types one.
        const base = document.getElementById('launch-team-base-branch');
        if (base && data.is_git && typeof data.branch === 'string' && data.branch && base.dataset.edited !== '1') base.value = data.branch;
    } catch { if (stillHere()) showTeamWorktree(false); } // an older request that fails late must not hide the option of the folder typed since
}

/** The target server's board names and labels, to say before launching that one exists (#3536). */
async function _loadExistingTeamBoards() {
    const server = _effectiveServer(launch.server);
    launch.existingTeamBoardNames = new Set();
    try {
        const resp = await serverFetch(server, "/api/board/projects");
        const projects = await resp.json();
        if (server !== _effectiveServer(launch.server) || !Array.isArray(projects)) return;
        for (const p of projects) {
            if (p.project) launch.existingTeamBoardNames.add(String(p.project).trim().toLowerCase());
            if (p.board_label) launch.existingTeamBoardNames.add(String(p.board_label).trim().toLowerCase());
        }
    } catch (_) {}
    _validateTeamName();
}

// New teams follow the shipped per-type default; a stored mode or a person's explicit Default still wins.
function _applyTeamDefaultMode() {
    const el = document.getElementById('team-permission-mode');
    if (!el) return;
    trackPermissionPick(el);
    if (!el.dataset.pickedByPerson) el.value = defaultPermissionMode(_settingsFor(_effectiveServer(launch.server)), document.getElementById('team-agent-type')?.value || 'claude');
    _updatePermModeDescription(el);
}

/** The last three folders as buttons under the folder field (a repeat launch is one click), with the "Recent:" label (#7407). */
function _renderTeamDirRecents() {
    const box = document.getElementById('launch-team-dir-recents');
    if (!box) return;
    if (!box._pruned) { box._pruned = true; pruneMissingRecents(_effectiveServer(launch.server)).then(changed => { box._pruned = false; if (!changed) return; _renderTeamDirRecents(); const f = document.getElementById('launch-team-dir'); if (f && !f.value && teamWhereMode() === 'new' && !_settingsFor(_effectiveServer(launch.server)).default_working_dir) useNewFolder(); }).catch(() => { box._pruned = false; }); } // folders that are gone are dropped once per opening (#11336)
    drawRecentFolders(_effectiveServer(launch.server)); // each by name with its path under it (task #24302)
}

let _teamProviders = null;
let _teamProviderGeneration = 0;

/* No coding tool installed (task #23974): above the templates, the six tools with their install commands (the Set up dialog's list, setup_agent.js) and
   Check again, in place of a toast that sent the person to Settings > Providers. A tool found on Check again becomes the team's, and the list goes. */
async function _showNoCli(show, server, preferred, generation) {
    const box = document.getElementById('team-no-cli');
    if (!box) return;
    box.hidden = !show;
    if (!show) { box.replaceChildren(); return; }
    const { installList } = await importOnce('./setup_agent.js');
    if (generation !== _teamProviderGeneration) return;
    const title = document.createElement('h3'), lead = document.createElement('p'), check = document.createElement('button'), status = document.createElement('p');
    title.id = 'team-no-cli-title'; title.className = 'team-no-cli-title'; title.textContent = 'No coding tool is installed';
    lead.className = 'team-no-cli-lead'; lead.textContent = 'Coral runs agents through one of these. Install one in a terminal, run it once and sign in, then check again.';
    check.type = 'button'; check.className = 'btn'; check.textContent = 'Check again';
    status.className = 'team-no-cli-status'; status.setAttribute('role', 'status');
    check.onclick = async () => {
        check.disabled = true; status.textContent = 'Checking…';
        const found = await checkTeamProviders(server, serverFetch, preferred, true);
        check.disabled = false;
        if (generation !== _teamProviderGeneration) return;
        if (!found.type) { status.textContent = found.unknown ? 'Could not check. Check the connection and try again.' : 'Still none found.'; return; }
        _teamProviders = found;
        const typeSelect = document.getElementById('team-agent-type');
        if (typeSelect) { typeSelect.value = found.type; typeSelect.dispatchEvent(new Event('change')); }
        _showNoCli(false);
    };
    box.replaceChildren(title, lead, await installList(), check, status);
    document.querySelector('#launch-modal .team-template-row')?.before(box); // above the templates' heading, wherever team_form.js mounted it (moved here, not there: that file is on the start path)
}

async function _initTeamForm() {
    const providerGeneration = ++_teamProviderGeneration;
    _teamProviders = null;
    // Hide generated-team banner on normal opens
    const banner = document.getElementById('generated-team-banner');
    if (banner) banner.style.display = 'none';
    showTeamDescribe(false); // the Describe box is closed on a fresh open

    // Reset form
    _teamFolderGeneration++;
    document.getElementById("team-board-name").value = "";
    const addr = document.getElementById("team-board-server");
    if (addr) { addr.value = ""; addr.disabled = true; } // the machine's own entry reveals it (launch_dialog.js _syncTeamAddress)
    launch.existingTeamBoardNames = new Set();
    _teamStepPressed = false; _membersPressed = false;
    teamForm()?.clearErrors();
    _validateTeamName();
    const tapEl = document.getElementById("team-permission-mode");
    if (tapEl) {
        delete tapEl.dataset.pickedByPerson; // a new dialog: the default again, for the agent type the team starts with (#5836)
        const teamSettings = _settingsFor(_effectiveServer(launch.server));
        _applyTeamDefaultMode();
    }
    _everyone.model = ''; _everyone.thinking = ''; _orch.model = ''; _orch.mode = ''; _orch.provider = ''; _orch.thinking = undefined; _rsFilled = false;
    launch.teamAgentCounter = 0;
    const list = document.getElementById("team-agents-list");
    list.innerHTML = "";
    _clearTeamUndo();
    mountTeamLaunchSettings(!launch.welcomePrompt?.members); // step 3's tabs, with a new team's own settings
    showTeamStep('team');
    _applyTeamDefaultMode();

    resetFolderTrust();
    // Pre-fill working dir from the target server's settings
    const s = _settingsFor(_effectiveServer(launch.server));
    const dirInput = document.getElementById("launch-team-dir");
    // Where the team works (task #24302): a new folder by default, or the project folder Settings names; on another computer there is no folder to make for the person, so it starts on "A project I already have".
    if (dirInput) dirInput.value = '';
    if (launch.server !== LOCAL_SERVER) { _resetDirInputs(['launch-team-dir'], launch.server, s, { switching: true }); if (dirInput) dirInput.dataset.whereMode = 'existing'; }
    else if (dirInput) { delete dirInput.dataset.suggested; openWhere(s.default_working_dir); }
    document.querySelector('#team-where input[value="new"]')?.toggleAttribute('disabled', launch.server !== LOCAL_SERVER);
    if (dirInput && !dirInput.dataset.suggestWired) { dirInput.dataset.suggestWired = '1'; dirInput.addEventListener('input', () => syncSuggestionLine(dirInput, document.getElementById('launch-team-dir-suggest'))); }

    // Show worktree option when directory is a git repo (checked on the target server)
    if (dirInput && !dirInput.dataset.gitWired) {
        dirInput.dataset.gitWired = '1';
        let _gitCheckTimer;
        dirInput.addEventListener('input', () => { delete dirInput.dataset.createNew; const nl = document.getElementById('launch-team-dir-new'); if (nl) nl.hidden = true; clearTimeout(_gitCheckTimer); _gitCheckTimer = setTimeout(() => { _checkTeamGitDir(); _checkNewTeamFolder(); }, 500); }); // the line goes the moment the field changes and comes back when the folder is checked
        dirInput.addEventListener('change', () => { _checkTeamGitDir(); _checkNewTeamFolder(); });
        dirInput.addEventListener('input', _syncSharedFolderLine); dirInput.addEventListener('change', _syncSharedFolderLine);
    }
    for (const id of ['team-board-name', 'launch-team-dir']) { // Enter in either is Next (#7407)
        const el = document.getElementById(id);
        if (el && !el.dataset.enterWired) { el.dataset.enterWired = '1'; el.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && currentTeamStep() === 'team') { e.preventDefault(); teamStepMove(1); } }); }
    }
    document.getElementById('launch-team-base-branch')?.addEventListener('input', e => { e.target.dataset.edited = '1'; }); // a branch the person typed is kept when the folder changes
    _checkTeamGitDir(); // initial check
    _renderTeamDirRecents();
    const typeSelect = document.getElementById("team-agent-type");
    if (s.default_agent_type && typeSelect) typeSelect.value = s.default_agent_type;
    if (typeSelect) {
        typeSelect.onchange = () => {
            _followTeamType(); // the members with no provider of their own take the team's (#6440)
            _applyTeamDefaultMode(); // still the default: it follows the saved setting (#5836)
            _syncTeamMembers();
            const tfEl = document.getElementById("team-flags");
            if (tfEl) {
                const modeEl = document.getElementById("team-permission-mode");
                const mode = modeEl?.value || 'default';
                tfEl.value = _normalizePermFlagsForAgent(tfEl.value, typeSelect.value, mode);
            }
        };
    }

    // The default team is in Members when the dialog opens (#9877, the Operator): the Orchestrator, the Lead and the Reviewer, each removable; a template still replaces them.
    // A team the AI generated fills the list itself (launch.skipDefaultTeamAgents). #5989 opened it empty after four agents nobody picked were launched; three a person can see and remove are not that.
    const defaultsOnOpen = !launch.skipDefaultTeamAgents;
    if (defaultsOnOpen) { _addDefaultMembers(launch.welcomePrompt?.members); resetTeamTemplatePicker(); if (!launch.welcomePrompt?.members) markTeamTemplate(DEFAULT_TEAM_KEY); /* the tour's own members (Lead Dev, QA) are not the Default team card's Orchestrator, Lead, Reviewer: no card is marked for them (task #23419, walk 7 L2) */ if (launch.welcomePrompt?.kind === 'team' && launch.welcomePrompt.members) giveOrchestratorTheTour(); } // marked now, not after the board names load: a pick made meanwhile must not be overwritten

    // The installed tools are checked after the dialog is filled in (task #24035): a template picked, a member added or a type or Mode set meanwhile is kept.
    // Only a type nobody changed moves to the installed one, and the members that follow the team's type go with it.
    const modeEl = document.getElementById('team-permission-mode'), typeAtOpen = typeSelect?.value, modeAtOpen = modeEl?.value;
    const providers = await checkTeamProviders(_effectiveServer(launch.server), serverFetch, s.default_agent_type);
    if (providerGeneration !== _teamProviderGeneration) return;
    _teamProviders = providers;
    if (typeSelect && typeSelect.value === typeAtOpen && modeEl?.value === modeAtOpen) {
        if (providers.type && providers.type !== typeSelect.value) { typeSelect.value = providers.type; typeSelect.onchange?.(); }
    }
    if (!providers.type && providers.unknown) showToast('Could not check installed providers. Check the connection and try again.', true);
    _showNoCli(!providers.type && !providers.unknown, _effectiveServer(launch.server), s.default_agent_type, providerGeneration); // none installed: the tools and their install commands, here (task #23974)

    // Fetch existing boards for uniqueness validation
    await _loadExistingTeamBoards();

    // The template picker says what is in Members: the default team when it was filled in, nothing chosen otherwise (#9906)
    // An AI-generated team fills Members and marks the picker itself, before this async step resumes: the reset must not take its mark away (#9911).
    _syncTeamMembers();

    launch.skipDefaultTeamAgents = false;

    // (no focus into the team name here: it sits in Board & workspace, which is not the section the dialog opens on, and focusing it would scroll that pane; section_dialog.js puts the keyboard in the list)
    _validateTeamName();
}


/** The default team's members: generic roles that work for any goal (#9877, #17817). */
function _addDefaultMembers(members = DEFAULT_TEAM_MEMBERS) {
    for (const a of members) _addTeamAgent(a.name, a.prompt, a.capabilities, a.agent_type, a.model, a.flags, { capsAreDefaults: true }); // shipped members: their tools are a starting point (#21363)
}

function _loadTeamTemplate(name) {
    const all = [...BUILTIN_TEAM_TEMPLATES, ..._getSavedTeamTemplates()];
    const tmpl = all.find(t => t.name === name);
    if (!tmpl) { console.warn('[coral] Template not found:', name); return; }

    // Clear current agents and load from template
    launch.teamAgentCounter = 0;
    document.getElementById("team-agents-list").innerHTML = "";
    _clearTeamUndo();

    let fallbacks = 0;
    for (const original of tmpl.agents) {
        const agent = _teamProviders?.type ? templateMemberProvider(original, _teamProviders) : original;
        if (agent.fallback) fallbacks++;
        const agentName = agent.name || agent.role || '';
        const agentPrompt = agent.prompt || agent.description || '';
        const row = _addTeamAgent(agentName, agentPrompt, agent.capabilities, original.agent_type ? agent.agent_type : undefined, agent.model, agent.flags, { thinking: agent.thinking, reminders: agent.reminders, capsAreDefaults: !!tmpl.builtin });
        if (!tmpl.builtin) row.dataset.permissionExplicit = '1'; // existing saved templates retain their confirm-mode meaning
        const modeSel = agent.permission_mode && document.getElementById(row.dataset.acfId)?.querySelector('.acf-permission-mode');
        if (modeSel && [...modeSel.options].some(o => o.value === agent.permission_mode)) { modeSel.value = agent.permission_mode; modeSel.dataset.pickedByPerson = '1'; }
    }
    if (fallbacks) showToast(`${fallbacks} template ${fallbacks === 1 ? 'member uses' : 'members use'} the installed ${_teamProviders.type} provider because the requested CLI is unavailable.`);
    if (tmpl.flags) {
        const tfEl = document.getElementById("team-flags");
        if (tfEl) { tfEl.value = tmpl.flags; _syncFlagButtons("team-flags"); }
    }
    setTeamLaunchMode(tmpl.mode || tmpl.working_mode?.mode || 'none', tmpl.working_mode); // the template's working mode, None when it names none (the built-in Coding Team starts with Task queue, #8919)
    markTeamTemplate(name);
    _syncTeamMembers();
}

// reveal: scroll the new row into view. Only for a member the person added; the default members and a template's are added while the dialog opens or fills, and scrolling to the last of them
// left the Members step opened past its heading and the template picker (#4950). top: put the row first (Add Orchestrator).
function _addTeamAgent(defaultName, defaultPrompt, defaultCapabilities, defaultAgentType, defaultModel, defaultFlags, { reveal = false, top = false, thinking = '', reminders = null, capsAreDefaults = false } = {}) {
    launch.teamAgentCounter++;
    const idx = launch.teamAgentCounter;
    const acfId = `team-agent-acf-${idx}`;
    const sumId = `team-agent-summary-${idx}`;
    const list = document.getElementById("team-agents-list");
    const row = document.createElement("div");
    row.className = "team-agent-row";
    row.setAttribute('role', 'listitem');
    row.draggable = true;
    row.dataset.idx = idx;
    row.dataset.acfId = acfId;
    if (!defaultAgentType) row.dataset.followsTeamType = '1';
    if (thinking) row.dataset.thinkingHand = '1';
    if (Array.isArray(reminders) && reminders.length) row.dataset.reminders = JSON.stringify(reminders); // a template's reminders for this role (#21019): the launch sends them and the server creates them

    // A member is one quiet row, read-only: its role and one summary line. The row opens the Edit member dialog, and so does the one Edit button at its end (Remove is in that dialog; Alt+Up/Down on the row's button reorders, as dragging does, #10836). The form that holds the member's values is kept (hidden) in the row.
    row.innerHTML = `
        <div class="team-agent-open">
            <span class="team-agent-main"><span class="team-agent-role-name">${escapeHtml(defaultName || 'New member')}</span><span class="chip team-agent-badge" hidden>Gets the first task</span></span>
            <span class="team-agent-summary" id="${escapeAttr(sumId)}"></span>
        </div>
        <button type="button" class="btn team-agent-edit-btn" data-on-click="team-agent-edit" aria-describedby="${escapeAttr(sumId)}">Edit</button>
        <div class="team-agent-form" hidden><div id="${escapeAttr(acfId)}"></div></div>
    `;
    if (top) list.prepend(row); else list.appendChild(row);

    // Render ACF inside the row (hidden: it holds the member's values)
    const caps = defaultCapabilities || _findPersona(defaultName)?.capabilities || null;
    const acfValue = {
        name: defaultName || '',
        prompt: defaultPrompt || '',
        agentType: defaultAgentType || document.getElementById('team-agent-type')?.value || '',
        model: defaultModel || '',
        capabilities: caps,
        capabilitiesAreDefaults: capsAreDefaults || (!defaultCapabilities && !!caps), // a shipped template's or a role's tools, not a saved member's (#21363)
    };
    if (thinking) acfValue.thinking = thinking;
    acfValue.flags = defaultFlags || ''; // a member with no mode of its own starts at Default and follows the saved default Mode (#6397)
    renderAgentConfigForm(acfId, {
        showPreset: false,
        showName: true,
        showAutoPermissions: true,
        value: acfValue,
    });

    // The row's text opens Edit member for a click; a keyboard has the Edit button for the same (so no tab stop of its own)
    row.addEventListener('click', (e) => { if (e.target.closest('.team-agent-open')) window.showTeamAgentModal(row); });

    // A keyboard way to reorder besides dragging (WCAG 2.5.7, #10836): Alt+ArrowUp / Alt+ArrowDown on the row's button
    row.addEventListener('keydown', (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        _moveTeamAgent(row, e.key === 'ArrowUp' ? -1 : 1, { say: true });
    });

    // Drag-and-drop reorder handlers
    row.addEventListener('dragstart', (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', idx.toString());
        row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        list.querySelectorAll('.team-agent-row.drag-over').forEach(el => el.classList.remove('drag-over'));
    });
    row.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over');
    });
    row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drag-over');
        const draggedIdx = e.dataTransfer.getData('text/plain');
        const draggedRow = list.querySelector(`.team-agent-row[data-idx="${draggedIdx}"]`);
        if (draggedRow && draggedRow !== row) {
            const rows = [...list.children];
            const fromPos = rows.indexOf(draggedRow);
            const toPos = rows.indexOf(row);
            if (fromPos < toPos) {
                list.insertBefore(draggedRow, row.nextSibling);
            } else {
                list.insertBefore(draggedRow, row);
            }
            _syncTeamMembers();
        }
    });

    _syncTeamMembers();
    if (reveal) row.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
    return row;
}

// Move a member up or down (Alt+Arrow on its row, #10836); said politely: "Moved QA Engineer to 2 of 5". The Orchestrator does not move up (#7407).
function _moveTeamAgent(rowOrBtn, direction, { say = false, focus = true, liveId = 'team-agents-live' } = {}) {
    const row = rowOrBtn.closest?.('.team-agent-row');
    if (!row) return;
    const list = row.parentElement;
    if (direction === -1 && row.previousElementSibling && !isOrchestrator(rowRole(row))) {
        list.insertBefore(row, row.previousElementSibling);
    } else if (direction === 1 && row.nextElementSibling) {
        list.insertBefore(row.nextElementSibling, row);
    } else return;
    _syncTeamMembers();
    if (focus) row.querySelector('.team-agent-edit-btn')?.focus();
    const live = document.getElementById(liveId);
    if (say && live) { const rows = teamRows(); live.textContent = `Moved ${rowRole(row) || 'member'} to ${rows.indexOf(row) + 1} of ${rows.length}`; }
}

/** Move up / Move down in the Edit member dialog (#10868): the same move as Alt+Arrow, for a touch-only person; the dialog stays open so it can be pressed again, and it is said as "Moved X to N of M". */
function _syncMemberMoveButtons() {
    const row = launch.member?.row, up = document.getElementById('launch-agent-move-up'), down = document.getElementById('launch-agent-move-down');
    if (!row || !up || !down) return;
    const rows = teamRows(), i = rows.indexOf(row);
    up.disabled = i <= 0 || isOrchestrator(rowRole(row)); // the Orchestrator does not move up (#7407)
    down.disabled = i < 0 || i === rows.length - 1;
}
function _moveMemberFromDialog(direction) {
    const row = launch.member?.row;
    if (!row) return;
    _moveTeamAgent(row, direction, { say: true, focus: false, liveId: 'launch-stage-live' });
    _syncMemberMoveButtons();
    const a = document.activeElement;
    if (a && a.disabled) document.getElementById(direction === -1 ? 'launch-agent-move-down' : 'launch-agent-move-up')?.focus(); // the button that was pressed is off at the end: the other one takes the focus
}

window._addTeamAgent = (name, prompt) => {
    _addTeamAgent(name || "", prompt || "");
};

/** Add an Orchestrator at the top of the list (#7407): it gets the first task. Nothing is added unasked: each member starts a CLI process. */
function _addOrchestrator() {
    if (hasOrchestrator()) return;
    const prompt = _findPersona('Orchestrator')?.prompt || BUILTIN_TEAM_TEMPLATES[0].agents.find(a => a.name === 'Orchestrator')?.prompt || '';
    const row = _addTeamAgent('Orchestrator', prompt, null, '', '', '', { reveal: true, top: true });
    row?.querySelector('.team-agent-edit-btn')?.focus();
}

/** The template select: Blank team clears the members, a template replaces them (as loading a template always did). */
function _pickTeamTemplate(name) {
    if (!name) {
        launch.teamAgentCounter = 0;
        document.getElementById('team-agents-list').innerHTML = '';
        _clearTeamUndo();
        markTeamTemplate('');
        _syncTeamMembers();
        return;
    }
    if (name === GENERATED_TEAM_KEY) return; // the members are already the generated team: choosing what is chosen changes nothing
    if (name === DEFAULT_TEAM_KEY) { // the default team again: it replaces the members, as any template does
        launch.teamAgentCounter = 0;
        document.getElementById('team-agents-list').innerHTML = '';
        _clearTeamUndo();
        _addDefaultMembers();
        markTeamTemplate(DEFAULT_TEAM_KEY);
        _syncTeamMembers();
        return;
    }
    _loadTeamTemplate(name);
}

/** "Workers run as" and "Orchestrators run as" (task #22822): each row sets exactly the members it names, a Model and a Mode. A member set by hand in Edit member keeps its own. Workers follow the team's Mode field (members with none of their own already follow it); an Orchestrator row has its own Model and Mode. */
const _orch = { model: '', mode: '', provider: '', thinking: undefined }; // provider '' = follows the team's; thinking undefined = follows Everyone's
const _eo = id => document.getElementById(id);
const _kindOf = row => isOrchestrator(rowRole(row)) ? 'orch' : 'worker';
const _kindRows = kind => teamRows().filter(r => _kindOf(r) === kind);
const _baseModel = row => _kindOf(row) === 'orch' ? _orch.model : _everyone.model;
const _baseThinking = row => (_kindOf(row) === 'orch' ? _orch.thinking ?? _everyone.thinking : _everyone.thinking) || '';
const _baseMode = row => (_kindOf(row) === 'orch' && _orch.mode) || _eo('team-permission-mode')?.value || 'default'; // an Orchestrators Mode nobody chose follows the team's
const _RUNS = { worker: { provider: 'team-set-workers-provider', model: 'team-set-workers-model', thinking: 'team-set-workers-thinking', mode: 'team-set-workers-mode' }, orch: { provider: 'team-set-orch-provider', model: 'team-set-orch-model', thinking: 'team-set-orch-thinking', mode: 'team-set-orch-mode' } };
const _modelBox = row => _eo(row.dataset.acfId)?.querySelector('.acf-model-select');
/** Workers run as / Orchestrators run as (and the line under them) show only when the team has members of that kind. */
function showTeamRuns(w, o) {
    for (const [id, on] of [['team-set-workers-model', w], ['team-set-orch-model', o]]) { const r = _eo(id)?.closest('.team-ra-row'); if (r) r.hidden = !on; }
    const panel = _eo('team-runs-panel'); if (panel) panel.hidden = !(w || o);
}
/** The Orchestrator rows that follow the Orchestrators row: the ones not set by hand. */
function _applyOrchMode(rows = _kindRows('orch')) {
    for (const row of rows) {
        const sel = _eo(row.dataset.acfId)?.querySelector('.acf-permission-mode');
        if (row.dataset.modeHand === '1' || !sel || !_orch.mode || ![...sel.options].some(o => o.value === _orch.mode)) continue;
        sel.value = _orch.mode; sel.dataset.pickedByPerson = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
        row.dataset.permissionExplicit = '1'; // an own Mode, Default included, so the launch names it
    }
}
/** Run settings (mock v5, task #23238): per Orchestrator and for the Workers a Provider, Model, Thinking and Permission mode. A change is staged in the select; Apply changes puts the staged values on the members that follow these defaults (a member set by hand keeps its own), Discard changes puts the applied values back, and Next waits while changes are pending. */
const _FIELDS = ['provider', 'model', 'thinking', 'mode'], _KINDS = ['orch', 'worker'];
let _rsFilled = false, _rsBusy = 0, _rsTouched = false, _rsApplying = 0; // _rsTouched: the person staged a change (the selects otherwise follow what the members hold)
const _lists = new Map(); // a provider's models and thinking levels, as the server lists them (the same list the member form shows)
async function _listFor(provider) {
    if (_lists.has(provider)) return _lists.get(provider);
    try {
        const r = await serverFetch(_effectiveServer(launch.server), `/api/agents/models?type=${encodeURIComponent(provider)}`), d = r.ok ? await r.json() : null;
        if (!d || !Array.isArray(d.models)) return { models: [], levels: [] };
        const v = { models: d.models.filter(m => m && m.value && !/^default( \(recommended\))?$/i.test(m.display_name || m.value)), levels: Array.isArray(d.thinking) ? d.thinking : [] };
        _lists.set(provider, v); return v;
    } catch { return { models: [], levels: [] }; }
}
/** What the members hold now, per kind: the team's provider, Everyone's model and thinking and the team's Mode for the workers; the Orchestrators' own where they have one. */
function _runsApplied() {
    const type = _eo('team-agent-type')?.value || 'claude', mode = _eo('team-permission-mode')?.value || 'default';
    return { worker: { provider: type, model: _everyone.model, thinking: _everyone.thinking, mode }, orch: { provider: _orch.provider || type, model: _orch.model, thinking: _orch.thinking ?? _everyone.thinking, mode: _orch.mode || mode } };
}
const _runsPending = () => Object.fromEntries(_KINDS.map(k => [k, Object.fromEntries(_FIELDS.map(f => [f, _eo(_RUNS[k][f])?.value || '']))]));
const _runsDirty = () => { if (_rsBusy || !_rsTouched) return false; const a = _runsApplied(), p = _runsPending(); return _KINDS.some(k => _FIELDS.some(f => p[k][f] !== '__own' && p[k][f] !== (a[k][f] || ''))); };
/** The CLIs a row's members will run (task #23401): a member on the row's provider follows it (the staged one while a Provider is staged); one set to another provider in Edit member keeps its own. */
function _rowTypes(kind, provider) {
    const applied = _runsApplied()[kind].provider, to = provider || applied;
    const ts = _kindRows(kind).map(r => { const t = getAgentConfig(r.dataset.acfId).agentType || applied; return t === applied || r.dataset.followsTeamType === '1' ? to : t; });
    return [...new Set(ts.length ? ts : [to])];
}
/** A row's Permission mode offers the modes every one of its CLIs takes (Codex has no Don't ask), in that CLI's own words when it is one CLI. A refill from the members keeps the Mode they hold listed; a staged Provider that lacks it falls to Default. */
function _fillRunModes(kind, types, held, staged) {
    const mode = _eo(_RUNS[kind].mode), src = _eo('team-permission-mode');
    if (!mode || !src) return;
    const opts = [...src.options].filter(o => (!staged && o.value === held) || types.every(t => modeOffered(t, o.value)));
    mode.replaceChildren(...opts.map(o => Object.assign(new Option(o.textContent, o.value), { title: types.length === 1 ? permissionDescription(types[0], o.value) : '' })));
    mode.value = opts.some(o => o.value === held) ? held : 'default';
}
/** A kind's Model and Thinking choices, with a value chosen where it is on the list: the models of the one CLI its members run (else the row's provider), and the thinking levels all its CLIs share. */
async function _fillRunLists(kind, provider, want, staged = false) {
    if (!staged) _rsBusy++; // a refill from the members is not a change; a Provider the person staged is one, and stays pending while its lists load
    const m = _eo(_RUNS[kind].model), t = _eo(_RUNS[kind].thinking), types = _rowTypes(kind, provider), from = types.length === 1 ? types[0] : provider;
    _fillRunModes(kind, types, want.mode ?? _eo(_RUNS[kind].mode)?.value ?? '', staged);
    try {
        if (![from, ...types].every(p => _lists.has(p))) for (const sel of [m, t]) if (sel) { sel.replaceChildren(new Option('Loading\u2026', '')); sel.disabled = true; sel.setAttribute('aria-busy', 'true'); } // the lists come from the server: the two selects say so while it answers
        const [{ models }, ...each] = await Promise.all([from, ...types].map(_listFor));
        const levels = each.map(x => x.levels).reduce((a, b) => a.filter(l => b.includes(l)));
        for (const sel of [m, t]) if (sel) { sel.disabled = false; sel.removeAttribute('aria-busy'); }
        if (!m || !t) return;
        m.replaceChildren(new Option('Default model', ''), ...models.map(x => new Option(x.display_name || x.value, x.value)));
        t.replaceChildren(new Option('Provider default', ''), ...levels.map(l => new Option(levelName(l), l)));
        m.value = [...m.options].some(o => o.value === want.model) ? want.model : ''; t.value = [...t.options].some(o => o.value === want.thinking) ? want.thinking : '';
    } finally { if (!staged) _rsBusy--; }
}
/** The eight selects show what the members hold (called as members change; staged edits stay until applied or discarded). */
function _fillRuns(force = false) {
    if (_rsFilled && !force && _runsDirty()) { _syncRunsPending(); return; }
    const a = _runsApplied(), types = _eo('team-agent-type'), typeLabel = o => o.textContent.replace(/ \(.*\)$/, '');
    _rsFilled = true; _rsTouched = false;
    for (const kind of _KINDS) {
        const prov = _eo(_RUNS[kind].provider);
        if (prov && types) { prov.replaceChildren(...[...types.options].map(o => new Option(typeLabel(o), o.value))); prov.value = a[kind].provider; }
        _fillRunLists(kind, a[kind].provider, a[kind]).then(_syncRunsPending);
    }
    _syncRunsPending();
}
/** Apply changes and Discard changes show only while something is staged; Next waits; the Bypass note shows while a Mode is Bypass. */
function _syncRunsPending() {
    const dirty = _runsDirty(), apply = _eo('team-runs-apply'), next = _eo('launch-team-next'), note = _eo('team-runs-note');
    if (apply) apply.hidden = !dirty;
    if (next) { next.disabled = (dirty || _rsApplying > 0) && currentTeamStep() === 'members'; if (dirty || _rsApplying > 0) next.title = 'Apply or discard the run-setting changes first'; else next.removeAttribute('title'); }
    if (note) note.hidden = !_KINDS.some(k => _eo(_RUNS[k].mode)?.value === 'bypassPermissions');
    if (dirty) { const st = _eo('team-runs-applied'); if (st) st.hidden = true; }
}
const _runsChange = el => {
    _rsTouched = true;
    if (el.dataset.what === 'provider') { const kind = el.dataset.kind; _fillRunLists(kind, el.value, { model: '', thinking: '' }, true).then(_syncRunsPending); } // the new provider's own lists, on their defaults
    _syncRunsPending();
};
/** Wait for a member form to list the value in its Model choices (a provider's list arrives after the provider changes), at most a few seconds. */
const _listed = (row, value) => new Promise(done => {
    const c = _eo(row.dataset.acfId), ok = () => !value || [...(_modelBox(row)?.options || [])].some(o => o.value === value);
    if (ok() || !c) return done();
    const end = () => { c.removeEventListener('acf-synced', on); clearTimeout(t); done(); }, on = () => { if (ok()) end(); }, t = setTimeout(end, 5000);
    c.addEventListener('acf-synced', on);
});
/** The Orchestrators' own provider: the Orchestrator members that follow the Orchestrators row (not set to another provider by hand) take it; a provider the team has already follows the team again. */
function _setOrchProvider(provider, was) {
    const teamType = _eo('team-agent-type')?.value || '';
    _orch.provider = provider === teamType ? '' : provider;
    for (const row of _kindRows('orch')) {
        const sel = _eo(row.dataset.acfId)?.querySelector('.acf-agent-type');
        if (!sel || (sel.value !== was && row.dataset.followsTeamType !== '1')) continue; // set to another provider by hand: it keeps its own
        if (sel.value !== provider) { sel.value = provider; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        row.dataset.followsTeamType = provider === teamType ? '1' : '';
    }
}
async function _applyRunSettings() {
    const want = _runsPending(), had = _runsApplied(), typeSel = _eo('team-agent-type'), { setThinking } = await importOnce('./model_picker.js');
    _rsBusy++; _rsApplying++; _syncRunsPending(); // Next waits while the values go onto the members
    try {
        if (typeSel && want.worker.provider !== had.worker.provider) { typeSel.value = want.worker.provider; typeSel.dispatchEvent(new Event('change', { bubbles: true })); } // the workers with no provider of their own follow the team's
        if (want.orch.provider !== (typeSel?.value || '') || _orch.provider !== (want.orch.provider === (typeSel?.value || '') ? '' : want.orch.provider)) _setOrchProvider(want.orch.provider, had.orch.provider);
        for (const kind of _KINDS) {
            const w = want[kind], h = had[kind], changedProvider = w.provider !== h.provider, rows = _kindRows(kind);
            if (w.model !== h.model || changedProvider) { await Promise.all(rows.filter(r => r.dataset.modelHand !== '1').map(r => _listed(r, w.model))); _setRunsModel(kind, w.model); }
            if (w.thinking !== h.thinking || changedProvider) {
                if (kind === 'orch') _orch.thinking = w.thinking; else _everyone.thinking = w.thinking;
                for (const r of rows) { const c = _eo(r.dataset.acfId); if (c && r.dataset.thinkingHand !== '1') setThinking(c, w.thinking === '' ? undefined : w.thinking); }
            }
            if (w.mode !== h.mode && !(await _setRunsMode(kind, w.mode))) { const sel = _eo(_RUNS[kind].mode); if (sel) sel.value = _runsApplied()[kind].mode; } // a Mode that was not confirmed stays as it was
        }
    } finally { _rsBusy--; _rsApplying--; }
    _syncTeamMembers(); _fillRuns(true);
    const st = _eo('team-runs-applied'); if (st) { st.textContent = 'Settings applied to members following these defaults.'; st.hidden = false; }
    _eo(_RUNS.orch.provider)?.focus();
}
function _discardRunSettings() { _fillRuns(true); _eo(_RUNS.orch.provider)?.focus(); }
function _setRunsModel(kind, value) {
    if (kind === 'orch') _orch.model = value || ''; else _everyone.model = value || '';
    for (const row of _kindRows(kind)) {
        if (row.dataset.modelHand === '1') continue; // set by hand: it keeps its own
        const s = _modelBox(row);
        if (!s || (value && ![...s.options].some(o => o.value === value))) continue;
        s.value = value || ''; s.dispatchEvent(new Event('change', { bubbles: true }));
    }
    _syncTeamMembers();
}
// A mode that turns the checks off needs a yes, as in Settings (settings_risks.js)
const _RISKY_MODES = {
    bypassPermissions: { label: 'Bypass permissions', text: 'Permission checks are off for {who}. They can run tools without asking.' },
    dontAsk: { label: "Don't ask", text: 'Permission questions are off for {who}. Tools that need permission are denied instead of asking.' },
};
async function _setRunsMode(kind, value) {
    const cur = kind === 'orch' ? _orch.mode : (_eo('team-permission-mode')?.value || 'default'), risky = _RISKY_MODES[value], pick = _eo(_RUNS[kind].mode);
    const who = kind === 'orch' ? 'the Orchestrators' : 'the workers';
    if (risky && cur !== value) { // ask first; Cancel puts the box back
        const back = () => { if (pick) { pick.value = cur; pick.focus(); } };
        if (pick) pick.value = cur;
        const { showConfirmModal } = await importOnce('./confirm_dialog.js');
        return new Promise(done => showConfirmModal(`Turn on ${risky.label} for ${who}?`, risky.text.replace('{who}', who), () => { if (pick) pick.value = value; _applyRunsMode(kind, value); pick?.focus(); done(true); }, () => { back(); done(false); }, { label: 'Turn on', danger: false }));
    }
    _applyRunsMode(kind, value);
    return true;
}
function _applyRunsMode(kind, value) {
    if (kind === 'orch') { _orch.mode = value || ''; _applyOrchMode(); _syncTeamMembers(); return; }
    const el = _eo('team-permission-mode');
    if (!el || !value || ![...el.options].some(o => o.value === value)) return;
    if (!_orch.mode) { _orch.mode = el.value; _applyOrchMode(); } // the Orchestrators row keeps the Mode the Orchestrators have: the Workers row sets only the workers
    el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); // the workers with no Mode of their own follow it
    _updatePermModeDescription?.(el);
    _syncTeamMembers();
}
/** A new Orchestrator row takes the Orchestrators row's Mode once; one that already has its own Mode (a saved template's, a pick) keeps it as set by hand. */
function _applyOrchNew() {
    const fresh = _kindRows('orch').filter(r => r.dataset.runsApplied !== '1');
    for (const r of fresh) { r.dataset.runsApplied = '1'; if (r.dataset.permissionExplicit === '1' || _eo(r.dataset.acfId)?.querySelector('.acf-permission-mode')?.dataset.pickedByPerson === '1') r.dataset.modeHand = '1'; }
    if (fresh.length && _orch.mode) _applyOrchMode(fresh);
}
/** The line under the two rows, in plain words: who runs on what, and who was set by hand (team_runs_summary.js). */
async function _syncRunsSummary() {
    const line = _eo('team-runs-summary'); if (!line) return;
    const { runsSummary } = await importOnce('./team_runs_summary.js');
    const server = _effectiveServer(launch.server), label = row => {
        const c = getAgentConfig(row.dataset.acfId), type = c.agentType || _eo('team-agent-type')?.value || 'claude', id = c.model || _settingsFor(server)['default_model_' + type] || '';
        return id ? modelName(type, id, server) : 'the default model';
    };
    line.textContent = runsSummary(teamRows().map(r => ({ kind: _kindOf(r), name: rowRole(r) || 'New member', hand: r.dataset.modelHand === '1', model: label(r) })));
    _syncRunsValues();
}
/** The closed Run settings' one line of current values (task #24302): provider, model and how the agents are asked, as the Orchestrators' row says; the Workers' too when they differ. */
function _syncRunsValues() {
    const out = _eo('team-runs-values'); if (!out) return;
    const word = id => { const sel = _eo(id); const o = sel && sel.selectedOptions && sel.selectedOptions[0]; return o ? o.textContent.trim() : ''; };
    const line = kind => [word(`team-set-${kind}-provider`), word(`team-set-${kind}-model`) || 'default model', word(`team-set-${kind}-mode`)].filter(Boolean).join(' \u00b7 ');
    const orch = line('orch'), workers = line('workers');
    out.textContent = !orch ? '' : workers && workers !== orch ? `Orchestrator: ${orch} \u00b7 Workers: ${workers}` : orch;
}

function _validateTeamName() {
    const input = document.getElementById("team-board-name");
    const hint = document.getElementById("team-board-name-hint");
    const form = teamForm();
    if (!input || !hint || !form) return true;
    const value = input.value.trim();
    hint.textContent = "";
    if (!value) { form.error('name', input.getAttribute('aria-invalid') === 'true' ? 'Team name is required' : ''); return false; } // an empty name that is flagged stays flagged: the dialog's open path re-checks the name after the board names load, and a Launch pressed meanwhile must keep its "required" (task #24343, a Windows flake)
    const problem = boardNameProblem(value); // a bad name is flagged on its field (aria-invalid), which marks its section in the list while the person is elsewhere
    form.error('name', problem);
    if (problem) return false;
    // A name in use is allowed (#3536): launching asks whether to join that board or start another.
    if (launch.existingTeamBoardNames.has(value.toLowerCase())) hint.textContent = "A team with this name exists. Launching asks whether to join it or start another.";
    return true;
}
window._validateTeamName = _validateTeamName;

let teamLaunchPending = false;
async function launchTeam() {
    if (teamLaunchPending) return;
    const fromInbox = document.body.getAttribute('data-nav-tab') === 'hub-inbox'; // the page under the dialog: a launch begun in the Inbox stays there (task #23419, walk 7 L7)
    const boardName = document.getElementById("team-board-name").value.trim();
    if (!boardName) {
        showToast("Team name is required", true);
        showTeamStep('team'); teamForm().validate({ focus: true });
        return;
    }
    if (!_validateTeamName()) {
        const problem = boardNameProblem(boardName) || "Team name must be unique";
        showToast(problem, true);
        showTeamStep('team'); markFieldInvalid(document.getElementById("team-board-name"), problem);
        return;
    }

    const workingDir = document.getElementById("launch-team-dir").value.trim();
    if (!workingDir) {
        showTeamStep('team'); markFieldInvalid(document.getElementById("launch-team-dir"), "Choose a folder for the team");
        return;
    }

    if (document.querySelector('#launch-step-team [data-blocks-launch]')) return; // tmux is missing: the line above Launch Team says so (#6046)
    const server = _effectiveServer(launch.server);
    if (_launchBlocked(server)) return;
    const agentType = document.getElementById("team-agent-type").value;
    const rawTeamPermMode = document.getElementById("team-permission-mode")?.value || 'default';
    const teamPermMode = agentType === 'codex' && rawTeamPermMode === 'default' ? 'acceptEdits' : rawTeamPermMode;

    // Build agent-native flags from the permission mode dropdown.
    const flags = _getPermissionFlagsForAgentMode(agentType, teamPermMode).split(/\s+/).filter(Boolean);

    // Collect agent definitions
    const rows = document.querySelectorAll("#team-agents-list .team-agent-row");
    const members = () => showTeamStep('members'); // the problem is in Members: open it
    if (rows.length === 0 || !hasOrchestrator()) {
        _membersPressed = true; members(); document.getElementById('team-add-orchestrator')?.focus(); _syncTeamGate(); // the press that cannot launch: the button that fixes it takes the focus and the one red line says what is missing
        return;
    }

    const agents = [];
    for (const row of rows) {
        const acfId = row.dataset.acfId;
        const config = acfId ? getAgentConfig(acfId) : {};
        if (!config.name) {
            showToast("Each member needs a role", true);
            members();
            return;
        }
        const agent = { name: config.name, prompt: config.prompt };
        const icon = row.querySelector(".team-agent-icon")?.value.trim() || "";
        if (icon) agent.icon = icon;
        if (config.capabilities) agent.capabilities = config.capabilities;
        if (config.agentType) agent.agent_type = config.agentType;
        if (config.model) agent.model = config.model;
        if (config.thinking) agent.thinking = config.thinking; // #4969
        try { const rs = row.dataset.reminders ? JSON.parse(row.dataset.reminders) : null; if (Array.isArray(rs) && rs.length) agent.reminders = rs; } catch { /* a role's reminders that cannot be read are left out */ }
        if (config.flags) agent.flags = config.flags.split(/\s+/).filter(Boolean);
        // A member whose mode is Default says so (#10362): its form sends no flag for Default, the same request as "nothing chosen", which starts in the saved default or Auto.
        const modeWasPicked = row.dataset.permissionExplicit === '1' || document.getElementById(acfId)?.querySelector('.acf-permission-mode')?.dataset.pickedByPerson === '1';
        if (config.permissionMode === 'default' && (modeWasPicked || teamPermMode === 'default') && !(config.flags && _hasPermFlag(config.flags))) agent.permission_mode = 'default';
        // A custom mode (#15950): the member's own pick, else the team's when it is for this member's CLI; named, and the server adds its flags.
        else if (!(config.flags && _hasPermFlag(config.flags))) {
            const own = String(config.permissionMode || '').startsWith('custom:') && modeWasPicked ? config.permissionMode : '';
            const team = !own && teamPermMode.startsWith('custom:') && !modeWasPicked ? teamPermMode : '';
            const pick = own || team, m = pick && customModeById(pick), type = config.agentType || agentType;
            if (m && String(m.agent_type).replace(/^(antigravity|gemini)$/, 'agy') === String(type).replace(/^(antigravity|gemini)$/, 'agy')) agent.permission_mode = pick;
        }
        const own = rowSkills(row);
        if (own.length) agent.skills = own; // this member's own skills, besides the team's (#18657; the server unions them)
        if ((agent.agent_type || agentType) === 'codex' && (!agent.permission_mode || agent.permission_mode === 'default') && (config.permissionMode || teamPermMode) === 'default' && !(config.flags && _hasPermFlag(config.flags))) { // only a Default somebody picked asks; a member in Auto (the team's shipped default, task #24470) keeps it
            delete agent.permission_mode;
            agent.flags = [...(agent.flags || []), ..._getPermissionFlagsForAgentMode('codex', 'acceptEdits').split(/\s+/).filter(Boolean)];
        }
        agents.push(agent);
    }

    const settings = readTeamLaunchSettings(); // step 3's tabs (#7407)
    if (settings.problem) { // the form has opened its tab and focused the field
        showTeamStep('start');
        showToast(settings.problem.text, true);
        return;
    }
    const goal = document.getElementById("team-goal")?.value.trim() || "";
    if (!goal) { // no first task (task #24302): the Orchestrator introduces itself and asks, as on first open (first_team.js)
        const lead = agents.find(a => isOrchestrator(a.name)), { GREETING } = await importOnce('./first_team.js').catch(() => ({}));
        if (lead && GREETING) lead.prompt = [lead.prompt, `The person who launched this team has not given it a task yet. Your first reply to them is exactly these two lines, with nothing before or after them:\n\n${GREETING.join('\n\n')}\n\nThen wait for their answer.`].filter(Boolean).join('\n\n');
    }
    const boardServer = document.getElementById("team-board-server").value.trim();
    const useWorktree = document.getElementById("launch-team-worktree")?.checked;
    const baseBranch = document.getElementById("launch-team-base-branch")?.value.trim();

    const payload = {
        board_name: boardName,
        working_dir: workingDir,
        agent_type: agentType,
        flags,
        agents,
    };
    const launchBtn = document.getElementById('launch-team-go');
    teamLaunchPending = true; // lock before the first await: a cold skills module is still launch preparation
    if (launchBtn) { launchBtn.disabled = true; launchBtn.textContent = 'Preparing launch…'; launchBtn.setAttribute('aria-busy', 'true'); }
    try {
        const teamSkills = (await importOnce('./launch_skills.js').catch(() => null))?.launchSkillIds('team-skills') || []; // the approved skills ticked for every member (#12104)
        if (teamSkills.length) payload.skills = teamSkills;
        if (boardServer) payload.board_server = boardServer;
        if (usesSuggestion(document.getElementById('launch-team-dir'))) payload.create_dir = true; // the folder Coral suggested: it makes it now (#11258)
        else if (document.getElementById('launch-team-dir')?.dataset.createNew === workingDir) payload.create_new_folder = true; // a new folder the person chose, which step 1 said Coral makes (#12833)
        if (!isHub() && trustTicked()) payload.trust_folder = true; // the person ticked: trust this existing folder for the agents (#11889)
        if (settings.working_mode) payload.working_mode = settings.working_mode; // the working mode, its guidance and the Additional instructions (#7407)
        if (settings.health_monitor === false) payload.health_monitor = false; // unticked on a new team (#14091); on is the default and is not sent
        if (settings.workers.length) payload.workers = settings.workers.map(w => ({ ...w, working_dir: workingDir })); // the Workers tab (task #25214): saved on the team before it starts; they work in the team's folder
        if (settings.roles_only) payload.roles_only = true; // off unless the Operator turned it on (their note on the mock)
        if (useWorktree) {
            payload.worktree = true;
            if (baseBranch) payload.base_branch = baseBranch;
        }

        const result = await _launchOn(server, "/api/sessions/launch-team", payload, undefined, { teamFailures: true, fields: { base_branch: document.getElementById('launch-team-base-branch') } });
        const missing = result && result.ok === false && Array.isArray(result.agents) && result.agents.length ? result.agents.find(a => a && /^directory not found/i.test(a.error || '')) : null;
        if (missing && result.agents.every(a => a && /^directory not found/i.test(a.error || ''))) { // every member stopped on the folder: it is said at the Folder field, on the step that has it, not in a list of members (#11336)
            const dirInput = document.getElementById('launch-team-dir');
            showTeamStep('team'); markFieldInvalid(dirInput, missing.error); offerCreateFolder(dirInput);
        } else if (result) {
            if (result.ok !== false) recordRecentDir(workingDir, server); // not for a team in which nobody started (#122)
            // Check for per-agent errors in the launched array
            const launched = result.agents || result.launched || [];
            const failed = launched.filter(a => a.error);
            if (failed.length > 0) showTeamLaunchFailures(failed, launched.length - failed.length, showSettingsModal);
            // What the person ticked and Coral did not do (a shared folder such as /tmp is refused by design): said in the server's own words, so the agents' trust cards are not a surprise (#12338)
            const tf = result.trust_folder;
            if (tf && typeof tf.refused === 'string' && tf.refused) showToast(`Trust this folder was not applied: ${tf.refused}`, true);
            else if (tf && tf.failed && typeof tf.failed === 'object') { const types = Object.keys(tf.failed).sort(); if (types.length) showToast(`Trust this folder was not applied for ${types.join(', ')}: ${types.map(k => String(tf.failed[k])).join('; ')}`, true); }
            // A CLI with no settings file yet (a first-time user: it is made when the CLI first runs) is normal, not an error: plain guidance, with no terminal in it (a phone has none) (#12532)
            if (tf && Array.isArray(tf.no_settings) && tf.no_settings.length) { const who = tf.no_settings.map(t => t.charAt(0).toUpperCase() + t.slice(1)).join(' and '); showToast(`${who} has no settings file on this computer yet, so Coral could not record trust for this folder. That is normal the first time. Each agent asks once: answer Yes on its card in the agent's chat, or in Needs you.`); }
            if (launched.length - failed.length > 0) {
                const wtNote = result.worktree_path ? ` in worktree ${result.worktree_path}` : '';
                showToast(`Launched team: ${launched.length - failed.length} ${launched.length - failed.length === 1 ? 'agent' : 'agents'} on "${boardName}"${_onServerSuffix(server)}${wtNote}`);
            }
            // A team in which nobody started (the server answered an error, #122): the dialog stays open, to fix the setup and launch again.
            if (result.ok !== false) {
                hideLaunchModal();
                if (launched.length - failed.length > 0) importOnce('./alerts_offer.js').then(m => m.offerAlertsAfterLaunch()).catch(() => {}); // the first agents are when alerts make sense: once per browser (#10068)
                setTimeout(() => { if (!isSignedOut()) loadLiveSessions(); }, 2000); // a signed-out page makes no /api request (#12472)
                const boardId = result.board_id || boardName; // the id the server made (a repeated name gets its own, "Create another"), not the label that was typed
                const seen = _refreshAfterLaunch(server, { boardName: boardId });
                // The team opens the way a single agent does (#5989): its board with the Team view beside it, and the goal, if one was typed, as the Operator's first message to the lead. On a remote this waits for the hub to see the team.
                if (launched.length - failed.length > 0) _openLaunchedTeam(server, boardId, goal, agents, seen, settings.board, settings.save_goal, { fromInbox, label: boardName });
            }
        }
    } catch (e) {
        showToast("Failed to launch team", true);
    } finally {
        teamLaunchPending = false;
        if (launchBtn) { launchBtn.disabled = false; launchBtn.textContent = 'Launch team'; launchBtn.removeAttribute('aria-busy'); }
    }
}
/** A first task's title: its first sentence (up to 80 characters), else its first 60 characters cut at a word with an ellipsis; the whole text is the body (#10279, Beta #10325). */
function firstTaskTitle(text) {
    const flat = String(text || '').trim().replace(/\s+/g, ' ');
    const sentence = /^.*?[.!?](?=\s|$)/.exec(flat);
    if (sentence && sentence[0].length <= 80) return sentence[0];
    if (flat.length <= 80) return flat;
    const cut = flat.slice(0, 60), at = cut.lastIndexOf(' ');
    return (at > 30 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?-]+$/, '') + '\u2026';
}

/** The first task as a task of the team, assigned to its lead (titled by its first sentence, the whole text the body), and, when asked, the team's goal with the task under it. A refusal is said in a toast and the board line still goes (#10007, #10279). */
async function addFirstTask(key, lead, goal, saveGoal = false) {
    const title = firstTaskTitle(goal);
    const makeGoal = async (required = false) => { // the first task is also the team's goal, and the task is listed under it (#10279)
        try {
            const g = await goalWrite(key, 'goal_create', 0, '/goals', 'POST', { title, ...(goal !== title ? { outcome: goal } : {}), subscriber_id: OPERATOR_ID }); // previewed first when the Hub asks for it (#13503)
            if (!g.ok) throw new Error(String(g.status));
            const id = Number((await g.json()).id) || null;
            if (id) showToast(required ? "This team requires a goal for every task, so your first task was saved as its goal: it is on the Goals tab." : "Your first task is saved as the team's goal: it is on the Goals tab."); // the Goals 1 that appears says where it came from (#10532); made though the switch was off, it says why (task #23419)
            return id;
        } catch { showToast('The team started, but its goal was not saved. Add it on the Goals tab.', true); return null; }
    };
    let goalId = saveGoal ? await makeGoal() : null;
    const send = async () => boardFetch(key, '/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body: goal, assigned_to: lead, created_by: 'Operator', ...(goalId ? { goal_id: goalId } : {}) }),
    });
    try {
        let r = await send();
        if (r.status === 400 && !goalId && await r.clone().json().then(j => j && j.code === 'goal_required', () => false)) {
            // The team requires a goal for every task (a planning-approval choice sets that) and the person did not ask to save this one as the goal: the goal is made after all, so the task is accepted (#20019)
            goalId = await makeGoal(true);
            if (goalId) r = await send();
        }
        if (!r.ok) throw new Error(String(r.status));
    } catch { showToast('The team started, but the first task was not added to its Tasks tab.', true); }
}
/** Open the launched team, and post the goal to its lead: the agent named Orchestrator, else the first member. The goal that could not be sent is left in the message box of the team page's Messages tab with a toast, to send again without launching the team twice. */
async function _openLaunchedTeam(server, boardName, goal, agents, seen, boardSettings = null, saveGoal = false, { fromInbox = false, label = '' } = {}) {
    const key = identityKey(server, boardName);
    const lead = (agents.find(a => isOrchestrator(a.name)) || agents[0]).name;
    const content = goal ? `@${lead} ${goal}` : '';
    let sent = !goal;
    try {
        await seen; // on a remote, until the hub lists the team (or the wait runs out: the post and the open are still tried)
        const unsaved = await applyTeamBoardSettings(key, boardSettings); // Require a goal, the health check's rules and the messaging switches, held until the board existed (#7407)
        if (unsaved) showToast(unsaved, true, undefined, { action: { label: 'Open Team settings', onClick: () => window.showTeamWorkingModeWorkspace?.(key) } });
        if (goal) {
            await addFirstTask(key, lead, goal, saveGoal); // the request is work on the Tasks tab as well as a line on the board (#10007)
            const r = await boardFetch(key, '/messages', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subscriber_id: OPERATOR_ID, as: 'Operator', content }),
            });
            sent = r.ok;
        }
    } catch { sent = false; }
    // Launched from the Inbox with its first task sent: the person stays where they started, and the team's questions and reviews arrive there; the team itself is one press away (task #23419, walk 7 L7).
    if (fromInbox && sent) {
        showToast(`${label || boardName} started. Its questions and reviews come here, to Needs you.`, false, undefined, { action: { label: 'Open team', onClick: () => importOnce('./team_page.js').then(m => m.openTeamPage(key, { tab: 'needs' })) } });
        return;
    }
    try {
        await loadLiveSessions();
        const { openTeamPage } = await importOnce('./team_page.js');
        await openTeamPage(key, { tab: sent ? 'needs' : 'messages' }); // sent: the Inbox, where the first approval arrives; failed: the Board, where the message box has the unsent text
    } catch { /* the toast and the row are still there */ }
    const input = document.getElementById('mb-post-input');
    if (!sent) {
        if (input && !input.value) { input.value = content; input.dispatchEvent(new Event('input', { bubbles: true })); }
        showToast('The team started, but the first task was not sent. It is in the message box: press Send to try again.', true);
    }
    // Sent: the page opens on Needs you, where the Board's input is hidden — focus the heading (#16732). Failed: the Board tab is showing and the message box has the unsent text — focus the input so the person can re-send. A touch screen always gets the heading, whose focus does not raise the on-screen keyboard over a page nobody has looked at yet (#10281, #10067).
    const isPhone = window.matchMedia?.('(pointer: coarse)').matches || isPhoneLayout(); // the phone layout counts as a phone whether or not the browser says coarse (#10589)
    const heading = document.getElementById('team-page-title');
    (sent || isPhone ? heading : input || heading)?.focus({ preventScroll: sent || isPhone });
}
window.launchTeam = launchTeam;

export { _applyRunSettings, _discardRunSettings, _runsChange, _openLaunchedTeam, _addTeamAgent, _applyACFPresetFor, _checkTeamGitDir, _initTeamForm, _loadExistingTeamBoards, _moveTeamAgent, _removeMemberFromDialog, _moveMemberFromDialog, _renderTeamTemplateSelector, _syncTemplateMenu, _removeTeamAgent, _undoTeamAgentRemoval, _syncTeamMembers, _pickTeamTemplate, _addOrchestrator, teamStepMove };
