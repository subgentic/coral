/* A phone's Settings section bar (task #26252): ⋯ (Copy for an agent, the robot's job) and ✕ (closes Settings in one tap, the Close footer's job) beside the ← and the section's name that settings_nav.js draws.
 * Loaded with the Settings dialog (settings_dialog.js), so none of it is on the start path (task #26319): it puts settings_nav.js's ← in the bar. A wider dialog draws the ← only (components.css). */
import { importOnce } from './import_once.js';
import { onBuilt } from './lazy_dom.js';

const shownPane = modal => [...modal.querySelectorAll('.settings-pane')].find(p => !p.hidden);
const copyBtn = modal => shownPane(modal)?.querySelector('.agent-copy, .agent-copy-labelled'); // the section's own copy button (settings_modal.js), not drawn on a phone

/** Puts the ← in a section bar with ⋯ and ✕ (once). Exported so the module has a name to share in its lazy group (bundle_lazy.go). */
export function addPaneBar(modal) {
    const back = modal.querySelector('.settings-panes > .settings-back');
    if (!back) return;
    const bar = document.createElement('div'); bar.className = 'settings-pane-bar';
    back.replaceWith(bar); bar.append(back);
    const tools = document.createElement('span'); tools.className = 'settings-pane-tools';
    tools.innerHTML = '<span class="settings-pane-morewrap"><button type="button" class="btn btn-icon btn-quiet settings-pane-more" aria-haspopup="menu" aria-expanded="false" aria-controls="settings-pane-menu" aria-label="More actions" title="More actions">&#x22ef;</button>'
        + '<div class="menu settings-pane-menu" id="settings-pane-menu" role="menu" aria-label="More actions" hidden><button type="button" class="menu-item" role="menuitem" data-settings-menu="copy">Copy for an agent</button></div></span>'
        + '<button type="button" class="btn btn-icon btn-quiet settings-pane-close" data-on-click="m-hide-settings-modal" aria-label="Close Settings" title="Close"><span class="material-icons" aria-hidden="true">close</span></button>';
    const more = tools.querySelector('.settings-pane-more'), menu = tools.querySelector('.settings-pane-menu'), wrap = tools.querySelector('.settings-pane-morewrap');
    more.addEventListener('click', async e => { e.stopPropagation(); (await importOnce('./menu_button.js')).toggleMenu(more); });
    menu.addEventListener('click', async e => { if (!e.target.closest?.('[data-settings-menu]')) return; (await importOnce('./menu_button.js')).closeMenus(); copyBtn(modal)?.click(); });
    const fit = () => wrap.toggleAttribute('hidden', !copyBtn(modal)); // nothing to copy: no ⋯
    document.addEventListener('coral-settings-group', fit);
    bar.append(tools); fit();
}
onBuilt('settings-modal', addPaneBar);
