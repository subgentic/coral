/* Moved out of modals.js as it was (#4684): The pieces every launch dialog shares: the launch steps, the working-directory resets, the 'cannot launch here' check, the request to the server (with its CLI-not-found and invalid-field outcomes), and what a launch refreshes and says. No behaviour change. */
import { isPhoneLayout, isPhoneBar } from './phone_layout.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { showToast, escapeHtml } from './utils.js';
import { registerDialog } from './modal_chrome.js';
import { blockedReason } from './hub_access.js';
import { loadLiveSessions } from './api.js';
import { isHub, normServer, LOCAL_SERVER, noteBoardLabels } from './server_base.js';
import { chooseBoard, retryPayload, isBoardNameExists } from './board_choice.js';
import { isHomeFolderAsk, askHomeFolder } from './home_folder_ask.js';
import { serverLabel, launchBlockReason, postLaunch as rawPostLaunch, waitForLaunched } from './launch_server.js';
const { launchFlags } = await importOnce('./launch_flags.js');
const { launch } = await importOnce('./launch_state.js');
const { _loadServerSettings } = await importOnce('./launch_models.js');
const { _showCLINotFoundModal } = await importOnce('./cli_dialogs.js');
const { revealField } = await importOnce('./section_dialog.js');
const { offerCreateFolder } = await importOnce('./folder_suggestion.js');

function _syncMobileLaunchSections(step) {
    const isMobile = isPhoneLayout();
    const root = step ? document.getElementById(`launch-step-${step}`) : document.getElementById("launch-modal");
    if (!root) return;
    root.querySelectorAll(".mobile-launch-section").forEach(section => {
        section.open = !isMobile;
    });
}

/** New Agent's three steps (#7391, UI/UX's v4): the folder (and the machine), the persona, the agent. `data-stage` on the step says which one, and CSS shows what belongs to it; the machine row above the dialog is only for the first. */
export const LAUNCH_STAGES = ['folder', 'persona', 'agent'];
/** The stages this dialog goes through: Add agent (#7778) knows the folder, so it starts at the persona and has two steps. */
export const launchStages = () => ((launch.addTo && launch.addTo.skipFolder) || launch.member ? LAUNCH_STAGES.slice(1) : LAUNCH_STAGES); // a member has no folder of its own either (#7861)
const STAGE_NAMES = { folder: 'Where it launches', persona: 'Persona', agent: 'The agent' };
export function setLaunchStage(stage) {
    const stages = launchStages();
    if (!stages.includes(stage)) stage = stages[0];
    const step = document.getElementById("launch-step-agent");
    if (!step) return;
    step.dataset.stage = stage;
    const modal = document.getElementById("launch-modal");
    if (modal) { modal.setAttribute('data-agent-stage', stage); modal.toggleAttribute('data-all-optional', stage === 'persona' && !launch.member); }
    const n = stages.indexOf(stage) + 1, total = stages.length;
    const allOptional = stage === 'persona' && !launch.member; // a member's role is required: its step is not "all optional"
    const memberRole = (document.getElementById('launch-agent-name-input')?.value || '').trim() || 'The member'; // the settings step names the member, not "The agent" (#16638)
    const sub = launch.member ? (stage === 'agent' ? memberRole : STAGE_NAMES[stage]) : `Step ${n} of ${total}: ${STAGE_NAMES[stage]}${allOptional ? ', all optional' : ''}`; // a member dialog is one step of the team wizard (3 steps): it names its page and never counts its own two (#15143) // the folder is said once, in the footer's recap (#10835)
    const subEl = document.getElementById("launch-stage-sub");
    if (subEl) subEl.textContent = sub;
    const arrow = step.querySelector('.launch-back-btn'); if (arrow) arrow.style.display = launch.member ? 'none' : ''; if (arrow) arrow.toggleAttribute('data-step-back', n > 1); /* Add agent to a team on a phone: the arrow is its one way back from step 2 on (no chooser behind step 1) */ if (arrow) arrow.setAttribute('aria-label', !isPhoneBar() ? 'Back to the choices' : n > 1 ? `Back to ${STAGE_NAMES[stages[n - 2]]}` : 'Close New agent'); // under 640 px the arrow goes back one step and closes on the first (task #26287) // display-ok: a member's ways back are Back (a step) and Cancel (the team form): the header arrow is a third (#16553)
    const back = document.getElementById("launch-agent-back"), next = document.getElementById("launch-agent-next"), go = document.getElementById("launch-agent-go"), save = document.getElementById("launch-agent-save");
    if (back) back.hidden = stage === stages[0];
    if (next) { next.hidden = stage === 'agent'; next.textContent = stages[n] === 'agent' && !launch.member ? 'Choose model' : 'Next'; } // the button that opens the agent step names it (Operator, v2.0.69 trial); n is this stage's place counted from 1, so stages[n] is the next one
    if (go) go.hidden = !!launch.member || !(stage === 'agent' || launchFlags.launchFromAnyStep); // a member is saved into the team form, not launched (#7861)
    if (save) save.hidden = !launch.member || stage !== 'agent';
    const rm = document.getElementById("launch-agent-remove");
    if (rm) { rm.hidden = !launch.member?.row || stage !== 'agent'; rm.style.visibility = String(launch.member?.value?.name || '').trim().toLowerCase() === 'orchestrator' ? 'hidden' : ''; } // Edit member only; the Orchestrator is not removed (#10836), but its slot stays (hidden, out of the Tab order) so Save member never changes places with Remove from team (walk 10 H4)
    const mvBox = document.getElementById('launch-member-move'); if (mvBox) mvBox.hidden = !launch.member?.row || stage !== 'agent'; // a single-pointer way to reorder besides dragging and Alt+Arrow, for touch (#10868): in the dialog's header, not its footer (#16361)
    const recap = document.getElementById("launch-recap");
    if (recap) recap.hidden = stage !== 'agent' || !!launch.member; // the start command is for the model step only (#18082 item 3, #18568)
    const live = document.getElementById("launch-stage-live");
    if (live) live.textContent = '';
    return sub;
}
/** The old name for "go to the agent's sections (true) or back to the folder (false)": a field that needs a section revealed opens step 3 (a rejected board name, a flag). */
export function setLaunchMore(open) { setLaunchStage(open ? 'agent' : 'folder'); }
// A field that is about to take the focus (a rejected board name, say) opens step 3 when it sits inside (section_dialog.js revealField).
document.addEventListener("sd-more-open", e => { if (e.target.closest && e.target.closest("#launch-step-agent")) setLaunchStage('agent'); });

function _showLaunchStep(step) {
    document.getElementById("launch-modal")?.setAttribute('aria-labelledby', step === 'agent' ? 'launch-agent-title-text' : step === 'team' ? 'launch-team-title-text' : 'launch-title'); // the three steps are "New agent" or "New team"; the chooser keeps its own title
    if (step !== 'team') document.getElementById("launch-modal")?.removeAttribute('data-team-stage');
    document.getElementById("launch-step-chooser").style.display = step === "chooser" ? "flex" : "none";
    document.getElementById("launch-step-agent").style.display = step === "agent" ? "flex" : "none";
    document.getElementById("launch-step-terminal").style.display = step === "terminal" ? "flex" : "none";
    document.getElementById("launch-step-team").style.display = step === "team" ? "flex" : "none";
    // Widen the modal for multi-column layouts
    const content = document.querySelector("#launch-modal .modal-content");
    if (content) {
        // New Agent and Agent Team are sectioned dialogs (#4950, section_dialog.js): the Settings shell's size; the chooser and the terminal form keep the narrow one.
        const sectioned = step === "agent" || step === "team";
        content.classList.toggle("sd-modal-content", sectioned);
        content.classList.toggle("launch-choosing", step === "chooser"); // four choices in a row (#3630)
        content.classList.toggle("launch-wizard-content", step === "agent" || step === "team"); // one size for every step and tab of New Agent and New team (#7391, #7407)
        content.classList.toggle("launch-team-content", step === "team" || !!launch.member); // the team dialog is 720 high, New Agent 640 (UI/UX); a member keeps the team's size, it is the team form's own step (#7861)
    }
    _syncMobileLaunchSections(step);
}

/**
 * Point working-directory inputs at `server`. A path is only meaningful on the
 * machine it was typed for, so a remote never inherits the hub's directory:
 * the field becomes the remote's default_working_dir or empty (Browse starts at
 * the remote's home). Local restores the hub's default / coral root.
 */
function _resetDirInputs(ids, server, settings, { switching = false } = {}) {
    const remote = server !== LOCAL_SERVER;
    for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        clearFieldInvalid(el); // a reset value is not the rejected one
        if (el.dataset.localPlaceholder === undefined) el.dataset.localPlaceholder = el.placeholder || '';
        if (remote) {
            el.value = settings.default_working_dir || '';
            el.placeholder = `Path on ${serverLabel(server, state.servers)} (use Browse)`;
            el.dataset.dirServer = server;
        } else {
            // A field last filled for a remote must not keep that remote's path.
            const wasRemote = !!el.dataset.dirServer;
            delete el.dataset.dirServer;
            el.placeholder = el.dataset.localPlaceholder;
            if (settings.default_working_dir) el.value = settings.default_working_dir;
            else if (switching || wasRemote) el.value = id === 'launch-dir' ? '' : el.dataset.coralRoot || ''; // New Agent never starts on the home folder: the person chooses (#5990)
        }
    }
}

/** Toast and return true when `server` cannot be launched on. */
function _launchBlocked(server) {
    const why = launchBlockReason(server, isHub(), state.servers) || blockedReason(server, 'launch');
    if (why) showToast(why, true);
    return !!why;
}

async function postLaunch(server, path, payload) {
    const snapshot = structuredClone(payload);
    let result = await rawPostLaunch(server, path, snapshot);
    if (result.status === 409 && result.data?.code === 'launch_disclosure_required') {
        const { confirmLaunchDisclosure } = await importOnce('./launch_disclosure.js');
        if (!(await confirmLaunchDisclosure(server, result.data.disclosure, snapshot))) return { ok: false, cancelled: true, status: 0, data: {} };
        result = await rawPostLaunch(server, path, snapshot);
    }
    return result;
}

/**
 * Send a launch to `server` and surface the outcome. Returns the response data
 * on success, or null after showing the error. Never falls back to another
 * server.
 */
export async function _launchOn(server, path, payload, agentType, { dirInput = null, teamFailures = false, retry = null, fields = null, nameInput = null } = {}) { // exported for board_ids_browser
    let sent = payload; // the request as the person has shaped it so far: the board they chose is kept when the home-folder question comes after (#13425, UI Reviewer's MUST)
    let res = await postLaunch(server, path, { ...sent, home_folder_ask: true }); // this page can answer the home-folder question (#13425)
    // A board of that name exists (#3536): the person chooses to join it or start another.
    if (!res.ok && isBoardNameExists(res)) {
        // The boards of that name are known now: the list can tell them apart (keyLabel's short id).
        noteBoardLabels(res.data.candidates, 'board_id', server);
        const pick = await chooseBoard(res.data, payload.board_name || '');
        const retry = retryPayload(payload, pick);
        if (!retry) return null; // cancelled: nothing launched
        sent = retry;
        res = await postLaunch(server, path, { ...sent, home_folder_ask: true });
    }
    // The home folder itself (#13425): the person is asked once; Launch anyway sends the same launch with confirm_home_folder.
    if (!res.ok && isHomeFolderAsk(res.status, res.data)) {
        if (!(await askHomeFolder('Launch', res.data.message))) return null; // Pick a folder: nothing launched, the dialog stays for the change
        res = await postLaunch(server, path, { ...sent, home_folder_ask: true, confirm_home_folder: true });
    }
    if (res.cancelled) return null;
    if (!res.ok && res.status === 409 && res.data && res.data.code === 'name_archived') return (await importOnce('./launch_name_choice.js')).nameArchivedChoice(res.data, server, nameInput);
    if (res.ok && res.data && res.data.board_id) noteBoardLabels([res.data], 'board_id', server); // the board it joined or started
    // A team in which no member started (#122): the answer carries each member's error. A caller that shows them per member (the team dialog, the
    // template launcher) takes the answer as it is (data.ok is false) instead of one toast of the joined text.
    if (!res.ok && teamFailures && res.data && res.data.code === 'team_launch_failed' && Array.isArray(res.data.agents)) return res.data;
    // A field the server names that the dialog has (base_branch): said under that field, as an alert, with its disclosure opened and the field focused, not in a toast that goes in five seconds (#6707).
    const named = !res.ok && fields && res.data && typeof res.data.field === 'string' ? fields[res.data.field] : null;
    if (named) { markFieldInvalid(named, res.error, { alert: true }); return null; }
    if (!res.ok) {
        if (agentType && res.error.includes('not found') && res.error.includes('CLI')) _showCLINotFoundModal(agentType, server, { retry }); // retry: the caller's own launch, run when Check again finds the CLI (none: the dialog says to press Launch again)
        else if (!(dirInput && res.data && res.data.field === 'working_dir')) showToast(res.error, true); // a folder the server refused is said under the folder field, not in a toast that goes in five seconds (#16351)
        if (dirInput && res.data && res.data.field === 'working_dir') { if (document.getElementById('launch-step-agent')?.contains(dirInput)) setLaunchStage('folder'); markFieldInvalid(dirInput, res.error); if (/^directory not found/i.test(res.error)) offerCreateFolder(dirInput); } // the Folder field is on screen when it is the one that is wrong (#16351)
        return null;
    }
    return res.data;
}

/** The dialog for a team launch in which some or all members failed: each member's error, and a button to Settings (CLI paths).
 *  failed: the members' {name, error} entries; started: how many started; openSettings: what the button runs. */
export function showTeamLaunchFailures(failed, started, openSettings) {
    // The CLI-paths button is for a failure a path can fix (a CLI not found); a terminal Coral typed nothing into is not one (#25906).
    const cliFailure = failed.some(a => /not found|no such file|not recognized|\bCLI\b|executable/i.test(String(a.error || '')));
    const failList = failed.map(a => `<li><strong>${escapeHtml(a.name)}</strong>: ${escapeHtml(a.error)}</li>`).join('');
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.style.display = 'flex'; // display-ok: a script-built dialog is shown as the flex container the .modal rule centres; registerDialog removes it on close
    modal.innerHTML = `
        <div class="modal-content dlg-form">
            <h3>Team Launch — ${failed.length} agent${failed.length > 1 ? 's' : ''} failed</h3>
            <p style="color:var(--text-secondary);font-size:var(--fs-md);margin:8px 0">${started} launched successfully, ${failed.length} failed:</p>
            <ul style="color:var(--error);font-size:var(--fs-md);line-height:var(--lh-body);margin:8px 0 16px;padding-left:20px">${failList}</ul>
            <div class="modal-actions">
                ${cliFailure ? '<button class="btn" data-action="settings">Set CLI paths</button>' : ''}
                <button class="btn btn-primary" data-action="close">OK</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    const close = registerDialog(modal);
    modal.addEventListener('click', (e) => {
        if (e.target.dataset?.action === 'close') close();
        if (e.target.dataset?.action === 'settings') { close(); openSettings(); }
    });
}

/** The words shown under a rejected field: what is wrong and what to do next (UI audit #5589, finding 25). */
function inlineProblem(input, message) {
    const dir = /^launch-(terminal-)?dir$|^launch-team-dir$/.test(input.id || '');
    if (message === 'Choose a folder for the team') return 'Choose a folder: type a path, or use Browse.';
    if (message === 'Working directory is required') return 'Choose a working directory: type a path, or use Browse.';
    if (message === 'Choose a folder') return 'Choose a folder: type a path, or use Browse.';
    if (message === 'Team name is required') return "Type a name for the team, for example auth-feature. Letters, digits, '-' and '_' only.";
    if (message === 'Agent name is required') return 'Type a name for the agent.';
    if (dir && /^directory not found/i.test(message)) return `${message.replace(/^directory not found/i, 'Folder not found').replace(/[.\s]+$/, '')}. Pick one with Browse.`;
    if (dir) return message.charAt(0).toUpperCase() + message.slice(1); // a folder problem that Browse cannot fix (too long, a network path): just the words, capitalised
    return message;
}

/** Mark a form field the server rejected: aria-invalid, a red outline, the reason as its title
 *  and as a line under the field (with what to do next, tied to it by aria-describedby), focused.
 *  The toast still says it; the line stays until it is fixed. Cleared by the next edit, typed or
 *  set by Browse ('change'), and when the dialog closes or its fields reset (#3152). */
 function markFieldInvalid(input, message, { alert = false } = {}) {
    clearFieldInvalid(input);
    const previousTitle = input.title;
    const previousDescribedBy = input.getAttribute('aria-describedby');
    const line = document.createElement('p');
    line.className = 'field-error';
    if (alert) line.setAttribute('role', 'alert'); // a line that appears is said once, instead of the toast it replaces
    line.id = `${input.id || 'field'}-error`;
    line.textContent = inlineProblem(input, message);
    (input.closest('label') || input.closest('.dir-input-row') || input).insertAdjacentElement('afterend', line); // after the label, not inside it: inside, the words became part of the field's name
    input.setAttribute('aria-describedby', previousDescribedBy ? `${previousDescribedBy} ${line.id}` : line.id);
    input.setAttribute('aria-invalid', 'true');
    input.classList.add('input-invalid');
    input.title = message;
    revealField(input); // a field in a section that is not open: its section opens first, so the focus lands
    const disclosure = input.closest('details'); if (disclosure && !disclosure.open) disclosure.open = true; // a field behind a native disclosure (More options): it opens too
    input.focus();
    const clear = () => clearFieldInvalid(input);
    input._clearInvalid = () => {
        input.removeEventListener('input', clear);
        input.removeEventListener('change', clear);
        input.removeAttribute('aria-invalid');
        input.classList.remove('input-invalid');
        input.title = previousTitle;
        if (previousDescribedBy === null) input.removeAttribute('aria-describedby'); else input.setAttribute('aria-describedby', previousDescribedBy);
        line.remove();
    };
    input.addEventListener('input', clear);
    input.addEventListener('change', clear);
}

/** Undo markFieldInvalid, if the field is marked. */
 function clearFieldInvalid(input) {
    if (input && input._clearInvalid) {
        const undo = input._clearInvalid;
        input._clearInvalid = null;
        undo();
    }
}

/** Refresh the agent list after a launch; on a remote wait for the hub poller to see the new agent. Returns a promise of whether it was seen. */
function _refreshAfterLaunch(server, target) {
    if (normServer(server) === LOCAL_SERVER) return Promise.resolve(true);
    return waitForLaunched(server, target, loadLiveSessions); // resolves once the new agent shows (true) or the schedule runs out
}

export function hideLaunchModal() {
    if (launch.member && typeof window.cancelTeamMember === 'function') { window.cancelTeamMember(); return; } // Escape and Cancel on a member go back to the team form, not out of the dialog (#7861)
    document.getElementById("launch-modal").style.display = "none";
    launch.addTo = null; // Add agent's preset ends with the dialog (#7778)
    document.getElementById("launch-modal").removeAttribute('data-add-to');
    document.getElementById("launch-modal").removeAttribute('data-member');
    document.dispatchEvent(new CustomEvent('launch-modal-hidden')); // the team form's step 3 panes are drawn when it opens and gone when it closes (team_launch_settings.js)
    for (const id of ['launch-dir', 'launch-terminal-dir', 'launch-team-base-branch']) clearFieldInvalid(document.getElementById(id));
}

/** " on <server label>" for remotes, "" for local. */
function _onServerSuffix(server) {
    return normServer(server) === LOCAL_SERVER ? '' : ` on ${serverLabel(server, state.servers)}`;
}

/** Run `fn` once the target server's settings are available (immediately for local; on failure fn still runs with defaults). */
function _withServerSettings(server, fn) {
    if (normServer(server) === LOCAL_SERVER) { fn(); return; }
    _loadServerSettings(server).catch(() => null).then(fn);
}

export { markFieldInvalid, _launchBlocked, _onServerSuffix, _refreshAfterLaunch, _resetDirInputs, _showLaunchStep, _syncMobileLaunchSections, _withServerSettings };
