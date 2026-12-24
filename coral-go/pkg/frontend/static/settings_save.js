/* Main Settings row persistence and closing. */
import { terminalFontFor } from './terminal_font.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { refreshChangedFiles } from './changed_files.js';
import { renderCaptureText, syncPaneWidth } from './capture.js';
import { getTerminal } from './xterm_renderer.js';
import { isCloud } from './server_base.js';
import { renderDebugInputLogStatus, applyTheme, clearCustomThemeVars, applyCustomThemeByName, restoreSavedTheme } from './settings_core.js';
const { _invalidateDefaultModels } = await importOnce('./launch_models.js');
const { readSettingsForm } = await importOnce('./settings_form.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { settingsAtOpen, setSettingsAtOpen } = await importOnce('./settings_snapshots.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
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

/** Sends the row payload (nothing, when empty) and takes it into state.settings and the privacy status. Throws when the server refuses. */
async function saveSettings({ payload, remoteAccessEnabled, debugInputLog }) {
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
    if (!isCloud() && state.privacyStatus && 'remote_access_enabled' in payload) {
        state.privacyStatus.remote_access_enabled = remoteAccessEnabled;
        state.privacyStatus.remote_access_restart_required = state.privacyStatus.remote_access_effective !== remoteAccessEnabled;
    }
    if (!isCloud() && state.privacyStatus && 'debug_input_log' in payload) {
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

/** Save just the edited row. Other text fields may still be in progress. */
export async function saveSettingsRow(payload) {
    const form = readSettingsForm(true), oldGit = state.settings?.git_diff_mode || 'previous_commit';
    await saveSettings({ ...form, payload });
    const saved = state.settings || {};
    await applySettingsEffects({ ...form, themeSaved: 'theme' in payload,
        fitPaneWidth: !!payload.fit_pane_width,
        terminalFontSize: saved.terminal_font_size,
        terminalScrollback: saved.terminal_scrollback,
        showScrollbars: String(saved.show_scrollbars ?? 'true').toLowerCase() !== 'false',
        gitDiffMode: saved.git_diff_mode || oldGit,
    }, oldGit).catch(() => {}); // persistence succeeded even if a live view could not refresh
}
