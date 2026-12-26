/* One table builder and live-record merge for both Servers sources. Columns/details belong to the source components. */
import { state } from './state.js';

export function liveServer(server) {
    const live = (state.servers || []).find(row => row && row.id === server.id);
    if (!live) return { ...server };
    const out = { ...server, ...live };
    if (live.trust_preview_signed !== true) delete out.trust_preview_signed;
    return out;
}

export function buildServersTable(DT, options, { rowId, tableClass } = {}) {
    const decorate = options.decorate;
    const table = DT.dataTable({ rowModes: { kind: 'item', file: 'code', kindLabel: 'Computer' }, ...options, decorate: (server, row, detail) => {
        row.id = rowId(server); row.tabIndex = -1;
        decorate?.(server, row, detail);
    } });
    if (tableClass) table.el.querySelector('table').classList.add(tableClass);
    return table.el;
}
