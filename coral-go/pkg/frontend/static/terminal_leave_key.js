/* The terminal's way out for the keyboard (#10345). The terminal keeps Tab and every other key for the shell, so a keyboard user needs a key it hands back: Ctrl+Shift+Escape (a browser gets it on macOS and Linux; on Windows it is Task Manager and
 * never reaches the page) and Ctrl+] (the telnet escape: no shell or agent CLI uses it, and it reaches the page on every OS). */

/** Whether this computer is Windows, where Ctrl+Shift+Escape cannot be the way out. */
export function isWindows() {
    const p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    return /^win/i.test(p);
}

/** The keys that let go of the terminal, in words, for this person's OS. Ctrl+Shift+Enter needs no layout's punctuation: Ctrl+] cannot be typed on an AltGr keyboard (#10497). */
export function leaveKeyWords(windows = isWindows()) {
    return windows ? 'Ctrl+] or Ctrl+Shift+Enter' : 'Ctrl+Shift+Escape, Ctrl+] or Ctrl+Shift+Enter';
}

export const terminalToggleKey = 'Ctrl+`';

export function setTerminalToggleHint(button, label) {
    const title = label + ' (' + terminalToggleKey + ')';
    if (button.title !== title) button.title = title;
    if (!button.hasAttribute('aria-keyshortcuts')) button.setAttribute('aria-keyshortcuts', 'Control+Backquote');
}

/** Whether a keydown is Ctrl+` (any layout: the key by its place), the shortcut list's "the agent's terminal, and back to its chat". In the terminal the page takes it, and the terminal does not send it to the agent (#10749). */
export function isTerminalToggleKey(ev) {
    return !!ev && ev.type === 'keydown' && ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'Backquote';
}

/** Whether Cmd/Ctrl+1-9 open the top tabs here: the Coral app (coral-app sets __CORAL_APP__) or an installed app window. In a browser tab they are the browser's own tab keys (task #23249). */
export const tabKeysOn = () => !!window.__CORAL_APP__ || matchMedia('(display-mode: standalone)').matches;

/** Whether a keydown is Cmd+1-9 on a Mac where they open the top tabs: they work from a field and the terminal too (Cmd+digit types nothing, and Mac apps switch tabs with it), so the terminal does not send them on (task #23277). */
export function isMacTabKey(ev) {
    return !!ev && ev.type === 'keydown' && ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && /^[1-9]$/.test(ev.key) && /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '') && tabKeysOn();
}

/** Whether a keydown is one of the leave keys. Escape is not one: the agent CLIs use it (Esc stops a turn, Esc Esc goes back to edit a message). */
export function isLeaveKey(ev) {
    if (!ev || ev.type !== 'keydown') return false;
    if (ev.key === 'Escape' && ev.ctrlKey && ev.shiftKey) return true;
    if (ev.key === 'Enter' && ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey) return true;
    return ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && (ev.key === ']' || ev.code === 'BracketRight');
}
