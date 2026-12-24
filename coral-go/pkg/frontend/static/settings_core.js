/* Settings and theme, loaded with the page (#3140). loadSettings() runs at
 * startup and applies the theme; the theme follows the OS in "system" mode.
 * Everything else of
 * the settings, launch and team dialogs (modals.js) loads the first time one
 * opens. */

import { reasonOf } from './request_json.js';
import { state } from './state.js';
import { updateTerminalTheme, applySettingsFont } from './xterm_renderer.js';
import { browserLocal } from './safe_storage.js';
import { importOnce } from './import_once.js';
// What Save sends: only the fields the person changed (here so the module is loaded at startup, import_hygiene).
export { changedSettings } from './settings_diff.js';

export function settingBool(value, fallback = true) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') return !['false', '0', 'off', 'disabled'].includes(value.trim().toLowerCase());
    return fallback;
}

// The terminal input debug log (#3256): the toggle shows the saved setting, and a
// visible note says when the log is on (it records typed text, which may include
// secrets). CORAL_DEBUG_INPUT / --debug-input force it on; the toggle can't
// turn that off, so it is shown checked and disabled.
// The agent tools folder (H5): shown only when an account other than the system and administrators
// can change it (a portable Coral in the user's profile), since every agent runs the hooks in it.
export function renderToolsFolderStatus(status) {
    const row = document.getElementById('settings-tools-folder-row');
    const el = document.getElementById('settings-tools-folder-status');
    if (!row || !el) return;
    const tools = status?.tools_folder || {};
    const who = Array.isArray(tools.writable_by) ? tools.writable_by : [];
    if (!tools.path || who.length === 0) {
        row.hidden = true;
        el.textContent = '';
        return;
    }
    // One line up front (what is wrong, and a way to the fix), the whole explanation behind "How to fix it" (#6162's follow-up: the Terminal group was 100 words on a machine where this shows).
    const line = document.createElement('span');
    line.textContent = 'Your agent tools folder can be changed without administrator rights. ';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'tb-learn';
    more.id = 'settings-tools-folder-more';
    more.textContent = 'How to fix it';
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', 'settings-tools-folder-detail');
    const detail = document.createElement('div');
    detail.id = 'settings-tools-folder-detail';
    detail.hidden = true;
    detail.textContent = `${tools.path} can be changed by ${who.join(', ')}, not only by an administrator, and your agents run the tools in it, so a program running as one of those accounts could change what they run. To fix it, use the installer (it goes in Program Files), or move this folder somewhere only you can write.`;
    more.addEventListener('click', () => {
        detail.hidden = !detail.hidden;
        more.setAttribute('aria-expanded', String(!detail.hidden));
        more.textContent = detail.hidden ? 'How to fix it' : 'Show less';
    });
    el.replaceChildren(line, more, detail);
    row.hidden = false;
}

export function renderDebugInputLogStatus(status) {
    const box = document.getElementById('settings-debug-input-log');
    const el = document.getElementById('settings-debug-input-log-status');
    if (!box || !el) return;
    const log = status?.debug_input_log || {};
    box.disabled = log.forced === true;
    box.dataset.locked = log.forced === true ? '1' : ''; // the field's disabledWhen reads it: a redraw of the rows keeps the switch off
    if (log.forced === true) box.checked = true;
    const del = document.getElementById('settings-debug-input-log-delete');
    const file = log.path || 'input-debug.log';
    if (log.enabled === true) {
        const via = log.forced ? ' (turned on by CORAL_DEBUG_INPUT or --debug-input)' : '';
        // #60: redacted, and a person's own typing kept as its length only, but not empty of
        // sensitive text: say so.
        el.textContent = `On${via}: what Coral sends to agent terminals is written to ${file}, with the secrets Coral recognises removed and your own typing kept as its length only. It can still hold board messages and other text sent to agents, and secrets the redaction misses. Turn it off when you are done; it is deleted after 7 days without a write.`;
        el.dataset.state = 'on';
    } else if (log.file_exists === true) {
        // Turning it off keeps the file, which may hold secrets: say so, and offer to delete it.
        el.textContent = `Off. ${file} is kept (its older copy was removed): it can hold text sent to agents, so delete it when you no longer need it. It is deleted after 7 days without a write.`;
        el.dataset.state = 'kept';
    } else {
        el.textContent = '';
        el.dataset.state = 'off'; // the status is always in the page: only its text changes, so a screen reader reads what is put into it
    }
    if (del) {
        del.hidden = !(log.enabled !== true && log.file_exists === true);
        del.onclick = deleteDebugInputLog;
    }
}

// deleteDebugInputLog deletes the kept log (only from this machine; the server refuses otherwise).
export async function deleteDebugInputLog() {
    const el = document.getElementById('settings-debug-input-log-status');
    try {
        const resp = await fetch('/api/system/debug-input-log', { method: 'DELETE' });
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(await reasonOf(body, `delete failed (${resp.status})`));
        if (state.privacyStatus) state.privacyStatus.debug_input_log = body.debug_input_log;
        renderDebugInputLogStatus({ debug_input_log: body.debug_input_log });
    } catch (error) {
        if (el) { el.textContent = error.message; el.dataset.state = 'error'; }
    }
}

export async function loadSettings() {
    try {
        const resp = await fetch("/api/settings");
        const data = await resp.json();
        const s = data.settings || {};
        // Boolean settings are stored as strings in SQLite — coerce them
        if (typeof s.fit_pane_width === "string") {
            s.fit_pane_width = s.fit_pane_width === "True";
        }
        // Default fit_pane_width to true if not yet set
        if (s.fit_pane_width === undefined) {
            s.fit_pane_width = true;
        }
        if (typeof s.notify_needs_input === "string") {
            s.notify_needs_input = s.notify_needs_input === "True";
        }
        if (s.notify_needs_input === undefined) {
            s.notify_needs_input = true;
        }
        // Coerce show_scrollbars
        if (typeof s.show_scrollbars === "string") {
            s.show_scrollbars = s.show_scrollbars === "True";
        }
        if (s.show_scrollbars === undefined) {
            s.show_scrollbars = true;
        }
        // Coerce refresh_files_on_switch (default: disabled)
        if (typeof s.refresh_files_on_switch === "string") {
            s.refresh_files_on_switch = s.refresh_files_on_switch === "True" || s.refresh_files_on_switch === "true";
        }
        if (s.refresh_files_on_switch === undefined) {
            s.refresh_files_on_switch = false;
        }
        // Default file_search_mode to 'directory'
        if (!s.file_search_mode) {
            s.file_search_mode = 'directory';
        }
        // Default git_diff_mode to the server's own default, branch_point: the panel used to show 'vs HEAD~1' while the server (which never had a stored value) listed the branch point's changes (#10054)
        if (!s.git_diff_mode) {
            s.git_diff_mode = 'branch_point';
        }
        state.settings = s;
        applySettingsFont();
        window.syncDisplayMenu?.();

        const telemetry = document.getElementById('settings-telemetry-enabled');
        if (telemetry) telemetry.checked = String(s.telemetry_consent || '').toLowerCase() === 'yes'; // on only for a yes: usage statistics are off until the person says yes (task #25263)
        const autoAttach = document.getElementById('settings-board-auto-attach');
        // Off unless the Operator turned it on (#3563); an empty value is unset.
        if (autoAttach) autoAttach.checked = settingBool(s.board_auto_attach || undefined, false);
        const worktreeLaunch = document.getElementById('settings-launch-in-worktree');
        // Off unless the Operator turned it on (#12746, experimental); an empty value is unset.
        if (worktreeLaunch) worktreeLaunch.checked = settingBool(s.launch_in_worktree || undefined, false);
        const nudgeArtifacts = document.getElementById('settings-nudge-claude-artifacts');
        // On unless the Operator turned it off (#6583); an empty value is unset.
        if (nudgeArtifacts) nudgeArtifacts.checked = settingBool(s.nudge_claude_artifacts || undefined, true);
        const healthMonitor = document.getElementById('settings-board-health-monitor');
        // On unless the Operator turned it off (#5128); an empty value is unset.
        if (healthMonitor) healthMonitor.checked = settingBool(s.board_health_monitor || undefined, true);
        const limitResume = document.getElementById('settings-auto-resume-limit');
        if (limitResume) limitResume.checked = settingBool(s.auto_resume_at_limit_reset || undefined, false);
        const autoResume = document.getElementById('settings-auto-resume');
        // Off unless the Operator turned it on (#3613).
        if (autoResume) autoResume.checked = settingBool(s.auto_resume_after_api_error || undefined, false);
        const autoSleep = document.getElementById('settings-auto-sleep');
        // On unless the Operator turned it off (#12111); the minutes are a whole number from 15 to 1440, else 60.
        if (autoSleep) autoSleep.checked = settingBool(s.auto_sleep || undefined, true);
        const autoSleepMinutes = document.getElementById('settings-auto-sleep-minutes');
        if (autoSleepMinutes) autoSleepMinutes.value = /^\d+$/.test(String(s.auto_sleep_idle_minutes || '')) && +s.auto_sleep_idle_minutes >= 15 && +s.auto_sleep_idle_minutes <= 1440 ? String(+s.auto_sleep_idle_minutes) : '60';
        const autoGoals = document.getElementById('settings-auto-goals');
        // On unless the Operator turned it off (#4204).
        if (autoGoals) autoGoals.checked = settingBool(s.auto_goals || undefined, false);
        const debugInput = document.getElementById('settings-debug-input-log');
        if (debugInput) debugInput.checked = settingBool(s.debug_input_log, false);
        try {
            const privacyResp = await fetch('/api/system/privacy');
            if (!privacyResp.ok) throw new Error(`privacy status ${privacyResp.status}`);
            state.privacyStatus = await privacyResp.json();
            const remote = document.getElementById('settings-remote-access-enabled');
            if (remote) remote.checked = settingBool(state.privacyStatus.remote_access_enabled, false);
            (await importOnce('./settings_remote_status.js')).renderRemoteAccessStatus(state.privacyStatus);
            renderDebugInputLogStatus(state.privacyStatus);
            renderToolsFolderStatus(state.privacyStatus);
        } catch (error) {
            state.privacyStatus = null;
            const remote = document.getElementById('settings-remote-access-enabled');
            if (remote) remote.checked = settingBool(s.remote_access_enabled, false);
            (await importOnce('./settings_remote_status.js')).renderRemoteAccessStatus(null, true);
        }

        // Apply scrollbar visibility
        document.body.classList.toggle('no-scrollbars', !s.show_scrollbars);

        // Apply the saved theme: a custom theme by name; else the built-in Light, System or Dark the person saved (#283: before,
        // every load forgot Light and System and showed Dark, and a browser's earlier choice could show instead of a saved Dark).
        // No custom theme (or the retired default) is the built-in one the page already has (theme_init.js): nothing is fetched or overlaid, so a hub that stores no theme leaves the stylesheet's own tokens (#6087).
        // Nothing is written into the settings here (#6114): a stored theme the person never picked would be saved back by the next Save.
        // A page load never rewrites the browser's saved choice (remember: false, #6087).
        if (s.custom_theme && s.custom_theme !== "GhostV3") {
            await applyCustomThemeByName(s.custom_theme, { remember: false });
        } else if (s.theme === "light" || s.theme === "system" || s.theme === "dark") {
            clearCustomThemeVars();
            applyTheme(s.theme, { remember: false });
        }
    } catch (e) {
        console.error("Failed to load settings:", e);
    }
}


/** Resolve "system" to the actual dark/light value */
 function resolveTheme(theme) {
    if (theme === "system") {
        return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    return theme;
}

/** No theme stored: this browser's own choice (theme_init.js starts the page on it), else Dark (#23847). The Settings list shows it, never Dark over a light page (task #24582). */
export function defaultThemeChoice() { const t = browserLocal.get("coral-theme"); return t == "light" || t == "system" ? t : "dark"; }

/** Apply a theme to the document */
export function applyTheme(theme, { remember = true } = {}) {
    const resolved = resolveTheme(theme);
    const root = document.documentElement;
    if (root.getAttribute("data-theme") !== resolved) { // a change of theme is one jump, never a 150 ms fade through the other theme's colours (a screenshot or a glance in that time saw dark buttons and near-white text on light, #16961)
        root.classList.add("theme-switching");
        const done = () => root.classList.remove("theme-switching");
        requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 400); // the timer for a hidden tab, which draws no frames
    }
    root.setAttribute("data-theme", resolved);

    // Store the *preference* (dark/light/system) so other pages can read it: only when the person chose it (the settings dialog), never when a page load applies what a hub says (#6087)
    if (remember) browserLocal.set("coral-theme", theme);

    // Update xterm.js terminal colors to match
    updateTerminalTheme();
}

/** The Settings dialog's theme list is a live preview (#10481, Beta): the page changes with the choice, before Save; Cancel or the close button puts the saved theme back (restoreSavedTheme). Nothing is remembered here. */
export async function previewTheme(value) {
    clearCustomThemeVars();
    if (typeof value === "string" && value.startsWith("custom:")) await applyCustomThemeByName(value.slice("custom:".length));
    else applyTheme(value || defaultThemeChoice(), { remember: false });
}

/** The theme the settings on file say, back on the page (a preview the person did not save). */
export async function restoreSavedTheme() {
    const s = state.settings || {};
    await previewTheme(s.custom_theme ? `custom:${s.custom_theme}` : (s.theme || defaultThemeChoice()));
}

/** Remove all custom CSS variables from inline styles (reset before switching themes) */
export function clearCustomThemeVars() {
    const style = document.documentElement.style;
    // Remove any --* properties that were set inline
    const toRemove = [];
    for (let i = 0; i < style.length; i++) {
        const prop = style[i];
        if (prop.startsWith("--")) toRemove.push(prop);
    }
    for (const prop of toRemove) style.removeProperty(prop);
}

/** Put an already-read theme ({ base, variables }) on the page: its base, then its colours over it. true when it was applied; false for a payload that is no theme (the page is not touched). */
export function applyThemeData(theme, { remember = true } = {}) {
    if (!theme || !theme.variables || typeof theme.variables !== "object") return false;
    // Apply the base theme (dark/light); anything else is not a base, and the page keeps its own
    const base = theme.base;
    if (base === "dark" || base === "light") applyTheme(base, { remember });

    // Overlay custom variables: custom properties with a real value only (an empty or blank one would empty the token the stylesheet defines, #6087)
    for (const [cssVar, value] of Object.entries(theme.variables)) {
        if (cssVar.startsWith("--") && typeof value === "string" && value.trim()) document.documentElement.style.setProperty(cssVar, value.trim());
    }

    // Refresh terminal colors
    updateTerminalTheme();
    return true;
}

/** Load a custom theme by name: apply its base theme + overlay its CSS variables */
export async function applyCustomThemeByName(name, { remember = true } = {}) {
    try {
        const resp = await fetch(`/api/themes/${encodeURIComponent(name)}`);
        if (!resp.ok) return; // a theme the server does not have: the stylesheet's tokens stay
        const data = await resp.json();
        if (data.error) return;
        applyThemeData(data.theme, { remember });
    } catch {
        // Fall back to default
    }
}

// Listen for OS theme changes when in "system" mode
window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
    if (((state.settings && state.settings.theme) || defaultThemeChoice()) === "system") applyTheme("system", { remember: false });
});
