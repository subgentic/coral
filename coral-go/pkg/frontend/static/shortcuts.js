/* Keyboard shortcuts (#10050, the Desktop tester: nothing said how to start a chat without the mouse): Alt+N starts a new agent, ? lists the shortcuts (also in the gear menu). Both are ignored while a person is typing in a field, a dialog is open or
 * a terminal has the focus, so they never take a key from the composer or the terminal (Option+N is the tilde dead key on a Mac). The list is the one place that names them. */
import { importOnce } from './import_once.js';
import './dom_el.js'; // shared by lazy dialogs; keep its startup stub available for retryable imports
import { isMacTabKey, isTerminalToggleKey, tabKeysOn } from './terminal_leave_key.js';

// The list is the one place that names the keys, in the person's own: a Mac shows Cmd and Option, any other computer Ctrl and Alt (#10579). Each row is [keys, what, group]; the group is the heading it sits under in the dialog (#11246).
export const shortcutList = (mac = onMac()) => {
    const c = mac ? 'Cmd+' : 'Ctrl+', o = mac ? 'Option' : 'Alt';
    return [[mac ? 'Cmd+Option+N' : 'Alt+N', 'New agent', 'Navigation'], [`${c}P or ${c}K`, 'Jump to an agent, chat, team or goal', 'Navigation'], [`${c}Shift+P or F1`, 'The command list', 'Navigation'], [`${c},`, 'Settings', 'Navigation'], [`${c}B`, 'Show or hide the sidebar', 'Navigation'],
        [`${c}Shift+F`, 'Search all chats', 'Search'], ['/', 'Search agents (Agents page)', 'Search'], [`${o}+Down or Up`, 'Next or previous agent', 'Navigation'], [`${o}+Shift+Down or Up`, 'Next or previous team', 'Navigation'], ['Ctrl+`', "The agent's terminal, and back to its chat (from the terminal too)", 'Navigation'],
        ['?', 'Show these shortcuts', 'Dialogs'], ['Enter', 'Send a message', 'Chat'], ['Shift+Enter', 'A new line in a message', 'Chat'], ['Escape', 'Stop a reply (empty message box); close a dialog or menu', 'Dialogs'], [`${c}F`, 'Find in a chat', 'Search'], [`${c}Shift+Up or Down`, 'Previous or next message you sent in a chat (from an empty message box too)', 'Chat']];
};

const typing = t => !!t && t instanceof Element && !!t.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="dialog"], .modal');
// The chat's message box is the one field Alt+N works in (#10253: a person typing a message could not reach New agent from the keyboard) where Alt+N types nothing: not on a Mac, where Option+N is the tilde dead key
const onMac = () => /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
const inMessageBox = t => t instanceof Element && t.id === 'command-input';
const dialogOpen = () => [...document.querySelectorAll('.modal-overlay, [role="dialog"]')].some(d => d.getClientRects().length > 0 && getComputedStyle(d).display !== 'none');


const navKeys = () => importOnce('./nav_keys.js'); // the keys that move about (tabs, agents, teams, Search all chats), loaded on first use: the start bundle does not carry them
// Cmd+1 to 9 open the top tabs (task #23249) in the Coral app and an installed app window only: in a browser tab they are the browser's own tab keys, left to it.

export function showShortcuts() { return importOnce('./shortcut_dialog.js').then(m => m.showShortcuts()); }

function newAgentShortcut() {
    window.showLaunchModal?.();
    window._selectLaunchType?.('agent');
}

/** Open Inbox > All chats with its search box under the cursor (Cmd/Ctrl+Shift+F, and the command list's Search all chats): in nav_keys.js, loaded when used. */
export const searchAllChats = () => navKeys().then(m => m.searchAllChats());

/** The agent's terminal view, and back to its chat (Ctrl+`). */
function toggleTerminal() {
    const term = document.getElementById('live-view-btn-terminal'), chat = document.getElementById('live-view-btn-chat'), one = document.getElementById('live-view-switch');
    if (one && one.getClientRects().length) { const back = !!term && term.classList.contains('active'); one.click(); if (back) document.getElementById('command-input')?.focus(); return; } // a phone's one switch (#11187)
    if (!term || !term.getClientRects().length) return;
    const back = term.classList.contains('active');
    (back ? chat : term).click();
    if (back) document.getElementById('command-input')?.focus(); // from the terminal the focus was in it: the chat's message box takes it, so the next key is typed there and not into a terminal that is no longer shown (#10749)
}

export function wireShortcuts() {
    if (tabKeysOn()) navKeys().then(m => m.wireTabKeys()); // each top tab names its key (title, aria-keyshortcuts)
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.isComposing) return;
        // The keys people know from VS Code and GoLand (#10579, #10677), from the page and the message box, never in a terminal or with a dialog open: Cmd on a Mac, Ctrl elsewhere (a Mac's Ctrl+B, F, K, P are its text-cursor keys).
        // Browsers keep Ctrl+Tab, Cmd+T, W, N, L and 1-9, so the next agent and team are Alt/Option+Down and Up; Firefox keeps Ctrl+Shift+P (a private window) on Windows and Linux, so F1 opens the command list there too.
        const cmd = onMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey, k = e.key.toLowerCase(), live = () => !dialogOpen() && !e.target.closest?.('.xterm'); // looked up only once a shortcut matches: not on every key typed (perf_budgets: no page-wide lookup per keystroke)
        const to = f => { if (live()) { e.preventDefault(); f(); } }, open = as => to(() => importOnce('./jump_to.js').then(m => m.openJumpTo(as)));
        if (cmd && !e.altKey && !e.shiftKey && (k === 'k' || k === 'p')) return open('jump');
        if ((cmd && !e.altKey && e.shiftKey && k === 'p') || (e.key === 'F1' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)) return open('commands');
        if (cmd && !e.altKey && !e.shiftKey && k === ',') return to(() => window.showSettingsModal());
        if (cmd && !e.altKey && !e.shiftKey && k === 'b') return to(() => window.toggleSidebarRail());
        if (cmd && !e.altKey && e.shiftKey && k === 'f') return to(searchAllChats);
        if (isTerminalToggleKey(e)) { // the one page shortcut that also works from the terminal: it is the way back to the chat, and the terminal does not send it on (xterm_renderer.js)
            if (!dialogOpen()) { e.preventDefault(); toggleTerminal(); }
            return;
        }
        // The person's own messages in a chat (task #24560): Cmd/Ctrl+Shift+Up and Down, since Alt+Up and Down are the agents; from the message box only while it is empty, so a message being typed keeps its cursor keys
        if (cmd && e.shiftKey && !e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && (!typing(e.target) || (inMessageBox(e.target) && !e.target.value.trim()))) return to(() => importOnce('./chat_my_messages.js').then(m => m.jumpMine(e.key === 'ArrowDown' ? 1 : -1)));
        if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && !typing(e.target)) return to(() => navKeys().then(m => { const d = e.key === 'ArrowDown' ? 1 : -1; return e.shiftKey ? m.moveTeam(d) : m.moveAgent(d); }));
        if (cmd && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key) && tabKeysOn() && !(isMacTabKey(e) ? e.target.closest?.('[role="dialog"], .modal') : typing(e.target)) && !dialogOpen()) { e.preventDefault(); return navKeys().then(m => m.openTab(+e.key)); } // on a Mac from a field and the terminal too (task #23277); Ctrl+digit elsewhere not while typing, where a terminal program may want it
        if (e.altKey && (e.ctrlKey !== e.metaKey) && !e.shiftKey && e.code === 'KeyN' && onMac()) { // Cmd+Option+N (the key a Mac's list shows) and Ctrl+Option+N // Ctrl+Option+N: on a Mac the one way from the message box, since Option+N there is the tilde dead key (#10253); from a terminal or a dialog it does nothing, as Alt+N
            if (dialogOpen() || (typing(e.target) && !inMessageBox(e.target))) return;
            e.preventDefault(); newAgentShortcut(); return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyN') { // from the page, the sidebar and the chat's message box (not on a Mac): Option+N is the tilde dead key there, and a terminal has its own meta-n
            if (dialogOpen() || (typing(e.target) && !(inMessageBox(e.target) && !onMac()))) return;
            e.preventDefault(); newAgentShortcut(); return;
        }
        if ((e.key === '?' || e.key === '/') && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target) && !dialogOpen()) { // ? lists the keys; / is Search agents: the sidebar's box takes the key, as in most lists
            const box = document.getElementById('agent-search-input');
            if (e.key === '?') { e.preventDefault(); showShortcuts(); } else if (box && box.getClientRects().length) { e.preventDefault(); box.focus(); }
        }
    });
}
