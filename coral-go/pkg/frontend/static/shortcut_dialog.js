/* The shortcuts dialog is built only when opened (#17510). */
import { el } from './dom_el.js';
import { tabKeysOn } from './terminal_leave_key.js';
const SHORTCUT_GROUPS = ['Navigation', 'Chat', 'Search', 'Dialogs'];
const onMac = () => /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');

// The list is the one place that names the keys, in the person's own: a Mac shows Cmd and Option, any other computer Ctrl and Alt (#10579). Each row is [keys, what, group]; the group is the heading it sits under in the dialog (#11246).
// Here, not in shortcuts.js: only this dialog reads it, and shortcuts.js is on the start path (task #25989).
export const shortcutList = (mac = onMac()) => {
    const c = mac ? 'Cmd+' : 'Ctrl+', o = mac ? 'Option' : 'Alt';
    return [[mac ? 'Cmd+Option+N' : 'Alt+N', 'New agent', 'Navigation'], [`${c}P or ${c}K`, 'Jump to an agent, chat, team or goal', 'Navigation'], [`${c}Shift+P or F1`, 'The command list', 'Navigation'], [`${c},`, 'Settings', 'Navigation'], [`${c}B`, 'Show or hide the sidebar', 'Navigation'],
        [`${c}Shift+F`, 'Search all chats', 'Search'], ['/', 'Search agents (Agents page)', 'Search'], [`${o}+Down or Up`, 'Next or previous agent', 'Navigation'], [`${o}+Shift+Down or Up`, 'Next or previous team', 'Navigation'], ['Ctrl+`', "The agent's terminal, and back to its chat (from the terminal too)", 'Navigation'],
        ['?', 'Show these shortcuts', 'Dialogs'], ['Any letter', "Type in the open agent's message box", 'Chat'], ['Enter', 'Send a message', 'Chat'], ['Shift+Enter', 'A new line in a message', 'Chat'], ['Escape', 'Stop a reply (empty message box); close a dialog or menu', 'Dialogs'], [`${c}F`, 'Find in a chat', 'Search']];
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
    const frag = document.createDocumentFragment(), rows = [...shortcutList(mac), ['J or K', 'Next or previous Inbox item (while a review is open)', 'Navigation'], [`${mac ? 'Cmd' : 'Ctrl'}+Shift+Up or Down`, 'Your previous or next message in a chat (task #24560; from an empty message box too)', 'Chat'], ...(tabKeysOn() ? [[`${mac ? 'Cmd' : 'Ctrl'}+1-9`, 'Open the top tabs, in the order they show', 'Navigation']] : [])]; // #21852: named here, in the lazy dialog, so the start bundle does not grow; Cmd+1-9 only where they work (the app, task #23249)
    for (const group of SHORTCUT_GROUPS) {
        const sec = el('section', 'kbd-group'), h = el('h4', 'group-head', group), dl = el('dl', 'kbd-list');
        for (const [keys, what, g] of rows) {
            if (g !== group) continue;
            const row = el('div', 'kbd-row'), dt = el('dt', 'kbd-keys');
            keyChips(keys, mac).forEach((combo, i) => {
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

export async function showShortcuts() {
    const m = document.getElementById('shortcuts-modal'), body = document.getElementById('shortcuts-body');
    if (!m || !body) return;
    body.replaceChildren(buildShortcuts());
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

