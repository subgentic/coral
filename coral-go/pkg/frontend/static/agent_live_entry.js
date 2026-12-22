/* One-agent Coral Live in the agent header (task #25884, the approved mock of task #25840): Go live while off, a red Live mark and "Stop sharing" while live, a Live paused mark and
 * "Review" while paused; the state is an icon like the header's others (task #27994). Only at this computer: for an agent on another computer (through the self-hosted hub or Coral Hub) nothing of Go live shows, only a link live there (task #26582). Stop has no "are you sure". Nothing here ever shows an email: the header says
 * only the state. The page itself (who can watch, the preview, the box) is agent_live_page.js. */
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { isCloud, isLocalServer, serverFetch, sessionServer } from './server_base.js';

let shown = null, generation = 0, note = null, paintedFor = '';
const idOf = t => t ? `${t.server}\u0000${t.team}\u0000${t.key}` : ''; // one agent on one computer: the same team and key on two computers are two targets (#28621)
const isCurrent = (t, mine) => mine === generation && idOf(liveTarget(shown)) === idOf(t); // a late paint or a click for an agent or a computer that is no longer the selected one does nothing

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
// The header shows Live's state as an icon like its neighbours (task #27994, the Operator: "Go live should probably just be an icon here"): a broadcast mark, its centre hollow while off,
// filled in the live colour while live, two pause bars in the warning colour while paused. An action that must be read (Stop sharing, Review) keeps its words.
const SVG = 'http://www.w3.org/2000/svg';
function liveIcon(state) {
    const svg = document.createElementNS(SVG, 'svg');
    for (const [k, v] of Object.entries({ width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
    svg.setAttribute('class', 'agent-live-icon');
    const add = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.append(n); return n; };
    add('path', { d: 'M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8' });
    if (state === 'paused') add('path', { d: 'M10.75 10.25v3.5M13.25 10.25v3.5', class: 'agent-live-icon-pause' });
    else add('circle', { cx: 12, cy: 12, r: state === 'live' ? 2.5 : 2, fill: state === 'live' ? 'currentColor' : 'none', class: 'agent-live-icon-centre' });
    return svg;
}
const ICON_BTN = 'btn btn-quiet btn-icon btn-xs terminal-header-btn';
/** The state as a header icon: a button that opens the page, or (from another computer, or paused beside its Review) a mark that only says the state. */
function liveMark(state, { button = false, label }) {
    const n = el(button ? 'button' : 'span', `${ICON_BTN} agent-live-chip${state === 'paused' ? ' agent-live-chip-paused' : ' agent-live-on'}`);
    if (button) n.type = 'button'; else n.setAttribute('role', 'img');
    n.setAttribute('aria-label', label); n.title = label;
    n.append(liveIcon(state));
    return n;
}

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

/* Live from Coral Hub (task #28589, coral-hub #28586): through Coral Hub the page may install window.coralHubLive.select, and a sibling slot (#hub-live-slot, beside #agent-live-slot in every header, desktop and phone)
 * that it fills. Coral calls select(null) at once on every selection change, and select({ server, team, key }) only for an agent that is eligible (an agent on a board) and neither live nor paused, once its
 * link read has answered for THIS selection. With no handler installed, or not through Coral Hub, the slot stays empty and hidden and nothing here runs: this computer's own header is untouched. */
function hubSlot() {
    const own = document.getElementById('agent-live-slot');
    if (!own) return null;
    let n = document.getElementById('hub-live-slot');
    if (!n) { n = el('span', 'agent-live-slot hub-live-slot'); n.id = 'hub-live-slot'; n.hidden = true; own.after(n); }
    return n;
}
function hubSelect(target) {
    if (!isCloud()) return;
    const select = globalThis.coralHubLive?.select;
    if (typeof select !== 'function') return; // no handler: no slot is made, nothing runs
    if (target === null) { const n = document.getElementById('hub-live-slot'); if (n) hideSlot(n); }
    else hubSlot();
    try { select.call(globalThis.coralHubLive, target); } catch (e) { console.error('[hub-live] select', e); }
}

/** Paint the header for session s (called on every selection, and after the page changes a link). */
export async function syncLiveEntry(s, { stopped = null } = {}) {
    const slot = document.getElementById('agent-live-slot');
    if (!slot) return;
    const t = liveTarget(s);
    const mine = ++generation; shown = s || null;
    hubSelect(null); // a new selection: whatever the Hub showed for the last one goes first, before any read
    if (paintedFor !== idOf(t)) { slot.replaceChildren(); hideSlot(slot); paintedFor = ''; } // another agent or computer: its Stop and status are gone at once, not after the next lookup (#28621)
    if (note && stopped === null && !note.hidden) note.hidden = true;
    if (!t) { hideSlot(slot); return; }
    if (!t.local) { // an agent on another computer, through the self-hosted hub or Coral Hub: a link that is live there shows Live and Stop only (task #25887); otherwise nothing of Go live, not even a
        // line saying why (the Operator, task #26582: "Go live works only at the computer this agent runs on." showed on every remote agent). Go live itself is refused through the Hub (tunnel.TierNever).
        const rows = await remoteLinks(t.server);
        if (mine !== generation) return;
        const link = rows === MISSING || rows === null ? null : linkFor(rows, t);
        if (link && (link.state === 'live' || link.state === 'paused')) { await paint(slot, t, link, { off: true, remote: true }, mine); return; }
        hideSlot(slot);
        if (Array.isArray(rows)) hubSelect({ server: t.server, team: t.team, key: t.key }); // the read answered, and neither live nor paused: the Hub may offer its own entry. A failed or missing read leaves eligibility unknown: select(null) was called, the slot stays empty (coral-hub #365782)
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
        hub = await hubConnected();
        if (mine !== generation) return;
        if (!hub) { hideSlot(slot); if (stopped !== null) showStopped(stopped); return; } // no Coral Hub connected: no Go live, no line, no Connect (Operator, task #26536); a Stop just made still says so
    }
    await paint(slot, t, link, { off: false }, mine);
    if (mine !== generation) return;
    if (stopped !== null) showStopped(stopped);
}

/** Whether this computer has an active Coral Hub link to share through. */
export async function hubConnected() {
    try {
        const r = await fetch('/api/cloud/links');
        if (!r.ok) return false;
        const data = await r.json();
        return Array.isArray(data.links) && data.links.some(l => l && l.state === 'active');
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

async function paint(slot, t, link, { off, remote = false }, mine) {
    await loadStyles('agent_live_page.css');
    if (!isCurrent(t, mine)) return; // the selection moved on while the style sheet loaded (#28621)
    paintedFor = idOf(t);
    const open = e => { if (e?.currentTarget?.isConnected && isCurrent(t, generation)) importOnce('./agent_live_page.js').then(m => m.openLivePage(t, shown)); };
    slot.replaceChildren();
    if (remote && link) { // from a phone or another computer: the state, and Stop; nothing else of Live works from there
        const chip = liveMark(link.state === 'paused' ? 'paused' : 'live', { label: link.state === 'paused' ? 'Live paused' : 'Live' });
        const stop = el('button', 'btn btn-xs terminal-header-btn agent-live-stop', 'Stop sharing'); stop.type = 'button'; stop.setAttribute('aria-label', 'Stop sharing');
        stop.onclick = async () => {
            if (!stop.isConnected || !isCurrent(t, generation)) return; // a stale button, or one taken out of the slot and kept, never sends a Stop for the computer it was drawn for once another is selected
            stop.disabled = true;
            try { await stopLive(link, t.server); if (idOf(liveTarget(shown)) === idOf(t)) syncLiveEntry(shown, { stopped: 0 }); }
            catch (e) { stop.disabled = false; say(e?.status === 404 ? NO_HUB_STOP : 'Sharing could not be stopped. Try again.'); }
        };
        slot.append(chip, stop); slot.hidden = false; return;
    }
    if (link?.state === 'live') {
        const chip = liveMark('live', { button: true, label: 'Live: open the page' }); chip.onclick = open;
        const stop = el('button', 'btn btn-xs terminal-header-btn agent-live-stop', 'Stop sharing'); stop.type = 'button'; stop.setAttribute('aria-label', 'Stop sharing');
        stop.onclick = async () => {
            if (!stop.isConnected || !isCurrent(t, generation)) return;
            stop.disabled = true;
            const count = link.viewers?.read ? link.viewers.count : null;
            try { await stopLive(link); await importOnce('./live_links.js').then(m => m.localLiveLinks('')); if (idOf(liveTarget(shown)) === idOf(t)) syncLiveEntry(shown, { stopped: count }); importOnce('./live_needs.js').then(m => m.refreshLiveAttention()).catch(() => {}); }
            catch { stop.disabled = false; say('Sharing could not be stopped. Try again.'); }
        };
        slot.append(chip, stop);
    } else if (link?.state === 'paused') {
        const chip = liveMark('paused', { label: 'Live paused' });
        const review = el('button', 'btn btn-xs terminal-header-btn agent-live-review', 'Review'); review.type = 'button'; review.onclick = open;
        slot.append(chip, review);
    } else {
        const go = el('button', `${ICON_BTN} agent-live-go`); go.type = 'button'; go.append(liveIcon('off'));
        go.disabled = off;
        go.setAttribute('aria-label', `Go live: share a read-only view of ${t.key}`); go.title = 'Go live';
        go.onclick = open;
        slot.append(go);
    }
    slot.hidden = false;
}

document.addEventListener('coral:live-changed', e => { if (shown) syncLiveEntry(shown, { stopped: e.detail?.stopped ?? null }); }); // listener-ok: one header listener for the page's life
