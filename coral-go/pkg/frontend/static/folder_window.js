/* Choose a folder: the one folder picker window every Browse opens (task #28190, the Operator: "the same browse view across all of our surfaces"; the look is New team's, the Operator-approved mock v4,
 * tasks #24369/#24402). A title bar, a toolbar (Up, the path as ~ > Projects > notes that turns into a field to type one, Filter folders), Recent and Places at the side, the folders beside them, then the
 * chosen folder, Cancel and Use this folder. The list itself is browser.js's, so a folder on another computer is listed by that computer (its resolver); this module only arranges it as a window. */
import { loadStyles } from './lazy_styles.js';
import { loadBrowserEntries, folderServer } from './browser.js';
import { serverFetch, LOCAL_SERVER } from './server_base.js';
import { importOnce } from './import_once.js';
const { tildeFolder } = await importOnce('./folder_suggestion.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const FOLDER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 014.5 5H9l2 2.5h8.5A1.5 1.5 0 0121 9v8.5a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 17.5z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const UP_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 19V6m0 0l-5 5m5-5l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export { FOLDER_ICON };

/** The home folder the field's dialog knows (its data-coral-root), '' when it knows none. */
const homeOf = input => (input?.dataset.coralRoot || input?.closest('[data-coral-root]')?.dataset.coralRoot || '').replace(/[\\/]+$/, '');

/** The Browse button that opens this panel. */
const browseFor = panel => document.querySelector(`[data-browser~="${CSS.escape(panel.id)}"]`);

/** Makes `panel` (a browser.js list: .dir-browser-header with Up, the path and Use this folder, then the list) the Choose a folder window, once. `input` is the field the list writes.
 *  Options (New team's own, team_folder_choice.js): typed, a field to type a path in (made here when not given); onTyped(path), what a typed path does (the list opens it); onCancel(), what Cancel does
 *  (the field goes back to what it held when Browse opened); hideHome, the home folder is left out of Recent (a team is not made in the home folder). */
export function folderWindow(panel, input, opts = {}) {
    if (!panel || panel.dataset.folderWindow) return;
    panel.dataset.folderWindow = '1';
    loadStyles('folder_window.css').catch(() => {});
    const modalContent = () => browseFor(panel)?.closest('.modal-content') || panel.closest('.modal-content'); // the dialog the Browse button is in
    const root = modalContent(); if (root && panel.parentElement !== root) root.append(panel); // out of the form (a container-type form would hold a fixed child inside it)
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Choose a folder'); panel.classList.add('dir-browser-window');
    const title = el('div', 'dir-browser-title'), x = el('button', 'btn-icon', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Cancel');
    title.append(el('b', null, 'Choose a folder'), x); panel.prepend(title);
    const bar = panel.querySelector('.dir-browser-header'), up = bar.querySelector('.dir-browser-up'), pathEl = panel.querySelector('.dir-browser-path'), use = panel.querySelector('.dir-browser-use');
    up.innerHTML = UP_ICON; up.classList.add('dir-browser-upbtn'); up.title = 'Go up'; // the arrow the mock draws
    pathEl.classList.add('sr-only'); // browser.js writes the path here; the crumb below is what is seen
    const tilde = v => tildeFolder(homeOf(input), v);
    const crumb = el('button', 'dir-browser-crumb'); crumb.type = 'button'; crumb.setAttribute('aria-label', 'Folder path, press to type one');
    let typed = opts.typed;
    if (!typed) {
        typed = el('div'); const field = el('input', 'field'); field.type = 'text'; field.autocomplete = 'off'; field.spellcheck = false; field.placeholder = 'Type a folder path'; field.setAttribute('aria-label', 'Type a folder path');
        typed.append(field);
        field.addEventListener('keydown', e => { // a typed path opens in the list (it is not chosen until Use this folder)
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault(); e.stopPropagation();
            const v = field.value.trim(); if (!v) return;
            if (panel._createFolder) { offerCreate(v); return; } // a dialog that can make a folder: a typed one that is not there is offered (task #28182)
            (opts.onTyped || loadBrowserEntries)(v); showCrumb(); crumb.focus();
        });
    }
    // A typed folder that is not there, in a dialog that can make one (panel._createFolder, set by the dialog): the list says so and offers "Create this folder" (task #28182).
    // check=1 answers {missing: true} for a folder that is not there or not one to browse; the server that makes it says which it makes.
    const offerCreate = async v => {
        let missing = false;
        try { missing = !!(await (await serverFetch(folderServer(), `/api/filesystem/list?check=1&path=${encodeURIComponent(v)}`)).json()).missing; } catch (_) { /* listed as before */ }
        if (!missing) { loadBrowserEntries(v); showCrumb(); crumb.focus(); return; }
        const list = panel.querySelector('.dir-browser-list'), li = el('li', 'empty-state dir-browser-missing'), make = el('button', 'btn btn-small btn-primary', 'Create this folder');
        make.type = 'button'; make.setAttribute('aria-label', `Create the folder ${v}`);
        make.addEventListener('click', () => panel._createFolder(v));
        li.append(el('span', null, `There is no folder at ${v}.`), ' ', make); list.replaceChildren(li);
        showCrumb(); make.focus();
    };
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
        crumb.scrollLeft = crumb.scrollWidth; // a deep path shows its end, the folder you are in
    };
    const side = el('div', 'dir-browser-side'), places = el('div', 'dir-browser-places'); side.append(places); bar.after(side);
    const foot = el('div', 'dir-browser-foot'), sel = el('div', 'dir-browser-selected'), cancel = el('button', 'btn', 'Cancel'); cancel.type = 'button';
    sel.append(el('small', null, 'Selected'), el('code')); foot.append(sel, cancel); if (use) foot.append(use);
    panel.append(foot);
    const doCancel = () => {
        if (opts.onCancel) { opts.onCancel(panel); return; }
        panel.style.display = 'none'; // display-ok: the Browse panel's own toggle (browser.js)
        if (input && panel._openedWith !== undefined && input.value !== panel._openedWith) { input.value = panel._openedWith; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); }
        browseFor(panel)?.focus();
    };
    for (const b of [x, cancel]) b.addEventListener('click', doCancel);
    panel.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); doCancel(); } });
    const code = sel.querySelector('code');
    new MutationObserver(() => { code.textContent = tilde(pathEl.textContent); code.title = pathEl.textContent; paintCrumb(); markCurrent(); }).observe(pathEl, { childList: true, subtree: true });
    const markCurrent = () => { // the Recent row that is the folder shown is the highlighted one
        const cur = pathEl.textContent.trim().replace(/[\\/]+$/, '');
        for (const e of panel.querySelectorAll('.dir-browser-recent[data-dir]')) e.classList.toggle('is-current', e.dataset.dir.replace(/[\\/]+$/, '') === cur);
    };
    new MutationObserver(() => { // what browser.js and browser_filter.js add: Recent goes into the side column, the filter into the toolbar; Recent paths say ~
        const r = panel.querySelector(':scope > .dir-browser-recents'); if (r) side.prepend(r);
        const f = panel.querySelector(':scope > .dir-browser-search'); if (f) bar.append(f);
        if (f && wasOpen) focusIn(); // the Filter field comes in after the window opens (browser_filter.js mounts it)
        const home = opts.hideHome ? homeOf(input) : '';
        for (const e of panel.querySelectorAll('.dir-browser-recent')) {
            if (!e.dataset.dir) continue; // a row with nothing to pick is left alone
            if (home && e.dataset.dir.replace(/[\\/]+$/, '') === home) { e.remove(); continue; }
            e.removeAttribute('title'); // the row shows its name and its whole path: a hover tip drew over the window's title (task #28190)
            const p = e.querySelector('.dir-browser-recent-path'), t = tilde(e.dataset.dir);
            if (p && p.textContent.replace(/\u200e/g, '') !== t) p.textContent = t;
        }
        const rr = side.querySelector('.dir-browser-recents'); if (rr) rr.hidden = !rr.querySelector('.dir-browser-recent'); // nothing left to offer: no empty RECENT heading
        markCurrent();
    }).observe(panel, { childList: true, subtree: true });
    let wasOpen = false;
    // Focus goes into the window when it opens: the Filter field (or the crumb until it is there). Escape and Tab then work in the window, not in the dialog behind it (task #28190, UI Accessibility).
    const focusIn = () => {
        if (panel.style.display === 'none') return;
        const f = bar.querySelector('.dir-browser-search'), a = document.activeElement;
        if (f && (!panel.contains(a) || a === crumb)) f.focus({ preventScroll: true });
        else if (!f && !panel.contains(a)) crumb.focus({ preventScroll: true });
    };
    new MutationObserver(() => { // open: the window over the dimmed dialog, the mock's frame (92% x 90% of a 680 x 540 dialog, 96% x 90% of a 640 high sheet on a phone), centred
        const open = panel.style.display !== 'none'; if (!open) { wasOpen = false; return; }
        const mc = modalContent(); if (mc && panel.parentElement !== mc) mc.append(panel);
        const vw = window.innerWidth, vh = window.innerHeight, phone = vw < 600, w = phone ? vw * .96 : Math.min(626, vw - 16), h = Math.min(phone ? 576 : 486, vh - 32);
        panel.style.setProperty('--bw-x', `${(vw - w) / 2}px`); panel.style.setProperty('--bw-y', `${(vh - h) / 2}px`); panel.style.setProperty('--bw-w', `${w}px`); panel.style.setProperty('--bw-h', `${h}px`);
        if (!wasOpen) { wasOpen = true; showCrumb(); drawPlaces(places, input); focusIn(); }
        paintCrumb(); markCurrent();
    }).observe(panel, { attributes: true, attributeFilter: ['style'] });
}

/** Places: Home, and the usual folders in it that exist, on the computer the list is browsing (another computer's home is "~" there). Each opens in the list (it does not choose). */
async function drawPlaces(box, input) {
    const server = folderServer(), local = server === LOCAL_SERVER, home = local ? (homeOf(input) || '~') : '~';
    const key = JSON.stringify([server, home]); if (box.dataset.for === key) return; box.dataset.for = key;
    let names = []; try { const r = await serverFetch(server, `/api/filesystem/list?path=${encodeURIComponent(local ? home : '')}`); names = (await r.json()).entries || []; } catch (_) { /* Home alone */ }
    if (box.dataset.for !== key) return;
    const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/';
    const place = (label, dir) => { const b = el('button', 'dir-browser-place', label); b.type = 'button'; b.addEventListener('click', () => loadBrowserEntries(dir)); return b; };
    box.replaceChildren(el('div', 'dir-browser-recents-label', 'Places'), place('Home', local ? home : ''), ...['Desktop', 'Documents', 'Downloads'].filter(n => names.includes(n)).map(n => place(n, home + sep + n)));
}
