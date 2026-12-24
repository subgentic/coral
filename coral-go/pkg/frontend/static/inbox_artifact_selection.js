// The Artifacts adapter's selection bar: the shared bar (selection_bar.js) with Artifacts' own clear(), which also tells the table the selection changed.
import { importOnce } from './import_once.js';
const [{ el }, { selectionBar }] = await Promise.all([importOnce('./data_table.js'), importOnce('./selection_bar.js')]);
export function artifactSelection(st, sel, changed) {
    const bar = el('div', 'dt-bar'), live = el('span', 'sr-only'); live.setAttribute('role', 'status');
    const clear = () => { st.selected.clear(); st.anchor = null; st.confirming = -1; st.choices = null; changed(); draw(); };
    const draw = selectionBar({ bar, live, sel, st, clear });
    draw(); return { bar, live, clear, draw };
}
