/* Run scripts in an HTML file's preview, only when the person says so (#14730, design v3). Loaded on demand (importOnce) by artifact_preview.js for the single-artifact viewer.
 *
 * Trust is one exact version of the file (its digest), kept on the computer that holds it (GET/PUT/DELETE /api/artifacts/{digest}/trust-preview, owner only). The page that
 * runs is artifact_host.html in a frame with sandbox="allow-scripts" and nothing else: no same-origin access, no cookies, no popups, no forms, no device (allow=""); an in-memory storage shim stands in for localStorage/sessionStorage (lost when the frame is removed).
 * Its own policy (header and meta) blocks every request; the file's HTML is posted into it ONCE, after Coral has hashed the bytes it fetched and found them equal to the
 * digest that was trusted. Any other answer (a failed read of the trust, a different hash, a file over the preview budget, no way to hash) leaves scripts OFF, with the plain preview. */
import { serverFetch } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';

const HOST_URL = '/static/artifact_host.html';
const MAX_HEIGHT = 20000;
export const HEIGHT_GAP_MS = 250;
const HEX_RE = /^[a-f0-9]{64}$/;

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
export async function writeTrust(hex, server, on, fetchFn = serverFetch) {
    if (!HEX_RE.test(hex)) return null;
    try {
        const resp = await fetchFn(server, `/api/artifacts/${hex}/trust-preview`, { method: on ? 'PUT' : 'DELETE' });
        if (!resp.ok) return null;
        const data = await resp.json();
        return data && typeof data.trusted === 'boolean' ? data.trusted : null;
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
function scriptFrame(html, name, { onNavigated }) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-label', `Preview of ${name || 'artifact'}, scripts on`);
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('allow', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    let ready = false, sent = false, lastHeightAt = -Infinity;
    const handler = e => {
        if (e.source !== frame.contentWindow) return; // only this host
        const m = e.data;
        if (!m || typeof m !== 'object') return;
        if (m.type === 'coral-artifact-host-ready') {
            if (ready) sent = false; // the host frame was reloaded (a move, Expand): hand the HTML over again
            ready = true;
            if (!sent && frame.contentWindow) { sent = true; frame.contentWindow.postMessage({ type: 'coral-artifact-load', html }, '*'); }
        } else if (m.type === 'coral-artifact-height') {
            // the file's one message: a whole number, never taller than the window, and at most one every 250 ms (a file that asks over and over is ignored, not obeyed)
            const now = Date.now();
            if (now - lastHeightAt < HEIGHT_GAP_MS) return;
            lastHeightAt = now;
            const h = clampHeight(m.height);
            if (h !== null && h >= 120) frame.style.minHeight = `${Math.min(h, Math.max(240, window.innerHeight))}px`;
        } else if (m.type === 'coral-artifact-navigated') onNavigated();
    };
    window.addEventListener('message', handler);
    frame.src = HOST_URL;
    frame.coralDetach = () => window.removeEventListener('message', handler);
    return frame;
}

/** Draw the file with its scripts running, under a bar OUTSIDE the frame that says so and holds Turn off. `turnOff()` is called when the person turns it off (after the record is deleted). */
const ON_WORDS = 'Scripts are on for this version of the file. Coral limits what they can reach: no web requests, no cookies, no files, and nothing it stores is kept after the preview closes. Preview only: styles and scripts from the folder are not loaded.';
// Allow scripts does not move the page under the pointer (walk 5 item 6, task #23400): the press records where the file's frame was; the bar that says scripts are on keeps it there. Where the plain
// notice was folded away on a desktop (a file seen before) only the question stood above the frame, so the bar is one short line too, its full words in its hover and its description. A phone keeps the
// whole words (its notice is always folded; the question there is as tall as they are).
let hold = null;
const SHORT_WORDS = 'Scripts are on for this version, within Coral\u2019s limits. ';
export function drawScripted(wrapper, { html, name, turnOff, line }) {
    const h = hold && Date.now() - hold.at < 15000 ? hold : null; hold = null;
    const strip = bar('artifact-scripts-bar', h?.folded ? SHORT_WORDS : `${ON_WORDS} `);
    if (h?.folded) { strip.title = ON_WORDS; strip.setAttribute('aria-description', ON_WORDS); strip.classList.add('artifact-scripts-bar-short'); }
    strip.setAttribute('role', 'status');
    const off = button('Turn off', 'artifact-scripts-off', () => { off.disabled = true; turnOff(); });
    strip.append(off);
    const frame = scriptFrame(html, name, {
        onNavigated: () => { frame.coralDetach(); frame.remove(); wrapper.append(bar('artifact-scripts-line', 'The file tried to leave this page and was stopped. Scripts are off.')); },
    });
    wrapper.replaceChildren(strip);
    if (line) wrapper.append(bar('artifact-scripts-line', line));
    wrapper.append(frame);
    if (h && h.top != null) { const gap = h.top - (frame.getBoundingClientRect().top - wrapper.getBoundingClientRect().top); if (gap > 0) strip.style.minHeight = `${Math.round(strip.getBoundingClientRect().height + gap)}px`; } // a shorter bar is held to the height the question had
    return frame;
}

/** The offer under the plain preview's notice: "Allow scripts" opens a confirmation in place; Allow scripts trusts THIS version, then `onTrusted()` redraws. */
export function drawOffer(wrapper, { hex, server, onTrusted, fetchFn = serverFetch }) {
    const row = document.createElement('div');
    row.className = 'artifact-scripts-offer';
    const ask = button('Allow scripts', 'btn-small artifact-scripts-ask', () => { // one control, one name: the button, the confirmation and the ⋯ menu all say Allow scripts (walk 5 item 6, task #23400)
        ask.hidden = true;
        let grow = 0; // how much taller the dialog's header gets when its Scripts on chip shows (a phone: the chip opens a second row)
        const notice = wrapper.querySelector('.artifact-linked-notice'); // while the question is open the banner no longer says scripts are disabled above it (#15324, walk 21 M2)
        if (notice && notice.firstChild && notice.firstChild.nodeType === 3) { notice.dataset.was = notice.firstChild.nodeValue; notice.firstChild.nodeValue = 'Scripts are off for this file.'; }
        const box = document.createElement('div');
        box.className = 'artifact-scripts-sure'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', "Allow this page's scripts");
        const words = document.createElement('p');
        words.textContent = 'This file can run scripts. They can draw and animate. Coral limits what they can reach: no web requests, no cookies, no files, and nothing it stores is kept after the preview closes. Do not trust a file you would not open.';
        const msg = document.createElement('p'); msg.className = 'artifact-scripts-msg'; msg.setAttribute('role', 'status');
        const go = button('Allow scripts', 'btn-primary artifact-scripts-go', async () => {
            go.disabled = true;
            const fr = wrapper.querySelector('iframe'), n = wrapper.querySelector('.artifact-linked-notice');
            hold = { at: Date.now(), folded: !isPhoneLayout() && (!n || n.hidden || !n.getClientRects().length), top: fr ? fr.getBoundingClientRect().top - wrapper.getBoundingClientRect().top - grow : null };
            const on = await writeTrust(hex, server, true, fetchFn);
            if (on === true) onTrusted();
            else { hold = null; go.disabled = false; msg.textContent = 'Could not turn scripts on. Nothing was changed.'; }
        });
        const cancel = button('Cancel', 'artifact-scripts-cancel', () => { if (notice && notice.dataset.was) notice.firstChild.nodeValue = notice.dataset.was; box.remove(); if (!row.contains(ask)) row.remove(); ask.hidden = false; ask.focus(); });
        const actions = document.createElement('div'); actions.className = 'artifact-scripts-actions'; actions.append(go, cancel);
        box.append(words, actions, msg);
        if (!row.isConnected) (wrapper.querySelector('.artifact-linked-notice') || wrapper).after(row); // the row exists only while the confirmation is open (#14916)
        row.append(box);
        const n = wrapper.querySelector('.artifact-linked-notice');
        if (!n || n.hidden || !n.getClientRects().length) { // folded notice: the question stands alone above the frame and is as tall as the bar that will take its place (task #23400), so Allow scripts moves nothing
            const probe = bar(isPhoneLayout() ? 'artifact-scripts-bar' : 'artifact-scripts-bar artifact-scripts-bar-short', isPhoneLayout() ? `${ON_WORDS} ` : SHORT_WORDS);
            probe.append(button('Turn off', 'artifact-scripts-off', () => {}), button('View source', 'inline-preview-mode-btn', () => {}));
            const fr = wrapper.querySelector('iframe');
            if (fr) { // measured in the row's own place, so its width, wrapping and margins are the bar's
                probe.style.visibility = 'hidden'; probe.setAttribute('aria-hidden', 'true');
                const chip = wrapper.closest('.artifact-viewer')?.querySelector('.artifact-viewer-scriptson[hidden]'), wrapTop = wrapper.getBoundingClientRect().top;
                if (chip) chip.hidden = false; // the header as it will be with scripts on
                row.hidden = true; row.after(probe); const withBar = fr.getBoundingClientRect().top; grow = Math.max(0, wrapper.getBoundingClientRect().top - wrapTop);
                if (chip) chip.hidden = true;
                probe.remove(); row.hidden = false; const withRow = fr.getBoundingClientRect().top;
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
