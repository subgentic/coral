/* The answer to a Copy text icon's press (task #27554): a short "Copied", and a Material icon a check for a moment; or that it could not. Lazy: the copy itself runs in the press. */
import { showToast, copyText } from './utils.js';

/** `copy` is copyText's promise (or a value): whether the text went on the clipboard. */
export async function showCopied(btn, copy) {
    const ok = await reportCopy(copy, 'Copied', 'Could not copy');
    const icon = ok && btn?.querySelector('.material-icons');
    if (!icon) return;
    icon.textContent = 'check'; clearTimeout(btn._copied);
    btn._copied = setTimeout(() => { icon.textContent = 'content_copy'; }, 1500);
}

/** Copy text and report both a denied clipboard and a rejected write consistently. */
export async function copyWithToast(text, done = 'Copied', fail = 'Could not copy') {
    try { return await reportCopy(copyText(text), done, fail); }
    catch { return reportCopy(false, done, fail); }
}

async function reportCopy(copy, done, fail) {
    let ok = false;
    try { ok = !!(await copy); } catch { /* reported below */ }
    showToast(ok ? done : fail, !ok);
    return ok;
}
