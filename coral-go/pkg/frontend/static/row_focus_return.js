/* Remember a list position before a dialog opens. Rows may be replaced or removed
 * while it is open; restore a visible successor rather than a detached control. */
const ROWS = '.ir-row, tbody tr[data-key]';
const shown = n => !!n?.isConnected && !n.closest('[hidden]') && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0 && getComputedStyle(n).visibility !== 'hidden';
const rowsOf = root => [...root.querySelectorAll(ROWS)].filter(shown);
const keyOf = row => row?.dataset.rowKey || row?.dataset.key;
export function captureRowReturn(opener = document.activeElement) {
    const row = opener?.closest?.(ROWS), root = row?.closest('#group-table-view, #agentic-state') || row?.closest('.ir-list, .dt-box');
    const at = root ? rowsOf(root).indexOf(row) : -1, key = keyOf(row);
    return () => {
        if (shown(opener) && !opener.disabled) { opener.focus({ preventScroll: true }); return; }
        if (!shown(root)) return;
        const rows = rowsOf(root), same = key && rows.find(r => keyOf(r) === key);
        const next = same || rows[Math.min(Math.max(0, at), rows.length - 1)];
        const target = next || root.querySelector('.ir-list') || root;
        if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
        target.focus({ preventScroll: true });
    };
}
