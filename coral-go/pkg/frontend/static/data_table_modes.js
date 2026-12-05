/* Native tables keep their cells, sort/selection state and handlers. The row library
 * supplies the kind mark and the two arrangements; this adapter labels the slots once. */
import { parts } from './inbox_row.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
await loadStyles('data_table_modes.css');
const views = new Set(), models = new WeakMap();
const normal = () => isPhoneLayout() || document.documentElement.dataset.rowSize !== 'compact';
function sync(box) {
    const m = models.get(box); if (!m) return;
    const on = normal(); if (m.normal === on) return; m.normal = on;
    box.classList.toggle(m.numeric ? 'dt-number-normal' : 'dt-mode-normal', on);
    m.layout();
}
function syncAll() {
    for (const ref of views) { const box = ref.deref(); if (!box) views.delete(ref); else sync(box); }
}
new MutationObserver(syncAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-row-size'] });
window.matchMedia(PHONE_QUERY).addEventListener('change', syncAll);
window.addEventListener('coral:row-size', syncAll);
export function mount(box, { columns, kind, layout }) {
    models.set(box, { layout, numeric: kind === 'numeric' }); views.add(new WeakRef(box));
    if (kind === 'numeric') { box.classList.add('dt-number-modes'); sync(box); return { draw: () => sync(box) }; }
    box.classList.add('dt-row-modes');
    const primary = columns.find(c => c.primary) || columns.find(c => c.width === 'grow') || columns[0];
    const status = columns.find(c => /^(state|status|result|last-run)$/.test(c.key));
    const time = columns.find(c => /^(updated|when|started|time|created|next)$/.test(c.key));
    function draw() {
        for (const row of box.querySelectorAll('.dt-row')) {
            row.classList.add('ir-native-row');
            const word = row.querySelector(`[data-key="${status?.key}"]`)?.textContent.trim() || '';
            const state = ({ 'In progress': 'in_progress', 'In review': 'review_pending', Blocked: 'blocked', Done: 'completed', Queued: 'pending' })[word] || 'pending';
            for (const cell of row.querySelectorAll(':scope > .dt-td')) {
                const key = cell.dataset.key;
                cell.classList.toggle('ir-native-title', key === primary?.key);
                cell.classList.toggle('ir-native-status', key === status?.key);
                cell.classList.toggle('ir-native-time', key === time?.key);
                const action = /^(actions|action)$/.test(key);
                cell.classList.toggle('ir-native-actions', action);
                cell.classList.toggle('ir-native-meta', !action && key !== primary?.key && key !== status?.key && key !== time?.key);
                if (key === status?.key) { const chip = cell.querySelector('.dt-state, .dt-chip'); if (chip) { const tone = /blocked|waiting|warning/i.test(word) ? 'amber' : /fail|denied|error/i.test(word) ? 'red' : /review/i.test(word) ? 'purple' : /active|progress|running/i.test(word) ? 'blue' : /approved|success|passed/i.test(word) ? 'green' : 'neutral'; chip.classList.add('chip', `ir-tone-${tone}`); } }
                if (key === primary?.key && !cell.querySelector(':scope > .ir-kind')) cell.prepend(parts.kindIcon({ ...(typeof kind === 'object' ? kind : { kind }), state, title: cell.textContent }));
            }
        }
        sync(box);
    }
    draw();
    return { draw };
}
