/* The usage statistics question (task #25263, the Operator's approved mock): Coral sends no usage statistics until the person says yes. While this install's answer
 * (telemetry_consent) is unset, a strip at the foot of the screen asks once: Share usage stats saves yes, No thanks saves no, and it never comes back, on this
 * computer or a phone (the answer is Coral's, not the browser's). Settings > Security and privacy > Usage analytics writes the same answer.
 * It waits: never on a browser's first visit (the password prompt and Getting started have it), never behind the first-run dialog, never while the alert offer
 * is up (one strip at a time: the alert offer belongs to the moment an agent starts, so it goes first and this one waits for a later visit), and not at all when
 * CORAL_TELEMETRY_DISABLED turns usage statistics off on the computer. The strip is fixed at the foot (above the phone bar), so it moves nothing on the page. */
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { showToast, announceNotice } from './notifications.js';
import { isCloud } from './server_base.js';

export const USAGE_VISITED_KEY = 'coral-usage-ask-visited'; // set on a browser's first visit: the question waits for a later one
export const BANNER_ID = 'usage-offer-banner';
const ALERTS_BANNER_ID = 'alerts-offer-banner';

export const USAGE_TEXT = 'Help improve Coral by sharing anonymous usage statistics? Coral sends counts such as “an agent started”, never your prompts, files or names.';
export const USAGE_TEXT_SHORT = 'Share anonymous usage statistics to help improve Coral? Never your prompts or files.'; // a phone's words
export const THANKS_TEXT = 'Thanks. Change this any time in Settings > Security and privacy.';

/** Whether the question is due: the install has not answered, and the computer has not turned usage statistics off. `privacy` is GET /api/system/privacy. */
export function usageQuestionDue(privacy) {
    if (!privacy || typeof privacy !== 'object') return false;
    if (privacy.telemetry_env_disabled === true || privacy.hub_only === true) return false;
    return !String(privacy.telemetry_consent || '').trim(); // yes or no: answered
}

/** Ask once, at the start of a visit. Does nothing on the Hub's dashboard, on a browser's first visit, or when the question is not due. */
export async function offerUsageStats() {
    if (isCloud()) return false;
    let visited = false;
    try { visited = browserLocal.get(USAGE_VISITED_KEY) === '1'; if (!visited) browserLocal.set(USAGE_VISITED_KEY, '1'); } catch { return false; } // storage blocked: never asked from this browser
    if (!visited) return false;
    let privacy = null;
    try { const r = await fetch('/api/system/privacy', { cache: 'no-store' }); if (r.ok) privacy = await r.json(); } catch { /* not asked this visit */ }
    if (!usageQuestionDue(privacy)) return false;
    if (document.getElementById('set-password-modal')) { document.addEventListener('coral:password-prompt-closed', () => void offerUsageStats(), { once: true }); return false; }
    if (document.getElementById(ALERTS_BANNER_ID)) return false; // one strip at a time: a later visit asks
    await showUsageBanner();
    return true;
}

/** Save the answer. Returns whether the server took it. */
async function saveAnswer(answer) {
    try {
        const r = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telemetry_consent: answer }) });
        return r.ok;
    } catch { return false; }
}

let closeUsage = () => {};
async function showUsageBanner() {
    await loadStyles('usage_offer.css'); // drawn once its rules apply: a strip drawn before them would show in the page's flow for a moment
    if (document.getElementById(ALERTS_BANNER_ID)) return; // the alert offer arrived while the sheet loaded
    closeUsage();
    document.getElementById(BANNER_ID)?.remove();
    const banner = document.createElement('div');
    banner.id = BANNER_ID; banner.className = 'notice notice-info notice-bar notice-float usage-offer-banner'; banner.setAttribute('role', 'region'); banner.setAttribute('aria-label', 'Usage statistics');
    const text = document.createElement('div'); text.className = 'usage-offer-text';
    text.append(document.createTextNode((window.matchMedia?.('(max-width: 600px)').matches ? USAGE_TEXT_SHORT : USAGE_TEXT) + ' '));
    const more = document.createElement('a'); more.href = '/docs/telemetry'; more.textContent = 'What is sent'; text.append(more);
    const btns = document.createElement('div'); btns.className = 'usage-offer-btns';
    const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn btn-small usage-offer-yes'; yes.textContent = 'Share usage stats';
    const no = document.createElement('button'); no.type = 'button'; no.className = 'btn btn-quiet btn-small usage-offer-no'; no.textContent = 'No thanks';
    const answer = async value => {
        yes.disabled = no.disabled = true;
        if (await saveAnswer(value)) {
            closeUsage();
            showToast(THANKS_TEXT);
        } else {
            yes.disabled = no.disabled = false;
            showToast('Coral could not save that answer. Try again, or use Settings > Security and privacy.', true);
        }
    };
    yes.addEventListener('click', () => void answer('yes'));
    no.addEventListener('click', () => void answer('no'));
    btns.append(yes, no);
    banner.append(text, btns);
    const root = document.documentElement;
    const fit = () => root.style.setProperty('--usage-offer-height', `${banner.getBoundingClientRect().height}px`);
    const observer = new ResizeObserver(fit);
    closeUsage = () => { observer.disconnect(); banner.remove(); root.style.removeProperty('--usage-offer-height'); };
    document.body.append(banner);
    fit(); observer.observe(banner);
    announceNotice(text.firstChild.textContent.trim()); // a strip drawn with its words is not reliably read out: the notices' own live region says the sentence once (as the alert offer does)
}
