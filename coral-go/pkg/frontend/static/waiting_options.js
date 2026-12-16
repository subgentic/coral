/* Waiting team messages without a moving chat box (task #24022, the Operator-approved mock C), loaded once something waits.
 * The marker: in the chat it is the transcript's last element, drawn in the 44 px slot the transcript keeps free under its last message (css/session.css), so it coming and
 * going moves neither the messages nor the box; whatever the chat adds after it goes before it, and a redraw that takes it out puts it back. In the terminal view, and with
 * nothing to say, it is the line above the box, where composer-waiting-home marks its place.
 * Options: a module across the whole chat, just below the marker (above it only when the room below, down to the box, is small), over the transcript and never over the box;
 * at most 22.5rem high, its list scrolling inside it. Nothing under it moves, there is no backdrop and no focus trap: the chat stays usable. Close, Escape or a click outside
 * closes it (Close and Escape give focus back to Options), and so does its marker scrolling out of the chat. */
import { loadStyles } from './lazy_styles.js';
import { state } from './state.js';
import { showToast } from './utils.js';
import { serverFetch, currentServer } from './server_base.js';
import { responseErrorText } from './server_status.js';
import { whenText } from './when_text.js';
import { syncWaitingNotice, closeList, dismissToast } from './waiting.js';
await loadStyles('waiting_options.css');
const GAP = 6;
const $ = id => document.getElementById(id);
let wired = null, marker = null, on = false, watching = false;

const chatMode = () => !!$('capture-wrapper')?.classList.contains('chat-mode');
function put() {
    const chat = $('live-history-messages'), home = $('composer-waiting-home');
    if (!marker || !chat || !home) return;
    if (chatMode() && on) { if (marker.parentElement !== chat) chat.append(marker); else for (let n = marker.nextSibling; n; n = marker.nextSibling) chat.insertBefore(n, marker); }
    else if (marker.previousElementSibling !== home) home.after(marker); // out of the transcript, whose own code keeps its last element
}

/** The marker shown (on) or not, in its place. */
export function place(el, show) {
    marker = el; on = show;
    if (!watching) { watching = true; const chat = $('live-history-messages'), wrap = $('capture-wrapper'); if (chat) new MutationObserver(put).observe(chat, { childList: true }); if (wrap) new MutationObserver(put).observe(wrap, { attributes: true, attributeFilter: ['class'] }); }
    put();
    if (el.classList.contains('composer-waiting-empty') === show) el.classList.toggle('composer-waiting-empty', !show);
}

/** Where the module goes: left and width from the chat, top from the marker, height from the room. */
function float() {
    const d = $('composer-waiting-detail'), m = $('composer-waiting-notice');
    if (!d || d.hidden || !m) return;
    const chat = $('live-history-messages'), inChat = !!chat && chat.contains(m), mr = m.getBoundingClientRect();
    const area = (inChat ? chat : $('command-pane') || m).getBoundingClientRect();
    if (inChat && (mr.bottom <= area.top || mr.top >= area.bottom)) { close(false); return; } // its marker left the view
    const floor = Math.min(innerHeight, ($('command-pane') || m).getBoundingClientRect().top) - GAP, ceiling = Math.max(inChat ? area.top : 0, 8);
    const below = floor - (mr.bottom + GAP), above = mr.top - GAP - ceiling, down = below >= Math.min(d.scrollHeight, 160) || below >= above; // below its marker as the mock, scrolling inside; above it only when the room below is under 160 px
    Object.assign(d.style, { left: `${Math.round(area.left)}px`, width: `${Math.round(area.width)}px` }); d.style.setProperty('--waiting-room', `${Math.max(120, down ? below : above)}px`); // its CSS caps it at 22.5rem
    d.style.top = `${Math.round(down ? mr.bottom + GAP : mr.top - GAP - d.offsetHeight)}px`;
    d.classList.toggle('composer-waiting-above', !down);
}

function close(focus) {
    const d = $('composer-waiting-detail'), b = $('composer-waiting-list');
    if (!d || d.hidden) return;
    d.hidden = true; b?.setAttribute('aria-expanded', 'false'); d.dispatchEvent(new Event('waiting-closed'));
    if (focus && b && b.getClientRects().length) b.focus({ preventScroll: true });
}

/** Opened: floated, and closed by Escape, a click outside, its marker leaving the chat or the window changing size (placed again). */
export function opened() {
    float();
    if (wired) return;
    const d = $('composer-waiting-detail'), chat = $('live-history-messages');
    const key = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(true); } };
    const down = e => { if (!d.contains(e.target) && !$('composer-waiting-list')?.contains(e.target)) close(false); };
    const moved = () => float();
    document.addEventListener('keydown', key, true); document.addEventListener('pointerdown', down, true); chat?.addEventListener('scroll', moved, { passive: true }); addEventListener('resize', moved);
    wired = () => { document.removeEventListener('keydown', key, true); document.removeEventListener('pointerdown', down, true); chat?.removeEventListener('scroll', moved); removeEventListener('resize', moved); wired = null; };
    d.addEventListener('waiting-closed', () => wired?.(), { once: true });
}

export const closeOptions = () => close(true);

/* The list Options shows and Dismiss (moved here from waiting.js with task #24022: they load with Options). */
let dismissing = false;
const url = (s, tail) => `/api/sessions/live/${encodeURIComponent(s.name)}/waiting${tail}`;

const OPEN_ROWS = 3; // the rows shown before Show all
let _listed = { through: 0, name: '' }; // the newest message the open list showed: what Dismiss marks read, no further (a message that came after stays unread)

function listNode(r) {
    const root = document.createDocumentFragment();
    const k = r && r.skipped;
    if (k && k.why) { // why they wait comes first
        const p = document.createElement('p');
        p.className = 'composer-waiting-why';
        p.textContent = `Not typed: ${String(k.why)}.`;
        root.append(p);
    }
    const ms = Array.isArray(r && r.messages) ? r.messages : [];
    if (!ms.length) { const p = document.createElement('p'); p.textContent = 'No unread board messages.'; root.append(p); }
    const more = document.createElement('div');
    more.id = 'composer-waiting-more';
    more.hidden = true;
    ms.slice().sort((a, b) => Number(b.id) - Number(a.id)).forEach((m, i) => {
        const d = document.createElement('div'); // newest first, each its sender and time over its text (mock C); a few shown, the rest behind Show all (#12713)
        d.className = 'composer-waiting-message';
        const sum = document.createElement('small');
        const when = document.createElement('time');
        when.dateTime = String(m.at || '');
        const at = new Date(m.at);
        if (!Number.isNaN(at.getTime())) when.title = at.toLocaleString();
        when.textContent = whenText(m.at) || String(m.at || '');
        sum.append(`${String(m.sender || '')} \u00b7 `, when);
        const p = document.createElement('p');
        p.className = 'composer-waiting-body';
        p.textContent = String(m.text || '') + (m.truncated ? ' \u2026' : '');
        d.append(sum, p);
        (i < OPEN_ROWS ? root : more).append(d);
    });
    if (ms.length > OPEN_ROWS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cni-link composer-waiting-all';
        b.textContent = `Show all ${ms.length}`;
        b.setAttribute('aria-expanded', 'false');
        b.addEventListener('click', () => { more.hidden = !more.hidden; b.setAttribute('aria-expanded', String(!more.hidden)); b.textContent = more.hidden ? `Show all ${ms.length}` : 'Show fewer'; });
        root.append(b, more);
    }
    return root;
}

export async function toggleList() {
    const s = state.currentSession, d = document.getElementById('composer-waiting-detail'), b = document.getElementById('composer-waiting-list'), items = document.getElementById('composer-waiting-items');
    if (!s || !d || !b || !items) return;
    if (!d.hidden) { closeList(); return; }
    try {
        const resp = await serverFetch(currentServer(), url(s, `?agent_type=${encodeURIComponent(s.agent_type)}&session_id=${encodeURIComponent(s.session_id)}`));
        if (!resp.ok) {
            // A computer or a Hub that does not serve this list answers with a code (not_found, forbidden): say what failed, never the code alone (task #27090).
            const said = `The list could not be read (HTTP ${resp.status}).`, why = await responseErrorText(resp, currentServer(), said);
            showToast(/^\S*$/.test(why) ? said : why, true);
            return;
        }
        const data = await resp.json();
        _listed = { through: Math.max(0, ...(Array.isArray(data.messages) ? data.messages : []).map(m => Number(m && m.id) || 0)), name: s.name };
        items.replaceChildren(listNode(data));
        d.hidden = false;
        b.setAttribute('aria-expanded', 'true');
        opened(); // floats across the chat below its marker
    } catch (e) {
        showToast('The list could not be read: ' + (e && e.message ? e.message : 'the server did not answer.'));
    }
}

/** Dismiss: the listed messages are read for the agent, a person's own action, nothing typed into it (#12713). */
export async function dismissNow() {
    const s = state.currentSession;
    if (!s || dismissing || !_listed.through || _listed.name !== s.name) return;
    dismissing = true;
    try {
        const resp = await serverFetch(currentServer(), url(s, '/dismiss'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agent_type: s.agent_type, session_id: s.session_id, through_id: _listed.through }),
        });
        if (!resp.ok) { showToast(await responseErrorText(resp, currentServer(), `Not dismissed (HTTP ${resp.status}).`)); return; }
        const r = await resp.json();
        showToast(dismissToast(r));
        s.board_unread = Number(r.unread) || 0; // the row's own number, until the next update says it
        _listed = { through: 0, name: '' };
        syncWaitingNotice(s);
        closeList();
    } catch (e) {
        showToast('Not dismissed: ' + (e && e.message ? e.message : 'the server did not answer.'));
    } finally { dismissing = false; }
}

