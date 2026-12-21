/* The keyboard keys that move about the dashboard, loaded on first use (shortcuts.js keeps only the keydown that matches them, so the start bundle does not carry them):
 * Cmd/Ctrl+1 to 9 open the top tabs (task #23249), Alt/Option+Down and Up the next agent or team, Cmd/Ctrl+Shift+F Search all chats. */
import { importOnce, loadedModule } from './import_once.js';
import { state } from './state.js';
import { sessionTeamKey } from './server_base.js';

const onMac = () => /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');

// The top tabs as they show, left to right: a tab hidden on this Coral (Computers, Artifacts, the Hub's Chats) is not counted, so the keys follow the bar the person sees,
// not a list. Under 640 px the bar is one Menu button and no tab shows: the keys do nothing there.
const shownTabs = () => [...document.querySelectorAll('.top-nav-tabs .top-nav-tab')].filter(t => !t.hidden && t.getClientRects().length > 0);

/** Cmd/Ctrl+N: the Nth tab of the bar, opened as a click on it opens it. */
export function openTab(n) {
    const tab = shownTabs()[n - 1];
    if (!tab) return;
    tab.click();
    const a = document.activeElement; // from a field or the terminal (Cmd on a Mac, task #23277): one the new tab hides lets go of the focus, so the next key is not typed out of sight
    if (a && a !== document.body && !a.getClientRects().length) a.blur();
}

/** Each of the first nine tabs names its key: in its tooltip ("Agents (Cmd+2)") and to a screen reader (aria-keyshortcuts). Done again when the pointer or the focus comes to the bar, so a tab shown
 *  or hidden since shifts the numbers before anyone reads them. */
export function labelTabs() {
    const mac = onMac(), shown = shownTabs();
    for (const t of document.querySelectorAll('.top-nav-tabs .top-nav-tab')) {
        if (!('baseTitle' in t.dataset)) t.dataset.baseTitle = t.getAttribute('title') || '';
        const n = shown.indexOf(t) + 1, base = t.dataset.baseTitle;
        if (n >= 1 && n <= 9) {
            const title = `${base || t.dataset.label || t.firstChild?.textContent?.trim() || ''} (${mac ? 'Cmd' : 'Ctrl'}+${n})`.trim();
            if (t.title !== title) t.title = title;
            if (t.getAttribute('aria-keyshortcuts') !== `${mac ? 'Meta' : 'Control'}+${n}`) t.setAttribute('aria-keyshortcuts', `${mac ? 'Meta' : 'Control'}+${n}`);
        } else {
            if (base) t.title = base; else t.removeAttribute('title');
            t.removeAttribute('aria-keyshortcuts');
        }
    }
}

export function wireTabKeys() {
    labelTabs();
    const nav = document.querySelector('.top-nav-tabs');
    if (!nav || nav._tabKeys) return;
    nav._tabKeys = true;
    nav.addEventListener('pointerover', labelTabs, { passive: true });
    nav.addEventListener('focusin', labelTabs);
}

/** Open Inbox > All chats with its search box under the cursor (Cmd/Ctrl+Shift+F, and the command list's Search all chats). */
export function searchAllChats() {
    window.switchNavTab('hub-inbox', { folder: 'chats' });
    const ok = state.inboxNavCurrent;
    importOnce('./inbox_tab.js').then(m => m.selectInboxTab('chats', ok)).then(ran => {
        if (ran === false) return;
        let tries = 0;
        const find = () => { if (ok && !ok()) return; const box = document.getElementById('gt-search'); if (box && box.getClientRects().length) box.focus(); else if (++tries < 20) setTimeout(find, 50); }; // sleep-ok: the folder draws over frames
        find();
    });
}

/** The next or previous agent of the list, as it is drawn (Alt/Option+Down and Up), and the next or previous team. */
export function moveAgent(by) {
    // The desktop Teams list folds a team (task #27886): a folded team's row is a step too, and stepping onto it opens its roster and goes on into it, so every agent is reached, folded or not.
    const list = document.getElementById('live-sessions-list'), DT = loadedModule('./desktop_teams.js'), teamsList = !!(DT && list && list.classList.contains('desktop-teams-list') && list.getClientRects().length);
    const steps = () => [...(teamsList ? list : document).querySelectorAll(teamsList ? 'li.desktop-team-row:not(.is-open), .session-group-item[data-session-id]' : '.session-group-item[data-session-id]')].filter(r => r.getClientRects().length && (r.dataset.name || r.classList.contains('desktop-team-row')));
    for (let tries = 0; tries < 100; tries++) {
        const rows = steps(), at = rows.findIndex(r => r.getAttribute('aria-current') === 'true'), to = rows[(at + by + rows.length) % rows.length] || null;
        if (!to) return;
        if (!to.classList.contains('desktop-team-row')) return window.selectLiveSession(to.dataset.name, to.dataset.agentType, to.dataset.sessionId, to.dataset.server || '', { focusChat: true }); // the keyboard goes to its message box (task #25989); the next press moves on from the empty box too (shortcuts.js)
        if (!DT.unfoldTeam(to.querySelector('[data-team]')?.dataset.team)) return; // opened: its rows now sit next to the current one; a team that would not open ends the step
    }
}
export function moveTeam(by) {
    const teams = [...new Set((state.liveSessions || []).map(s => sessionTeamKey(s)).filter(Boolean))];
    const at = teams.indexOf(state.selectedTeam || (state.currentSession && sessionTeamKey(state.currentSession)) || '');
    if (teams.length) window.openTeamPage(teams[(at + by + teams.length) % teams.length], { tab: state.lastTeamTab || 'goals' });
}

/** The arrow keys the start-path handler in shortcuts.js hands over: Alt/Option+Down or Up is the next or previous agent (with Shift the team); Cmd/Ctrl+Shift+Down or Up goes to your next or previous message in the chat (#24560). It stays small there: that file is on the start path. */
export const moveBy = e => {
    const d = e.key === 'ArrowDown' ? 1 : -1;
    if (!e.altKey) return importOnce('./chat_my_messages.js').then(m => m.jumpMine(e.key));
    return e.shiftKey ? moveTeam(d) : moveAgent(d);
};
