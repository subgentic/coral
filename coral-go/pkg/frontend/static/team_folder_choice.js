/* New team, step 1: where the team works (task #24358, UI/UX's approved mock v4). One question, one path, one Browse: the row shows ~/Coral/<team name> (Coral makes it at the launch, and the path follows the name) and Browse…
 * beside it; the folder picker holds the recent folders, and a path can still be typed inside it. A folder picked there replaces the path, and "Use ~/Coral/<name> instead" goes back. The folder itself stays in #launch-team-dir,
 * the one field the rest of the dialog reads (css: team_template_tiles.css). The mode is on its `data-where-mode` ('new' | 'existing'), which the setup check (launch_where.js) reads. */

import { importOnce } from './import_once.js';
const { setNewFolder, tildeFolder, suggestedFolder } = await importOnce('./folder_suggestion.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const dirInput = () => document.getElementById('launch-team-dir');

/** 'new' or 'existing': what the person chose for where the team works. */
export const teamWhereMode = () => dirInput()?.dataset.whereMode || 'new';

/** The folder a new team would get: its name's own folder (the name as typed, else demo-team, the first team's too: task #24070). */
const currentName = () => document.getElementById('team-board-name')?.value.trim() || 'demo-team';

const tilde = v => { const r = dirInput()?.dataset.coralRoot || ''; return tildeFolder(r, v); };

function paint() {
    const mode = teamWhereMode(), d = dirInput(), v = d?.value.trim() || '';
    document.getElementById('team-form-host')?.setAttribute('data-where', mode);
    const path = document.getElementById('team-where-path'); if (path) { path.textContent = v ? tilde(v) : '…'; path.title = v; }
    const hint = document.getElementById('team-where-hint'); if (!hint) return;
    const reset = document.getElementById('team-where-reset'), line = document.getElementById('team-where-line');
    const again = mode === 'existing' && !!d?.dataset.coralRoot && teamWhereMode() === 'existing';
    line.textContent = mode === 'new' ? 'Coral makes this folder and starts git in it.' : 'The agents read and change the files in this folder.';
    reset.hidden = !again; if (again) reset.textContent = `Use ${tilde(suggestedPath())} instead`;
}

/** <root>/Coral/<name> for the name now in the team name box. */
function suggestedPath() { const d = dirInput(); return d?.dataset.coralRoot ? suggestedFolder(d.dataset.coralRoot, currentName()) : ''; }

/** The default: the field holds <root>/Coral/<name>, which Coral makes at the launch (create_dir). */
export function useNewFolder() {
    const d = dirInput(); if (!d) return;
    d.dataset.whereMode = 'new'; delete d.dataset.dirServer;
    if (d.dataset.coralRoot) setNewFolder(d, currentName(), null);
    paint();
}

/** A folder the person picked (Browse, or one typed in its window): the field holds it, and the choice is the trust. */
export function useExistingFolder(dir = '') {
    const d = dirInput(); if (!d) return;
    d.dataset.whereMode = 'existing'; delete d.dataset.suggested;
    d.value = dir; d.dataset.trustChosen = dir;
    d.dispatchEvent(new Event('input', { bubbles: true })); d.dispatchEvent(new Event('change', { bubbles: true }));
    paint();
}

/** The mode a dialog opens in: the new folder, or the project folder Settings names as the default. */
export function openWhere(settingsDir) {
    const d = dirInput(); if (!d) return;
    delete d.dataset.suggested; d.value = '';
    if (settingsDir) { d.dataset.whereMode = 'existing'; d.value = settingsDir; paint(); return; }
    useNewFolder();
}

/** Kept for the dialog's recents refresh: the recent folders are the folder picker's own list now, so nothing is drawn in the step. */
export function drawRecentFolders() { /* the picker lists them (browser.js) */ }

/** The question, its path and Browse on one row, the line under it, and the picker's panel. */
export function renderWhere(slot) {
    const fs = el('fieldset', 'team-where'); fs.id = 'team-where';
    fs.append(el('legend', 'team-where-legend', 'Where does this team work?'));
    const row = el('div', 'team-where-field'), path = el('span', 'team-where-path', '…'); path.id = 'team-where-path';
    const browse = document.getElementById('btn-browse-team') || el('button', 'btn'); browse.textContent = 'Browse…'; browse.classList.remove('sv-live-wide'); browse.classList.add('team-where-browse');
    row.append(path, browse);
    const hint = el('p', 'team-where-hint'); hint.id = 'team-where-hint';
    const line = el('span'); line.id = 'team-where-line';
    const reset = el('button', 'team-where-reset'); reset.type = 'button'; reset.id = 'team-where-reset'; reset.hidden = true;
    hint.append(line, ' ', reset);
    const typed = el('div', 'team-where-typed'); typed.id = 'team-where-typed'; typed.hidden = true;
    const typedIn = el('input', 'field'); typedIn.type = 'text'; typedIn.id = 'team-where-typed-path'; typedIn.autocomplete = 'off'; typedIn.spellcheck = false; typedIn.placeholder = 'or type a folder path'; typedIn.setAttribute('aria-label', 'Type a folder path');
    typed.append(typedIn);
    const panel = document.getElementById('dir-browser-team');
    fs.append(row, hint, typed, ...(panel ? [panel] : []));
    for (const id of ['launch-team-dir-new', 'launch-team-dir-shared', 'launch-team-dir-recents']) { const n = document.getElementById(id); if (n) { n.hidden = true; fs.append(n); } }
    document.getElementById('launch-team-dir-suggest')?.remove(); // the line under the row says it now
    slot.append(fs);
    if (panel) {
        new MutationObserver(() => { typed.hidden = panel.style.display === 'none'; }).observe(panel, { attributes: true, attributeFilter: ['style'] }); // the path field lives inside Browse: it goes when the list closes
        new MutationObserver(() => { const home = (dirInput()?.dataset.coralRoot || '').replace(/[\\/]+$/, ''); if (home) for (const r of panel.querySelectorAll('.dir-browser-recent')) if (r.dataset.dir.replace(/[\\/]+$/, '') === home) r.remove(); }).observe(panel, { childList: true, subtree: true }); // the home folder is not a project to offer a team
    }
    reset.addEventListener('click', () => { useNewFolder(); browse.focus(); });
    typedIn.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault(); e.stopPropagation();
        const v = typedIn.value.trim(); if (!v) return;
        useExistingFolder(v); typedIn.value = '';
        const panel = document.getElementById('dir-browser-team');
        if (panel) panel.style.display = 'none'; // display-ok: the Browse panel's own toggle (browser.js)
    });
    paint();
}

/** Browse opens its list with a field to type a path in, inside it (a path stays possible, the field is not on the page). */
export function wireWhere(modal) {
    modal.addEventListener('input', e => { // a folder put in the field any other way than the suggestion is a project the person chose
        const d = e.target; if (!d) return;
        if (d.id === 'team-board-name') { queueMicrotask(paint); return; } // team_dialogs.js moves the suggested folder with the name; the line under it follows
        if (d.id !== 'launch-team-dir') return;
        if (d.dataset.whereMode !== 'existing' && d.dataset.suggested !== d.value.trim()) d.dataset.whereMode = 'existing';
        paint();
    });
    modal.addEventListener('change', e => { // the picker's list writes the folder and fires only change
        const d = e.target; if (d?.id !== 'launch-team-dir') return;
        if (d.dataset.whereMode !== 'existing' && d.dataset.suggested !== d.value.trim()) d.dataset.whereMode = 'existing';
        paint();
    });
    modal.addEventListener('click', e => {
        const t = e.target.closest && e.target.closest('#btn-browse-team'); if (!t) return;
        queueMicrotask(() => { const p = document.getElementById('dir-browser-team'), typed = document.getElementById('team-where-typed'); if (typed && p) typed.hidden = p.style.display === 'none'; });
    });
}
