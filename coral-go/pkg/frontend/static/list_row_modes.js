/* Opt existing Inbox-row lists into the shared two arrangements. Their models,
 * delegated actions and selection stay owned by the original page. */
import { importOnce } from './import_once.js';
const R = await importOnce('./inbox_row.js');
import { loadStyles } from './lazy_styles.js';
await loadStyles('list_row_modes.css');
export function withRowModes(columns, { aliases = {}, ownHeader = false, newColumn = false } = {}) {
    const modes = { adapter: true, newColumn, columns: columns.map(c => typeof c === 'string' ? { key: c, label: ({ name: 'Item', status: 'Status', team: 'Team', agent: 'Agent', updated: 'Updated', progress: 'Tasks' })[c] || c, width: c === 'name' ? 'minmax(12rem,1fr)' : c === 'agent' ? 'minmax(4rem,8rem)' : c === 'updated' ? '70px' : ({status:'114px',team:'104px',version:'70px',progress:'90px',refs:'minmax(6rem,1fr)',star:'24px',fold:'26px'})[c] || '80px' } : c) };
    const keyOf = key => aliases[key] || key;
    const rowHeader = o => R.rowHeader({ ...o, modes, columns: o.columns.map(c => ({ ...c, key: keyOf(c.key) })), sort: o.sort ? { ...o.sort, key: keyOf(o.sort.key) } : null,
        onSort: o.onSort ? (key, dir) => o.onSort(Object.keys(aliases).find(k => aliases[k] === key) || key, dir) : undefined });
    return {
        rowList(o) { const list = R.rowList({ ...o, kind: null, modes }); list.classList.add('ir-list-modes'); if (!ownHeader) list.append(rowHeader({ columns: modes.columns })); return list; },
        rowHeader,
        rowOf(m, x = {}) {
            const result = R.rowOf(m, { ...x, modes });
            // inboxRow tags the entire metadata track as progress; only a real
            // counter is progress when that track holds several mode fields.
            result.row.querySelector('.ir-cols.ir-prog')?.classList.remove('ir-prog');
            const main = result.row.querySelector('.ir-main'), title = main.querySelector('.ir-title');
            const quote = main.querySelector(':scope > .ir-quote-line'), details = main.querySelector('.ir-mode-details');
            if (quote && details) details.prepend(quote);
            const name = title.querySelector('.ir-name'), refs = title.querySelector('.ir-title-meta'), version = title.querySelector('.ir-ver');
            if (name && (version || refs || m.modeNote)) {
                const cell = document.createElement('span'); cell.className = 'ir-mode-namecell ir-mode-field';
                cell.style.setProperty('--ir-mode-column', String(modes.columns.findIndex(c => c.key === 'name') + 3));
                name.before(cell); name.classList.remove('ir-mode-field');
                for (const node of [name, version, refs].filter(Boolean)) { node.classList.remove('ir-mode-omitted'); if (node !== name) node.classList.remove('ir-mode-field'); if (node !== name) cell.append(document.createTextNode(' ')); cell.append(node); }
                if (m.modeNote) cell.dataset.note = m.modeNote; // a group head's count on its one Compact line, where its context line is not drawn (task #24519)
                // the count is generated content: say it in the name's label too, so a screen reader hears it on the one-line row
                if (m.modeNote) name.setAttribute('aria-label', `${name.getAttribute('aria-label') || name.textContent.trim()}, ${m.modeNote}`);
            }
            const id = result.row.querySelector('.ir-name > .ir-id');
            if (id && ['task', 'goal'].includes(m.kind)) { id.textContent = `${m.kind} #${m.id}`; id.before(document.createTextNode(' ')); const nm = id.parentElement, label = nm.getAttribute('aria-label'); if (label && !label.endsWith(id.textContent)) nm.setAttribute('aria-label', `${label} ${id.textContent}`); } // the id is part of the shown words, so the name holds it (WCAG 2.5.3)
            return result;
        },
    };
}
