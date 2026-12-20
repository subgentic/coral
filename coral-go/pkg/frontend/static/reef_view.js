/* Hidden aquarium: all artwork, feed reads and keeper controls load only when opened. */
import { state } from './state.js';
import { showView, onViewShown } from './view_switch.js';
import { isCloud } from './server_base.js';
import { loadStyles } from './lazy_styles.js';

let host;
export async function showReef() {
    if (isCloud()) return;
    await loadStyles('reef_view.css');
    if (!host) {
        host = document.createElement('section'); host.id = 'reef-view';
        document.getElementById('welcome-screen').parentNode.append(host);
        onViewShown(id => { if (id !== 'reef-view') host.replaceChildren(); });
        new MutationObserver(() => { const doc = host.querySelector('iframe')?.contentDocument; if (doc?.documentElement) doc.documentElement.dataset.theme = document.documentElement.dataset.theme || 'dark'; }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    const frame = document.createElement('iframe'); frame.setAttribute('aria-label', 'The Reef');
    const url = new URL('./reef/index.html', import.meta.url);
    url.pathname = url.pathname.replace(/^\/static\/bb\//, '/static/b/');
    frame.src = url.href + '?' + new URLSearchParams({ board: state.selectedTeam || '', theme: document.documentElement.dataset.theme || 'dark' });
    host.replaceChildren(frame); showView('reef-view');
}
