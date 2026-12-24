/* Moved out of modals.js as it was (#4684): The Settings dialog: its sections, the API key, storage, database encryption, filling and saving it. No behaviour change. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { applyCloudSettingsDialog } from './cloud_settings.js';
import { isCloud } from './server_base.js';
import { attachDialogFocus } from './dialog_focus.js';
import { openSettingsGroup } from './settings_nav.js';
import { settingsRowsReady } from './settings_rows_boot.js';
import { loadStyles } from './lazy_styles.js';
const { loadTelemetryInstallID } = await importOnce('./settings_machine.js'); // lazy like this file: a lazy module is loaded through importOnce (import_hygiene)
const { CLI_PATH_FIELDS, _fillMachineSettings, _fillThemeSelect, _fillDefaults, _fillApiKey, _fillCliAndModels, _fillTerminalAndBrowserPrefs, _fillFilesAndGit, whenPaneShown } = await importOnce('./settings_fill.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { payloadNow } = await importOnce('./settings_form.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { hideSettingsModal, applySettings } = await importOnce('./settings_save.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
const { wireSettingsRisks } = await importOnce('./settings_risks.js');
const { wireSettingsAutosave } = await importOnce('./settings_autosave.js');
const { setSettingsAtOpen, setPayloadAtOpen } = await importOnce('./settings_snapshots.js'); // lazy like settings_dialog.js: a lazy module is loaded through importOnce (import_hygiene)
await importOnce('./settings_pane_bar.js'); // a phone's ⋯ and ✕ in a section's bar (task #26252), off the start path (task #26319)

export { hideSettingsModal, applySettings }; // the dialog's public surface stays here; closing and Save live in settings_save.js (#8383)

let chiefMounted = false; // one mount per open of Settings: going to another group and back keeps what was typed and not yet saved (#11839)
const mountChief = () => { if (chiefMounted) return; chiefMounted = true; importOnce('./chief_setup.js').then(m => m.mountChiefSetup(document.getElementById('settings-chief-host'))).catch(() => { chiefMounted = false; }); }; // Settings > Chief: one screen (#11796); the hub has none
document.addEventListener('coral-settings-group', e => { if (e.detail?.id === 'chief' && !isCloud()) mountChief(); });

/** The search box over every section (task #26433): Team settings' box (settings_search.js, #15058), at the header's right, under the header on a phone. The box is drawn
 *  with the dialog (its look is in settings.css); the search itself (settings_search.js and its match styles) loads on the box's first focus, press or '/', so opening
 *  Settings loads no more files than before (modals_lazy). A failure to load leaves the box doing nothing. */
function mountSettingsSearch(modal) {
    const head = modal?.querySelector('.modal-header');
    if (!head || modal.querySelector('.tsg-search')) return;
    const box = document.createElement('div'); box.className = 'tsg-search'; box.setAttribute('role', 'search');
    const input = document.createElement('input'); input.className = 'field field-dense tsg-search-input'; input.type = 'search'; input.autocomplete = 'off'; input.placeholder = 'Search settings'; input.setAttribute('aria-label', 'Search settings');
    const status = document.createElement('p'); status.className = 'tsg-search-status'; status.setAttribute('role', 'status'); status.hidden = true;
    box.append(input, status);
    let wired = null;
    const wire = () => wired || (wired = Promise.all([importOnce('./settings_search.js'), loadStyles('team_settings_groups.css')]).then(([{ searchBox }]) => {
        modal.removeEventListener('keydown', slash);
        searchBox(modal, {
            box, sectionOf: pane => pane?.dataset.group,
            openSection: id => document.getElementById(`settings-tab-${id}`)?.click(), // as a tap on the section: on a phone its screen opens
            onlyMatches: true, slashKey: modal,
        });
    }).catch(e => { wired = null; console.error('Settings search could not be loaded', e); }));
    // '/' before the search is loaded: the box takes the focus (which loads it); settings_search.js has the same key once loaded
    const slash = e => { if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.target.closest?.('input, select, textarea, [contenteditable=""], [contenteditable="true"]') && input.getClientRects().length) { e.preventDefault(); input.focus(); } };
    modal.addEventListener('keydown', slash);
    input.addEventListener('focus', wire); input.addEventListener('input', wire); box.addEventListener('pointerdown', wire); // input: a value set without a focus (autofill, a script) searches too
    // wide: at the header's right, on the title's row, as in Team settings (#16542); narrow (a phone, the two screens of #10000): under the 56 px bar, over the list of sections.
    // Narrow is what the stylesheet's container rule says it is (the shell turns to a column), so the place and the layout never disagree.
    const body = modal.querySelector('.settings-modal-body'), shell = modal.querySelector('.settings-shell');
    const place = () => {
        const narrow = getComputedStyle(shell).flexDirection === 'column';
        head.classList.toggle('has-search', !narrow);
        const had = box.contains(document.activeElement) ? document.activeElement : null; // moving a node that has the focus drops it to the page (task #26812: at 200% text the box
        if (narrow && box.parentElement !== body) body.insertBefore(box, shell); else if (!narrow && box.parentElement !== head) head.append(box); // is the open dialog's first control, then moves)
        if (had && document.activeElement !== had) had.focus({ preventScroll: true });
        if (had && document.activeElement !== had) { // under the header the box is not on the sections' screen: focus goes where the dialog starts it (dialog_focus.js)
            const pref = modal.querySelector('[data-initial-focus]'), shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
            (shown(pref) ? pref : [...modal.querySelectorAll('button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].find(shown))?.focus({ preventScroll: true });
        }
    };
    place();
    new ResizeObserver(place).observe(modal.querySelector('.settings-modal-content') || modal);
}

export async function showSettingsModal(group, { current = () => true } = {}) {
    chiefMounted = false; // a fresh open reads the settings again
    await settingsRowsReady(); // the dialog's rows that are fields (settings_fields.js) are in the page before anything reads them by id
    mountSettingsSearch(document.getElementById('settings-modal'));
    if (!current()) return;
    // Focus moves in on open, Tab stays inside, and focus comes back on close (accessibility pass).
    attachDialogFocus(document.getElementById('settings-modal'));
    importOnce('./quiet_focus.js').then(m => m.quietFocus(document.getElementById('settings-modal')), () => {}); // the open tab takes the focus by script: no ring for a pointer's start, the ring for a key press (#7405, as #7391's New Agent)

    importOnce('./terminal_backend.js').then(m => m.loadTerminalBackendRow()).catch(() => {}); // #3634
    whenPaneShown('settings-pane-cleanup', 'worktrees', () => importOnce('./worktrees_panel.js').then(m => m.loadWorktrees()).catch(() => {})); // the kept worktrees, in Storage and cleanup (#6743)
    importOnce('./security_settings.js').then(m => m.loadSecurityRow()).catch(() => {}); // #3948
    const drawPeople = () => importOnce('./people_settings.js').then(m => m.drawPeopleSettings()).catch(() => {}); // your name and the people on a shared Coral (task #25340)
    if (isCloud()) drawPeople(); else importOnce('./cloud_connect.js').then(m => m.whenHubLinked(drawPeople)).catch(() => {}); // here, only once a Hub link shows: a Coral nobody shares loads nothing new (task #25414)
    if (!isCloud() && document.getElementById('settings-pane-chief')?.hidden === false) mountChief(); // the Chief screen's modules load when its group is shown, not with every open (#11796)
    const s = state.settings || {};
    // What this dialog opens with: Save sends only the fields that end up different from it.
    setSettingsAtOpen({ ...s });
    // The CLI path fields are filled later in this function (after awaited requests): until then they are empty, and a Save
    // made in that time (a suite that does not wait for the dialog) must not read them as "cleared".
    for (const id of Object.values(CLI_PATH_FIELDS)) { const el = document.getElementById(id); if (el) el.dataset.filled = ''; }
    // The machine-only parts of this dialog (privacy, remote access, database encryption, connecting to a hub) do not
    // exist on the hub: the cloud dialog shows only the per-user settings (applyCloudSettingsDialog below).
    await _fillMachineSettings(s);

    await _fillThemeSelect(s);

    _fillDefaults(s);

    _fillApiKey();

    await loadTelemetryInstallID();

    _fillCliAndModels(s);

    _fillTerminalAndBrowserPrefs(s);

    _fillFilesAndGit(s);

    // App version
    fetch('/api/system/status').then(r => r.json()).then(d => {
        const peer = document.getElementById('peer-check-line'); // one line when this computer does not let Coral tell which account opens a sign-in link (#12546)
        if (peer && d.peer_check_unavailable) {
            peer.hidden = false;
            requestAnimationFrame(() => { peer.textContent = 'This computer does not let Coral check which account opens a sign-in link, so a link works for whoever opens it (once, for ten minutes). Open it yourself.'; }); // shown first, filled a frame later: a screen reader says it
        } else if (peer) { peer.hidden = true; peer.textContent = ''; }
    }).catch(() => {});

    if (isCloud()) {
        applyCloudSettingsDialog();
        // The Hub row of Notifications is the Hub's own (#21268), and What reaches Needs you has only the computer's rows: no heading over nothing.
        document.getElementById('settings-hub-push')?.closest('.sv-row')?.removeAttribute('hidden');
        for (const block of document.querySelectorAll('#settings-modal .settings-inbox-block')) if (!block.querySelector('.sv-row:not([hidden])')) block.hidden = true;
    }

    if (!current()) return; // an Activity open superseded while its settings were read
    openSettingsGroup(typeof group === 'string' ? group : undefined); // the group last used here, or the one asked for
    const modalEl = document.getElementById('settings-modal');
    buildSettingsGroupLabels(modalEl);
    if (group === 'terminal') modalEl.querySelector('#settings-defaults-advanced').open = true;
    wireSettingsRisks(modalEl);
    wireSettingsAutosave(modalEl);
    setPayloadAtOpen(payloadNow());
    document.getElementById("settings-modal").style.display = "flex";
    importOnce('./settings_history.js').then(m => m.opened()).catch(() => {}); // Back and Forward through Settings and its sections (task #25903)
}


// Section grouping is needed only while Settings is open, never on the start path.
function buildSettingsGroupLabels(modal) {
    const tabs = modal.querySelector('#settings-tabs');
    if (!tabs || modal._refreshGroupLabels) return;
    let group;
    for (const pane of modal.querySelectorAll('.settings-pane')) {
        if (group === pane.dataset.navGroup) continue;
        group = pane.dataset.navGroup;
        const tab = document.getElementById(`settings-tab-${pane.dataset.group}`);
        if (!tab) continue;
        const label = document.createElement('p');
        label.className = 'settings-nav-label'; label.textContent = group;
        tabs.insertBefore(label, tab);
    }
    modal._refreshGroupLabels = () => {
        for (const label of tabs.querySelectorAll('.settings-nav-label')) {
            let tab = label.nextElementSibling, any = false;
            while (tab?.matches('.settings-tab')) { any ||= !tab.hidden; tab = tab.nextElementSibling; }
            label.hidden = !any;
        }
    };
    modal._refreshGroupLabels();
}

// Glossary loads only when its Settings pane is opened.
document.addEventListener('coral-settings-group', e => { if (e.detail?.id === 'glossary') { const host = document.getElementById('settings-glossary'); if (host) { host.dataset.loading = 'true'; host.replaceChildren(); } importOnce('./glossary_settings.js').then(m => m.openGlossary()).catch(() => {}); } });
