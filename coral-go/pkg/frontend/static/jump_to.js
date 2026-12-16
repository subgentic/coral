/* Quick open and the command list (#10579, #10677; the keys VS Code and GoLand people know): Cmd/Ctrl+P or K opens Jump to, a box that opens any agent, chat, team or goal by name; Cmd/Ctrl+Shift+P (or F1) opens the
 * command list: Settings, the Inbox, a team's Goals, Tasks and Messages ... Up and Down move through the matches (the one menu keyboard), Enter opens one, Escape closes the box and the focus goes back where it was (the
 * dialog's own focus handling). The agents are the live list's; chats are the History list's search (a short read per pause in typing); goals are the open goals of every team, read once when the box opens. The box is a
 * combobox over a listbox; a line says when nothing matches. Names are set as text. */
import { state } from './state.js';
import { ensureBuilt } from './lazy_dom.js';
import { attachDialogFocus } from './dialog_focus.js';
import { historyLabel, hitWithoutTitle } from './history_label.js';
import { menuMove } from './menu_keys.js';
import { importOnce } from './import_once.js';
import { searchAllChats, showShortcuts } from './shortcuts.js';
import { sessionServer, serverFetch, sessionTeamKey, keyLabel, isCloud } from './server_base.js';
import { debounce } from './debounce.js';
import { whenText } from './when_text.js';

let matches = [], current = -1, seq = 0, mode = 'jump', goals = [], tab = 'all';
/** The scopes of the box, as GoLand's Search Everywhere has them (task #26571): All is the grouped view, the others show one kind as a longer list. */
const TABS = [['all', 'All'], ['goals', 'Goals'], ['tasks', 'Tasks'], ['artifacts', 'Files'], ['messages', 'Messages'], ['agents', 'Agents & teams']];
const KIND_OF = { goals: 'goal', tasks: 'task', artifacts: 'artifact', messages: 'message' };
const $ = id => document.getElementById(id);
const label = s => s.display_name || s.name || 'Agent';
const here = () => state.selectedTeam || (state.currentSession && sessionTeamKey(state.currentSession)) || ''; // the team the person is in: its page, or its agent's
const go = tab => () => window.switchNavTab(tab);
const team = tab => () => window.openTeamPage(here(), { tab });
const COMMANDS = () => [
    ['Settings', () => window.showSettingsModal()], ['New agent', () => window.showLaunchModal() || window._selectLaunchType?.('agent')], ['New team', () => window.showLaunchModal() || window._selectLaunchType?.('team')],
    ['Go to Inbox', go('hub-inbox')], ['Go to Agents', go('agents')], ['Go to Automations', go('automations')], ['Go to Docs', go('docs')], ['Show or hide the sidebar', () => window.toggleSidebarRail()],
    ['Search all chats', searchAllChats], ['Keyboard shortcuts (?)', showShortcuts],
    ...(here() ? [['Goals', 'goals'], ['Tasks', 'tasks'], ['Messages', 'messages'], ['Agents', 'agents'], ['Artifacts', 'artifacts']].map(([n, t]) => [`${keyLabel(here())}: ${n}`, team(t)]) : []),
].map(([text, open]) => ({ label: text, open }));

const GROUP_ORDER = ['agent', 'team', 'goal', 'task', 'artifact', 'message', 'chat'];
/** A chat's name in the box: its title, or "Untitled chat" for one that has none (never its raw id). */
const chatName = c => { const n = historyLabel(c); return /^(Chat [\w-]{1,8}|b-[\w-]+)$/.test(n) ? 'Untitled chat' : n; };
const GROUPS = { agent: 'Agents', team: 'Teams', goal: 'Goals', task: 'Tasks', artifact: 'Files', message: 'Messages', chat: 'Chats', command: '' };
function draw(none) {
    const nodes = []; let last = '';
    matches.forEach((m, i) => {
        if (m.group && m.group !== last) { // a heading names the kind of the rows under it; it is no stop of the keyboard (task #26571)
            last = m.group;
            const h = document.createElement('li'); h.className = 'jump-group'; h.setAttribute('role', 'presentation'); h.textContent = GROUPS[m.group] || ''; nodes.push(h);
        }
        const li = document.createElement('li');
        li.className = 'menu-item jump-option'; li.id = `jump-opt-${i}`; li.dataset.i = String(i); li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(i === current));
        if (m.detail) { const t = document.createElement('span'), d = document.createElement('span'); t.className = 'jump-title'; t.textContent = m.label; d.className = 'jump-detail'; d.textContent = m.detail; const col = document.createElement('div'); col.className = 'jump-col'; col.append(t, d); li.append(col); li.setAttribute('aria-label', `${m.label}, ${m.detail}`); } else li.textContent = m.label;
        nodes.push(li);
    });
    $('jump-list').replaceChildren(...nodes);
    if (current >= 0) $('jump-input').setAttribute('aria-activedescendant', `jump-opt-${current}`); else $('jump-input').removeAttribute('aria-activedescendant'); // nothing to point at when nothing matches
    $('jump-status').textContent = none && !matches.length ? 'No matches' : '';
    $(`jump-opt-${current}`)?.scrollIntoView({ block: 'nearest' });
}

function choose(i) {
    if (!matches[i]) return; // Enter or a click with no match under it leaves the box open
    $('jump-modal').style.display = 'none'; // display-ok: the same inline state the dialog was opened with
    matches[i].open();
}

const has = (words, text) => words.every(w => text.toLowerCase().includes(w));

/** One result row of the box from a hit of GET /api/jump-search: the title, then the team's name, the state and the age (set as text); Enter opens it in place on its team's page. */
const OPEN = {
    goal: h => window.openTeamPage(h.board, { tab: 'goals', item: Number(h.id) }),
    task: h => window.openTeamPage(h.board, { tab: 'tasks', item: Number(h.id) }),
    artifact: (h, q) => window.openTeamPage(h.board, { tab: 'artifacts', query: q, file: h.id, fileName: h.title }), // the list for these words, with the picked file open in it (task #26958)
    message: h => window.openTeamPage(h.board, { tab: 'messages', item: Number(h.id) }), // the Board at the picked message
};
const duplicateNames = hits => new Set(hits.filter((h, i) => hits.some((other, j) => i !== j && other.title === h.title)).map(h => h.title));
const resultRow = (kind, q, duplicates = new Set()) => h => ({ group: kind, label: `${kind === 'task' ? 'Task #' + h.id + ' · ' : kind === 'goal' ? 'Goal #' + h.id + ' · ' : ''}${h.title || 'Untitled'}`, detail: [h.team, h.state || '', kind === 'artifact' && duplicates.has(h.title) ? 'File ' + String(h.id).slice(-8) : '', h.snippet && h.snippet !== h.title ? h.snippet : '', whenText(h.at)].filter(Boolean).join(' · '), open: () => OPEN[kind](h, q) });

let searched = '', shown = ''; // shown: the scope and words the list on screen is the answer for; asking again for the same ones (the open goals arriving late, a repeated input event) keeps it up until the new answer replaces it, never a blank list in between
async function search() {
    const text = $('jump-input').value.trim().toLowerCase(), mine = ++seq, words = text.split(/\s+/).filter(Boolean);
    searched = $('jump-input').value; const key = `${mode}|${tab}|${text}`, keep = shown === key; shown = '';
    const reef = !isCloud() && words.includes('reef') ? [{ label: 'Reef', open: () => importOnce('./nav.js').then(m => m.go({ view: 'reef' })) }] : [];
    if (mode === 'commands') { matches = [...reef, ...COMMANDS()].filter(c => has(words, c.label)); current = matches.length ? 0 : -1; draw(true); return; }
    const agents = (state.liveSessions || []).filter(s => !s.archived && !s.team_archived && has(words, `${label(s)} ${s.name || ''} ${s.board_project || ''}`)).slice(0, 8)
        .map(s => ({ label: s.board_project ? `${label(s)} (${keyLabel(s.board_project)})` : label(s), open: () => window.selectLiveSession(s.name, s.agent_type, s.session_id || '', sessionServer(s), { focusChat: true }) }));
    const teams = [...new Set((state.liveSessions || []).map(s => sessionTeamKey(s)).filter(Boolean))].filter(k => has(words, keyLabel(k))).slice(0, 5)
        .map(k => ({ label: `${keyLabel(k)} (team)`, open: () => window.openTeamPage(k, { tab: 'goals' }) }));
    const found = words.length ? goals.filter(g => has(words, g.title || '')).slice(0, 6).map(g => ({ label: g.title, detail: keyLabel(g.board_id), key: `${g.board_id}:${g.id}`, open: () => window.openTeamPage(g.board_id, { tab: 'goals', item: g.id }) })) : [];
    if (tab === 'agents') { matches = [...reef, ...agents.map(m => ({ ...m, group: 'agent' })), ...teams.map(m => ({ ...m, group: 'team' }))]; current = matches.length ? 0 : -1; draw(true); return; }
    if (tab !== 'all') { // one kind, as a longer list (up to 30) and a way to its own page
        if (!keep) { matches = []; current = -1; draw(!words.length); }
        if (!words.length) { $('jump-status').textContent = `Type to search ${TABS.find(t => t[0] === tab)[1].toLowerCase()}`; return; }
        const work = isCloud() ? null : await serverFetch('', `/api/jump-search?${new URLSearchParams({ q: text, kind: tab })}`).then(r => r.ok ? r.json() : null).catch(() => null);
        if (mine !== seq) return;
        const hits = (work && work.groups && work.groups[tab]) || [], kind = KIND_OF[tab];
        matches = hits.map(resultRow(kind, text, duplicateNames(hits)));
        if (hits.length) matches.push({ group: kind, label: `See all ${TABS.find(t => t[0] === tab)[1].toLowerCase()} in ${hits[0].team}`, open: () => window.openTeamPage(hits[0].board, { tab, query: tab === 'tasks' ? String(new URLSearchParams({ q: text })) : text }) });
        current = matches.length ? 0 : -1; draw(true); shown = key; return;
    }
    const local = [...reef, ...agents.map(m => ({ ...m, group: 'agent' })), ...teams.map(m => ({ ...m, group: 'team' })), ...found.map(m => ({ ...m, group: 'goal' }))];
    if (!keep) { matches = local; current = matches.length ? 0 : -1; draw(!words.length); }
    if (!words.length) return;
    const [work, chats] = await Promise.all([ // goals, tasks, files and messages of every team (task #26571): one read of this computer, the chats the History list's own search
        isCloud() ? null : serverFetch('', `/api/jump-search?${new URLSearchParams({ q: text })}`).then(r => r.ok ? r.json() : null).catch(() => null),
        serverFetch('', `/api/sessions/history?${new URLSearchParams({ q: text, page_size: '6' })}`).then(r => r.json()).catch(() => null),
    ]);
    if (mine !== seq) return;
    const g = (work && work.groups) || {};
    const order = /^#\d+$/.test(text) ? ['task', 'goal', ...GROUP_ORDER.filter(k => k !== 'task' && k !== 'goal')] : GROUP_ORDER;
    const serverRows = [
        ...(g.goals || []).map(resultRow('goal', text)), ...(g.tasks || []).map(resultRow('task', text)), ...(g.artifacts || []).map(resultRow('artifact', text, duplicateNames(g.artifacts || []))), ...(g.messages || []).map(resultRow('message', text)),
    ];
    // After the authoritative answer arrives, All uses the same goals as the Goals tab.
    matches = [...local.filter(m => !(work && text.length >= 2) || m.group !== 'goal'), ...serverRows].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
    if (chats && chats.sessions) matches = [...matches, ...chats.sessions.filter(c => c.session_id).map(c => ({ group: 'chat', label: chatName(c), detail: [hitWithoutTitle(c) || (chatName(c) === 'Untitled chat' ? 'Matched in conversation' : ''), whenText(c.last_timestamp || c.first_timestamp)].filter(Boolean).join(' · '), open: () => window.selectHistorySession(c.session_id) }))];
    current = matches.length ? Math.max(0, Math.min(current, matches.length - 1)) : -1;
    if (mine === seq) { draw(true); shown = key; }
}

/** Another scope: the tabs show which one is on, the words stay and the list is read again for it. */
function setTab(id) {
    tab = id;
    for (const b of document.querySelectorAll('#jump-tabs [data-tab]')) { const on = b.dataset.tab === id; b.setAttribute('aria-selected', String(on)); if (on) b.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }
    search();
}

/** Open the box: Jump to ('jump', Cmd/Ctrl+P or K) or the command list ('commands', Cmd/Ctrl+Shift+P). */
export async function openJumpTo(as = 'jump', opener = null) {
    await importOnce('./lazy_styles.js').then(m => m.loadStyles('jump_to.css')).catch(() => {}); // the groups' look; the box still works without it
    const modal = ensureBuilt('jump-modal'), input = $('jump-input');
    mode = as;
    if (!modal.dataset.wired) {
        modal.dataset.wired = '1';
        input.addEventListener('input', debounce(() => search(), 150));
        const tabs = document.createElement('div'); tabs.id = 'jump-tabs'; tabs.className = 'tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Search in');
        for (const [id, name] of TABS) { const b = document.createElement('button'); b.type = 'button'; b.className = 'tab'; b.id = `jump-tab-${id}`; b.dataset.tab = id; b.setAttribute('role', 'tab'); b.tabIndex = -1; b.textContent = name; tabs.append(b); }
        tabs.addEventListener('mousedown', e => e.preventDefault()); // the box keeps the focus
        tabs.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
        input.before(tabs);
        $('jump-list').addEventListener('mousedown', e => e.preventDefault()); // the box keeps the focus
        $('jump-list').addEventListener('click', e => choose(Number(e.target.closest('li[role=option]')?.dataset.i ?? -1)));
        input.addEventListener('keydown', e => {
            if (e.key === 'Tab' && mode === 'jump' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); setTab(TABS[(TABS.findIndex(t => t[0] === tab) + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length][0]); return; } // Tab and Shift+Tab cycle the scopes, as in GoLand; the words stay
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const to = menuMove(e.key, matches.length, current); if (to >= 0) { current = to; draw(); } } // Home and End stay the box's caret keys
            else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if ($('jump-input').value !== searched) search(); choose(current); } // typed and Enter inside the 150 ms wait: the list is the one for these words, not the last one drawn (the box set the matches before its first await)
        });
    }
    const name = as === 'commands' ? 'Command' : 'Search goals, tasks, files, messages, agents and chats';
    $('jump-title').textContent = as === 'commands' ? 'Commands' : 'Search';
    $('jump-tabs').hidden = as === 'commands'; tab = 'all';
    for (const b of document.querySelectorAll('#jump-tabs [data-tab]')) { b.setAttribute('aria-selected', String(b.dataset.tab === 'all')); }
    input.setAttribute('aria-label', name); input.placeholder = name;
    input.value = ''; shown = '';
    goals = [];
    if (as === 'jump') importOnce('./inbox_coral.js').then(m => m.listInboxGoals()).then(rows => { goals = rows || []; if (mode === 'jump' && $('jump-input').value.trim()) search(); }).catch(() => {}); // the open goals of every team, once
    modal.style.display = 'flex'; // display-ok: a dialog is shown as the flex container the .modal rule centres
    attachDialogFocus(modal);
    if (opener) modal._focusOpener = opener;
    search();
    input.focus();
}
