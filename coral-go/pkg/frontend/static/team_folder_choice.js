/* New team, step 1: where the team works (task #24358, UI/UX's approved mock v4). One question, one path, one Browse: the row shows ~/Coral/<team name> (Coral makes it at the launch, and the path follows the name) and Browse…
 * beside it; the folder picker holds the recent folders, and a path can still be typed inside it. A folder picked there replaces the path, and "Use ~/Coral/<name> instead" goes back. The folder itself stays in #launch-team-dir,
 * the one field the rest of the dialog reads (css: team_template_tiles.css). The mode is on its `data-where-mode` ('new' | 'existing'), which the setup check (launch_where.js) reads. */

import { loadBrowserEntries } from './browser.js';
import { serverFetch, LOCAL_SERVER } from './server_base.js';
import { importOnce } from './import_once.js';
const { setNewFolder, tildeFolder, suggestedFolder } = await importOnce('./folder_suggestion.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const dirInput = () => document.getElementById('launch-team-dir');

/** 'new' or 'existing': what the person chose for where the team works. */
export const teamWhereMode = () => dirInput()?.dataset.whereMode || 'new';

/** The default starts at ~/Coral, then follows the team name (#25089). */
const currentName = () => document.getElementById('team-board-name')?.value.trim() || '';

const tilde = v => { const r = dirInput()?.dataset.coralRoot || ''; return tildeFolder(r, v); };
/** The default location before this team has a name (Operator review #25089). */
function teamBasePath() {
    const root = (dirInput()?.dataset.coralRoot || '').replace(/[\\/]+$/, '');
    return root ? root + (root.includes('\\') && !root.includes('/') ? '\\' : '/') + 'Coral' : '';
}
export function isTeamBase() {
    const base = teamBasePath(), value = dirInput()?.value.trim().replace(/[\\/]+$/, '') || '';
    return !dirInput()?.dataset.dirServer && !!base && (value === base || (tilde(base) === '~/Coral' && tilde(value) === '~/Coral'));
}


function paint() {
    const mode = teamWhereMode(), d = dirInput(), v = d?.value.trim() || '';
    document.getElementById('team-form-host')?.setAttribute('data-where', mode);
    const path = document.getElementById('team-where-path'); if (path) { path.textContent = v ? tilde(v) : '…'; path.title = v; }
    const hint = document.getElementById('team-where-hint'); if (!hint) return;
    const reset = document.getElementById('team-where-reset'), line = document.getElementById('team-where-line');
    const again = mode === 'existing' && !!d?.dataset.coralRoot && teamWhereMode() === 'existing';
    line.textContent = mode === 'new' ? (currentName() ? 'Coral makes this folder and starts git in it.' : 'The team gets a new folder here.') : 'The agents read and change the files in this folder.';
    reset.hidden = !again; if (again) reset.textContent = suggestedPath() ? `Use ${tilde(suggestedPath())} instead` : 'Use a new folder instead';
}

/** <root>/Coral/<name> for the name now in the team name box. */
function suggestedPath() { const d = dirInput(); return currentName() && d?.dataset.coralRoot ? suggestedFolder(d.dataset.coralRoot, currentName()) : teamBasePath(); }

/** The default: the field holds <root>/Coral/<name>, which Coral makes at the launch (create_dir). On another computer the Hub's home folder means nothing: the field holds ~/Coral/<name>, unexpanded, and that computer reads ~ as its own home (task #25983). */
export function useNewFolder() {
    const d = dirInput(); if (!d) return;
    d.dataset.whereMode = 'new';
    if (d.dataset.dirServer) { // another computer's team
        const dir = suggestedFolder('~', currentName() || '');
        d.value = currentName() ? dir : '~/Coral'; d.dataset.suggested = d.value;
        paint(); return;
    }
    if (d.dataset.coralRoot && currentName()) setNewFolder(d, currentName(), null);
    else { d.value = teamBasePath(); delete d.dataset.suggested; }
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
    const browse = document.getElementById('btn-browse-team') || el('button', 'btn'); browse.textContent = 'Browse…'; browse.insertAdjacentHTML('afterbegin', FOLDER_ICON); browse.classList.remove('sv-live-wide'); browse.classList.add('team-where-browse');
    row.append(path, browse);
    const hint = el('p', 'team-where-hint'); hint.id = 'team-where-hint';
    const line = el('span'); line.id = 'team-where-line';
    const reset = el('button', 'team-where-reset'); reset.type = 'button'; reset.id = 'team-where-reset'; reset.hidden = true;
    hint.append(line, ' ', reset);
    const typed = el('div', 'team-where-typed'); typed.id = 'team-where-typed';
    const typedIn = el('input', 'field'); typedIn.type = 'text'; typedIn.id = 'team-where-typed-path'; typedIn.autocomplete = 'off'; typedIn.spellcheck = false; typedIn.placeholder = 'or type a folder path'; typedIn.setAttribute('aria-label', 'Type a folder path');
    typed.append(typedIn);
    const panel = document.getElementById('dir-browser-team');
    fs.append(row, hint, ...(panel ? [panel] : []));
    for (const id of ['launch-team-dir-new', 'launch-team-dir-shared', 'launch-team-dir-recents']) { const n = document.getElementById(id); if (n) { n.hidden = true; fs.append(n); } }
    document.getElementById('launch-team-dir-suggest')?.remove(); // the line under the row says it now
    slot.append(fs);
    if (panel) browseWindow(panel, typed);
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
    modal.addEventListener('click', e => { // Browse: remember the folder, so Cancel puts it back (the list writes the field at every step)
        if (!e.target.closest?.('#btn-browse-team')) return;
        const d = dirInput(), p = document.getElementById('dir-browser-team'); if (!d || !p || p.style.display !== 'none') return;
        p._prev = { value: d.value, mode: teamWhereMode(), suggested: d.dataset.suggested, trust: d.dataset.trustChosen };
        if (teamWhereMode() === 'new' && d.dataset.coralRoot) d.value = d.dataset.coralRoot; // ~/Coral/<name> is not on disk yet: the list opens at the home folder (no input event, so the mode stays; Cancel puts the path back)
    }, true);
}

/** Cancel: the field goes back to what it held when Browse opened, and the list closes. */
function cancelBrowse(panel) {
    const d = dirInput(), p = panel._prev; panel.style.display = 'none'; // display-ok: the Browse panel's own toggle (browser.js)
    if (d && p) {
        if (p.mode === 'new') useNewFolder();
        else {
            d.dataset.whereMode = p.mode; d.value = p.value; if (p.trust) d.dataset.trustChosen = p.trust; else delete d.dataset.trustChosen;
            if (p.suggested) d.dataset.suggested = p.suggested; else delete d.dataset.suggested;
            d.dispatchEvent(new Event('input', { bubbles: true })); d.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }
    document.getElementById('btn-browse-team')?.focus();
}

/** The folder list as its own window (mock v4): a title bar, a toolbar (Up, the path as ~ > Projects > notes, Filter folders), Recent and Places at the side, the folders beside them, then the chosen folder, Cancel and Use this folder. The list itself is browser.js's. */
const FOLDER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 014.5 5H9l2 2.5h8.5A1.5 1.5 0 0121 9v8.5a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const UP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 19V6m0 0l-5 5m5-5l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function browseWindow(panel, typed) {
    const modalContent = () => document.querySelector('#launch-modal .modal-content') || document.getElementById('launch-modal');
    const root = modalContent(); if (root && panel.parentElement !== root) root.append(panel); // out of the form (a container-type form would hold a fixed child inside it)
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Choose a folder'); panel.classList.add('dir-browser-window');
    const title = el('div', 'dir-browser-title'), x = el('button', 'btn-icon', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Cancel');
    title.append(el('b', null, 'Choose a folder'), x); panel.prepend(title);
    const bar = panel.querySelector('.dir-browser-header'), up = bar.querySelector('.dir-browser-up'), pathEl = panel.querySelector('.dir-browser-path'), use = panel.querySelector('.dir-browser-use');
    up.innerHTML = UP_ICON; up.classList.add('dir-browser-upbtn'); up.title = 'Go up'; // the arrow the mock draws
    pathEl.classList.add('sr-only'); // browser.js writes the path here; the crumb below is what is seen
    const crumb = el('button', 'dir-browser-crumb'); crumb.type = 'button'; crumb.title = 'Type a folder path'; crumb.setAttribute('aria-label', 'Folder path, press to type one');
    const typedIn = typed.querySelector('input'); typed.hidden = true; typed.classList.add('dir-browser-typed');
    up.after(pathEl, crumb, typed);
    const showCrumb = () => { typed.hidden = true; crumb.hidden = false; };
    crumb.addEventListener('click', () => { crumb.hidden = true; typed.hidden = false; typedIn.value = pathEl.textContent; typedIn.focus(); typedIn.select(); });
    typedIn.addEventListener('blur', showCrumb);
    typedIn.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); showCrumb(); crumb.focus(); } });
    const paintCrumb = () => { // ~ for the home folder, the last folder in bold
        const full = pathEl.textContent.trim(), t = tilde(full), parts = t.split(/[\\/]+/).filter(Boolean), lead = /^[\\/]/.test(t) ? [t[0]] : [];
        const names = [...lead, ...parts];
        crumb.replaceChildren(...names.flatMap((n, i) => [...(i ? [el('i', null, '›')] : []), el(i === names.length - 1 ? 'b' : 'span', null, n)]));
        crumb.title = full || 'Type a folder path'; crumb.scrollLeft = crumb.scrollWidth; // a deep path shows its end, the folder you are in
    };
    const side = el('div', 'dir-browser-side'), places = el('div', 'dir-browser-places'); side.append(places); bar.after(side);
    const foot = el('div', 'dir-browser-foot'), sel = el('div', 'dir-browser-selected'), cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    sel.append(el('small', null, 'Selected'), el('code')); foot.append(sel, cancel); if (use) foot.append(use);
    panel.append(foot);
    for (const b of [x, cancel]) b.addEventListener('click', () => cancelBrowse(panel));
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); cancelBrowse(panel); } });
    const code = sel.querySelector('code');
    new MutationObserver(() => { code.textContent = tilde(pathEl.textContent); code.title = pathEl.textContent; paintCrumb(); markCurrent(); }).observe(pathEl, { childList: true, subtree: true });
    const markCurrent = () => { // the Recent row that is the folder shown is the highlighted one
        const cur = pathEl.textContent.trim().replace(/[\\/]+$/, '');
        for (const e of panel.querySelectorAll('.dir-browser-recent[data-dir]')) e.classList.toggle('is-current', e.dataset.dir.replace(/[\\/]+$/, '') === cur);
    };
    new MutationObserver(() => { // what browser.js and browser_filter.js add: Recent goes into the side column, the filter into the toolbar; the home folder is not a project to offer a team; Recent paths say ~
        const r = panel.querySelector(':scope > .dir-browser-recents'); if (r) side.prepend(r);
        const f = panel.querySelector(':scope > .dir-browser-search'); if (f) bar.append(f);
        const home = (dirInput()?.dataset.coralRoot || '').replace(/[\\/]+$/, '');
        for (const e of panel.querySelectorAll('.dir-browser-recent')) {
            if (!e.dataset.dir) continue; // a row with nothing to pick is left alone
            if (home && e.dataset.dir.replace(/[\\/]+$/, '') === home) { e.remove(); continue; }
            const p = e.querySelector('.dir-browser-recent-path'), t = tilde(e.dataset.dir);
            if (p && p.textContent.replace(/\u200e/g, '') !== t) p.textContent = t;
        }
        const rr = side.querySelector('.dir-browser-recents'); if (rr) rr.hidden = !rr.querySelector('.dir-browser-recent'); // nothing left to offer: no empty RECENT heading
        markCurrent();
    }).observe(panel, { childList: true, subtree: true });
    new MutationObserver(() => { // open: the window over the dimmed step, the mock's frame (92% x 90% of a 680 x 540 dialog, 96% x 90% of a 640 high sheet on a phone), centred
        if (panel.style.display === 'none') return;
        const mc = modalContent(); if (panel.parentElement !== mc) mc.append(panel);
        const vw = window.innerWidth, vh = window.innerHeight, phone = vw < 600, w = phone ? vw * .96 : Math.min(626, vw - 16), h = Math.min(phone ? 576 : 486, vh - 32);
        panel.style.setProperty('--bw-x', `${(vw - w) / 2}px`); panel.style.setProperty('--bw-y', `${(vh - h) / 2}px`); panel.style.setProperty('--bw-w', `${w}px`); panel.style.setProperty('--bw-h', `${h}px`);
        drawPlaces(places); paintCrumb(); markCurrent();
    }).observe(panel, { attributes: true, attributeFilter: ['style'] });
}

/** Places: Home, and the usual folders in it that exist. Each opens in the list (it does not choose). */
async function drawPlaces(box) {
    const home = dirInput()?.dataset.coralRoot; if (!home || box.dataset.for === home) return; box.dataset.for = home;
    let names = []; try { const r = await serverFetch(LOCAL_SERVER, `/api/filesystem/list?path=${encodeURIComponent(home)}`); names = (await r.json()).entries || []; } catch (_) { /* Home alone */ }
    const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/';
    const place = (label, dir) => { const b = el('button', 'dir-browser-place', label); b.type = 'button'; b.title = dir; b.addEventListener('click', () => loadBrowserEntries(dir)); return b; };
    box.replaceChildren(el('div', 'dir-browser-recents-label', 'Places'), place('Home', home), ...['Desktop', 'Documents', 'Downloads'].filter(n => names.includes(n)).map(n => place(n, home + sep + n)));
}
