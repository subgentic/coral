/* Run scripts in an HTML file's preview, only when the person says so (#14730, design v3). Loaded on demand (importOnce) by artifact_preview.js for the single-artifact viewer.
 *
 * Trust is one exact version of the file (its digest), kept on the computer that holds it (GET/PUT/DELETE /api/artifacts/{digest}/trust-preview, owner only). The page that
 * runs is artifact_host.html in a frame with sandbox="allow-scripts allow-forms" and nothing else: no same-origin access, no cookies, no popups, no top navigation, no device (allow=""). A form can run its own submit handler (a
 * sandbox without allow-forms drops the submit before the handler, task #23398) but never send anything: form-action 'none' in every policy. An in-memory storage shim stands in for localStorage/sessionStorage; what the page puts in
 * localStorage is also handed to Coral, which keeps it for this exact version of the file in the dashboard's own storage under a key of its own (the page never reads that storage, task #23398).
 * Its own policy (header and meta) blocks every request; the file's HTML is posted into it ONCE, after Coral has hashed the bytes it fetched and found them equal to the
 * digest that was trusted. Any other answer (a failed read of the trust, a different hash, a file over the preview budget, no way to hash) leaves scripts OFF, with the plain preview. */
import { serverFetch, isCloud, serverRow, artifactScriptsAllowed } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
import { browserLocal, isPlainObject } from './safe_storage.js';

const HOST_URL = '/static/artifact_host.html';
const hostUrl = () => `${HOST_URL}#o=${encodeURIComponent(location.origin)}`;
const MAX_HEIGHT = 20000;
export const HEIGHT_GAP_MS = 250;
const HEX_RE = /^[a-f0-9]{64}$/;
const STORE_PREFIX = 'coral-artifact-data:';
export const STORE_MAX_BYTES = 256 * 1024; // what one version of a file may keep, keys and values together
export const STORE_MAX_KEYS = 200;

const STORE_INDEX = 'coral-artifact-data-index'; // the digests that have stored data, oldest first
export const STORE_MAX_FILES = 20; // past this many files the oldest one's data is dropped (task #23407)
export const STORE_TOTAL_BYTES = 1024 * 1024; // what every file keeps together: the dashboard's own settings share this origin's quota (task #23427)
function readIndex() { return browserLocal.getJson(STORE_INDEX, []).filter(h => typeof h === 'string' && HEX_RE.test(h)); }

/** Remove what one version of a file kept (the person turned its scripts off, a newer version took over, the store is full). */
export function forgetStore(hex) {
    if (!HEX_RE.test(hex)) return;
    browserLocal.remove(STORE_PREFIX + hex);
    browserLocal.setJson(STORE_INDEX, readIndex().filter(h => h !== hex));
}

/** Mark this digest as the newest used and drop the oldest data past the file cap and the total size cap (never this digest's own). false when the index could not be written. */
function touchStore(hex) {
    const idx = readIndex().filter(h => h !== hex); idx.push(hex);
    while (idx.length > STORE_MAX_FILES) browserLocal.remove(STORE_PREFIX + idx.shift());
    const size = h => (browserLocal.get(STORE_PREFIX + h) || '').length;
    let total = idx.reduce((n, h) => n + size(h), 0);
    while (total > STORE_TOTAL_BYTES && idx.length > 1) { const old = idx.shift(); total -= size(old); browserLocal.remove(STORE_PREFIX + old); }
    return browserLocal.setJson(STORE_INDEX, idx); // false: the browser refused it
}

/** What a file kept in localStorage last time: a plain object of text keys to text values; {} for anything else (a damaged record, no storage). */
export function readStore(hex) {
    if (!HEX_RE.test(hex)) return {};
    try {
        const o = browserLocal.getJson(STORE_PREFIX + hex, {}, isPlainObject);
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
        browserLocal.setJson(STORE_INDEX, was); // as it was, less the files the eviction already dropped
        return 'quota';
    }
    return true;
}

/** Is this digest trusted to run scripts? true only on a clean 200 `{trusted:true}`; anything else (an error, a refusal, a network failure, odd JSON) is false: it fails closed. */
export async function readTrust(hex, server, fetchFn = serverFetch) {
    if (!HEX_RE.test(hex)) return false;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/trust-preview`, { cache: 'no-store' });
        if (!resp.ok) return false;
        const data = await resp.json();
        return data && data.trusted === true;
    } catch { return false; }
}

/** PUT (on) or DELETE (off) the trust of this digest; the answer is the stored state, or null when the call failed. */
/** What a trusted page can and cannot do, said once: the question before scripts run and the bar while they do read the same words (task #23603; the saved data is task #23398's). */
const SCRIPT_LIMITS = 'Coral limits what they can reach: no web requests, no cookies, no files, and a form can add to the page but cannot send anything out. What it keeps in the browser is kept here for this version of the file.';
const CLOUD_OFFER_NOTE = 'Scripts cannot use your Hub account. They may still reach the internet through browser features we cannot block.';
const CLOUD_UNPAIRED_MSG = 'Pair this browser on the computer to turn scripts on.';
const CLOUD_UPDATE_NEEDED_MSG = 'Update Coral on this computer to use Run scripts. Nothing was changed.';
const SIGNED_HEADER_NAMES = ['Coral-Device-Key', 'Coral-Device-Sig', 'Coral-Device-Ts', 'Coral-Device-Nonce'];

let _signerLoad = null;
function loadClassicScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src; s.async = false;
        s.onload = () => resolve();
        s.onerror = () => { s.remove(); reject(new Error(`failed to load ${src}`)); };
        (document.head || document.documentElement).append(s);
    });
}
export async function ensureCloudSigner() {
    if (globalThis.HubDeviceSign && typeof globalThis.HubDeviceSign.prepare === 'function') return globalThis.HubDeviceSign;
    if (!_signerLoad) {
        _signerLoad = (async () => {
            await loadClassicScript('/pairing/devicekey.js');
            await loadClassicScript('/pairing/devicesign.js');
            if (!globalThis.HubDeviceSign || typeof globalThis.HubDeviceSign.prepare !== 'function') throw new Error('HubDeviceSign unavailable');
            return globalThis.HubDeviceSign;
        })().catch(err => { _signerLoad = null; throw err; });
    }
    return _signerLoad;
}
export function signerLine(signer, code) {
    const lines = signer && signer.LINES;
    return (typeof code === 'string' && code && lines && Object.hasOwn(lines, code) && typeof lines[code] === 'string' && lines[code])
        ? lines[code] : '';
}
export function extractSignedHeaders(res) {
    const raw = res && typeof res === 'object' ? res.headers : null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const k of SIGNED_HEADER_NAMES) {
        if (typeof raw[k] !== 'string' || !raw[k]) return null;
        out[k] = raw[k];
    }
    return out;
}

/** Write trust (`PUT` on / `DELETE` off) and return `{ trusted, message }`.
 *  In Cloud Hub mode (#381911/#381926/#381937): signs via `HubDeviceSign.prepare` (PUT never falls back unsigned;
 *  unpaired DELETE sends one unsigned DELETE; signed failures never retry unsigned; surfaces fixed `HubDeviceSign.LINES`). */
export async function writeTrustResult(hex, server, on, fetchFn = serverFetch) {
    if (!HEX_RE.test(hex)) return { trusted: null, message: '' };
    const method = on ? 'PUT' : 'DELETE';
    let headers, signer = null;
    if (isCloud()) {
        if (on && !artifactScriptsAllowed(server)) return { trusted: null, message: '' };
        try {
            signer = await ensureCloudSigner();
            if (on && !artifactScriptsAllowed(server)) return { trusted: null, message: '' };
            const label = serverRow(server)?.label || server;
            const prep = await signer.prepare(server, label, 'trust-preview', method, `/api/artifacts/${hex}/trust-preview`, new Uint8Array(0));
            if (on && !artifactScriptsAllowed(server)) return { trusted: null, message: '' };
            if (prep?.mode === 'signed') {
                headers = extractSignedHeaders(prep);
                if (!headers) return { trusted: null, message: '' };
            } else if (prep?.mode === 'unsigned') {
                if (on) return { trusted: null, message: CLOUD_UNPAIRED_MSG }; // PUT never falls back unsigned (#381911)
                // Unpaired DELETE (and ONLY DELETE) may send the existing unsigned DELETE once (#381926).
            } else if (prep?.mode === 'blocked') {
                return { trusted: null, message: signerLine(signer, prep.reason) };
            } else {
                return { trusted: null, message: '' };
            }
        } catch {
            return { trusted: null, message: '' };
        }
    }
    try {
        const init = headers ? { method, headers } : { method };
        const resp = await fetchFn(server, `/api/artifacts/${hex}/trust-preview`, init);
        if (!resp.ok) {
            const body = isCloud() ? await resp.json().catch(() => null) : null;
            if (isCloud() && on && resp.status === 409 && (body?.code === 'update_needed' || body?.error === 'update_needed')) {
                return { trusted: null, message: CLOUD_UPDATE_NEEDED_MSG };
            }
            if (signer && typeof signer.failureOf === 'function') {
                const line = signerLine(signer, signer.failureOf(resp.status, body));
                if (line) return { trusted: null, message: line };
            }
            return { trusted: null, message: '' };
        }
        const data = await resp.json();
        return { trusted: data && typeof data.trusted === 'boolean' ? data.trusted : null, message: '' };
    } catch { return { trusted: null, message: '' }; }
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

// The listeners of frames that may be closed without a word: a closed viewer, a replaced preview and Turn off all just drop the frame from the page (task #28955). A listener holds its frame only weakly and
// holds the file's HTML on the frame itself, so a dropped frame and the whole file go with it; the listener is taken off at the next message from anywhere, or the next frame drawn.
const liveFrames = new Set();
function sweepFrames() { for (const l of liveFrames) l.check(); }
/** The running frame: the host document, scripts only, the HTML handed over once when both the host is ready and Coral's check passed. */
function scriptFrame(html, name, { hex, onNavigated, onBlockedForm, onStoreFull }) {
    sweepFrames();
    const frame = document.createElement('iframe');
    frame.coralHtml = html;
    const ref = new WeakRef(frame);
    frame.setAttribute('aria-label', `Preview of ${name || 'artifact'}, scripts on`);
    frame.setAttribute('sandbox', 'allow-scripts allow-forms');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    let ready = false, sent = false, lastHeightAt = -Infinity;
    const entry = { check: () => { const f = ref.deref(); if (!f || (f.coralSeen && !f.isConnected)) detach(); } };
    const detach = () => { window.removeEventListener('message', handler); liveFrames.delete(entry); };
    const handler = e => {
        const frame = ref.deref();
        if (!frame) { detach(); return; }
        if (frame.isConnected) frame.coralSeen = true; else if (frame.coralSeen) { detach(); return; }
        if (e.source !== frame.contentWindow) return; // only this host
        if (e.origin !== 'null') return; // host is always sandboxed without allow-same-origin
        const m = e.data;
        if (!m || typeof m !== 'object') return;
        if (m.type === 'coral-artifact-host-ready') {
            if (ready) sent = false; // the host frame was reloaded (a move, Expand): hand the HTML over again
            ready = true;
            if (!sent && frame.contentWindow) {
                sent = true;
                frame.contentWindow.postMessage({ type: 'coral-artifact-load', html: frame.coralHtml, storage: readStore(hex), scripts: true, hex }, '*');
            }
        } else if (m.hex !== hex) {
            return; // non-ready host messages must match this frame's digest (#381897)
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
    window.addEventListener('message', handler); liveFrames.add(entry);
    frame.src = hostUrl();
    frame.coralDetach = detach;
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
export function drawScripted(wrapper, { html, name, hex, turnOff, line, place = (w, f) => w.append(f) }) {
    const h = hold && Date.now() - hold.at < 15000 ? hold : null; hold = null;
    const onWords = isCloud()
        ? `Scripts are on for this version of the file. ${CLOUD_OFFER_NOTE} Preview only: styles and scripts from the folder are not loaded.`
        : ON_WORDS;
    const short = !h || h.folded; // the whole words once, right after the press; a redraw of a version already allowed (a send-back, a new status, a reopen) is the one line (task #25098, the v2.1.31 phone walk L4: six lines after a send-back)
    const strip = bar('artifact-scripts-bar', short ? SHORT_WORDS : `${onWords} `);
    if (short) { strip.title = onWords; strip.setAttribute('aria-description', onWords); strip.classList.add('artifact-scripts-bar-short'); }
    strip.setAttribute('role', 'status');
    const off = button('Turn off', 'artifact-scripts-off', () => { off.disabled = true; turnOff(); });
    strip.append(off);
    let said = false; const sayOnce = text => { if (said) return; said = true; (frame.closest('.artifact-zoom-viewport') || frame).before(bar('artifact-scripts-line', text)); };
    const frame = scriptFrame(html, name, {
        hex,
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
    place(wrapper, frame); // artifact_preview.js placeFrame: in its zoom box before it loads: moved there later, the host frame loaded twice (task #26132)
    if (frame.isConnected) frame.coralSeen = true; // on the page now: when it is off the page, its listener goes (a frame that never sent a word would otherwise stay)
    if (h && h.top != null) { // one press allows (task #24409): what stood there (the notice line or the offer row) is the height the bar keeps, so the page does not move under the pointer
        const shorten = () => { if (strip.classList.contains('artifact-scripts-bar-short')) return; strip.firstChild.nodeValue = SHORT_WORDS; strip.title = onWords; strip.setAttribute('aria-description', onWords); strip.classList.add('artifact-scripts-bar-short'); };
        const lowered = () => h.top - frame.getBoundingClientRect().top; // the frame's place on screen before the press, less where it is now (the header's Scripts on chip counts too)
        const fit = () => {
            if (lowered() < -1) { shorten(); const d = -lowered(); if (d > 1) strip.style.paddingBlock = `${Math.max(0, 8 - Math.ceil(d / 2))}px`; if (lowered() < -1) { off.classList.add('btn-small'); strip.style.paddingBlock = '0px'; } }
            const gap = lowered(); if (gap > 1) strip.style.minHeight = `${Math.round(strip.getBoundingClientRect().height + gap)}px`;
        };
        fit(); requestAnimationFrame(() => requestAnimationFrame(fit)); // again once the viewer has drawn its chip
    }
    return frame;
}

/** The offer under the plain preview's notice: "Allow scripts" trusts THIS version at once (no second question, task #24409), then `onTrusted()` redraws. */
export function drawOffer(wrapper, { hex, server, onTrusted, fetchFn = serverFetch }) {
    const row = document.createElement('div');
    row.className = 'artifact-scripts-offer';
    // One press allows (task #24409, the Operator: "Clicking allow scripts shouldn't open up another allow scripts confirmation"): the button is the consent, and what Coral limits is in its hover and
    // description now and in the bar the moment scripts are on (SCRIPT_LIMITS, the same sentence). The ⋯ menu's item clicks this same button, so there is one control and one path (task #23400).
    const ask = button('Allow scripts', 'btn-small artifact-scripts-ask', async () => {
        if (isCloud() && !artifactScriptsAllowed(server)) return;
        const wasConnected = wrapper.isConnected;
        ask.disabled = true;
        const fr = wrapper.querySelector('iframe'), n = wrapper.querySelector('.artifact-linked-notice');
        hold = { at: Date.now(), folded: !isPhoneLayout() && (!n || n.hidden || !n.getClientRects().length), top: fr ? fr.getBoundingClientRect().top : null };
        const { trusted: on, message } = await writeTrustResult(hex, server, true, fetchFn);
        if ((wasConnected && (!ask.isConnected || !wrapper.isConnected)) || (isCloud() && !artifactScriptsAllowed(server))) {
            hold = null;
            return; // capability cleared or preview replaced/closed while PUT was in flight: ignore stale reply (#29588)
        }
        if (on === true) { onTrusted(); return; }
        hold = null; ask.disabled = false;
        let msg = wrapper.querySelector('.artifact-scripts-msg');
        if (!msg) { msg = document.createElement('p'); msg.className = 'artifact-scripts-msg notice notice-warn'; msg.setAttribute('role', 'status'); row.append(msg); if (!row.isConnected) (wrapper.querySelector('.artifact-linked-notice') || wrapper).after(row); }
        msg.textContent = message || 'Could not turn scripts on. Nothing was changed.';
    });
    const cloud = isCloud();
    ask.title = `This file can run scripts. ${cloud ? CLOUD_OFFER_NOTE : SCRIPT_LIMITS} Do not trust a file you would not open.`; ask.setAttribute('aria-description', ask.title);
    // The offer is a button on the notice's own line, not a row of its own: a row above the frame took 60 px of an HTML file's preview (artifact_viewer_slim_footer: the frame fell under 75% of the dialog, #14916).
    // When the notice is hidden the button moves to its own slim row so it stays reachable (#16735). A phone keeps the row: its notice is folded behind the header's Sandboxed chip.
    const notice = wrapper.querySelector('.artifact-linked-notice');
    if (notice?.dataset.preview === 'file' && notice.firstChild?.nodeType === 3) notice.firstChild.nodeValue = 'Scripts are off in this preview, so its buttons and forms may not work. '; // what is off and what the button beside it does, in words a phone can act on (task #25096)
    if (notice && !isPhoneLayout()) {
        if (notice.hidden) { row.append(ask); notice.after(row); }
        else {
            notice.append(ask);
            const mo = new MutationObserver(() => { if (notice.hidden && ask.parentNode === notice) { row.append(ask); if (!row.isConnected) notice.after(row); } });
            mo.observe(notice, { attributes: true, attributeFilter: ['hidden'] });
        }
    } else if (notice) { row.append(ask); notice.after(row); } else { row.append(ask); wrapper.prepend(row); }
    if (cloud) drawNote(wrapper, CLOUD_OFFER_NOTE);
    return row;
}
