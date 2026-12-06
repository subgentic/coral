/* The Coral Hub connection indicator in the dashboard header (#3544): one icon beside Home that says whether this Coral's tunnel to its hub is up.
 * connected: green; connecting: muted and pulsing (none with prefers-reduced-motion); disconnected: a warning tint (the hub refused the token, the token can't be read, this Coral needs an upgrade, or hub_moved, #3546).
 * Hidden when not enrolled, on Coral Hub itself, in the pop-out, and when the status can't be read. The tooltip and name give the state, the hub's host and when it connected; never a token, a code or an id.
 * A click opens the hub in a new tab when connected (a link, #20813) and the Connect to Coral Hub screen when not (#4566). State: GET /api/cloud/status, polled. */

import { isCloud } from './server_base.js';
import { pollEvery } from './overload.js';
import { importOnce } from './import_once.js';

const STATUS_URL = '/api/cloud/status';
const POLL_MS = 15000;

/** The indicator's state for a cloud status: 'connected', 'connecting', 'disconnected', or
 *  null (hidden). Pure, for the unit test. */
export function indicatorState(st) {
    if (!st || typeof st !== 'object' || st.loading) return null;
    // Enrolled with the hub's old host (#3546): hub_moved stays set through a failed attempt to
    // enroll again (that failure has its own error), so the signal stays until one succeeds.
    if (st.state === 'idle' && (st.hub_moved || st.last_error_code === 'hub_moved')) return 'disconnected';
    switch (st.state) {
        case 'connected': return 'connected';
        case 'connecting': case 'retrying': return 'connecting';
        case 'revoked': case 'key_unreadable': case 'upgrade_required': return 'disconnected';
        default: return null; // off, idle, enrolling, or unknown
    }
}

/** The hub's host for display ("app.coralhub.dev"), or '' for anything that isn't an http(s) URL. */
export function hubHost(url) {
    try {
        const u = new URL(String(url || ''));
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.host : '';
    } catch { return ''; }
}

/** The tooltip and accessible name for a status (state from indicatorState). */
export function indicatorLabel(st, state, now = new Date(), locale) {
    const host = hubHost(st && st.hub_url);
    const at = host ? ` to ${host}` : '';
    if (state === 'connected') {
        const since = st && st.connected_at ? new Date(st.connected_at) : null;
        let when = '';
        if (since && !isNaN(since)) {
            const sameDay = since.toDateString() === now.toDateString();
            when = ` since ${since.toLocaleString(locale, sameDay ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
        }
        return `Coral Hub: connected${at}${when}`;
    }
    if (state === 'connecting') {
        return st && st.state === 'retrying' ? `Coral Hub: reconnecting${at}` : `Coral Hub: connecting${at}`;
    }
    if (st && (st.hub_moved || st.last_error_code === 'hub_moved')) {
        // A fixed message with the new host only (Security): no command; the click opens the Connect flow (#16718).
        return `Coral Hub moved to ${host || 'a new host'}: connect this computer again`;
    }
    const why = { revoked: 'the hub no longer accepts this Coral', key_unreadable: "the stored connection can't be read", upgrade_required: 'this Coral needs an update' }[st && st.state] || 'not connected';
    return `Coral Hub: disconnected${host ? ` from ${host}` : ''} (${why})`;
}

/** What a click does, and so the start of the tooltip and name: 'Open Coral Hub' when connected, else 'Connect to Coral Hub'. The status follows in brackets. */
function indicatorTitle(st, state, now = new Date(), locale) {
    const action = state === 'connected' ? 'Open Coral Hub' : 'Connect to Coral Hub';
    return `${action} (${indicatorLabel(st, state, now, locale).replace(/^Coral Hub: /, '')})`;
}

let _btn = null;

/** Hide the indicator, leaving no state, title or name behind (QA). */
/** The phone's Agents page has no top bar (its header is the page's first row, #11096), so the hub's state shows as a dot on the account button there: body[data-hub-state] for the CSS, and the words in the button's hidden text. */
function phoneState(state, label) {
    const bd = document.body; // only a change is written (a poll every 15 s)
    if (state) { if (bd.getAttribute('data-hub-state') !== state) bd.setAttribute('data-hub-state', state); if (bd.getAttribute('data-hub-label') !== label) bd.setAttribute('data-hub-label', label); } else { bd.removeAttribute('data-hub-state'); bd.removeAttribute('data-hub-label'); }
    const words = state ? `, ${label}` : ''; for (const t of document.querySelectorAll('.phone-hub-state')) if (t.textContent !== words) t.textContent = words; /* every bar's avatar says it (phone_bar.js) */
}

function hide(b) {
    phoneState('', '');
    b.hidden = true;
    b.removeAttribute('data-state');
    b.removeAttribute('title');
    b.removeAttribute('aria-label');
}
let _timer = null;
let _stopped = false;
// A steady status is read every 60 s, not every 15 s (task #24605, goal #376: an idle page asks little): after two reads that say the same, three ticks of four are skipped.
// Connecting, retrying or enrolling, and any change, read every 15 s again; so does the tab coming back into view.
let _seen = '', _same = 0, _ticks = 0;
const steady = st => !!st && ['connected', 'idle', 'off', 'revoked', 'key_unreadable', 'upgrade_required'].includes(st.state);

function button() {
    if (_btn && _btn.isConnected) return _btn;
    const bar = document.querySelector('.top-bar-actions');
    if (!bar) return null;
    const b = document.createElement('a'); // a link while connected (#20813)
    b.id = 'hub-indicator';
    b.target = '_blank'; b.rel = 'noopener noreferrer';
    b.className = 'btn btn-quiet btn-icon btn-small top-bar-btn hub-indicator';
    b.hidden = true;
    // A hub: one node joined to three.
    b.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2"/><circle cx="8" cy="2.5" r="1.3"/><circle cx="2.8" cy="12" r="1.3"/><circle cx="13.2" cy="12" r="1.3"/><path d="M8 6V3.8M6.3 9.1 3.9 11.2M9.7 9.1l2.4 2.1"/></svg>';
    b.addEventListener('click', openHub);
    bar.insertBefore(b, bar.firstChild);
    _btn = b;
    return b;
}

/** Show a status on the indicator (exported for the browser test). */
export function renderIndicator(st, now = new Date()) {
    // Other views follow the same status (the home section's Coral Hub item, #3546).
    try { document.dispatchEvent(new CustomEvent('coral:cloud-status', { detail: st })); } catch { /* no DOM events */ }
    const b = button();
    if (!b) return;
    const state = indicatorState(st);
    if (!state) { hide(b); return; }
    const label = indicatorTitle(st, state, now);
    phoneState(state, label);
    b.dataset.state = state;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.setAttribute('href', state === 'connected' && hubHost(st && st.hub_url) ? st.hub_url : '#'); // a link while connected, # (the Connect screen) when not
    b.hidden = false;
}

/** Read the status and show it (the poll's step; exported for the browser test). */
export async function refresh() {
    if (_stopped) return;
    try {
        if (!await (await importOnce('./operator_here.js')).operatorHere()) return stopHubIndicator(); // a remote browser is refused this read (403 other_user): do not ask (#21543)
        const resp = await fetch(STATUS_URL);
        if (resp.status === 403 || resp.status === 404) return stopHubIndicator(); // not this computer's dashboard
        if (resp.ok) { const st = await resp.json(); const key = steady(st) ? `${st.state}|${indicatorState(st)}|${st.hub_url || ''}` : ''; _same = key && key === _seen ? _same + 1 : 0; _seen = key; renderIndicator(st); } // else a blip: keep what is shown
    } catch { /* offline: keep what is shown */ }
}

/** A click: the link does its own work; with no address, the Connect to Coral Hub screen. */
function openHub(e) {
    if (e.currentTarget.getAttribute('href') !== '#') return;
    e.preventDefault();
    importOnce('./editions.js').then(m => m.showHubSetup('connect')).catch(() => { /* the screen shows its own errors */ });
}

/** Start the indicator (the dashboard on this computer; not on Coral Hub or in the pop-out). */
export function initHubIndicator() {
    if (isCloud() || document.body.classList.contains('popout-mode')) return;
    _stopped = false;
    if (!button()) return;
    refresh();
    _timer = pollEvery(() => { _ticks++; if (_same >= 1 && _ticks % 4) return; refresh(); }, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { _same = 0; refresh(); } });
}

/** Stop polling and hide (the status can't be read here). */
 function stopHubIndicator() {
    _stopped = true;
    if (_timer) { clearInterval(_timer); _timer = null; }
    if (_btn) hide(_btn);
}
