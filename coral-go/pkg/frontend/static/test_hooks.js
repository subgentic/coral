/* The page's test surface (#5015): what the browser suites reach into that no product code uses. It was a layer of window functions in app.js and exports
 * kept only because a test mentioned them (js_unused exempted both). They live here now and nowhere else, behind one namespace, window.__coralTest,
 * installed only when the page's boot data says testHooks (a dev build started with CORAL_TEST_HOOKS=1, which the suites' runner sets; a release build
 * never asks for it). The window functions the suites used to call (window.sendCommand ...) are also set on window from here, for the suites that have
 * not moved to the namespace yet. Taking the hooks out of a build is deleting this file and the one line in app.js that imports it. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { testHooksOn } from './server_base.js';
import { handleCoralMessage, _resetWaitingSeedForTests } from './websocket.js';
import { isPopout, popoutGetState, popoutTargetId } from './popout.js';
import { isInteractiveOwner, claimOwnership, releaseOwnership } from './ownership.js';
import { renderLiveSessions, buildSessionTooltip, lastLiveListHtml, flushLiveSessionsRender } from './render.js';
import { sendCommand, sendCommandWithTeam, sendBoardProtocol, resendInputPrompt, sendRawKeys, cycleModeToggle, sendQuickCommand, executeMacro, deleteMacro, killSession } from './controls.js';
import { getTerminal, terminalInputAcks } from './xterm_renderer.js';
import { switchHistoryTab } from './notes.js';
import { loadAgentTasks, loadBoardTasks, renderBoardTaskList } from './tasks.js';
import { loadChangedFiles } from './changed_files.js';
import { loadAgentEvents } from './agentic_state.js';
import { selectScheduledJob } from './scheduler.js';
import { go } from './nav.js';
import { openPreviewTab } from './preview_pane.js';
import { hideServersModal } from './servers.js';
import { hideFolderTagDropdown } from './folder_tags.js';
/** The Automations tab on a folder (jobs or workflows), as a link to it would open it. */
const openAutomationsFolder = folder => go({ view: 'automations', folder });
const editScheduledJob = (...a) => importOnce('./job_form.js').then(m => m.editScheduledJob(...a)); // the form loads on first use (#10218)
const showTeamWorkingMode = (...a) => importOnce('./team_working_mode.js').then(m => m.showTeamWorkingMode(...a)); // the team settings module is loaded when first used (#5364), not at startup
import { lazyFns, loadWorkflows, loadChatSearch, loadModals, loadResumeDialog } from './lazy_panels.js';
import { hasAction } from './actions.js';
import { boardSearchState } from './board_search.js';
import { capturePollStats } from './capture.js';
import { _resetRateForTests } from './desktop_notify.js';
import { resetMorph } from './dom_morph.js';
import { _resetLivePrune } from './local_store.js';
import { _resetOverloadForTests } from './overload.js';
import { _boardBodyCacheStatsForTests } from './utils.js';

// The panels and dialogs that load on first use: the same stubs the page's own buttons would have called.
const { triggerWorkflow, showWorkflowCreateModal, editWorkflow, saveWorkflow, workflowsBackToList } =
    lazyFns(loadWorkflows, ['triggerWorkflow', 'showWorkflowCreateModal', 'editWorkflow', 'saveWorkflow', 'workflowsBackToList']);
const showTemplateBrowser = (...args) => importOnce('./template_browser.js').then(m => m.showTemplateBrowser(...args));
const { searchChats } = lazyFns(loadChatSearch, ['searchChats']);
const { exportTeamTemplates } = lazyFns(loadModals, ['exportTeamTemplates']);
const { showResumeModal } = lazyFns(loadResumeDialog, ['showResumeModal']);

// What the suites called as window functions.
const windowHooks = {
    applySettings: (...args) => importOnce('./settings_save.js').then(m => m.applySettings(...args)), // legacy save-flow probes; main Settings now saves rows

    // feed a live-sessions payload, or a /ws/coral message, through the real handlers without a socket
    _coralSetLiveSessions: (sessions) => { state.liveSessions = sessions || []; renderLiveSessions(state.liveSessions); },
    _coralHandleWsMessage: handleCoralMessage,
    _coralGetLiveSessions: () => state.liveSessions,
    _coralPopout: { isPopout, getState: popoutGetState, targetSessionId: popoutTargetId, isOwner: isInteractiveOwner, claimOwnership, releaseOwnership },
    sendCommand, sendCommandWithTeam, sendBoardProtocol, resendInputPrompt, sendRawKeys, cycleModeToggle, sendQuickCommand,
    executeMacro, deleteMacro, killSession, getTerminal, switchHistoryTab,
    loadAgentTasks, loadBoardTasks, renderBoardTaskList, loadChangedFiles, loadAgentEvents,
    selectScheduledJob, openAutomationsFolder, editScheduledJob, openPreviewTab, hideServersModal,
    closeAllPreviewTabs: () => document.querySelectorAll('.preview-tab-close').forEach(b => b.click()),
    ...Object.fromEntries(['cancelSelectMode', 'deleteMessageBoardProject', 'showExportBoardModal', 'showMessageBoardProjects', 'postBoardMessage', 'toggleSelectMode'].map(n => [n, (...args) => importOnce('./message_board.js').then(m => m[n](...args))])),
    hideFolderTagDropdown, buildSessionTooltip, showTeamWorkingMode,
    triggerWorkflow, showWorkflowCreateModal, editWorkflow, saveWorkflow, workflowsBackToList,
    showTemplateBrowser, searchChats, exportTeamTemplates, showResumeModal,
};

// What the suites read or reset inside the page's modules.
const probes = {
    hasAction, boardSearchState, capturePollStats, resetMorph, lastLiveListHtml, flushLiveSessionsRender,
    terminalInputAcks,
    _resetRateForTests, _resetLivePrune, _resetOverloadForTests, _resetWaitingSeedForTests, _boardBodyCacheStatsForTests,
};

/** Called once by app.js: installs window.__coralTest, and the window functions, when the page asks for them. */
export function installTestHooks() {
    if (!testHooksOn()) return;
    window.__coralTest = { ...windowHooks, ...probes };
    Object.assign(window, windowHooks);
}
