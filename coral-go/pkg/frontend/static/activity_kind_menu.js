/* Activity's top line (inbox mock v4, task #22621): the search, Group by, ONE Important toggle (pressed: Important; off: everything), and the shared Filters icon at the right end. The five kinds are a section
 * of the Filters panel, each with its count, several at once (the Orchestrator's ruling: the mock has no place for them, so they sit with Team, Agent, Goal and Since); a kind that is on is a chip and counts
 * on the icon. A phone has no room for the toggle (the mock's 390 is Group and the icon), so the panel holds Important there too. Lazy: inbox_toolbar.js loads it for the Activity bar, and inbox_activity.js
 * waits for it before the first rows, so the bar is drawn with them (task #22576). `pills.change(important, kinds)` keeps the choice. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('activity_kind_menu.css');
export function mount(node, pills, bar) {
    const row = node.querySelector('.list-bar-search-row'), group = row && row.querySelector('.team-tb-pills');
    if (!group || !pills || !pills.change) return;
    group.classList.add('al-tabs-gone');
    node.classList.add('al-bar');
    let imp = row.querySelector(':scope > .al-important');
    if (!imp) {
        imp = document.createElement('button'); imp.type = 'button'; imp.className = 'btn btn-small al-important'; imp.textContent = 'Important';
        imp.addEventListener('click', () => { const p = imp.pills; p.change(!p.important, p.kinds); });
    }
    imp.pills = pills; imp.setAttribute('aria-pressed', String(!!pills.important));
    imp.title = pills.important ? 'Showing the important actions. Press to show everything.' : 'Showing everything. Press to show only the important actions.';
    const gb = row.querySelector(':scope > .al-visible-group > button'), t = gb && gb.firstChild; // the mock's 390 says "Group: Day": the word "by" is a span the phone hides
    if (t && t.nodeType === 3 && t.textContent === 'Group by: ') { const by = document.createElement('span'); by.className = 'al-by'; by.textContent = ' by'; t.replaceWith('Group', by, ': '); }
    const after = row.querySelector(':scope > .al-visible-group') || row.querySelector(':scope > .list-bar-search-wrap');
    if (after && after.nextElementSibling !== imp) after.after(imp);
    if (bar && bar.setExtras) kindField(node, pills, bar);
}
/** The Kind section of the panel, kept in place across redraws (the panel stays open under a poll, and a box the person just ticked keeps the focus). */
function kindField(node, pills, bar) {
    let box = node.querySelector('.al-kind-field');
    if (!box) {
        box = document.createElement('fieldset'); box.className = 'list-bar-field al-kind-field';
        const legend = document.createElement('legend'); legend.className = 'list-bar-field-label'; legend.textContent = 'Kind';
        const only = document.createElement('label'); only.className = 'al-kind-check al-kind-important';
        const oi = document.createElement('input'); oi.type = 'checkbox'; oi.dataset.alShow = 'important';
        oi.addEventListener('change', () => { const p = box.pills; p.change(oi.checked, p.kinds); });
        only.append(oi, document.createTextNode(' Important only'));
        box.append(legend, only);
        bar.setExtras([box]);
    }
    box.pills = pills;
    box.querySelector('[data-al-show=important]').checked = !!pills.important;
    const kinds = pills.items.filter(it => it.key !== 'important' && it.key !== 'all');
    for (const k of kinds) {
        let lab = box.querySelector(`label[data-kind="${k.key}"]`);
        if (!lab) {
            lab = document.createElement('label'); lab.className = 'al-kind-check'; lab.dataset.kind = k.key;
            const input = document.createElement('input'); input.type = 'checkbox';
            input.addEventListener('change', () => { const p = box.pills, on = p.kinds.filter(x => x !== k.key); p.change(p.important, input.checked ? [...on, k.key] : on); });
            const name = document.createElement('span'); name.className = 'al-kind-label'; name.textContent = k.label;
            const count = document.createElement('span'); count.className = 'al-kind-count';
            lab.append(input, name, count);
            box.append(lab);
        }
        lab.querySelector('input').checked = pills.kinds.includes(k.key);
        const c = lab.querySelector('.al-kind-count'), n = String(k.count ?? '');
        if (c.textContent !== n) c.textContent = n;
    }
}
