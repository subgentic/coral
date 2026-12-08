/* The first agent a person starts is the moment desktop alerts make sense (#10068, desktop pass #10063): they are about to look at another tab while it works. Once per browser, when the browser has not been asked
 * yet and has not blocked alerts, a banner offers them with one button; its x is "not now". The banner is a strip in the page's flow under the top bar (as the sign-in banner is), so it pushes the page down and never covers a page's own
 * controls (#10248: a toast over the top of the page hid the Inbox's folder picker); its sentence wraps, it is not cut. The permission box is asked only from that click (a browser ignores one that is not). The switch in Settings >
 * Notifications is always there afterwards. */
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { pollEvery } from './overload.js';
import { showToast, announceNotice } from './notifications.js';
import { desktopNotifySupported, desktopNotifyEnabled, desktopNotifyBlocked, enableDesktopNotify } from './desktop_notify.js';

export const ALERTS_OFFERED_KEY = 'coral-alerts-offered';
export const ALERTS_REOFFERED_KEY = 'coral-alerts-reoffered'; // the one second offer (#11893): never a third
export const REOFFER_AFTER_MS = 5 * 60 * 1000;

/** Offer desktop alerts after an agent started. Does nothing when this browser has no alerts, already has them, blocks them, or was already asked. */
export function offerAlertsAfterLaunch() {
    if (firstRunDialogOpen()) { document.addEventListener('coral:password-prompt-closed', () => offerAlertsAfterLaunch(), { once: true }); return false; } // not behind a first-run dialog, and the once-per-browser offer is not spent on it (#15851)
    if (!desktopNotifySupported() || desktopNotifyEnabled() || desktopNotifyBlocked()) return false;
    if (typeof Notification !== 'undefined' && Notification.permission !== 'default') return false;
    if (document.getElementById('usage-offer-banner')) return false; // one strip at a time (task #25263): the offer is not spent, a later agent start offers it
    try { if (browserLocal.get(ALERTS_OFFERED_KEY) === '1') return false; } catch { return false; }
    try { browserLocal.set(ALERTS_OFFERED_KEY, '1'); } catch { /* storage blocked: offered again next time, harmless */ }
    showWhenStill(ALERTS_OFFERED_KEY);
    return true;
}

/** The offer once more, after the person dismissed it and the first thing that needs them has waited 5 minutes (#11893, Beta #11837: two questions waited 14 and 29 minutes with alerts off). `oldestMs` is when the oldest waiting item
 * began to wait. Only for a browser that was offered, dismissed, and could still turn alerts on; only while the tab is on screen (a banner in a hidden tab is not seen and would spend the one offer); never more than once. */
export function offerAlertsAgain(oldestMs, now = Date.now()) {
    if (firstRunDialogOpen() || !Number.isFinite(oldestMs) || now - oldestMs < REOFFER_AFTER_MS || document.hidden || document.getElementById('usage-offer-banner')) return false;
    if (!desktopNotifySupported() || desktopNotifyEnabled() || desktopNotifyBlocked()) return false;
    if (typeof Notification !== 'undefined' && Notification.permission !== 'default') return false;
    try {
        if (browserLocal.get(ALERTS_OFFERED_KEY) !== '1' || browserLocal.get(ALERTS_REOFFERED_KEY) === '1') return false;
        browserLocal.set(ALERTS_REOFFERED_KEY, '1');
    } catch { return false; }
    showWhenStill(ALERTS_REOFFERED_KEY);
    return true;
}

/** The set-a-password prompt is the first-run question: one banner or question at a time, and it comes first. */
const firstRunDialogOpen = () => !!document.getElementById('set-password-modal');

/** The strip pushes the page down by its height, so it never arrives while a person is aiming: it waits until the pointer and keys have been still for 1 s, so a click on a menu item does not land on what moved (#16841, walk 34 F12, walk 26 M3).
 *  No time cap (#22632): an 8 s cap showed it under a person who kept clicking, and the page moved down 45 px between their aim and their click (task #22585). The offer can wait; the person's click cannot. */
export const STILL_MS = 1000;
function showWhenStill(spentKey) {
    loadStyles('alerts_offer.css'); // the strip's rules load while it waits (they are in by the time it shows), not at start (page_weight)
    let last = Date.now(); const mark = () => { last = Date.now(); };
    const ev = ['pointermove', 'pointerdown', 'keydown', 'wheel'];
    ev.forEach(e => document.addEventListener(e, mark, { passive: true, capture: true }));
    const timer = pollEvery(() => {
        const now = Date.now();
        if (now - last < STILL_MS) return;
        clearInterval(timer); ev.forEach(e => document.removeEventListener(e, mark, { capture: true }));
        if (!document.hidden) void showOfferBanner(spentKey); else document.addEventListener('visibilitychange', () => void showOfferBanner(spentKey), { once: true });
    }, 100); // pollEvery: it waits while the tab is hidden, so the strip is never drawn unseen
}

const OFFER = 'Get an alert when an agent needs you or finishes a reply while you are in another tab?';
const OFFER_SHORT = 'Get an alert when an agent needs you?'; // a phone's one line (#15164, walk 6 M9)

/** The offer as a strip in the page's flow, after the sign-in banner and before the views: it takes its own height, so nothing under it is covered. Gone for good on either button. */
async function showOfferBanner(spentKey) {
    // The usage question came up while this offer waited for a still pointer (task #25263): one strip at a time, the one showing keeps the place, and this offer is
    // given back (its key un-spent) so a later agent start offers it again. Checked again after the sheet loads: the question can arrive during that wait too.
    const usageUp = () => { if (!document.getElementById('usage-offer-banner')) return false; if (spentKey) browserLocal.remove(spentKey); return true; };
    if (usageUp()) return;
    await loadStyles('alerts_offer.css'); // drawn only once its rules apply: a strip drawn before them showed about 61 px tall and then shrank to 45, moving the page twice (task #23993); a sheet that never answers gives up after 3 s
    if (usageUp()) return;
    document.getElementById('alerts-offer-banner')?.remove();
    const banner = document.createElement('div');
    banner.id = 'alerts-offer-banner'; banner.className = 'notice notice-info notice-bar alerts-offer-banner'; banner.setAttribute('role', 'status');
    const text = document.createElement('div'); text.className = 'alerts-offer-text'; text.textContent = window.matchMedia?.('(max-width: 600px)').matches ? OFFER_SHORT : OFFER;
    const on = document.createElement('button'); on.type = 'button'; on.className = 'btn btn-quiet btn-small'; on.textContent = 'Turn on alerts';
    const off = document.createElement('button'); off.type = 'button'; off.className = 'btn btn-quiet btn-icon btn-small'; off.setAttribute('aria-label', 'Not now'); off.title = 'Not now'; off.textContent = '\u00d7';
    // not 'Close': Settings and other dialogs have a Close of their own, and a page with two controls of one name is read as one (#15547)
    off.addEventListener('click', () => banner.remove());
    on.addEventListener('click', async () => {
        banner.remove();
        const granted = await enableDesktopNotify();
        showToast(granted ? 'Alerts are on. Change them in Settings > Notifications.' : 'Alerts stay off: your browser did not allow them. You can try again in Settings > Notifications.');
    });
    banner.append(text, on, off);
    const after = document.getElementById('local-auth-banner') || document.querySelector('header.top-bar');
    if (after) after.after(banner); else document.body.prepend(banner);
    if (window.scrollY > 0) window.scrollBy(0, banner.getBoundingClientRect().height); // the row is 44 px at every width and a scrolled page keeps the content it was showing in place (#16367)
    announceNotice(OFFER); // a strip drawn with its words is not reliably read out: the notices' own live region says the sentence once
}
