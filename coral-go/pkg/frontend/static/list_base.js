/* The list base (task #25658, clean-up slice 6): the pieces every row list had to write for itself, on top of the Inbox's rows (inbox_row.js). A lazy module: nothing here is on the start path.
 *   stableList(host, key, make)  one list element per (host, key) that survives a redraw: the same node comes back, so focus, scroll and the listeners stay on it
 *   patchRows(list, items, o)    rows reused by key: a row whose facts (o.sig) did not change keeps its node, and takes the new item's model (o.model) so its callbacks are the new ones; the rest are built (o.build) and the list is put in order
 *   rebindRows(list, items, o)   the rows a skipped redraw keeps take the new items' models (o.key, o.model)
 *   rowSig(model, x)             a row's signature from its own model: every fact it draws (callbacks drop out), the row options, and its time as the words shown now, so a kept row's "14m ago" is never stale
 *   unchanged(host, sig, rows)   the one "nothing changed, skip" guard: true only when the same signature is on the host AND its rows are really there (a signature kept after a failed build skipped redraws for good)
 *   markDrawn(host, sig)         say what was drawn, once every row is built
 *   stateNode(kind, text, o)    the one empty / loading / error line, with an optional hint and an error's Retry button
 * Row text is text, never markup. */
import { importOnce } from './import_once.js';
const { rowList, swapRows, rebind, rowTime } = await importOnce('./inbox_row.js');

const lists = new WeakMap();
export function stableList(host, key, make = () => rowList()) {
    let byKey = lists.get(host); if (!byKey) lists.set(host, byKey = new Map());
    let list = byKey.get(key);
    if (!list) byKey.set(key, list = make());
    return list;
}

export function patchRows(list, items, { key, sig = () => '', build, model }) {
    const rows = [...list.querySelectorAll(':scope > .ir-row')], have = new Map(rows.map(r => [r.dataset.rowKey, r]));
    let changed = have.size !== items.length;
    const nodes = items.map((item, i) => {
        const k = String(key(item)), s = String(sig(item)), old = have.get(k);
        if (old && old.dataset.irSig === s) { if (model) rebind(old, model(item)); if (rows[i] !== old) changed = true; return old; } // rows[i], not children[i]: a list with a column head (ir-head) first is not changed by it
        const row = build(item); row.dataset.irSig = s; changed = true; return row;
    });
    if (changed) swapRows(list, nodes);
    return changed;
}

/** The rows kept as they are still take the new items' models (the same keys, the signature unchanged): what a redraw that skips patchRows does so a click never runs a callback of the last draw. */
export function rebindRows(list, items, { key, model }) {
    const have = new Map([...list.querySelectorAll(':scope > .ir-row')].map(r => [r.dataset.rowKey, r]));
    for (const item of items) { const row = have.get(String(key(item))); if (row) rebind(row, model(item)); }
}

/** A row model's signature for patchRows (task #25755): the model as JSON (functions drop out), the rowOf options x, and the time words drawn now (no ticker redraws a row's time). A model holding a node or a cycle cannot be compared: it gets a new signature each time, so its row is built every draw as before. */
let unlike = 0;
export function rowSig(m, x = {}) {
    try { return JSON.stringify([m, x, m?.time?.at ? rowTime(m.time.at, m.time.style) : '', m?.time?.label ?? ''], (k, v) => typeof Node !== 'undefined' && v instanceof Node ? `node ${++unlike}` : v); } catch { return `unlike ${++unlike}`; }
}

export function unchanged(host, sig, rows = '.ir-row') { return host.dataset.listSig === sig && !!host.querySelector(rows); }
export function markDrawn(host, sig) { host.dataset.listSig = sig; }

export function stateNode(kind, text, { hint = '', retry = null } = {}) {
    const box = document.createElement('div');
    box.className = kind === 'loading' ? 'loading-indicator' : 'empty-state';
    if (kind === 'error') box.setAttribute('role', 'alert');
    const line = document.createElement('p'); line.className = 'empty-state-line'; line.textContent = text; box.append(line);
    if (hint) { const h = document.createElement('p'); h.className = 'empty-state-hint'; h.textContent = hint; box.append(h); }
    if (retry) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small'; b.textContent = 'Retry'; b.addEventListener('click', retry); box.append(b); }
    return box;
}
