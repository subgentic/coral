/* Escape belongs to the topmost layer; a control inside it may already have used the key. */
export function closeEscapeLayer(e, layer, close) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return false;
    if ([...document.querySelectorAll('dialog[open], .modal, [role="dialog"], [role="menu"]')].some(other => other !== layer && !other.contains(layer) && other.getClientRects().length)) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    return true;
}
