/* The answer to a Copy text icon's press (task #27554): a short "Copied", and a Material icon a check for a moment; or that it could not. Lazy: the copy itself runs in the press. */
import { showToast } from './utils.js';

/** `copy` is copyText's promise (or a value): whether the text went on the clipboard. */
export async function showCopied(btn, copy) {
    let ok = false;
    try { ok = !!(await copy); } catch { /* said below */ }
    showToast(ok ? 'Copied' : 'Could not copy', !ok);
    const icon = ok && btn?.querySelector('.material-icons');
    if (!icon) return;
    icon.textContent = 'check'; clearTimeout(btn._copied);
    btn._copied = setTimeout(() => { icon.textContent = 'content_copy'; }, 1500);
}
