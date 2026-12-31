/* The phone workspace keeps its actions in one header; desktop uses the original controls; its header ⋯ menu for the moved send options (#27640) is hidden for now (task #27823). */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { state } from './state.js';
import { sessionTeamKey } from './server_base.js';
import { sendCommandWithTeam, resendInputPrompt, sendBoardProtocol } from './controls.js';
const [{ moreMenu }] = await Promise.all([importOnce('./more_menu.js'), loadStyles('phone_agent_chrome.css')]);
const byId = id => document.getElementById(id);
const openDetails = () => { const button = byId('agent-bar-more'); if (!button) return; button.setAttribute('aria-expanded', String(!!byId('agent-phone-details')?.open)); button.click(); };
const openTeamFiles = () => { const team = sessionTeamKey(state.currentSession); if (team) importOnce('./team_page.js').then(m => m.openTeamPage(team, { tab: 'artifacts' })); };
const header = document.querySelector('#live-session-view .terminal-header');
const dotsIcon = () => byId('agent-bar-more')?.innerHTML || '⋯';

// The desktop header ⋯ (More agent actions) is hidden for now (the Operator, 2026-12-18, task #27823): not drawn, so its three send options are off a computer's header and,
// at 1100 px and below, the header's own Agent details button (#agent-bar-more, hidden while this menu exists) is offered again. Set it back to true to bring the menu back;
// the handlers it calls (controls.js) and their routes stay. The phone header's ⋯ below is a different menu and is kept.
const DESKTOP_HEADER_MORE = false;
if (DESKTOP_HEADER_MORE && header && !byId('agent-header-more-btn')) {
    const desktopActions = [
        ['send-menu-team', 'Send and remind about team messages', () => sendCommandWithTeam(), () => !!(state.currentSession && state.currentSession.board_project)],
        ['send-menu-resend', 'Send starting instructions again', () => resendInputPrompt(), () => state.currentSession?.type === 'live'],
        ['send-menu-protocol', 'Send message-board instructions', () => sendBoardProtocol(), () => !!(state.currentSession && state.currentSession.board_project)],
        ['details', 'Agent details', openDetails, () => innerWidth <= 1100 && innerHeight > 500 && !byId('agent-phone-details')?.hidden],
    ];
    const dWrap = moreMenu('agent-header-more-btn', desktopActions.map(([, label, run]) => ({ label, run })), { wrapClass: 'agent-header-more', menuClass: 'agent-header-more-menu', label: 'More agent actions', restoreFocus: true });
    const dToggle = dWrap.firstElementChild;
    dToggle.className = 'btn btn-quiet btn-icon btn-xs terminal-header-btn agent-header-more-btn';
    dToggle.innerHTML = dotsIcon();
    dToggle.setAttribute('aria-label', 'More agent actions');
    dToggle.title = 'More agent actions';
    const dButtons = [...dWrap.lastElementChild.querySelectorAll('button[role^="menuitem"]')];
    desktopActions.forEach(([id], i) => { dButtons[i].dataset.headerAction = id; });
    dToggle.addEventListener('click', () => {
        desktopActions.forEach(([, , , shown], i) => { dButtons[i].hidden = !shown(); });
    }, true);
    header.setAttribute('data-agent-more', '1');
    header.querySelector('.terminal-header-actions')?.append(dWrap);
}

if (header && !document.body.classList.contains('popout-mode') && !byId('phone-agent-more-btn')) {
    const sources = [
        ['chat-find-btn', 'Find'], ['chat-mine-btn', 'User messages only'], ['terminal-copy-screen-btn', 'Copy screen'], // User messages only (task #30208), a check item in More on a phone (the held-out Your messages toggle's place, tasks #26796 and #26820)
        ['notice-pause-btn', 'Pause'], ['agent-reminders-open', 'Reminder'],
        ['live-view-switch-menu', 'Switch view'],
    ];
    const extras = [
        ['send-menu-options', 'Model and thinking', () => setTimeout(() => byId('options-chip')?.click(), 0), () => !byId('model-chip-bar')?.hidden],
        ['send-menu-keys', 'Keys', () => setTimeout(() => byId('keys-chip')?.click(), 0), () => header.dataset.phoneMode === 'terminal'],
        ['send-menu-team', 'Send and remind about team messages', () => sendCommandWithTeam(), () => !!(state.currentSession && state.currentSession.board_project)],
        ['send-menu-resend', 'Send starting instructions again', () => resendInputPrompt(), () => state.currentSession?.type === 'live'],
        ['send-menu-protocol', 'Send message-board instructions', () => sendBoardProtocol(), () => !!(state.currentSession && state.currentSession.board_project)],
        ['chat-team-files', 'Add files to team…', openTeamFiles, () => !!sessionTeamKey(state.currentSession)],
    ];
    const items = sources.map(([id, label]) => ({ label, run: () => byId(id)?.click() }));
    items.push(...extras.map(([, label, run]) => ({ label, run })));
    items.push({ label: 'Agent details', run: openDetails });
    const wrap = moreMenu('phone-agent-more-btn', items, { wrapClass: 'phone-agent-more', menuClass: 'phone-agent-menu', label: 'Agent actions', restoreFocus: true });
    const toggle = wrap.firstElementChild;
    toggle.innerHTML = dotsIcon();
    toggle.setAttribute('aria-label', 'More agent actions');
    header.querySelector('.terminal-header-actions').append(wrap);
    const menuButtons = [...wrap.lastElementChild.querySelectorAll('button[role^="menuitem"]')];
    [...sources.map(([id]) => id), ...extras.map(([action]) => action), 'details'].forEach((id, i) => { menuButtons[i].dataset.agentAction = id; });
    const context = document.createElement('div'); context.className = 'phone-terminal-context';
    wrap.lastElementChild.prepend(context);
    const dot = document.createElement('span'); dot.className = 'phone-terminal-connection'; dot.setAttribute('role', 'img');
    byId('terminal-header-identity').before(dot);
    const interrupt = document.createElement('button'); interrupt.type = 'button'; interrupt.className = 'btn phone-terminal-interrupt';
    interrupt.textContent = 'Ctrl+C'; interrupt.dataset.onClick = 'cmd-raw-keys'; interrupt.dataset.keys = 'C-c'; interrupt.title = 'Interrupt the terminal (Ctrl+C)';
    interrupt.addEventListener('pointerdown', e => e.preventDefault()); // keep the terminal keyboard open
    document.querySelector('#command-pane .command-editor').before(interrupt);
    const input = byId('command-input'); let originalPlaceholder = input.dataset.hubPlaceholder || input.dataset.awakePlaceholder || input.dataset.normalPlaceholder || input.placeholder;
    const set = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
    const sync = () => {
        const terminal = !byId('capture-wrapper').classList.contains('chat-mode');
        set(header, 'data-phone-mode', terminal ? 'terminal' : 'chat');
        const bar = byId('terminal-statusbar'); const status = bar.dataset.state || 'connecting';
        set(dot, 'data-state', status); set(dot, 'aria-label', `Terminal ${status}`); dot.title = `Terminal ${status}`;
        const description = `${bar.querySelector('.terminal-statusbar-state-text')?.textContent || status} · ${byId('terminal-statusbar-size')?.textContent || ''}`;
        const identityContext = ['terminal-header-team', 'terminal-header-server'].map(id => byId(id)?.textContent.trim()).filter(Boolean).join(' · ');
        const menuContext = [identityContext, terminal ? description : ''].filter(Boolean).join(' · ');
        if (context.textContent !== menuContext) context.textContent = menuContext;
        context.hidden = !menuContext;
        interrupt.disabled = input.disabled || input.readOnly;
        const heldPlaceholder = interrupt.disabled || input.dataset.hubDisabled || input.dataset.sleepDisabled || input.dataset.hooksPlaceholder || input.dataset.notesOn;
        if (!heldPlaceholder) {
            if (input.placeholder !== 'Command…') originalPlaceholder = input.placeholder;
            const placeholder = innerWidth < 640 && terminal ? 'Command…' : originalPlaceholder;
            if (input.placeholder !== placeholder) input.placeholder = placeholder;
        }
    };
    toggle.addEventListener('click', () => {
        const buttons = [...wrap.lastElementChild.querySelectorAll('button[role^="menuitem"]')];
        sources.forEach(([id, label], i) => {
            const source = byId(id), button = buttons[i]; button.hidden = !source || source.hidden;
            button.disabled = !!source?.disabled;
            button.textContent = label;
            if (id === 'live-view-switch-menu') button.textContent = source?.getAttribute('aria-label') || label;
            if (id === 'agent-reminders-open') button.textContent = `Reminders (${byId('agent-reminders-count')?.textContent || '0'})`;
            if (id === 'chat-mine-btn') { button.hidden = !source || header.dataset.phoneMode !== 'chat'; button.setAttribute('role', 'menuitemcheckbox'); button.setAttribute('aria-checked', source?.getAttribute('aria-pressed') || 'false'); }
            if (id === 'notice-pause-btn') { button.textContent = source?.getAttribute('aria-label') || label; button.setAttribute('role', 'menuitemcheckbox'); button.setAttribute('aria-checked', source?.getAttribute('aria-pressed') || 'false'); }
        });
        extras.forEach(([, , , shown], i) => { buttons[sources.length + i].hidden = !shown(); });
        buttons.at(-1).hidden = !!byId('agent-phone-details')?.hidden;
        sync();
    }, true);
    const observer = new MutationObserver(sync);
    observer.observe(byId('capture-wrapper'), { attributes: true, attributeFilter: ['class'] });
    observer.observe(byId('terminal-statusbar'), { attributes: true, childList: true, subtree: true, attributeFilter: ['data-state'] });
    observer.observe(byId('terminal-header-context'), { childList: true, subtree: true, characterData: true });
    observer.observe(input, { attributes: true, attributeFilter: ['disabled', 'readonly', 'placeholder'] });
    window.addEventListener('resize', sync);
    sync();
}
