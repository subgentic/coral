import { copyText } from './utils.js';
import { importOnce } from './import_once.js';
/* Modal management: launch and settings dialogs */

import { registerActions, tokenOf, textOf } from './actions.js';
import { ensureBuilt } from './lazy_dom.js';

// The Launch and Settings dialogs are built from their templates when this module loads, which is their first use
// (#4500): everything below finds them in the page. Settings' load-time writers (settings_core.js and others) find nothing
// until then, and showSettingsModal fills every field as it opens.
ensureBuilt('launch-modal');
ensureBuilt('settings-modal');
const { _togglePermChip, _togglePermissions } = await importOnce('./agent_config_form.js');
const settingsDialog = await importOnce('./settings_dialog.js');
const flagShortcuts = await importOnce('./flag_shortcuts.js');
const launchCore = await importOnce('./launch_core.js');
const teamDialogs = await importOnce('./team_dialogs.js');
const personaIo = await importOnce('./persona_io.js');
const boardLaunches = await importOnce('./board_launches.js');
const launchDialog = await importOnce('./launch_dialog.js');
const { _applyACFPresetFor } = teamDialogs;
const { toggleMenu } = await importOnce('./menu_button.js');
await importOnce('./team_wizard.js'); // loads the wizard and its window hooks (#5174)
const { _selectAgentPreset } = personaIo;
export const { showLaunchModal, launchSession } = launchDialog;
export const { showAddAgentToBoard, launchTerminalToBoard, launchDefaultAgent, showAddStandaloneAgent, launchStandaloneTerminal } = boardLaunches;
export const { exportPersonas, importPersonas, exportTeamTemplates, exportTeamTemplate, importTeamTemplates } = personaIo;
export const { _launchOn, hideLaunchModal } = launchCore; // _launchOn is exported for board_ids_browser
export const { toggleFlag } = flagShortcuts;
export const { showSettingsModal, hideSettingsModal, applySettings } = settingsDialog;
// Kept on modals.js's surface (app.js and others import them from here).
export { loadSettings, applyTheme } from './settings_core.js';


// ── Mobile Connect Modal ─────────────────────────────────────────────────

// The mobile QR dialog loads on first use (#3140).
window._showMobileConnectModal = (...args) => importOnce('./mobile_connect.js', 'the mobile connect dialog').then(m => m.showMobileConnectModal(...args), () => {});
window._hideMobileConnectModal = (...args) => importOnce('./mobile_connect.js').then(m => m.hideMobileConnectModal(...args), () => {});

// The dialogs' generated markup (#3645): data-on-* names, never code. Values are checked; a bad
// one does nothing. (The job dialog's own flag buttons and agent select register in app.js: they
// exist before this module loads.)
const teamRow = el => el.closest('.team-agent-row');
registerActions({
    'info-copy': async el => {
        const cmd = textOf(el.dataset.cmd, 8192);
        if (!cmd) return;
        el.textContent = await copyText(cmd) ? 'Copied' : 'Copy failed';
        setTimeout(() => { el.textContent = 'Copy'; }, 1500);
    },
    'preset-pick': el => {
        if (el.value === '__custom__') return; // Custom is what an Edit member already is: choosing it changes nothing (#10314)
        if (el.dataset.keep && el.dataset.kind === 'agent') { _selectAgentPreset(el.value === '__blank__' ? '' : (textOf(el.value) || '')); return; } // New Agent's persona select keeps showing the choice, Blank included (#7391)
        const v = textOf(el.value);
        if (v && el.dataset.kind === 'agent') _selectAgentPreset(v);
        else if (v && el.dataset.kind === 'acf') { const t = tokenOf(el.dataset.target); if (t) _applyACFPresetFor(t, v); }
        el.value = '';
    },
    'perm-chip-toggle': el => _togglePermChip(el),
    'perm-mode-describe': el => window._updatePermModeDescription(el),
    'perms-toggle': el => { const t = tokenOf(el.dataset.target); if (t) _togglePermissions(t); },
    'team-agent-edit': (el, event) => { event.stopPropagation(); const r = teamRow(el); if (r) window.showTeamAgentModal(r); },
    'team-agent-move': el => { if (el.dataset.dir === 'up' || el.dataset.dir === 'down') teamDialogs._moveMemberFromDialog(el.dataset.dir === 'up' ? -1 : 1); }, // Move up / Move down in the Edit member dialog (#10868)
    'team-agent-remove': () => teamDialogs._removeMemberFromDialog(), // Remove from team, in the Edit member dialog (#10836)
    'team-member-role': () => window._launchStage('persona'), // Change role, in the Edit member dialog (task #23419, walk 7 S2): the role and prompt page, which only Back reached
    'team-agent-delete': (el, event) => { event.stopPropagation(); teamDialogs._removeTeamAgent(teamRow(el)); }, // the trash beside Edit (task #26025): removed at once, Undo in the line above the list
    'team-agent-undo': () => teamDialogs._undoTeamAgentRemoval(),
    'team-step-next': () => teamDialogs.teamStepMove(1),
    'team-step-back': () => teamDialogs.teamStepMove(-1),
    'team-menu': el => { if (el.id === 'team-template-more') teamDialogs._syncTemplateMenu(); toggleMenu(el); }, // More (templates) and a member's actions (#7407); the template's Export is for a saved one only (#10366)
    'team-template-filter': el => teamDialogs._renderTeamTemplateSelector(textOf(el.value, 200) || ''), // textOf('') is null: an emptied search lists every template again (#6411)
    'team-template-select': el => teamDialogs._pickTeamTemplate(textOf(el.value, 200) || ''), // textOf('') is null: Blank team
    'team-runs': el => teamDialogs._runsChange(el),
    'team-runs-apply': () => teamDialogs._applyRunSettings(),
    'team-runs-discard': () => teamDialogs._discardRunSettings(),
    'team-add-orchestrator': () => teamDialogs._addOrchestrator(),
});
