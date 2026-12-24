/* Main Settings row persistence and closing, plus the legacy combined-save test surface. */
import { terminalFontFor } from './terminal_font.js';
import { importOnce } from './import_once.js';
import { updatesUiOn } from './update_flag.js';
import { state } from './state.js';
import { showToast } from './utils.js';
import { refreshChangedFiles } from './changed_files.js';
import { renderCaptureText, syncPaneWidth } from './capture.js';
import { getTerminal } from './xterm_renderer.js';
import { isCloud } from './server_base.js';
import { NOTHING_TO_SAVE } from './settings_diff.js';
import { renderDebugInputLogStatus, applyTheme, clearCustomThemeVars, applyCustomThemeByName, restoreSavedTheme } from './settings_core.js';
import { browserLocal } from './safe_storage.js';
const { savedWords } = await importOnce('./settings_saved_words.js'); // Save words are needed only after Settings opens.
const { _invalidateAgentModels, _invalidateDefaultModels } = await importOnce('./launch_models.js');
const { databaseEncryptionChanged, saveDatabaseEncryptionSettings } = await importOnce('./settings_machine.js'); // lazy like this file: a lazy module is loaded through importOnce (import_hygiene)
const { readSettingsForm, payloadNow, changedSince } = await importOnce('./settings_form.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { settingsAtOpen, setSettingsAtOpen, setPayloadAtOpen } = await importOnce('./settings_snapshots.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { renderRemoteAccessStatus } = await importOnce('./settings_remote_status.js'); // lazy like this file: a lazy module is loaded through importOnce (import_hygiene)

/** Close Settings; its rows persist independently. Docs links continue after it closes. */
export function hideSettingsModal(force, onClosed) {
    document.dispatchEvent(new document.defaultView.CustomEvent('coral:settings-closed'));
    document.activeElement?.closest('#settings-modal') && document.activeElement.blur();
    document.getElementById("settings-modal").style.display = "none";
    restoreSavedTheme().catch(() => {}); // a theme previewed in the dialog and not saved goes back to the saved one (#10481)
    if (!isCloud()) importOnce('./custom_models.js').then(m => m.discardCustomModels()).catch(() => {}); // unsaved custom models are dropped with the dialog (#5480)
    if (!isCloud()) importOnce('./custom_modes.js').then(m => m.discardCustomModes()).catch(() => {}); // and unsaved custom permission modes (#15950)
    if (typeof onClosed === 'function') onClosed();
}

/** Sends the payload (nothing, when nothing changed) and takes it into state.settings and the privacy status. Returns true when there was nothing to save; throws when the server refuses. */
async function saveSettings({ payload, remoteAccessEnabled, debugInputLog }, rowOnly = false) {
    // Nothing to save when no setting changed and neither the database encryption choice nor the backend and wake choices did (they are saved apart).
    const sideChange = !rowOnly && (databaseEncryptionChanged() || await importOnce('./terminal_backend.js').then(tb => tb.hasUnsavedBackendChange(), () => true));
    const nothingToSave = Object.keys(payload).length === 0 && !sideChange;
    if (!isCloud() && !rowOnly) await saveDatabaseEncryptionSettings();
    // Nothing changed: nothing to write.
    const response = Object.keys(payload).length === 0 ? { ok: true } : await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        // A refused value (e.g. a CLI path that isn't an executable file, #3364) says why.
        const data = await response.json().catch(() => null);
        const err = new Error(`settings save failed (${response.status})`);
        if (data && typeof data.error === 'string') {
            const pathError = /^cli_path_(claude|codex|agy|gemini|pi): (.*)$/.exec(data.error);
            if (pathError) {
                const name = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', gemini: 'Antigravity', pi: 'Pi' }[pathError[1]];
                const reason = pathError[2], hint = `Enter the full path to ${name}.`;
                err.userMessage = reason.startsWith('no file at ') ? `No file at ${reason.slice('no file at '.length)}. Check the path, or install ${name}.`
                    : reason.endsWith(' is not executable') ? `This file can't be run. ${hint}`
                    : reason.endsWith(' is not a file') ? `Choose a file, not a folder. ${hint}`
                    : reason.includes('must be absolute') ? hint
                    : reason.includes('must not contain') ? `Paste the full path without quotes or shell characters. Spaces are allowed. ${hint}`
                    : reason;
            } else err.userMessage = data.error;
        }
        throw err;
    }
    const oldDefault = state.settings?.default_permission_mode || 'auto';
    state.settings = { ...state.settings, ...payload };
    if ('default_permission_mode' in payload && oldDefault !== (payload.default_permission_mode || 'auto') && !isCloud()) importOnce('./launch_disclosure.js').then(m => m.refreshDefaultNotice()).catch(() => {}); // the auto-mode notice follows the saved default (#16367)
    if (settingsAtOpen()) setSettingsAtOpen({ ...settingsAtOpen(), ...payload }); // the dialog stays open on a cancelled backend change
    if (!isCloud() && state.privacyStatus && (!rowOnly || 'remote_access_enabled' in payload)) {
        state.privacyStatus.remote_access_enabled = remoteAccessEnabled;
        state.privacyStatus.remote_access_restart_required = state.privacyStatus.remote_access_effective !== remoteAccessEnabled;
    }
    if (!isCloud() && state.privacyStatus && (!rowOnly || 'debug_input_log' in payload)) {
        const log = state.privacyStatus.debug_input_log || {};
        state.privacyStatus.debug_input_log = { ...log, enabled: log.forced === true || debugInputLog };
        // The server knows whether a log file is now kept on disk; refresh from it.
        try {
            const fresh = await fetch('/api/system/privacy');
            if (fresh.ok) {
                const body = await fresh.json();
                if (body && body.debug_input_log) state.privacyStatus.debug_input_log = body.debug_input_log;
            }
        } catch { /* keep the local guess */ }
    }
    if (!isCloud()) renderRemoteAccessStatus(state.privacyStatus);
    if (!isCloud()) renderDebugInputLogStatus(state.privacyStatus);
    return nothingToSave;
}

/** Puts the saved settings on the page: the theme, the open session's capture, the terminal, the scrollbars, the changed files. */
async function applySettingsEffects({ themeSaved, theme, customTheme, fitPaneWidth, terminalFontSize, terminalScrollback, showScrollbars, gitDiffMode }, oldGitDiffMode) {
    // Defaults may have changed — force next ACF open to re-fetch.
    _invalidateDefaultModels();

    // The theme only when the person changed it (#6114): a Save that left the control alone changes nothing on the page and writes no theme.
    if (themeSaved) {
        // Clear any previously applied custom CSS variables
        clearCustomThemeVars();

        if (customTheme) {
            // Load and apply the custom theme (sets base + variables)
            await applyCustomThemeByName(customTheme);
        } else {
            // Apply built-in theme
            applyTheme(theme);
        }
    }

    // If a live session is selected, force re-render with new default
    if (state.currentSession?.session_id) {
        const el = document.getElementById("pane-capture");
        if (el && el._lastCapture) {
            renderCaptureText(el, el._lastCapture);
        }
    }

    // Trigger pane width sync if the setting was just enabled
    if (fitPaneWidth) {
        syncPaneWidth();
    }

    // Apply font size and scrollback to existing terminal
    const term = getTerminal();
    if (term) {
        term.options.fontSize = terminalFontFor(terminalFontSize);
        term.options.scrollback = parseInt(terminalScrollback, 10) || 20000;
        const { fitTerminal } = await importOnce('./xterm_renderer.js');
        fitTerminal();
    }

    // Apply scrollbar visibility
    document.body.classList.toggle('no-scrollbars', !showScrollbars);

    // Refresh changed files if git diff mode changed
    if (gitDiffMode !== oldGitDiffMode) {
        refreshChangedFiles();
    }
}

/** The idle minutes before auto-sleep are 15 to 1440 (#12111). A value outside that is said and not saved: it used to be sent as the nearest end, so 5 became 15 without a word (#12328). Returns true when it is fine. */
async function idleMinutesOk() {
    const idle = document.getElementById('settings-auto-sleep-minutes'), text = idle ? idle.value.trim() : '';
    if (!idle || (text === '' && !(idle.validity && idle.validity.badInput))) return true; // a number box shows '' for letters typed into it (badInput): that is not 'left empty'
    const n = /^[0-9]+$/.test(text) ? Number(text) : NaN; // digits only: '1e3' and '0x20' are numbers to Number() but not what was meant, and would be sent raw
    if (Number.isInteger(n) && n >= 15 && n <= 1440) { idle.removeAttribute('aria-invalid'); return true; }
    idle.setAttribute('aria-invalid', 'true');
    const group = idle.closest('[data-group]')?.dataset.group; if (group) { try { (await importOnce('./settings_nav.js')).openSettingsGroup(group); } catch { /* the toast says it */ } } // the section it sits in, so the field is there to fix
    idle.focus();
    const notNumber = !/[0-9]/.test(text); // letters typed in a number box read as '' (badInput): say it was not a number, not nothing
    showToast(notNumber ? 'That was not a number. Idle time is 15 to 1440 minutes: enter a whole number in that range.' : `Idle time is 15 to 1440 minutes, so ${text} was not saved. Enter a whole number in that range.`, true);
    return false;
}

export async function applySettings() {
    if (!(await idleMinutesOk())) return;
    const form = readSettingsForm();
    browserLocal.set("coral-update-check-enabled", form.checkUpdates ? "true" : "false");
    const oldGitDiffMode = state.settings?.git_diff_mode || 'previous_commit';

    try {
        const nothingToSave = await saveSettings(form);
        await applySettingsEffects(form, oldGitDiffMode);
        const updatesSaved = updatesUiOn() ? await importOnce('./update_settings.js').then(m => m.applyUpdatePrefs()) : false; // the update switch and channel (#5275, #5558)
        const modelsSaved = isCloud() ? false : await importOnce('./custom_models.js').then(m => m.applyCustomModels()); // the custom models (#5480)
        if (modelsSaved) { _invalidateAgentModels(); (await importOnce('./model_labels.js')).clearModelsCache(); }
        const modesSaved = isCloud() ? false : await importOnce('./custom_modes.js').then(m => m.applyCustomModes()); // the custom permission modes (#15950)
        // the rows by name (#7041), not "Settings saved" for every change; what was saved apart (custom models, the update choices) is named too
        const extra = [modelsSaved && 'Custom models', modesSaved && 'Custom permission modes', updatesSaved && 'Updates'].filter(Boolean);
        showToast(nothingToSave && !extra.length ? NOTHING_TO_SAVE : savedWords(changedSince(form.payload), { extra, restart: !!state.privacyStatus?.remote_access_restart_required }));
        setPayloadAtOpen(payloadNow());
    } catch (e) {
        showToast(e && e.userMessage ? `Failed to save settings: ${e.userMessage}` : "Failed to save settings", true);
        return;
    }

    // A changed terminal backend asks first and applies at the next start (#3634).
    try {
        const tb = await importOnce('./terminal_backend.js');
        if (!(await tb.applyTerminalBackendChange())) return; // cancelled: the dialog stays open
    } catch { /* the rest is saved */ }
    hideSettingsModal(true);
}

/** Save just the edited row. Other text fields may still be in progress. */
export async function saveSettingsRow(payload) {
    const form = readSettingsForm(true), oldGit = state.settings?.git_diff_mode || 'previous_commit';
    await saveSettings({ ...form, payload }, true);
    const saved = state.settings || {};
    await applySettingsEffects({ ...form, themeSaved: 'theme' in payload,
        fitPaneWidth: !!payload.fit_pane_width,
        terminalFontSize: saved.terminal_font_size,
        terminalScrollback: saved.terminal_scrollback,
        showScrollbars: String(saved.show_scrollbars ?? 'true').toLowerCase() !== 'false',
        gitDiffMode: saved.git_diff_mode || oldGit,
    }, oldGit).catch(() => {}); // persistence succeeded even if a live view could not refresh
}
