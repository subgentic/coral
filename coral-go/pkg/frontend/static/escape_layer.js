/* Escape belongs to the topmost layer; a control inside it may already have used the key. */
export function closeEscapeLayer(e, layer, close) {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return false;
    if ([...document.querySelectorAll('dialog[open], .modal, [role="dialog"], [role="menu"]')].some(other => other !== layer && !other.contains(layer) && other.getClientRects().length)) return false;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
    return true;
}

/** Escape in a text box that holds words (task #26952): it leaves the box, the words stay, and the focus is on the box's form, so the next Escape reaches the layer under it. False when there is nothing to keep. */
export function leaveTextBox(e, form, written) {
    if (e.key !== 'Escape') return false;
    if (e.isComposing) { e.stopPropagation(); return true; } // the input method's own Escape
    if (!written) return false;
    e.preventDefault(); e.stopPropagation();
    form.tabIndex = -1; form.setAttribute('aria-label', 'Your words are kept');
    form.focus({ preventScroll: true });
    form.addEventListener('blur', () => form.removeAttribute('aria-label'), { once: true }); // said once: it is not the form's name (task #26985)
    return true;
}
