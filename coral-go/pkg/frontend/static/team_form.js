/* The New team dialog's first step (Name and where it launches) is a settings_view in form mode (#8335), and so is its second, Members (#8476): the team's name, its folder (with the folder browser and the recent folders under it),
 * the address of another computer, and a git worktree with its base branch. The pieces other modules fill (the name's notice, Browse, the recent folders, the folder list) stay in the page
 * under their ids and are moved under their field (field.live); the fields keep their ids, so the rest of the dialog reads them as before. Step 3 is its own page (team_launch_settings.js). */
import { mountSettingsView } from './settings_view.js';
import { boardNameProblem } from './utils.js';
import { onBuilt } from './lazy_dom.js';
import { isHub } from './server_base.js';
import { state } from './state.js';

let _view = null;
const ASK_NOTE = "Each agent will ask before it uses this folder's own settings and tools.";

let _trustTimer = null, _trustGeneration = 0, _trustNote = '', _choicePath = '';
let _trustFor = ''; // the folder the person chose: the one folder the launch trusts for the agents (#11889; task #24302: the toggle is gone, choosing the folder is the trust)

/** A remembered folder is not consent. Reset every time the team form opens. */
export function resetFolderTrust() {
    clearTimeout(_trustTimer); _trustGeneration++; _trustFor = ''; _trustNote = ''; _choicePath = '';
    _view?.refresh();
}

/** Choosing the folder is the trust (task #24302, the Operator's mock v6: "Choosing the folder is the trust"): a project folder the person picks launches trusted, as the old toggle did when it was on, and a folder Coral makes is the
 * server's (create_dir). Only a person's own choice counts (a script, a link or a restored value gets none), set at once so a quick Launch carries it, and taken back if the server says the place is shared (the probe's refusal).
 * The probe also names settings and tools the folder carries itself, so the one line says they run with the agents. */
export function scheduleFolderTrust(event) {
    const d = document.getElementById('launch-team-dir'), dir = d?.value.trim();
    const chosen = !!dir && (event?.isTrusted || d.dataset.trustChosen === dir) && !usesSuggestion(d);
    if (d) delete d.dataset.trustChosen;
    if (dir && dir === _choicePath) return;
    _choicePath = '';
    clearTimeout(_trustTimer); const generation = ++_trustGeneration;
    _trustFor = ''; _trustNote = ''; _view?.refresh();
    if (!chosen || isHub() || d.dataset.dirServer) return;
    _choicePath = dir; // nothing is trusted until the probe has answered and found the folder clean (Security's MUST, task #24302)
    _trustTimer = setTimeout(async () => {
        const result = await probeTrust(dir);
        if (generation !== _trustGeneration || d.value.trim() !== dir) return;
        if (result?.refused) { _trustNote = String(result.refused); _view?.refresh(); return; } // a shared place such as /tmp: the server will not trust it, so nothing is sent, and the line says why
        const names = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json', '.codex/config.toml'];
        const checked = result?.checked === true && result.files && names.every(name => typeof result.files[name] === 'boolean');
        if (checked && !names.some(name => result.files[name])) _trustFor = dir; // the probe answered and found none of the four files: the choice is the trust
        else _trustNote = ASK_NOTE; // files found, or the probe failed or timed out: no trust, each agent asks for itself
        _view?.refresh();
    }, 400);
}

/** Trust ticked on a folder already in the field: the server refuses a shared place, so untick and say why before Launch (#17339 F5). */
const probeTrust = dir => fetch('/api/filesystem/trust-probe?path=' + encodeURIComponent(dir), { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => null);

/** True when the launch asks the server to trust the folder in the field now: the person chose it and the server did not refuse it (#11889). */
export function trustTicked() {
    const d = document.getElementById('launch-team-dir');
    return !!(d && !isHub() && _trustFor && d.value.trim() === _trustFor);
}

/** The line under the folder choice: what an agent may do there, and (when the folder has its own settings and tools) what happens to them. */
const trustLineText = () => 'Agents can run commands and change files in this folder.' + (_trustNote ? ' ' + _trustNote : '');


/** Ask the machine whether the suggested folder exists (a folder that is there already is not "made"). */
export async function syncSuggestionExists() {
    const d = document.getElementById('launch-team-dir');
    if (!d) return;
    const dir = d.value.trim();
    if (!usesSuggestion(d)) { delete d.dataset.exists; _view?.refresh(); return; }
    let exists = false;
    try { exists = (await fetch('/api/filesystem/list?path=' + encodeURIComponent(dir))).ok; } catch { /* unknown: the server decides */ }
    if (d.value.trim() !== dir) return; // the field changed while it was asked
    if (exists) d.dataset.exists = dir; else delete d.dataset.exists;
    _view?.refresh();
}

/** The form of step 1, once the dialog is built. */
export function teamForm() { return _view; }

function rowOf(id) { return document.getElementById(id)?.closest('.sv-row') || null; }

/** Show the other computer's address (the Machine is "Another computer's address..."). */
export function showTeamAddress(on) {
    const row = rowOf('team-board-server');
    if (row) row.hidden = !on;
}

/** Offer the worktree (the folder is a git repo on the target server); no repo, no worktree. */
export const worktreeLaunchOn = () => { const v = state.settings && state.settings.launch_in_worktree; return v === true || v === 'true' || v === 1 || v === '1'; }; // the experimental switch in Settings (#12746): off unless turned on
export function showTeamWorktree(on) {
    on = on && worktreeLaunchOn(); // not offered while the experimental setting is off, in a git repo or not
    const row = rowOf('launch-team-worktree');
    if (!row) return;
    row.hidden = !on;
    if (!on) _view?.set('worktree', false); // the base branch row follows the switch
    _view?.refresh();
}

let _members = null;

/** Show or hide the "Describe your team" box under the template row (the row of the form that holds it goes with it). */
export function showTeamDescribe(on) {
    const panel = document.getElementById('team-wizard-panel'), row = rowOf('team-wizard-panel');
    if (panel) panel.hidden = !on;
    if (row) row.hidden = !on;
    document.getElementById('team-describe')?.setAttribute('aria-expanded', on ? 'true' : 'false');
}

/** Step 2: the template, the bulk provider and the member list, as rows of a form. The pieces other modules fill (the template choices, the member rows, their menus) stay in the page under their ids and are moved into their row. */
function mountMembers(modal) {
    const host = modal.querySelector('#team-members-host'), parts = modal.querySelector('#team-members-parts');
    if (!host || !parts || _members) return;
    const take = sel => parts.querySelector(sel);
    const fields = [
        { key: 'template', type: 'custom', label: ' ', wide: true, render: slot => slot.append(take('.team-template-row')) }, // the heading with Describe your team beside it (a phone: under it; mock v5, task #23237)
        { key: 'describe', type: 'custom', label: ' ', wide: true, render: slot => slot.append(take('#team-wizard-panel')) }, // "Describe your team" opens here, under the heading, not in a second dialog
        { key: 'picks', type: 'custom', label: ' ', wide: true, render: slot => slot.append(take('#team-template-picks')) },
        { key: 'runpanel', type: 'custom', label: ' ', wide: true, render: slot => slot.append(take('#team-runs-panel')) }, // Run settings: one bordered panel, the Orchestrator and the Workers a row each, Apply changes and the note inside it (mock v5, task #23238)
        { key: 'members', type: 'custom', label: 'Members', wide: true, render: slot => { slot.append(take('#team-agents-count'), take('.team-agents-container')); } },
    ];
    _members = mountSettingsView(host, { mode: 'form', fields });
    { const row = document.getElementById('team-agents-count')?.closest('.sv-row'); if (row) for (const c of row.children) if (!c.contains(document.getElementById('team-agents-count')) && !c.classList.contains('sv-error')) c.classList.add('sr-only'); } // the count is the line ("3 members"): the label above it is for screen readers only (task #24327)
    for (const [id, cls] of [['team-template-picks', 'team-row-cards'], ['team-runs-panel', 'team-row-runs']]) modal.querySelector('#' + id)?.closest('.sv-row')?.classList.add(cls); // the rows around the cards and the panel keep to the mock's spacing (team_template_tiles.css)
    showTeamDescribe(false);
}

function mount(modal) {
    const host = modal.querySelector('#team-form-host');
    if (!host || _view) return;
    const root = host.dataset.coralRoot || '';
    const fields = [
        { key: 'name', type: 'text', id: 'team-board-name', label: 'Team name', required: true, requiredMessage: 'Team name is required', messageAsIs: true, placeholder: 'e.g. auth-feature, sprint-42',
            help: "A team is a group of agents working on one board. Letters, digits, - and _.", attrs: { maxlength: '64' }, live: ['team-board-name-hint'],
            validate: v => boardNameProblem(String(v || '').trim()), setup: e => e.setAttribute('data-on-input', 'm-validate-team-name') },
        // Where the team works (task #24302): two choices, not a path field. The field below keeps the folder (its id is what the rest of the dialog reads); its row shows only a problem.
        { key: 'where', type: 'custom', wide: true, label: ' ', render: slot => { slot.id = 'team-where-slot'; } }, // team_dialogs.js (loaded with the dialog, off the start path) draws the choice here (team_folder_choice.js)
        { key: 'dir', type: 'path', id: 'launch-team-dir', label: 'Folder for this team', required: true, requiredMessage: 'Choose a folder for the team', messageAsIs: true, placeholder: 'Choose a folder', attrs: { 'data-coral-root': root },
            live: [{ id: 'launch-team-dir-new', describes: true }, { id: 'launch-team-dir-shared', describes: true }] },
        // One plain line (task #24302): choosing the folder is the trust; what an agent may do there. A folder with settings and tools of its own says what happens to them.
        { key: 'trustLine', type: 'custom', wide: true, label: ' ', render: slot => { const p = document.createElement('p'); p.id = 'launch-team-trust-line'; p.className = 'sv-help'; p.textContent = trustLineText(); slot.append(p); },
            visibleWhen: () => { const p = document.getElementById('launch-team-trust-line'); if (p) p.textContent = trustLineText(); return !!document.getElementById('launch-team-dir')?.value.trim(); } },
        { key: 'server', type: 'text', id: 'team-board-server', label: "Another computer's address", placeholder: 'e.g. http://remote-computer:8420' },
        { key: 'worktree', type: 'toggle', id: 'launch-team-worktree', label: 'Launch in a git worktree', default: false, help: 'The team works on its own branch in an isolated copy of the repository.' },
        { key: 'base', type: 'text', id: 'launch-team-base-branch', label: 'Base branch', placeholder: "the repo's current branch", visibleWhen: v => !!v.worktree },
    ];
    _view = mountSettingsView(host, { mode: 'form', fields });
    { const row = rowOf('launch-team-dir'); if (row) { row.classList.add('team-dir-row'); for (const c of row.children) if (!c.classList.contains('sv-error')) c.classList.add('sr-only'); } }
    const server = document.getElementById('team-board-server'); if (server) server.disabled = true; // the machine's own entry reveals it (launch_dialog.js _syncTeamAddress)
    showTeamAddress(false);
    showTeamWorktree(false);
}

onBuilt('launch-modal', mount);
onBuilt('launch-modal', mountMembers);

/** True when the field still holds the folder this module suggested: only then is create_dir sent. */
export function usesSuggestion(input) {
    return !!(input && input.dataset.suggested && input.value.trim() === input.dataset.suggested);
}
