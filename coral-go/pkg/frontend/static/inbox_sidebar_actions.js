import { isPhoneLayout } from './phone_layout.js';
import { importOnce } from './import_once.js';
import { boardTeamKey, sessionServer } from './server_base.js';
import { showView, showToast } from './utils.js';
import { showConfirmModal } from './confirm_dialog.js';
import { skillName, openSkill, loadPendingSkills } from './needs_skills.js';
import { markSeen } from './automation_runs.js';

// The sidebar supplies navigation callbacks; this module owns only row UI and focus.
export function createInboxRowActions({ DT, el, $, openRun, sayLive, runWelcome, refreshGroupTable }) {
let moreMenus = 0;
function dayOldWords(rows) {
    if (!rows.length) return '';
    const names = rows.slice(0, 2).map(a => String(a.name || 'a file').slice(0, 60)).join(', ') + (rows.length > 2 ? ` and ${rows.length - 2} more` : '');
    return rows.length === 1 ? `1 muted file is more than a day old: ${names}. ` : `${rows.length} muted files are more than a day old: ${names}. `;
}

function keepPlace(button) {
    const tr = button.closest('tr'), near = tr && (tr.nextElementSibling || tr.previousElementSibling), key = near && near.dataset.key, spots = [document.scrollingElement];
    for (let e = tr; e; e = e.parentElement) if (e.scrollTop > 0) spots.push(e);
    const tops = spots.map(e => e.scrollTop);
    return async () => {
        for (let i = 0; i < 90 && tr && tr.isConnected; i++) await new Promise(r => requestAnimationFrame(r));
        spots.forEach((e, i) => { e.scrollTop = tops[i]; });
        const next = key && $('group-table-view')?.querySelector(`tr[data-key="${CSS.escape(key)}"]`), to = next ? [...next.querySelectorAll('button, .dt-primary')].find(b => b.getBoundingClientRect().width && !b.classList.contains('dt-star') && !(isPhoneLayout() && b.closest('.inbox-review-actions'))) : $('group-table-view')?.querySelector('input[type=search]'); // the first control that is drawn (a phone row's star is not)
        to?.focus({ preventScroll: true });
    };
}

function svgIcon(d, extra) { const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linejoin': 'round', 'aria-hidden': 'true', ...extra })) svg.setAttribute(k, v); p.setAttribute('d', d); svg.append(p); return svg; }

function changesIcon() { return svgIcon('M2.5 3h11v7.5H7L4 13.5v-3H2.5z'); }

function bookmarkIcon() { return svgIcon('M4 2.5h8v11L8 10.5l-4 3z', { 'stroke-linecap': 'round' }); }

function moreMenu(items, label, { menu: asMenu = false, look = '' } = {}) { // look: 'dots' or 'button' (an outlined More with its arrow), else a computer's word and a phone's dots
    if (items.length === 1 && !asMenu) { // one action is its own button, unless the caller wants the menu (the Saved list's More, #22108)
        const it = items[0], wrap = DT.el('span', 'inbox-row-more inbox-single-action'), button = DT.el('button', `btn btn-quiet btn-small${it.danger ? ' inbox-deny' : ''}`, it.label);
        button.type = 'button'; if (it.label === 'Dismiss') button.classList.add('inbox-dismiss'); button.setAttribute('aria-label', `${it.label}: ${label}`); if (it.title) button.title = it.title;
        button.addEventListener('click', e => { e.stopPropagation(); it.run(button); }); wrap.append(button); return wrap;
    }
    const id = `inbox-more-${++moreMenus}`, wrap = DT.el('span', 'inbox-row-more'), toggle = DT.el('button', 'btn btn-quiet btn-icon inbox-row-more-toggle');
    toggle.type = 'button'; toggle.id = id; toggle.setAttribute('aria-haspopup', 'menu'); toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', `${id}-menu`); toggle.setAttribute('aria-label', `More actions for ${label}`);
    toggle.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="13" cy="8" r="1.5"/></svg>';
    if (look === 'button') { toggle.className = 'btn btn-small inbox-row-more-toggle'; toggle.textContent = 'More'; const arrow = DT.el('span', 'material-icons inbox-more-arrow', 'expand_more'); arrow.setAttribute('aria-hidden', 'true'); toggle.append(arrow); }
    else if (look !== 'dots' && !isPhoneLayout()) { toggle.className = 'btn btn-quiet btn-small inbox-row-more-toggle'; toggle.textContent = 'More'; } // a computer's row says it in a word, like its other buttons (#15722); a phone keeps the dots
    const menu = DT.el('div', 'menu dt-mail-menu'); menu.id = `${id}-menu`; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', `Actions for ${label}`);
    for (const it of items) {
        const b = DT.el('button', `menu-item${it.danger ? ' inbox-deny' : ''}`, it.label); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.setAttribute('aria-label', `${it.label}: ${label}`); if (it.title) b.title = it.title; // the word, then the file: the same name the row's own buttons have
        b.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).closeMenus({ restoreFocus: !isPhoneLayout() || wrap.contains(document.activeElement) }); it.run(b); }); // a phone row's dots are out of sight (#11671): focus goes back to them only for the keyboard that was in the menu
        menu.append(b);
    }
    toggle.addEventListener('click', async e => {
        e.stopPropagation();
        const rowKey = toggle.closest('tr')?.dataset.key;
        const menus = await importOnce('./menu_button.js');
        // Loading the menu module can overlap an inbox refresh. A redraw replaces the row, so open the
        // current button for this row instead of toggling a detached control.
        const live = toggle.isConnected ? toggle : rowKey ? document.querySelector(`#group-table-view tr[data-key="${CSS.escape(rowKey)}"] .inbox-row-more-toggle`) : null;
        if (live) menus.toggleMenu(live);
    });
    wrap.append(toggle, menu); return wrap;
}

function tidyBulkBar(bar) {
    if (!bar || isPhoneLayout()) return;
    if (!bar._tidy) { bar._tidy = new MutationObserver(() => tidyBulkBar(bar)); bar._tidy.observe(bar, { childList: true }); }
    const by = t => [...bar.querySelectorAll(':scope > .dt-bar-action')].find(b => b.textContent.trim() === t);
    by('Approve')?.classList.add('inbox-bulk-approve'); by('Save for later')?.classList.add('inbox-bulk-save'); by('Dismiss')?.classList.add('inbox-bulk-dismiss');
    const menuOnes = ['Changes', 'Mark read', 'Mark unread'].map(by).filter(Boolean);
    if (!menuOnes.length || bar.querySelector(':scope > .inbox-bulk-more')) return;
    const more = moreMenu(menuOnes.map(b => ({ label: b.textContent.trim(), title: b.title || '', run: () => b.click() })), 'the selected items'); more.classList.add('inbox-bulk-more');
    for (const b of menuOnes) b.hidden = true;
    const done = bar.querySelector(':scope > .dt-bar-clear');
    if (done) done.before(more); else bar.append(more);
}

function runActions(run) {
    const box = DT.el('div', 'inbox-review-actions');
    const open = DT.el('button', 'btn btn-small', 'Open'); open.type = 'button';
    open.classList.add('inbox-main-action'); open.setAttribute('aria-label', `Open ${run.name}, failed run`); open.addEventListener('click', () => openRun(run));
    const ignore = () => { markSeen(run); sayLive(`Dismissed the failed run of ${run.name}.`); $('group-table-view')?.querySelector('input[type=search]')?.focus({ preventScroll: true }); };
    box._ignore = ignore;
    if (isPhoneLayout()) { box.append(open, moreMenu([{ label: 'Dismiss', title: 'Take it out of Needs you; nobody is told', run: ignore }], run.name)); return box; } // The sole Dismiss is a direct footer action on phones too (#20203).
    const done = DT.el('button', 'btn btn-small', 'Dismiss'); done.type = 'button';
    done.setAttribute('aria-label', `Dismiss the failed run of ${run.name}`); done.addEventListener('click', ignore);
    box.append(open, done); return box;
}

function skillActions(r) {
    if (r.hub) return DT.el('div', 'inbox-review-actions');
    const box = DT.el('div', 'inbox-review-actions'), name = skillName(r);
    const btn = (cls, text, fn) => { const b = DT.el('button', `btn btn-small ${cls}`.trim(), text); b.type = 'button'; b.setAttribute('aria-label', `${text} the skill ${name}`); b.addEventListener('click', e => { e.stopPropagation(); fn(b); }); return b; };
    box.append(btn('', 'Review', () => openSkill(r)));
    if (!r.has_scripts && !r.not_reviewable) {
        const n = r.file_count || 0, pl = n === 1 ? '' : 's';
        box.append(btn('', 'Approve', a => {
            showConfirmModal(`Approve ${n} file${pl} without opening?`, `${name} has ${n} file${pl} you have not read. Approve it anyway?`,
                () => { a.disabled = true; importOnce('./request_json.js').then(({ requestJson }) => requestJson('POST', `/api/skills/${encodeURIComponent(r.id)}/approve`, { digest: r.digest, scripts_acked: false })).then(() => { showToast(`Approved ${name}.`); loadPendingSkills().then(() => refreshGroupTable('hub-inbox')); }).catch(err => { a.disabled = false; showToast(err.message || 'Could not approve.', true); }); },
                () => openSkill(r), { label: 'Approve', cancelLabel: 'Open it first', danger: false });
        }));
    }
    return box;
}

function firstTeamPart(which) {
    const node = DT.el('div');
    importOnce('./first_team.js').then(m => node.append(m.firstTeamParts()[which])).catch(() => node.append(DT.el('p', 'goals-note', 'Could not load the team launch. Reload the page.')));
    return node;
}

function welcomeActions(w) {
    if (w.id === 'first') return firstTeamPart('actions');
    const box = DT.el('div', 'inbox-review-actions inbox-welcome-actions');
    const go = DT.el('button', `btn btn-small ${w.id === 'agent' ? '' : 'btn-quiet'}`, w.go); go.type = 'button';
    go.classList.add('inbox-main-action'); go.setAttribute('aria-label', `${w.go}: ${w.title}`);
    go.addEventListener('click', () => (w.run ? w.run() : runWelcome(w.id)));
    box.append(go);
    if (w.dismiss) {
        const ignore = () => importOnce('./welcome_swipe.js').then(m => m.dismissWithUndo(w)).catch(() => sayLive('Not dismissed: try again.')); // says it, with Undo in the toast (#17410)
        box.append(moreMenu([...(w.more || []), { label: 'Dismiss', title: 'Take it out of Needs you; nobody is told', run: ignore }], w.title)); // A sole Dismiss is direct at both widths (#20203).
    } // The primary button already offers the non-dismissible welcome action.
    return box;
}

function needsAbout(s) {
    const r = s.review, a = s.operatorAsk, task = s.board_task && s.board_task.status === 'in_progress' ? s.board_task : s.task;
    return { team: r?.team || boardTeamKey(sessionServer(s), a?.board || s.board_project || task?.board || ''), goalId: Number(r?.goal_id || a?.goal_id || s.goal?.id || task?.goal_id) || 0, goalTitle: r?.goal_title || a?.goal_title || s.goal?.title || task?.goal_title || '', taskId: Number(r?.task_id || a?.task_id || task?.id) || 0, taskTitle: r?.task_title || a?.task_title || task?.title || '' };
}

function openPageShell(kindLabel, groupKey) {
    const host = $('inbox-page');
    host.hidden = false;
    host.dataset.saved = '';
    showView('inbox-view'); // a group's table may be on screen: the item is the page now
    $('inbox-local').hidden = false;
    if (isPhoneLayout()) $('inbox-view')?.setAttribute('data-phone-item', '');
    host.replaceChildren();
    const back = el('button', 'back-link', `\u2190 ${kindLabel}`); // the link back to the group's table (the shared one, sidebar_groups.js)
    back.type = 'button'; back.setAttribute('data-on-click', 'inbox-back'); back.dataset.kind = 'hub-inbox'; back.dataset.group = groupKey; // the way back puts the focus on the row it came from
    const phoneBack = el('button', 'back-link inbox-phone-back'); phoneBack.append(el('span', null, `\u2190 ${kindLabel}`)); /* the words in a span: a phone's bar draws the arrow and hides them (layout.css) */ // a phone: back to the folder's table, which has the folders' select on top
    phoneBack.type = 'button'; phoneBack.setAttribute('data-on-click', 'inbox-phone-back');
    host.append(back, phoneBack);
    return host;
}

function focusCameFrom(was) {
    if (!was) return;
    const root = $('group-table-view');
    const id = CSS.escape(String(was.id));
    const pick = () => root && (root.querySelector(`.dt-primary[data-id="${id}"]`) || (was.kind === 'saved' ? root.querySelector(`tr[data-key="msg:${id}"] .dt-primary, .sl-row[data-key="msg:${id}"] .ir-name`) : null)); // the one Saved list keys its rows (#20508, #22108); its title is the shared row's (task #22405)
    const to = row => (row || $('group-table-title'))?.focus({ preventScroll: true });
    const row = pick();
    if (row || was.kind !== 'saved') to(row); else requestAnimationFrame(() => requestAnimationFrame(() => to(pick()))); // the Saved list is drawn by its lazy module, a frame after the table
}

function putBack(table, opener) {
    let frames = 60, steady = 0, stop = false;
    const off = () => { stop = true; for (const t of ['wheel', 'touchstart', 'keydown', 'pointerdown']) table.removeEventListener(t, off, true); };
    for (const t of ['wheel', 'touchstart', 'keydown', 'pointerdown']) table.addEventListener(t, off, { capture: true, once: true, passive: true });
    const step = () => {
        if (stop || !table.isConnected || --frames < 0 || steady >= 12) { off(); return; }
        const tr = opener.key && table.querySelector(`tr[data-key="${CSS.escape(opener.key)}"], .nl-row[data-needs-key="${CSS.escape(opener.key)}"]`), row = tr && (tr.querySelector('.dt-primary') || (tr.hasAttribute('tabindex') || tr.setAttribute('tabindex', '-1'), tr)); // a row with no link of its own takes the focus itself, so Tab goes on to its buttons and Enter does nothing
        const a = document.activeElement, lost = row && !tr.contains(a) && !(a && a.closest && a.closest('input, textarea, select, dialog, [contenteditable]')); // the draw (or the Inbox's own focus reset) moved it off the row
        if (lost) { row.focus({ preventScroll: true }); steady = 0; }
        if (tr || !opener.key) { if (Math.abs(table.scrollTop - opener.scroll) > 1) { table.scrollTop = opener.scroll; steady = 0; } else steady++; }
        requestAnimationFrame(step);
    };
    step();
}
return { keepPlace, changesIcon, bookmarkIcon, moreMenu, tidyBulkBar, runActions, skillActions, firstTeamPart, welcomeActions, putBack, focusCameFrom, openPageShell, dayOldWords, needsAbout };
}
