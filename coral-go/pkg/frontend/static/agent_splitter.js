/* The agent dock has one more stop beyond the normal split. Store "full" in
 * the existing width key so that the edge follows the window after reload. */
import { dockKey } from './dock_page.js';
import { DOCK_MIN_WIDTH, dockMaxWidth } from './dock_resize.js';
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { setAttr } from './dom_write.js';

await loadStyles('agent_splitter.css');

const panel = document.getElementById('agentic-state');
const row = panel.parentElement;
const handle = document.getElementById('task-bar-resize-handle');
const key = () => dockKey('coral-taskbar-width');
const full = () => row.classList.contains('dock-full');
const clamp = width => Math.max(DOCK_MIN_WIDTH, Math.min(width, dockMaxWidth(row)));
const EDGE = 24; // the last 24px snap to full width, with no unusably thin chat in between
const enabled = () => panel.dataset.page === 'agent' && !panel.classList.contains('collapsed') && handle.offsetWidth > 0;

function announce() {
    if (handle.tabIndex !== 0 || !row.clientWidth) return;
    const percent = px => Math.round(100 * px / row.clientWidth);
    setAttr(handle, 'aria-valuemin', percent(DOCK_MIN_WIDTH));
    setAttr(handle, 'aria-valuenow', full() ? 100 : Math.min(100, Math.max(percent(DOCK_MIN_WIDTH), percent(panel.offsetWidth))));
}

function restore() {
    const active = enabled();
    row.classList.toggle('dock-full', active && browserLocal.get(key()) === 'full');
    setAttr(handle, 'tabindex', active ? 0 : -1);
    if (active) {
        setAttr(handle, 'role', 'separator');
        setAttr(handle, 'aria-orientation', 'vertical');
        setAttr(handle, 'aria-label', 'Resize agent panel');
        setAttr(handle, 'aria-controls', panel.id);
        setAttr(handle, 'aria-valuemax', 100);
        announce();
    } else {
        for (const attr of ['role', 'aria-orientation', 'aria-label', 'aria-controls', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow']) handle.removeAttribute(attr);
    }
}

export function apply(width) {
    row.classList.toggle('dock-full', width === 'full');
    if (width !== 'full') panel.style.width = width + 'px';
    announce();
}

export function move(e) {
    const rect = row.getBoundingClientRect();
    return enabled() && e.clientX <= rect.left + EDGE ? 'full' : Math.round(clamp(rect.right - e.clientX));
}

handle.addEventListener('keydown', e => {
    if (!enabled()) return;
    const step = e.shiftKey ? 96 : 24;
    const max = dockMaxWidth(row);
    let width;
    switch (e.key) {
        case 'ArrowLeft': width = full() || panel.offsetWidth >= max ? 'full' : clamp(panel.offsetWidth + step); break;
        case 'ArrowRight': width = full() ? max : clamp(panel.offsetWidth - step); break;
        case 'Home': width = DOCK_MIN_WIDTH; break;
        case 'End': width = 'full'; break;
        default: return;
    }
    e.preventDefault();
    apply(width);
    browserLocal.set(key(), width);
});

restore();
new MutationObserver(restore).observe(panel, { attributes: true, attributeFilter: ['class', 'data-page'] });
window.addEventListener('resize', restore);
const sizes = new ResizeObserver(announce);
sizes.observe(row);
sizes.observe(panel);
