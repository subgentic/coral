/* Run scripts in an HTML file's preview, only when the person says so (#14730, design v3). Loaded on demand (importOnce) by artifact_preview.js for the single-artifact viewer.
 *
 * Trust is one exact version of the file (its digest) in one record (#622: the document the viewer opened it as, never the digest alone: the same bytes from another team or uploader ask
 * again), kept on the computer that holds it (GET/PUT/DELETE /api/artifacts/{digest}/trust-preview?board=|doc=, owner only). The page that
 * runs is artifact_host.html in a frame with sandbox="allow-scripts allow-forms" and nothing else: no same-origin access, no cookies, no popups, no top navigation, no device (allow=""). A form can run its own submit handler (a
 * sandbox without allow-forms drops the submit before the handler, task #23398) but never send anything: form-action 'none' in every policy. An in-memory storage shim stands in for localStorage/sessionStorage; what the page puts in
 * localStorage is also handed to Coral, which keeps it for this exact version of the file in the dashboard's own storage under a key of its own (the page never reads that storage, task #23398).
 * Its own policy (header and meta) blocks every request; the file's HTML is posted into it ONCE, after Coral has hashed the bytes it fetched and found them equal to the
 * digest that was trusted. Any other answer (a failed read of the trust, a different hash, a file over the preview budget, no way to hash) leaves scripts OFF, with the plain preview. */
import { serverFetch } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
import { browserLocal } from './safe_storage.js';

const HOST_URL = '/static/artifact_host.html';
const MAX_HEIGHT = 20000;
export const HEIGHT_GAP_MS = 250;
const HEX_RE = /^[a-f0-9]{64}$/;
const STORE_PREFIX = 'coral-artifact-data:';
export const STORE_MAX_BYTES = 256 * 1024; // what one version of a file may keep, keys and values together
export const STORE_MAX_KEYS = 200;

const STORE_INDEX = 'coral-artifact-data-index'; // the digests that have stored data, oldest first
export const STORE_MAX_FILES = 20; // past this many files the oldest one's data is dropped (task #23407)
export const STORE_TOTAL_BYTES = 1024 * 1024; // what every file keeps together: the dashboard's own settings share this origin's quota (task #23427)
function readIndex() { try { const a = JSON.parse(browserLocal.get(STORE_INDEX) || '[]'); return Array.isArray(a) ? a.filter(h => typeof h === 'string' && HEX_RE.test(h)) : []; } catch { return []; } }

/** Remove what one version of a file kept (the person turned its scripts off, a newer version took over, the store is full). */
export function forgetStore(hex) {
    if (!HEX_RE.test(hex)) return;
    browserLocal.remove(STORE_PREFIX + hex);
    browserLocal.set(STORE_INDEX, JSON.stringify(readIndex().filter(h => h !== hex)));
}

/** Mark this digest as the newest used and drop the oldest data past the file cap and the total size cap (never this digest's own). false when the index could not be written. */
function touchStore(hex) {
    const idx = readIndex().filter(h => h !== hex); idx.push(hex);
    while (idx.length > STORE_MAX_FILES) browserLocal.remove(STORE_PREFIX + idx.shift());
    const size = h => (browserLocal.get(STORE_PREFIX + h) || '').length;
    let total = idx.reduce((n, h) => n + size(h), 0);
    while (total > STORE_TOTAL_BYTES && idx.length > 1) { const old = idx.shift(); total -= size(old); browserLocal.remove(STORE_PREFIX + old); }
    return browserLocal.set(STORE_INDEX, JSON.stringify(idx)); // false: the browser refused it
}

/** What a file kept in localStorage last time: a plain object of text keys to text values; {} for anything else (a damaged record, no storage). */
export function readStore(hex) {
    if (!HEX_RE.test(hex)) return {};
    try {
        const o = JSON.parse(browserLocal.get(STORE_PREFIX + hex) || '{}');
        if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
        const out = {};
        for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[k] = v;
        return out;
    } catch { return {}; }
}

/** Apply one change the file made to its localStorage ({op: 'set'|'remove'|'clear', key, value}). true when kept; false when the message is not one of those or the result would be over the limit; 'quota' when the browser refused the write (nothing of it stays, the index is as it was, and nothing is thrown into the dashboard). */
export function applyStoreChange(hex, m) {
    if (!HEX_RE.test(hex) || !m || typeof m !== 'object') return false;
    const data = readStore(hex);
    if (m.op === 'clear') { forgetStore(hex); return true; }
    if (typeof m.key !== 'string' || !m.key || m.key.length > 256) return false;
    if (m.op === 'remove') delete data[m.key];
    else if (m.op === 'set' && typeof m.value === 'string') data[m.key] = m.value;
    else return false;
    const text = JSON.stringify(data);
    if (Object.keys(data).length > STORE_MAX_KEYS || new TextEncoder().encode(text).byteLength > STORE_MAX_BYTES) return false;
    const before = browserLocal.get(STORE_PREFIX + hex), index = browserLocal.get(STORE_INDEX);
    if (!browserLocal.set(STORE_PREFIX + hex, text) || !touchStore(hex)) { // the browser is full: undo, so there is no half-written entry and no stale digest
        if (before === null) browserLocal.remove(STORE_PREFIX + hex); else browserLocal.set(STORE_PREFIX + hex, before);
        let was = []; try { was = JSON.parse(index || '[]').filter(h => typeof h === 'string' && HEX_RE.test(h) && browserLocal.get(STORE_PREFIX + h) !== null); } catch { /* an unreadable index is an empty one */ }
        browserLocal.set(STORE_INDEX, JSON.stringify(was)); // as it was, less the files the eviction already dropped
        return 'quota';
    }
    return true;
}

/** The view a trust is asked for (#622, remembered per record): `?board=` of the board the viewer was opened for, `doc=` of a record's document id when the caller has one; the server
 *  finds the document from its own records. '' for neither (all the digest's records). */
export function trustQuery({ doc = '', board = '' } = {}) {
    const q = new URLSearchParams();
    if (typeof doc === 'string' && /^[0-9a-f]{32}$/.test(doc)) q.set('doc', doc);
    if (typeof board === 'string' && board) q.set('board', board);
    const t = q.toString();
    return t ? '?' + t : '';
}

/** Is this version, in this view's record, trusted to run scripts? true only on a clean 200 `{trusted:true}`; anything else (an error, a refusal, a network failure, odd JSON) is false: it fails closed. */
export async function readTrust(hex, server, fetchFn = serverFetch, view = {}) {
    if (!HEX_RE.test(hex)) return false;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/trust-preview${trustQuery(view)}`, { cache: 'no-store' });
        if (!resp.ok) return false;
        const data = await resp.json();
        return data && data.trusted === true;
    } catch { return false; }
}

/** PUT (on) or DELETE (off) the trust of this digest; the answer is the stored state, or null when the call failed. */
/** What a trusted page can and cannot do, said once: the question before scripts run and the bar while they do read the same words (task #23603; the saved data is task #23398's). */
const SCRIPT_LIMITS = 'Scripts can send data out of this computer. Coral blocks ordinary web requests, cookies and files, and a form can add to the page but cannot send anything out. What it keeps in the browser is kept here for this version of the file.'; // #627: no policy stops WebRTC (Security, #626), so the words do not promise that nothing leaves

export async function writeTrust(hex, server, on, fetchFn = serverFetch, view = {}) {
    const r = await writeTrustState(hex, server, on, fetchFn, view);
    return r ? r.trusted : null;
}

/** writeTrust with whether the server remembered it: `remembered` is false when this view is not exactly one record (the same bytes from two teams or uploaders, or a bare link to
 *  several): the scripts run this once and the viewer asks again next time (#622). null when the call failed. */
export async function writeTrustState(hex, server, on, fetchFn = serverFetch, view = {}) {
    if (!HEX_RE.test(hex)) return null;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/trust-preview${trustQuery(view)}`, { method: on ? 'PUT' : 'DELETE' });
        if (!resp.ok) return null;
        const data = await resp.json();
        return data && typeof data.trusted === 'boolean' ? { trusted: data.trusted, remembered: data.remembered === true } : null;
    } catch { return null; }
}

/** The SHA-256 of `html` (as the UTF-8 bytes the server stored), in lower-case hex; '' when this page cannot hash (an insecure connection). */
export async function sha256Hex(html) {
    try {
        if (!globalThis.crypto || !crypto.subtle) return '';
        const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
        return [...new Uint8Array(sum)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch { return ''; }
}

/** Does a newer version of this file exist? Trust is per exact version, so a newer one starts untrusted. false when the list cannot be read or the file is in no series (the line is left out, never guessed). */
export async function newerVersionExists(hex, server, board = '', fetchFn = serverFetch) {
    if (!HEX_RE.test(hex)) return false;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/versions${board ? `?board=${encodeURIComponent(board)}` : ''}`);
        if (!resp.ok) return false;
        const rows = await resp.json();
        if (!Array.isArray(rows)) return false;
        const me = rows.find(r => r && r.digest === hex);
        return !!me && rows.some(r => r && Number(r.version) > Number(me.version));
    } catch { return false; }
}

/** This version is the one in use: what OLDER versions of the same file kept is no longer needed, so it is removed (task #23407). Nothing is removed when the list cannot be read or the file is in no series. */
export async function forgetOlderVersions(hex, server, board = '', fetchFn = serverFetch) {
    if (!HEX_RE.test(hex)) return;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/versions${board ? `?board=${encodeURIComponent(board)}` : ''}`);
        if (!resp.ok) return;
        const rows = await resp.json();
        if (!Array.isArray(rows)) return;
        const me = rows.find(r => r && r.digest === hex);
        if (!me) return;
        for (const r of rows) if (r && typeof r.digest === 'string' && Number(r.version) < Number(me.version)) forgetStore(r.digest);
    } catch { /* kept: a failed read removes nothing */ }
}

/** The clamped whole number a file may ask for as its height; null for anything else. */
export function clampHeight(h) {
    return typeof h === 'number' && Number.isFinite(h) ? Math.max(0, Math.min(MAX_HEIGHT, Math.floor(h))) : null;
}

/** A one-line note under the preview's notice (a limit, a refusal). */
export function drawNote(wrapper, text) {
    const note = bar('artifact-scripts-line', text);
    note.setAttribute('role', 'status');
    const first = wrapper.querySelector('.artifact-linked-notice, .artifact-scripts-bar');
    if (first) first.after(note); else wrapper.prepend(note);
    return note;
}

function bar(className, text) {
    const el = document.createElement('p');
    el.className = `${className} notice notice-info notice-bar`; // not .artifact-linked-notice: the viewer's chip and first-time hiding belong to the plain banner
    el.append(text);
    return el;
}

function button(label, className, onClick) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = `btn ${className || ''}`.trim(); b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
}

/** The running frame: the host document, scripts only, the HTML handed over once when both the host is ready and Coral's check passed. */
function scriptFrame(html, name, { hex, onNavigated, onBlockedForm, onStoreFull, marks: makeMarks }) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-label', `Preview of ${name || 'artifact'}, scripts on`);
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    let ready = false, sent = false, lastHeightAt = -Infinity;
    const marks = makeMarks ? makeMarks(frame) : null; // Coral's marking script, first in the file's frame (#622): comments on a place in the page
    frame.coralMarks = marks;
    const handler = e => {
        if (e.source !== frame.contentWindow) return; // only this host
        if (marks && marks.handle(e)) return;
        const m = e.data;
        if (!m || typeof m !== 'object') return;
        if (m.type === 'coral-artifact-host-ready') {
            if (ready) { sent = false; marks?.reset(); } // the host frame was reloaded (a move, Expand): hand the HTML over again
            ready = true;
            if (!sent && frame.contentWindow) { sent = true; frame.contentWindow.postMessage({ type: 'coral-artifact-load', html, storage: readStore(hex), ...(marks ? { marks: marks.load() } : {}) }, '*'); }
        } else if (m.type === 'coral-artifact-height') {
            // the file's one message: a whole number, never taller than the window, and at most one every 250 ms (a file that asks over and over is ignored, not obeyed)
            const now = Date.now();
            if (now - lastHeightAt < HEIGHT_GAP_MS) return;
            lastHeightAt = now;
            const h = clampHeight(m.height);
            if (h !== null && h >= 120) frame.style.minHeight = `${Math.min(h, Math.max(240, window.innerHeight))}px`;
        } else if (m.type === 'coral-artifact-navigated') onNavigated();
        else if (m.type === 'coral-artifact-blocked-form') onBlockedForm();
        else if (m.type === 'coral-artifact-storage') { const kept = applyStoreChange(hex, m); if (kept === 'quota') onStoreFull('quota'); else if (!kept) onStoreFull(); }
    };
    window.addEventListener('message', handler);
    frame.src = HOST_URL;
    frame.coralDetach = () => window.removeEventListener('message', handler);
    return frame;
}

/** Draw the file with its scripts running, under a bar OUTSIDE the frame that says so and holds Turn off. `turnOff()` is called when the person turns it off (after the record is deleted). */
const ON_WORDS = `Scripts are on for this version of the file. ${SCRIPT_LIMITS} Preview only: styles and scripts from the folder are not loaded.`; // the question's own limits sentence (SCRIPT_LIMITS), so the question and the bar cannot drift apart (task #23603)
// Allow scripts does not move the page under the pointer (walk 5 item 6, task #23400): the press records where the file's frame was; the bar that says scripts are on keeps it there. Where the plain
// notice was folded away on a desktop (a file seen before) only the question stood above the frame, so the bar is one short line too, its full words in its hover and its description. A phone keeps the
// whole words (its notice is always folded; the question there is as tall as they are).
let hold = null;
const OFF_WORDS = 'Scripts are off for this file.'; // the plain preview's own words while the question is open (drawOffer)
const SHORT_WORDS = 'Scripts are on for this version, within Coral\u2019s limits. ';
export function drawScripted(wrapper, { html, name, hex, turnOff, line, marks }) {
    const h = hold && Date.now() - hold.at < 15000 ? hold : null; hold = null;
    const strip = bar('artifact-scripts-bar', h?.folded ? SHORT_WORDS : `${ON_WORDS} `);
    if (h?.folded) { strip.title = ON_WORDS; strip.setAttribute('aria-description', ON_WORDS); strip.classList.add('artifact-scripts-bar-short'); }
    strip.setAttribute('role', 'status');
    const off = button('Turn off', 'artifact-scripts-off', () => { off.disabled = true; turnOff(); });
    strip.append(off);
    let said = false; const sayOnce = text => { if (said) return; said = true; wrapper.insertBefore(bar('artifact-scripts-line', text), frame); };
    const frame = scriptFrame(html, name, {
        hex, marks: marks && marks.create,
        onBlockedForm: () => sayOnce('The file tried to send a form out of Coral. That is stopped: a form here can only add to the page itself.'),
        onStoreFull: why => sayOnce(why === 'quota' ? "This browser has no room to keep the file's data, so the newest part is not kept." : 'The file kept more in the browser than Coral keeps for one version of a file, so the newest part is not kept.'),
        onNavigated: () => {
            frame.coralDetach(); frame.remove();
            // the bar says what is true now: its words, Turn off and the viewer's Scripts on chip all go (task #23628); trust is not touched, so a reopen offers the file as before
            strip.className = 'artifact-scripts-stopped notice notice-info notice-bar'; strip.replaceChildren(OFF_WORDS); strip.removeAttribute('title'); strip.removeAttribute('aria-description');
            wrapper.append(bar('artifact-scripts-line', 'The file tried to leave this page and was stopped. Scripts are off.'));
            wrapper.dispatchEvent(new CustomEvent('coral-preview-redrawn', { bubbles: true }));
        },
    });
    wrapper.replaceChildren(strip);
    if (line) wrapper.append(bar('artifact-scripts-line', line));
    wrapper.append(frame);
    if (frame.coralMarks && marks) marks.announce(wrapper, frame.coralMarks);
    if (h && h.top != null) { const gap = h.top - (frame.getBoundingClientRect().top - wrapper.getBoundingClientRect().top); if (gap > 0) strip.style.minHeight = `${Math.round(strip.getBoundingClientRect().height + gap)}px`; } // a shorter bar is held to the height the question had
    return frame;
}

/** The offer under the plain preview's notice: "Allow scripts" opens a confirmation in place; Allow scripts trusts THIS version in this view's record, then `onTrusted({ remembered })` redraws
 *  (remembered false: the server could not tell one record, so the scripts run this once). */
export function drawOffer(wrapper, { hex, server, onTrusted, fetchFn = serverFetch, view = {} }) {
    const row = document.createElement('div');
    row.className = 'artifact-scripts-offer';
    const ask = button('Allow scripts', 'btn-small artifact-scripts-ask', () => { // one control, one name: the button, the confirmation and the ⋯ menu all say Allow scripts (walk 5 item 6, task #23400)
        ask.hidden = true;
        let grow = 0; // how much taller the dialog's header gets when its Scripts on chip shows (a phone: the chip opens a second row)
        const notice = wrapper.querySelector('.artifact-linked-notice'); // while the question is open the banner no longer says scripts are disabled above it (#15324, walk 21 M2)
        if (notice && notice.firstChild && notice.firstChild.nodeType === 3) { notice.dataset.was = notice.firstChild.nodeValue; notice.firstChild.nodeValue = OFF_WORDS; }
        const box = document.createElement('div');
        box.className = 'artifact-scripts-sure'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', "Allow this page's scripts");
        const words = document.createElement('p');
        words.textContent = `This file can run scripts. They can draw and animate. ${SCRIPT_LIMITS} Do not trust a file you would not open.`;
        const msg = document.createElement('p'); msg.className = 'artifact-scripts-msg'; msg.setAttribute('role', 'status');
        const go = button('Allow scripts', 'btn-primary artifact-scripts-go', async () => {
            go.disabled = true;
            const fr = wrapper.querySelector('iframe'), n = wrapper.querySelector('.artifact-linked-notice');
            hold = { at: Date.now(), folded: !isPhoneLayout() && (!n || n.hidden || !n.getClientRects().length), top: fr ? fr.getBoundingClientRect().top - wrapper.getBoundingClientRect().top - grow : null };
            const on = await writeTrustState(hex, server, true, fetchFn, view);
            if (on && on.trusted === true) onTrusted({ remembered: on.remembered });
            else { hold = null; go.disabled = false; msg.textContent = 'Could not turn scripts on. Nothing was changed.'; }
        });
        const cancel = button('Cancel', 'artifact-scripts-cancel', () => { if (notice && notice.dataset.was) notice.firstChild.nodeValue = notice.dataset.was; box.remove(); if (!row.contains(ask)) row.remove(); ask.hidden = false; ask.focus(); });
        const actions = document.createElement('div'); actions.className = 'artifact-scripts-actions'; actions.append(go, cancel);
        box.append(words, actions, msg);
        if (!row.isConnected) (wrapper.querySelector('.artifact-linked-notice') || wrapper).after(row); // the row exists only while the confirmation is open (#14916)
        row.append(box);
        const n = wrapper.querySelector('.artifact-linked-notice'), folded = !n || n.hidden || !n.getClientRects().length;
        { // the question (with the notice, when it shows) is as tall as the bar that will take their place (task #23400), so Allow scripts moves nothing: a folded notice's desktop bar is one short line; else the whole words
            const short = folded && !isPhoneLayout(), probe = bar(short ? 'artifact-scripts-bar artifact-scripts-bar-short' : 'artifact-scripts-bar', short ? SHORT_WORDS : `${ON_WORDS} `);
            probe.append(button('Turn off', 'artifact-scripts-off', () => {}), button('View source', 'inline-preview-mode-btn', () => {}));
            const fr = wrapper.querySelector('iframe');
            if (fr) { // measured in the row's own place, so its width, wrapping and margins are the bar's
                probe.style.visibility = 'hidden'; probe.setAttribute('aria-hidden', 'true');
                const chip = wrapper.closest('.artifact-viewer')?.querySelector('.artifact-viewer-scriptson[hidden]'), wrapTop = wrapper.getBoundingClientRect().top;
                if (chip) chip.hidden = false; // the header as it will be with scripts on
                const shown = !folded && n; if (shown) n.hidden = true; // the bar replaces the notice too
                row.hidden = true; row.after(probe); const withBar = fr.getBoundingClientRect().top; grow = Math.max(0, wrapper.getBoundingClientRect().top - wrapTop);
                if (chip) chip.hidden = true;
                probe.remove(); row.hidden = false; if (shown) n.hidden = false; const withRow = fr.getBoundingClientRect().top;
                if (withBar > withRow) row.style.minHeight = `${Math.ceil(row.getBoundingClientRect().height + withBar - withRow)}px`;
            }
        }
        go.focus();
    });
    // The offer is a button on the notice's own line, not a row of its own: a row above the frame took 60 px of an HTML file's preview (artifact_viewer_slim_footer: the frame fell under 75% of the dialog, #14916).
    // When the notice is hidden the button moves to its own slim row so it stays reachable (#16735). A phone keeps the row: its notice is folded behind the header's Sandboxed chip.
    const notice = wrapper.querySelector('.artifact-linked-notice');
    if (notice && !isPhoneLayout()) {
        if (notice.hidden) { row.append(ask); notice.after(row); }
        else {
            notice.append(ask);
            const mo = new MutationObserver(() => { if (notice.hidden && ask.parentNode === notice) { row.append(ask); if (!row.isConnected) notice.after(row); } });
            mo.observe(notice, { attributes: true, attributeFilter: ['hidden'] });
        }
    } else if (notice) { row.append(ask); notice.after(row); } else { row.append(ask); wrapper.prepend(row); }
    return row;
}
