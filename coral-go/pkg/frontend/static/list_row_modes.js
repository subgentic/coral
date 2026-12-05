/* Opt existing Inbox-row lists into the shared two arrangements. Their models,
 * delegated actions and selection stay owned by the original page. */
import * as R from './inbox_row.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('list_row_modes.css');
export function withRowModes(columns, { aliases = {}, ownHeader = false } = {}) {
    const modes = { columns: columns.map(c => typeof c === 'string' ? { key: c, label: ({ name: 'Item', status: 'Status', team: 'Team', agent: 'Agent', updated: 'Updated', progress: 'Tasks' })[c] || c, width: c === 'name' ? 'minmax(12rem,1fr)' : c === 'agent' ? 'minmax(4rem,8rem)' : c === 'updated' ? '70px' : 'auto' } : c) };
    const keyOf = key => aliases[key] || key;
    const rowHeader = o => R.rowHeader({ ...o, modes, columns: o.columns.map(c => ({ ...c, key: keyOf(c.key) })), sort: o.sort ? { ...o.sort, key: keyOf(o.sort.key) } : null,
        onSort: o.onSort ? (key, dir) => o.onSort(Object.keys(aliases).find(k => aliases[k] === key) || key, dir) : undefined });
    return {
        rowList(o) { const list = R.rowList({ ...o, modes }); if (!ownHeader) list.append(rowHeader({ columns: modes.columns })); return list; },
        rowHeader,
        rowOf(m, x = {}) {
            const result = R.rowOf(m, { ...x, modes });
            // inboxRow tags the entire metadata track as progress; only a real
            // counter is progress when that track holds several mode fields.
            result.row.querySelector('.ir-cols.ir-prog')?.classList.remove('ir-prog');
            return result;
        },
    };
}
