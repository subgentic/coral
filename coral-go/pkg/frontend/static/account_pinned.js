/* The Hub's pinned Coral version in the account menu (task #25573): one quiet line under the email, drawn only when the Hub's account answer carries a plain version. Lazy: cloud.js loads it when the account names a version, so the start path carries
 * neither this nor its rules (css/account_pinned.css). */
import { loadStyles } from './lazy_styles.js';

/** "Coral v2.1.36 (Hub)", or '' when `coral_pinned` is absent or is not a plain version: it comes from another computer, so only digits and dots (and an -rc suffix) are ever drawn. */
export function pinnedVersionLabel(d) {
    const v = d && typeof d === 'object' ? d.coral_pinned : null;
    return typeof v === 'string' && /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-rc[0-9]{1,3})?$/.test(v) ? 'Coral v' + v + ' (Hub)' : '';
}

/** Put the line right under the email of `menu` (textContent only), when the answer has a version to show. */
export async function showPinned(menu, d) {
    const text = pinnedVersionLabel(d), email = menu.querySelector('.cloud-account-email');
    if (!text || !email) return;
    await loadStyles('account_pinned.css');
    const row = document.createElement('div');
    row.className = 'cloud-account-version'; row.setAttribute('data-coral-hook', 'account-pinned-version'); row.textContent = text;
    email.after(row);
}
