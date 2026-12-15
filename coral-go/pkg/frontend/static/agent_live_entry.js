/* One-agent Coral Live in the agent header (task #25884, the approved mock of task #25840): "Go live" with an empty ring while off, a red "Live" mark and "Stop sharing" while live, "Live paused" and
 * "Review" while paused. Only at this computer: for an agent on another computer (through the self-hosted hub or Coral Hub) nothing of Go live shows, only a link live there (task #26582). Stop has no "are you sure". Nothing here ever shows an email: the header says
 * only the state. The page itself (who can watch, the preview, the box) is agent_live_page.js. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud, isLocalServer, serverFetch, sessionServer } from './server_base.js';

let shown = null, generation = 0, note = null;

/** The agent a one-agent link is for: its team (board name) and its key (board role name), or null when the session is not an agent on a board. */
export function liveTarget(s) {
    if (!s || s.type === 'history' || s.agent_type === 'terminal' || !s.board_project || !s.board_subscriber_id) return null;
    return { team: String(s.board_project), key: String(s.board_subscriber_id), local: !isCloud() && isLocalServer(sessionServer(s)), server: sessionServer(s) };
}

/** The link of this agent that is not stopped (a draft, live or paused), from the list the server gave. */
export const linkFor = (links, t) => (links || []).find(l => l && l.team === t.team && l.draft?.agent_key === t.key && l.state !== 'stopped') || null;

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
// An unavailable Live entry must stay inert across repeated selections/feed updates.
function hideSlot(slot) {
    if (!slot.hidden) slot.hidden = true;
    if (slot.hasChildNodes()) slot.replaceChildren();
}
const ring = on => el('i', on ? 'agent-live-dot' : 'agent-live-dot agent-live-dot-off');

/** The line under the header: why Go live is off, or what Stop did. `kind` 'why' or 'ok'. */
function say(text, kind = 'why') {
    const wrap = document.querySelector('#capture-wrapper .terminal-header');
    if (!note?.isConnected) { note = el('div', 'agent-live-note'); note.id = 'agent-live-note'; note.setAttribute('role', 'status'); wrap?.after(note); }
    note.className = kind === 'ok' ? 'notice agent-live-note agent-live-note-ok' : 'agent-live-note agent-live-why';
    note.replaceChildren(el('span', '', text));
    note.hidden = !text;
}

/** Stop: at once, no confirm. At this computer, or through Coral Hub from a phone (the one Live action allowed there, task #25887) when `server` names the agent's computer. Resolves to the link the
 *  server answered, or throws. */
export async function stopLive(link, server = null) {
    const path = `/api/live/links/${encodeURIComponent(link.id)}/stop`, opts = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
    const r = server === null ? await fetch(path, opts) : await serverFetch(server, path, opts);
    if (!r.ok) throw Object.assign(new Error('stop'), { status: r.status });
    return r.json();
}

/** "Sharing stopped at 10:41. The page is closed for both viewers." with the count the Hub last gave (none when it did not say). */
export function stoppedText(count) {
    const at = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const who = count === 1 ? 'for its viewer' : count === 2 ? 'for both viewers' : count > 2 ? `for all ${count} viewers` : 'for its viewers';
    return `Sharing stopped at ${at}. The page is closed ${who}. What a viewer already saw cannot be taken back.`;
}

export function showStopped(count) { say(stoppedText(count), 'ok'); }

/** Paint the header for session s (called on every selection, and after the page changes a link). */
export async function syncLiveEntry(s, { stopped = null } = {}) {
    const slot = document.getElementById('agent-live-slot');
    if (!slot) return;
    const t = liveTarget(s);
    const mine = ++generation; shown = s || null;
    if (note && stopped === null && !note.hidden) note.hidden = true;
    if (!t) { hideSlot(slot); return; }
    if (!t.local) { // an agent on another computer, through the self-hosted hub or Coral Hub: a link that is live there shows Live and Stop only (task #25887); otherwise nothing of Go live, not even a
        // line saying why (the Operator, task #26582: "Go live works only at the computer this agent runs on." showed on every remote agent). Go live itself is refused through the Hub (tunnel.TierNever).
        const rows = await remoteLinks(t.server);
        if (mine !== generation) return;
        const link = rows === MISSING || rows === null ? null : linkFor(rows, t);
        if (link && (link.state === 'live' || link.state === 'paused')) { await paint(slot, t, link, { off: true, remote: true }); return; }
        hideSlot(slot);
        if (stopped !== null) showStopped(stopped);
        return;
    }
    const { localLiveLinks } = await importOnce('./live_links.js');
    const links = await localLiveLinks('');
    if (mine !== generation) return;
    if (links === null) { hideSlot(slot); return; } // Live is shut on this build, or the list could not be read: no button rather than a wrong one
    const link = linkFor(links, t);
    let hub = true;
    if (!link || link.state === 'draft') {
        hub = await hubLiveOn();
        if (mine !== generation) return;
        // No Coral Hub connected, or none whose Live is on (a self-hosted hub, or a Hub before its Live: task #26634): no Go live, no line, no Connect (Operator, task #26536); a Stop just made still
        // says so. The Live page says why (task #26618).
        if (!hub) { hideSlot(slot); if (stopped !== null) showStopped(stopped); return; }
    }
    await paint(slot, t, link, { off: false });
    if (mine !== generation) return;
    if (stopped !== null) showStopped(stopped);
}

/** Whether this computer has an active Coral Hub link whose Hub said its Live is on ("live": true, task #26618), the only kind a live view can be shared through. UI availability only: the Hub
 *  still decides every Live action. A self-hosted hub never says so, and a link with no tunnel now says nothing: both are no. */
export async function hubLiveOn() {
    try {
        const r = await fetch('/api/cloud/links');
        if (!r.ok) return false;
        const data = await r.json();
        return Array.isArray(data.links) && data.links.some(l => l && l.state === 'active' && l.live === true);
    } catch { return false; }
}

/** The agent's computer's one-agent links as Coral Hub may read them (task #25896's owner-only stop-targets: id, team, agent_key and state, nothing else), shaped as linkFor reads a link. null when
 *  the read is refused, MISSING when the Hub has not opened the route yet: nothing is drawn then (task #26582). */
// The Hub answers a route it has not opened yet with its missing-route 404 (coral-hub, task #25884): that is a plain state, said as such, not an error.
const MISSING = Symbol('missing');
const NO_HUB_STOP = 'Stop is not available through the Hub yet.';
async function remoteLinks(server) {
    try {
        const r = await serverFetch(server, '/api/live/links/stop-targets'); if (r.status === 404) return MISSING; if (!r.ok) return null;
        const d = await r.json(); const rows = Array.isArray(d?.links) ? d.links : null; // {links:[{id,team,agent_key,state}]}
        return rows && rows.filter(x => x && typeof x.id === 'string').map(x => ({ id: x.id, team: x.team, state: x.state, draft: { agent_key: x.agent_key } }));
    } catch { return null; }
}

async function paint(slot, t, link, { off, remote = false }) {
    await loadStyles('agent_live_page.css');
    const open = () => importOnce('./agent_live_page.js').then(m => m.openLivePage(t, shown));
    slot.replaceChildren();
    if (remote && link) { // from a phone or another computer: the state, and Stop; nothing else of Live works from there
        const chip = el('span', link.state === 'paused' ? 'chip agent-live-chip agent-live-chip-paused' : 'chip agent-live-chip'); if (link.state !== 'paused') chip.append(ring(true)); chip.append(el('span', '', link.state === 'paused' ? 'Live paused' : 'Live'));
        const stop = el('button', 'btn btn-xs terminal-header-btn agent-live-stop', 'Stop sharing'); stop.type = 'button'; stop.setAttribute('aria-label', 'Stop sharing');
        stop.onclick = async () => {
            stop.disabled = true;
            try { await stopLive(link, t.server); syncLiveEntry(shown, { stopped: 0 }); }
            catch (e) { stop.disabled = false; say(e?.status === 404 ? NO_HUB_STOP : 'Sharing could not be stopped. Try again.'); }
        };
        slot.append(chip, stop); slot.hidden = false; return;
    }
    if (link?.state === 'live') {
        const chip = el('button', 'chip agent-live-chip'); chip.type = 'button'; chip.append(ring(true), el('span', '', 'Live'));
        chip.title = 'Live: open the page'; chip.onclick = open;
        const stop = el('button', 'btn btn-xs terminal-header-btn agent-live-stop', 'Stop sharing'); stop.type = 'button'; stop.setAttribute('aria-label', 'Stop sharing');
        stop.onclick = async () => {
            stop.disabled = true;
            const count = link.viewers?.read ? link.viewers.count : null;
            try { await stopLive(link); await importOnce('./live_links.js').then(m => m.localLiveLinks('')); syncLiveEntry(shown, { stopped: count }); importOnce('./live_needs.js').then(m => m.refreshLiveAttention()).catch(() => {}); }
            catch { stop.disabled = false; say('Sharing could not be stopped. Try again.'); }
        };
        slot.append(chip, stop);
    } else if (link?.state === 'paused') {
        const chip = el('span', 'chip agent-live-chip agent-live-chip-paused', 'Live paused');
        const review = el('button', 'btn btn-xs terminal-header-btn agent-live-review', 'Review'); review.type = 'button'; review.onclick = open;
        slot.append(chip, review);
    } else {
        const go = el('button', 'btn btn-xs terminal-header-btn agent-live-go'); go.type = 'button'; go.append(ring(false), el('span', '', 'Go live'));
        go.disabled = off;
        go.setAttribute('aria-label', `Go live: share a read-only view of ${t.key}`);
        go.onclick = open;
        slot.append(go);
    }
    slot.hidden = false;
}

document.addEventListener('coral:live-changed', e => { if (shown) syncLiveEntry(shown, { stopped: e.detail?.stopped ?? null }); }); // listener-ok: one header listener for the page's life
