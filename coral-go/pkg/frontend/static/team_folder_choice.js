/* New team, step 1: where the team works (task #24302, the Operator's mock v6 section 5). Two choices, not a path field: "A new folder" (the default: Coral makes <root>/Coral/<name> at the launch) or "A project I already have"
 * (its recent folders by name with the path under it, and Browse, inside which a path can still be typed). The folder itself stays in #launch-team-dir, the one field the rest of the dialog reads; its row shows only a problem
 * (css: team_template_tiles.css). The mode is on the field's `data-where-mode` ('new' | 'existing'), which the setup check (launch_where.js) reads. */
import { getRecentDirs } from './browser.js';
import { LOCAL_SERVER } from './server_base.js';

import { importOnce } from './import_once.js';
const { setNewFolder } = await importOnce('./folder_suggestion.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const dirInput = () => document.getElementById('launch-team-dir');

/** 'new' or 'existing': what the person chose for where the team works. */
export const teamWhereMode = () => dirInput()?.dataset.whereMode || 'new';

/** The folder a new team would get: its name's own folder (the name as typed, else demo-team, the first team's too: task #24070). */
const currentName = () => document.getElementById('team-board-name')?.value.trim() || 'demo-team';

function paint() {
    const mode = teamWhereMode();
    for (const r of document.querySelectorAll('#team-where input[name="team-where"]')) r.checked = r.value === mode;
    const ex = document.getElementById('team-where-existing'); if (ex) ex.hidden = mode !== 'existing';
    document.getElementById('team-form-host')?.setAttribute('data-where', mode);
}

/** "A new folder": the field holds <root>/Coral/<name>, which Coral makes at the launch (create_dir). */
export function useNewFolder() {
    const d = dirInput(); if (!d) return;
    d.dataset.whereMode = 'new'; delete d.dataset.dirServer;
    if (d.dataset.coralRoot) setNewFolder(d, currentName(), document.getElementById('launch-team-dir-suggest'));
    paint();
}

/** "A project I already have": the field is empty until a recent folder or Browse fills it. */
export function useExistingFolder(dir = '') {
    const d = dirInput(); if (!d) return;
    d.dataset.whereMode = 'existing'; delete d.dataset.suggested;
    d.value = dir; d.dataset.trustChosen = dir;
    d.dispatchEvent(new Event('input', { bubbles: true })); d.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('launch-team-dir-suggest')?.setAttribute('hidden', '');
    paint();
}

/** The mode a dialog opens in: a new folder, or the project folder Settings names as the default. */
export function openWhere(settingsDir) {
    const d = dirInput(); if (!d) return;
    delete d.dataset.suggested; d.value = '';
    if (settingsDir) { d.dataset.whereMode = 'existing'; d.value = settingsDir; paint(); return; }
    useNewFolder();
}

/** The recent folders as the choice's list: the folder's name, its path under it. No branch, no state words. */
export function drawRecentFolders(server = LOCAL_SERVER) {
    const box = document.getElementById('launch-team-dir-recents'); if (!box) return;
    const dirs = getRecentDirs(server).slice(0, 3);
    const cur = dirInput()?.value.trim();
    box.replaceChildren(...dirs.map(d => {
        const b = el('button', 'team-where-recent'); b.type = 'button'; b.dataset.dir = d; b.dataset.team = '1'; b.setAttribute('data-on-click', 'launch-dir-recent');
        b.setAttribute('aria-pressed', String(d === cur));
        const name = d.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || d, root = dirInput()?.dataset.coralRoot || '';
        b.append(el('span', 'team-where-recent-name', name), el('span', 'team-where-recent-path', root && d.startsWith(root) ? '~' + d.slice(root.length) : d));
        b.title = d;
        return b;
    }));
}

/** The choice, drawn into the form's slot: the two radios, and under the second its recent folders and Browse. */
export function renderWhere(slot) {
    const fs = el('fieldset', 'team-where'); fs.id = 'team-where';
    fs.append(el('legend', 'team-where-legend', 'Where does the team work?'));
    const opt = (value, title) => {
        const l = el('label', 'team-where-opt'), r = el('input'); r.type = 'radio'; r.name = 'team-where'; r.value = value;
        const t = el('span', 'team-where-text'); t.append(el('span', 'team-where-title', title)); l.append(r, t); return { l, t, r };
    };
    const a = opt('new', 'A new folder'), b = opt('existing', 'A project I already have');
    const suggest = document.getElementById('launch-team-dir-suggest');
    if (suggest) { suggest.classList.add('team-where-sub'); a.t.append(suggest); } // "~/Coral/<name>. Coral makes it." (folder_suggestion.js)
    b.t.append(el('span', 'team-where-sub', 'The agents read and change the files in it.'));
    const ex = el('div', 'team-where-existing'); ex.id = 'team-where-existing'; ex.hidden = true;
    const recents = document.getElementById('launch-team-dir-recents') || el('div'); recents.id = 'launch-team-dir-recents'; recents.className = 'team-where-recents'; recents.setAttribute('role', 'group'); recents.setAttribute('aria-label', 'Recent folders');
    const browse = document.getElementById('btn-browse-team') || el('button', 'btn'); browse.textContent = 'Browse…'; browse.classList.remove('sv-live-wide');
    const typed = el('div', 'team-where-typed'); typed.id = 'team-where-typed'; typed.hidden = true;
    const typedIn = el('input', 'field'); typedIn.type = 'text'; typedIn.id = 'team-where-typed-path'; typedIn.autocomplete = 'off'; typedIn.spellcheck = false; typedIn.placeholder = 'or type a folder path'; typedIn.setAttribute('aria-label', 'Type a folder path');
    typed.append(typedIn);
    const panel = document.getElementById('dir-browser-team');
    ex.append(recents, browse, typed, ...(panel ? [panel] : []));
    for (const id of ['launch-team-dir-new', 'launch-team-dir-shared']) { const n = document.getElementById(id); if (n) ex.append(n); }
    fs.append(a.l, b.l, ex);
    slot.append(fs);
    a.r.addEventListener('change', () => { if (a.r.checked) useNewFolder(); });
    b.r.addEventListener('change', () => { if (b.r.checked) useExistingFolder(); });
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
    modal.addEventListener('input', e => { // a folder put in the field any other way than the suggestion is "a project I already have"
        const d = e.target; if (!d || d.id !== 'launch-team-dir' || d.dataset.whereMode === 'existing' || d.dataset.suggested === d.value.trim()) return;
        d.dataset.whereMode = 'existing'; paint();
    });
    modal.addEventListener('click', e => {
        const t = e.target.closest && e.target.closest('#btn-browse-team'); if (!t) return;
        queueMicrotask(() => { const p = document.getElementById('dir-browser-team'), typed = document.getElementById('team-where-typed'); if (typed && p) typed.hidden = p.style.display === 'none'; });
    });
}
