/* The rows a table keeps between draws (task #25794): lazy, loaded by data_table.js the first time a table with cfg.reuse is drawn; a draw before it is in builds every row, as every table does.
 *   cfg.reuse = { sig(row) -> string | null, env }: a row whose signature (the caller's, with the columns, the sort, the unread, quiet and open marks) is the one it was drawn with keeps its node, its cells and its detail row; null: always drawn again.
 *   The caller's cells read their row and the draw's callbacks through the cell's third argument (row.r, row.cfg.reuse.env, row.open()), which the table points at the latest draw (the record `rec` of each row), so a click on a kept row runs this draw's callbacks. */
const RK = Symbol.for('dtrec'); // the row's record is under a symbol: a row returned by value from the page (CDP returnByValue) must not carry a deep string-keyed property (task #25864)
const kept = new WeakMap(); // the table state -> key -> { tr, dr, sig, rec }

export function begin(st, cfg, columns, sel, eligible, tbody, keyOf, phone) {
    let rows = kept.get(st); if (!rows) kept.set(st, rows = new Map());
    const sigs = new Map(), fe = document.activeElement; let back = null;
    let sg = null;
    return {
        keep(k, r, i, list, live) { // false: the row is drawn (its signature kept for save)
            const own = phone || cfg.detail || sel?.longPress ? null : cfg.reuse.sig(r); // a phone's mail row has the callbacks of its model, a detail row is the surface's own: both are drawn again
            sg = own == null ? null : JSON.stringify([own, columns.map(c => c.key), st.sort && st.sort.key, !!(cfg.unread && cfg.unread(r)), !!(cfg.quiet && cfg.quiet(r)), cfg.current === k, eligible(r), !!sel]);
            if (sg != null) sigs.set(k, sg);
            const old = sg != null && rows.get(k);
            if (!old || old.sig !== sg) return false;
            Object.assign(old.rec, { r, i, list, cfg, live });
            if (old.tr.contains(fe)) back = fe;
            tbody.append(old.tr);
            return true;
        },
        end(box) {
            rows.clear(); // the rows of this draw are the ones kept: a row that is gone is forgotten
            for (const tr of tbody.children) if (sigs.has(tr.dataset.key) && tr[RK]) rows.set(tr.dataset.key, { tr, sig: sigs.get(tr.dataset.key), rec: tr[RK] });
            if (back) queueMicrotask(() => { if (box.isConnected) back.focus({ preventScroll: true }); }); // moving a node takes its focus; the caller puts the box on the page at once
        },
    };
}
