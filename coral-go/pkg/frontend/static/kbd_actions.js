/* Part 2 of the approved keyboard map (#26359). Lazy with kbd_areas: page jumps and actions use
 * the existing controls/models. Letter actions belong to the focused row, never a field. */

import { openRowMenu } from './session_rows.js';
import { importOnce } from './import_once.js';

const shown = e => !!e && !!e.getClientRects().length && !e.disabled && !e.closest('[hidden]');
const buttons = root => [...root.querySelectorAll('button, a[href], [role="button"]')].filter(shown);
const first = (root, pattern) => buttons(root).find(b => pattern.test((b.getAttribute('aria-label') || b.title || b.textContent).trim()));
const jumps = { i: 'hub-inbox', a: 'agents', u: 'automations', s: 'skills', q: 'queue', n: 'tokens', d: 'docs' };
let prefix = 0, pending = null;
const line = document.createElement('span'); line.className = 'sr-only'; line.setAttribute('role', 'status'); document.body.append(line);
export function announce(text) { line.textContent = ''; requestAnimationFrame(() => { line.textContent = text; }); }
function cancel(restore = true) {
    if (!pending) return;
    const { host, origin } = pending; pending = null; host.remove(); if (restore && origin.isConnected) origin.focus();
}
function confirm(row, run) {
    cancel();
    const host = document.createElement('span'), yes = document.createElement('button'), no = document.createElement('button');
    host.className = 'kbd-row-confirm'; host.setAttribute('role', 'group'); host.setAttribute('aria-label', 'Approve? Enter yes, Escape no');
    yes.className = no.className = 'btn btn-small'; yes.type = no.type = 'button'; yes.textContent = 'Approve'; no.textContent = 'Cancel';
    host.append('Approve? Enter yes, Esc no ', yes, no); row.append(host);
    pending = { host, origin: document.activeElement, row, run };
    yes.addEventListener('click', () => { const action = pending?.run; cancel(); action?.(); announce('Approval requested.'); });
    no.addEventListener('click', cancel); yes.focus();
}
export function pendingKey(e) {
    if (!pending) return false;
    if (!pending.host.isConnected || !pending.host.contains(e.target)) { cancel(false); return false; }
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return true; }
    if (e.key === 'Enter') { e.preventDefault(); (e.target.closest('button') || pending.host.querySelector('button')).click(); return true; }
    return false;
}
let rowMenuId = 0;
let controlMenuState = null;
async function controlMenu(row) {
    const [{ moreMenu }, menus] = await Promise.all([importOnce('./more_menu.js'), importOnce('./menu_button.js')]);
    if (!row.isConnected) return;
    if (controlMenuState) {
        controlMenuState.menu.remove();
        for (const attr of ['aria-controls', 'aria-haspopup', 'aria-expanded']) controlMenuState.row.removeAttribute(attr);
    }
    if (!row.hasAttribute('tabindex')) row.tabIndex = -1; // Escape and a completed action return to this row.
    const controls = buttons(row).filter(b => !b.closest('[role="menu"]'));
    const id = `kbd-controls-${++rowMenuId}`;
    const wrap = moreMenu(id + '-toggle', controls.map(b => ({ label: b.matches('.dt-primary, .ir-name') ? 'Open' : (b.getAttribute('aria-label') || b.title || b.textContent).trim(), run: () => b.click() })), { label: 'Row actions', restoreFocus: true });
    const menu = wrap.querySelector('[role="menu"]'); menu.id = id; document.body.append(menu);
    row.setAttribute('aria-controls', id); row.setAttribute('aria-haspopup', 'menu'); row.setAttribute('aria-expanded', 'false'); controlMenuState = { row, menu };
    menus.toggleMenu(row);
}
export function rowKey(e, { letters, area, onJump }) {
    const key = e.key.toLowerCase(), t = e.target;
    if (!(t instanceof Element)) return false; // a keydown aimed at the document (synthetic, or some focus states) is no row's key (task #27441)
    if (e.repeat || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (key === 'escape' && area) { const list = t.closest('.ir-list, .dt-box'); const checked = list && [...list.querySelectorAll('input[type="checkbox"]:checked')]; if (checked?.length) { e.preventDefault(); checked.forEach(b => b.click()); return true; } }
    if (letters && key === 'g') { prefix = Date.now(); e.preventDefault(); announce('Go to: I Inbox, A Agents, U Automations, S Skills, Q Queues, N Analytics, D Docs.'); return true; }
    if (prefix) {
        const waiting = Date.now() - prefix < 2000; prefix = 0;
        const tab = waiting && letters && document.getElementById(`nav-tab-${jumps[key]}`);
        if (shown(tab)) { e.preventDefault(); tab.click(); tab.focus(); onJump?.(); return true; }
        if (waiting) { e.preventDefault(); return true; }
    }
    if (key === '/' && area) {
        const panel = area === 'right' ? t.closest('.agentic-panel.active') : null;
        if (panel) { const box = [...panel.querySelectorAll('input[type="search"], .field-search')].find(shown); if (box) { e.preventDefault(); box.focus(); return true; } return false; }
        const ids = area === 'side' && t.closest('#live-sessions-list') ? ['agent-search-input'] : ['gt-search', 'inbox-search', 'group-search', 'jobs-search', 'skills-search', 'queue-search'];
        const box = ids.map(id => document.getElementById(id)).find(shown) || [...document.querySelectorAll('#group-table-view input[type="search"], #group-table-view .field-search')].find(shown);
        if (box) { e.preventDefault(); box.focus(); return true; }
    }
    const row = t.closest('.ir-row, tr[data-key], li.session-group-item[data-session-id]');
    if (!row || !area || !letters && key !== '.') return false;
    const action = f => { if (!f) return false; e.preventDefault(); f(); return true; };
    if (key === 'x') { const box = row.querySelector('input[type="checkbox"], [role="checkbox"]'); return box ? action(() => box.click()) : false; }
    if (row.matches('li.session-group-item')) {
        if (key === '.') return action(() => row.querySelector('.sidebar-kebab-btn')?.click());
        if (key === 'n') return action(() => { window.showLaunchModal?.(); window._selectLaunchType?.('agent'); });
        if (key === 'z') {
            const button = row.querySelector('.sidebar-kebab-btn'), menu = button && document.getElementById(button.getAttribute('aria-controls'));
            if (!button || !menu || !openRowMenu(button, menu)) return false;
            const sleep = row.querySelector('[data-on-click="agent-sleep"]');
            if (sleep) return action(() => sleep.click());
            return false;
        }
        return false;
    }
    let run = row.matches('.ir-row') ? row[Symbol.for('irKeyboard')]?.(key) : null;
    if (!run && key === '.') { const menu = row.querySelector('[aria-haspopup="menu"]'); run = menu ? () => menu.click() : () => controlMenu(row); }
    const inbox = !!row.closest('#group-table-view[data-group$=":needs"]');
    if (inbox && !run) {
        const patterns = { a: /^(Approve|Allow|Accept)(:|$)/, d: /^(Deny|Request changes)(:|$)/, r: /^(Reply|Answer)(:|$)/, e: /^(Done|Dismiss)(:|$)/, s: /^(Save|Star|Unstar)(:|$)/ };
        const button = patterns[key] && first(row, patterns[key]); if (button) run = () => button.click();
    }
    if (inbox && key === 'z') { const undo = [...document.querySelectorAll('.toast button, .toast a')].filter(shown).find(b => /^Undo/.test(b.textContent.trim())); if (undo) run = () => undo.click(); }
    if (inbox && !run && key === 'a' && row.matches('.nl-question')) { const open = row[Symbol.for('irKeyboard')]?.('r'); if (open) return action(open); } // a question's Approve is in the question it opens (task #27128): A opens it there
    if (!inbox && key !== '.') return false;
    if (!run) return false;
    return action(() => key === 'a' ? confirm(row, run) : run());
}

document.addEventListener('focusin', e => { if (pending && !pending.host.contains(e.target)) cancel(false); });
