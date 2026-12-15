/* The phone workspace keeps its actions in one header; desktop uses the original controls. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
const [{ moreMenu }] = await Promise.all([importOnce('./more_menu.js'), loadStyles('phone_agent_chrome.css')]);
const byId = id => document.getElementById(id);
const sendAction = action => [...document.querySelectorAll('.mobile-send-menu [data-on-click]')].find(button => button.dataset.onClick === action);
const header = document.querySelector('#live-session-view .terminal-header');
if (header && !document.body.classList.contains('popout-mode') && !byId('phone-agent-more-btn')) {
    const sources = [
        ['chat-find-btn', 'Find'], ['chat-mine-btn', 'Your messages'], ['terminal-copy-screen-btn', 'Copy screen'], // Your messages is in More on a phone: the header stays one row (task #26796)
        ['notice-pause-btn', 'Pause'], ['agent-reminders-open', 'Reminder'],
        ['live-view-switch-menu', 'Switch view'],
    ];
    const extras = [['send-menu-options', 'Model and thinking'], ['send-menu-keys', 'Keys'], ['send-menu-team', 'Send and remind about team messages'], ['chat-team-files', 'Add files to team…']];
    const items = sources.map(([id, label]) => ({ label, run: () => byId(id)?.click() }));
    items.push(...extras.map(([action, label]) => ({ label, run: () => sendAction(action)?.click() })));
    items.push({ label: 'Agent details', run: () => { const button = byId('agent-bar-more'); button.setAttribute('aria-expanded', String(!!byId('agent-phone-details')?.open)); button.click(); } });
    const wrap = moreMenu('phone-agent-more-btn', items, { wrapClass: 'phone-agent-more', menuClass: 'phone-agent-menu', label: 'Agent actions', restoreFocus: true });
    const toggle = wrap.firstElementChild;
    toggle.innerHTML = byId('agent-bar-more')?.innerHTML || '⋯';
    toggle.setAttribute('aria-label', 'More agent actions');
    header.querySelector('.terminal-header-actions').append(wrap);
    const menuButtons = [...wrap.lastElementChild.querySelectorAll('button[role^="menuitem"]')];
    [...sources.map(([id]) => id), ...extras.map(([action]) => action), 'details'].forEach((id, i) => { menuButtons[i].dataset.agentAction = id; });
    const switchButton = byId('live-view-switch');
    const switchSlot = document.createComment('desktop view-switch position');
    switchButton.before(switchSlot);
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
        const panel = byId('popout-panel-toggle-btn');
        if (innerWidth < 640 && switchButton.nextElementSibling !== panel) panel.before(switchButton);
        else if (innerWidth >= 640 && switchSlot.nextSibling !== switchButton) switchSlot.after(switchButton);
        if (innerWidth < 640 && terminal && document.activeElement === switchButton) toggle.focus();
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
            if (id === 'live-view-switch-menu') button.textContent = byId('live-view-switch')?.getAttribute('aria-label') || label;
            if (id === 'agent-reminders-open') button.textContent = `Reminders (${byId('agent-reminders-count')?.textContent || '0'})`;
            if (id === 'chat-mine-btn') { button.hidden = !source || header.dataset.phoneMode !== 'chat'; button.setAttribute('role', 'menuitemcheckbox'); button.setAttribute('aria-checked', source?.getAttribute('aria-pressed') || 'false'); }
            if (id === 'notice-pause-btn') { button.textContent = source?.getAttribute('aria-label') || label; button.setAttribute('role', 'menuitemcheckbox'); button.setAttribute('aria-checked', source?.getAttribute('aria-pressed') || 'false'); }
        });
        extras.forEach(([action], i) => { const source = sendAction(action); buttons[sources.length + i].hidden = !source || source.hidden || (action === 'send-menu-keys' && header.dataset.phoneMode !== 'terminal'); });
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
