/* The shortcuts dialog is built only when opened (#17510). */
import { el } from './dom_el.js';
import { tabKeysOn, terminalToggleKey } from './terminal_leave_key.js';
import { importOnce } from './import_once.js';
const SHORTCUT_GROUPS = ['Move between areas', 'Move in a list', 'Inbox rows', 'Agents', 'Chat', 'Terminal', 'Review', 'Search and more'];
const onMac = () => /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');

// The list is the one place that names the keys, in the person's own: a Mac shows Cmd and Option, any other computer Ctrl and Alt (#10579). Each row is [keys, what, group]; the group is the heading it sits under in the dialog (#11246).
// Here, not in shortcuts.js: only this dialog reads it, and shortcuts.js is on the start path (task #25989).
export const shortcutList = (mac = onMac()) => {
    const c = mac ? 'Cmd+' : 'Ctrl+', o = mac ? 'Option' : 'Alt';
    return [[mac ? 'Cmd+Option+N' : 'Alt+N', 'New agent', 'Navigation'], [`${c}P or ${c}K`, 'Search goals, tasks, files, messages, agents and chats', 'Navigation'], [`${c}Shift+P or F1`, 'The command list', 'Navigation'], [`${c},`, 'Settings', 'Navigation'], [`${c}B`, 'Show or hide the sidebar', 'Navigation'],
        [`${c}Shift+F`, 'Search all chats', 'Search'], ['/', 'Search agents (Agents page)', 'Search'], [`${o}+Down or Up`, 'Next or previous agent', 'Navigation'], [`${o}+Shift+Down or Up`, 'Next or previous team', 'Navigation'], [terminalToggleKey, "The agent's terminal, and back to its chat (from the terminal too)", 'Navigation'],
        ['?', 'Show these shortcuts', 'Dialogs'], [`${o}+Shift+U`, 'Toggle user messages only', 'Chat'], ['Any letter', "Type in the open agent's message box", 'Chat'], ['Enter', 'Send a message', 'Chat'], ['Shift+Enter', 'A new line in a message', 'Chat'], ['Escape', 'Back to agent list (empty message box); stop a reply; close a dialog or menu', 'Dialogs'], [`${c}F`, 'Find in a chat', 'Search']];
};

// A row's keys as chips: "Cmd+P or Cmd+K" is two alternatives of two keys each. A bare Up or Down after "Option+Down or" is the same modifiers with the other arrow. A Mac shows its glyphs; any other computer the words.
const GLYPH = { Cmd: '⌘', Option: '⌥', Shift: '⇧', Ctrl: '⌃', Down: '↓', Up: '↑', Escape: 'Esc' };
const GLYPH_NAME = { '⌘': 'Command', '⌥': 'Option', '⇧': 'Shift', '⌃': 'Control', '↓': 'Down arrow', '↑': 'Up arrow' }; // a glyph has no name a screen reader says right: the command sign is read as a place of interest
const keyChips = (keys, mac = onMac()) => {
    const alts = [];
    for (const a of keys.split(' or ')) {
        const parts = a === '+' ? [a] : a.split(/\+(?=.)/);
        if (parts.length === 1 && /^(Up|Down)$/.test(parts[0]) && alts.length) parts.unshift(...alts[alts.length - 1].slice(0, -1));
        alts.push(parts);
    }
    return alts.map(parts => parts.map(k => (mac || /^(Down|Up|Escape)$/.test(k)) ? GLYPH[k] || k : k));
};

/** The dialog's body: a heading and a list for each group, a row being the keys (<dt>, one <kbd> chip a key) beside what they do (<dd>). */
function buildShortcuts(mac = onMac()) {
    const frag = document.createDocumentFragment(), rows = [['Ctrl+. or Ctrl+Shift+.', 'Next or previous area, from anywhere (not in a terminal)', 'Move between areas'], ['F6 or Shift+F6', 'The same (a Mac laptop needs Fn for F6)', 'Move between areas'], ['Right or Enter', 'Into the next area (on a row, a folder or a tab)', 'Move between areas'], ['Left or Esc', 'Back to the area you came from', 'Move between areas'],
        ['G then I', 'Go to Inbox (A Agents, U Automations, S Skills, Q Queues, N Analytics, D Docs)', 'Move between areas'],
        ['Enter', 'Open the focused row', 'Move in a list'], ['.', 'The focused row’s menu', 'Move in a list'], ['X', 'Select the focused row', 'Move in a list'], ['/', 'Search this list', 'Move in a list'],
        ['A', 'Approve (Enter confirms, Esc cancels)', 'Inbox rows'], ['D', 'Deny or request changes', 'Inbox rows'], ['R', 'Reply', 'Inbox rows'], ['E', 'Done or dismiss', 'Inbox rows'], ['S', 'Save or star', 'Inbox rows'], ['Z', 'Undo while the Undo action is shown', 'Inbox rows'],
        ['Z', 'Sleep or wake the focused agent', 'Agents'], ['N', 'New agent', 'Agents'], ['Tab', 'Teams view: each open team’s current row (Up or Down reach the other rows, Sleeping and task links)', 'Agents'], ['Ctrl+]', 'Let go of the terminal', 'Terminal'], ['Ctrl+Shift+Enter', 'The same', 'Terminal'], [terminalToggleKey, 'Back to the chat', 'Terminal'],
        ['J or K', 'Next or previous item', 'Review'], ['Left or Right', 'Files of the item', 'Review'], ['[ or ]', 'Step through comments', 'Review'], ['C', 'Comment', 'Review'],
        ['Up or Down', 'Previous or next row', 'Move in a list'], ['K or J', 'The same (single-letter keys: the switch below turns them off)', 'Move in a list'], ['Home or End', 'First or last row', 'Move in a list'], ...shortcutList(mac), ['J or K', 'Next or previous Inbox item (while a review is open)', 'Navigation'], [`${mac ? 'Cmd' : 'Ctrl'}+Shift+Up or Down`, 'Your previous or next message in a chat (task #24560; from an empty message box too)', 'Chat'], ...(tabKeysOn() ? [[`${mac ? 'Cmd' : 'Ctrl'}+1-9`, 'Open the top tabs, in the order they show', 'Navigation']] : [])]; // #21852: named here, in the lazy dialog, so the start bundle does not grow; Cmd+1-9 only where they work (the app, task #23249)
    for (const group of SHORTCUT_GROUPS) {
        const sec = el('section', 'kbd-group'), h = el('h4', 'group-head', group), dl = el('dl', 'kbd-list');
        for (const [keys, what, g] of rows) {
            if ((['Navigation', 'Search', 'Dialogs'].includes(g) ? 'Search and more' : g) !== group) continue;
            const row = el('div', 'kbd-row'), dt = el('dt', 'kbd-keys');
            if (keys.includes(' then ')) {
                keys.split(' then ').forEach((key, i) => { if (i) dt.append(el('span', 'kbd-or', ' then ')); const combo = el('span', 'kbd-combo'); combo.append(el('kbd', 'kbd-key', key)); dt.append(combo); });
            } else keyChips(keys, mac).forEach((combo, i) => {
                if (i) dt.append(el('span', 'kbd-or', 'or'));
                const pair = el('span', 'kbd-combo'); // a key and its '+' stay on one line
                combo.forEach((k, n) => {
                    if (n && !mac) pair.append(el('span', 'kbd-plus', '+'));
                    const kbd = el('kbd', 'kbd-key', k);
                    if (GLYPH_NAME[k]) kbd.setAttribute('aria-label', GLYPH_NAME[k]);
                    pair.append(kbd);
                });
                dt.append(pair);
            });
            row.append(dt, el('dd', 'kbd-what', what)); dl.append(row);
        }
        sec.append(h, dl); frag.append(sec);
    }
    return frag;
}

/** The search box and the single-letter switch above the list, made once (task #26358): the box narrows the rows and hides a group left empty; the switch turns J and K off (WCAG 2.1.4). */
async function prepareTools(m, body) {
    let tools = document.getElementById('shortcuts-tools');
    if (!tools) {
        tools = el('div', 'shortcuts-tools'); tools.id = 'shortcuts-tools';
        const box = el('input', 'field field-search'); box.type = 'search'; box.id = 'shortcuts-search'; box.placeholder = 'Search keys'; box.setAttribute('aria-label', 'Search keys'); box.autocomplete = 'off';
        const label = el('label', 'shortcuts-letters'), sw = el('input'); sw.type = 'checkbox'; sw.id = 'shortcuts-letters';
        label.append(sw, document.createTextNode(' Single-letter keys (G, J, K and row actions) on; arrows, Enter, Esc and the area keys always work'));
        tools.append(box, label); m.querySelector('.modal-content').insertBefore(tools, body);
        box.addEventListener('input', () => {
            const q = box.value.trim().toLowerCase();
            for (const row of body.querySelectorAll('.kbd-row')) row.hidden = !!q && !row.textContent.toLowerCase().includes(q);
            for (const g of body.querySelectorAll('.kbd-group')) g.hidden = ![...g.querySelectorAll('.kbd-row')].some(r => !r.hidden);
        });
        sw.addEventListener('change', () => importOnce('./kbd_areas.js').then(k => k.setLetters(sw.checked)));
    }
    tools.querySelector('input[type="search"]').value = '';
    const k = await importOnce('./kbd_areas.js');
    tools.querySelector('#shortcuts-letters').checked = k.lettersOn();
}

export async function showShortcuts() {
    const m = document.getElementById('shortcuts-modal'), body = document.getElementById('shortcuts-body');
    if (!m || !body) return;
    body.replaceChildren(buildShortcuts());
    await prepareTools(m, body);
    const close = document.getElementById('shortcuts-close');
    if (close && !close.dataset.wired) {
        close.dataset.wired = '1';
        close.addEventListener('click', () => { m.style.display = 'none'; }); // display-ok: a dialog is hidden by display none, as modal_chrome.js hides every unlisted one
    }
    m.style.display = 'flex'; // display-ok: a .modal shows as a flex overlay, as showAlertModal does
    body.scrollTop = 0;
    // The list is a Tab stop only while it scrolls: a keyboard user reaches the rows below the fold, and a list that fits (or an empty one) is no stop and no 16 px target (phone_layout)
    const sync = () => { body.tabIndex = body.scrollHeight > body.clientHeight + 1 ? 0 : -1; };
    sync();
    if (!body.dataset.syncWired) { body.dataset.syncWired = '1'; window.addEventListener('resize', sync); }
}

