// The Board page and side panel keep independent counts. Neither needs to load the other.
export function renderNewPill(pill, n) {
    if (!pill) return;
    // The live region stays displayed and only its text changes (a region hidden and shown with its text can go unannounced).
    const btn = pill.querySelector('button');
    btn.textContent = n > 0 ? `${n} new message${n === 1 ? '' : 's'}, jump to latest` : '';
    btn.hidden = n <= 0;
}
