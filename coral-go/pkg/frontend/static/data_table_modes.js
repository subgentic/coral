/* Native tables keep their cells, sort/selection state and handlers. The row library
 * supplies the kind mark and the two arrangements; this adapter labels the slots once. */
import { importOnce } from './import_once.js';
const { parts } = await importOnce('./inbox_row.js');
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
await loadStyles('data_table_modes.css');
const views = new Set(), models = new WeakMap();
// Temporary until Normal is reviewed for these screens (#24558). Remove this
// list to return them to the saved Row size; the preference itself never changes.
const compactScreens = new Set(['skills', 'queue', 'automations']);
const normal = m => isPhoneLayout() || ((m.reviewed || !compactScreens.has(document.body.dataset.navTab)) && document.documentElement.dataset.rowSize !== 'compact'); // m.reviewed: a list whose Normal row is approved (Automations > Asks, task #24794) keeps the saved Row size on a screen of the list above
function sync(box) {
    const m = models.get(box); if (!m) return;
    const on = normal(m); if (m.normal === on) return; m.normal = on;
    box.classList.toggle(m.numeric ? 'dt-number-normal' : 'dt-mode-normal', on);
    m.layout();
}
function syncAll() {
    for (const ref of views) { const box = ref.deref(); if (!box) views.delete(ref); else sync(box); }
}
new MutationObserver(syncAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-row-size'] });
new MutationObserver(syncAll).observe(document.body, { attributes: true, attributeFilter: ['data-nav-tab'] });
window.matchMedia(PHONE_QUERY).addEventListener('change', syncAll);
window.addEventListener('coral:row-size', syncAll);
/** A status word's pill tone, the same on a desktop row and a phone's state chip. A word that asks the person to act ('To approve', 'To review') is Needs you's blue pill (task #24555). */
const toneOf = word => /^to (approve|review)\b/i.test(word) ? 'blue' : /blocked|waiting|connecting|warning/i.test(word) ? 'amber' : /fail|denied|rejected|error/i.test(word) ? 'red' : /review|approval/i.test(word) ? 'purple' : /active|progress|running|holding/i.test(word) ? 'blue' : /approved|success|passed|online|^done$/i.test(word) ? 'green' : /^(queued|draft)$/i.test(word) ? 'slate' : 'neutral'; // a task's Done and Queued as the shared row says them (task #25222)
export function mount(box, { columns, kind, layout }) {
    // Agent dock tasks already own a one-line renderer; these modes are for list pages.
    // Its caller marks the rows synchronously before this lazy mount runs.
    if (box.querySelector('[data-on-click="task-open"],[data-on-click="task-subagent-open"]')) return { draw() {} };
    models.set(box, { layout, numeric: kind === 'numeric', reviewed: !!(kind && kind.normalReviewed) }); views.add(new WeakRef(box));
    if (kind === 'numeric') { box.classList.add('dt-number-modes'); sync(box); return { draw: () => sync(box) }; }
    box.classList.add('dt-row-modes');
    const primary = columns.find(c => c.primary) || columns.find(c => c.width === 'grow') || columns[0];
    const status = columns.find(c => /^(state|status|result|last-run)$/.test(c.key));
    const time = columns.find(c => /^(updated|when|started|time|created|next|seen)$/.test(c.key));
    function draw() {
        for (const row of box.querySelectorAll('.dt-row')) {
            row.classList.add('ir-native-row');
            const text = row.querySelector('.dt-mail-text');
            if (text && row.dataset.rowState && !text.querySelector('.ir-native-mail-state')) {
                const state = parts.statusChip(row.dataset.rowState, toneOf(row.dataset.rowState)); state.classList.add('ir-native-mail-state'); text.append(state);
            }
            const word = row.querySelector(`[data-key="${status?.key}"]`)?.textContent.trim() || '';
            const state = ({ 'In progress': 'in_progress', 'In review': 'review_pending', Blocked: 'blocked', Done: 'completed', Queued: 'pending' })[word] || 'pending';
            for (const cell of row.querySelectorAll(':scope > .dt-td')) {
                const key = cell.dataset.key;
                cell.classList.toggle('ir-native-title', key === primary?.key);
                cell.classList.toggle('ir-native-status', key === status?.key);
                cell.classList.toggle('ir-native-time', key === time?.key);
                const action = /^(actions|action)$/.test(key) || !!cell.querySelector(':scope > .dt-chat-flags'); // a chat's star, archive and continue are its row actions (task #24534)
                cell.classList.toggle('ir-native-actions', action);
                cell.classList.toggle('ir-native-meta', !action && key !== primary?.key && key !== status?.key && key !== time?.key);
                if (key === status?.key && word) {
                    const tone = toneOf(word);
                    let chip = cell.querySelector('.dt-state, .dt-chip, .status-mark') || cell.firstElementChild;
                    if (!chip) { chip = parts.statusChip(word, tone); cell.replaceChildren(chip); }
                    if (!chip.matches('button,a,input,select')) {
                        for (const cls of [...chip.classList]) if (cls.startsWith('ir-tone-')) chip.classList.remove(cls);
                        chip.classList.add('chip', `ir-tone-${tone}`);
                    }
                }
                if (key === primary?.key && !cell.querySelector(':scope > .ir-kind')) cell.prepend(parts.kindIcon({ ...(typeof kind === 'object' ? kind : { kind }), state, title: cell.textContent }));
            }
        }
        sync(box);
    }
    draw();
    return { draw };
}
