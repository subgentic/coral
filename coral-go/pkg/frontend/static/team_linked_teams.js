const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Team',width:'minmax(12rem,1fr)'},'status','updated']);
/* Linked teams tab (#21597): lazy content, scoped to the selected team. Hub-only availability, owner checks and safe text/link rendering remain unchanged. */
import { splitKey, boardFetch, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout } from './phone_layout.js';
import { copyText, showToast } from './utils.js';
await loadStyles('team_linked_teams.css');

const LINKS_PATH = '/team-links'; // Coral Hub's Team links page, on the Hub this computer is linked to (#16484): its origin only, no path, query or team data
const MAX_LINKS = 50;
const label = v => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 80); // display text: no control or bidi characters, bounded
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let seq = 0; // the latest draw wins: a slow answer for the team left behind draws nothing

// null when no Hub is linked; else { url }: the Team links page of the linked Hub, or '' when its address is not a usable http(s) one (the rows still show, the link out does not)
async function hubLinked() {
    try {
        const r = await fetch('/api/cloud/status'); if (!r.ok) return null; const st = await r.json();
        if (!['connecting', 'connected', 'retrying'].includes(st && st.state)) return null;
        let url = ''; try { const u = new URL(String(st.hub_url || '')); if (u.protocol === 'https:' || u.protocol === 'http:') url = u.origin + LINKS_PATH; } catch { /* no usable address */ }
        return { url, serverId: typeof st.server_id === 'string' ? st.server_id : '' };
    } catch { return null; }
}
// One row a peer: both directions make "Two-way", one makes "Incoming" (it can message this team) or "Outgoing".
function rowsOf(state, hub) {
    const id = v => typeof v === 'string' && v.length <= 128 ? v : '';
    const one = (list, dir) => (Array.isArray(list) ? list : []).filter(l => l && typeof l === 'object').map(l => {
        const server = id(l.server_id), teamId = id(l.team_id), team = label(l.team_label) || 'a team';
        const local = !!hub.serverId && server === hub.serverId && teamId.length === 12 && /^b-[a-z2-7]{10}$/.test(teamId);
        const machine = local ? 'This computer' : label(l.server_label) || (server ? 'computer ' + label(server) : 'Coral Hub');
        const key = server && teamId ? 'id:' + encodeURIComponent(server) + ':' + encodeURIComponent(teamId) : 'label:' + encodeURIComponent(team) + ':' + encodeURIComponent(machine);
        return { key, team, teamId, machine, local, dir };
    });
    const by = new Map();
    for (const r of [...one(state.links, 'in'), ...one(state.links_out, 'out')]) { const o = by.get(r.key); if (o) { if (o.dir !== r.dir) o.dir = 'both'; } else by.set(r.key, r); }
    const order = { both: 0, out: 1, in: 2 };
    return [...by.values()].sort((a, b) => order[a.dir] - order[b.dir]).slice(0, MAX_LINKS);
}
const SAID = { both: 'Two-way', in: 'Incoming', out: 'Outgoing' };
const TONE = { both: 'green', out: 'purple', in: 'blue' };
const CAPABILITY = { both: 'Can message and share review files both ways', out: 'Send messages and review files to this team', in: 'This team can send messages and review files' };
const linkIcon = () => { const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path'); for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v); p.setAttribute('d', 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'); s.classList.add('team-peer-icon'); s.append(p); return s; };

const WHAT = 'Linked teams connect this team to teams on your other computers through Coral Hub, so they can message each other and share review files.';
/** The tab is never blank (#23296): a line of text that says what is happening or what to do next. data-state: loading | nohub | error | other | none. */
function note(host, state, lines, action) {
    const box = mk('div', 'team-links-state'); box.dataset.state = state;
    if (state === 'loading') box.setAttribute('role', 'status');
    box.append(mk('p', 'team-links-state-h', lines[0]));
    for (const t of lines.slice(1)) box.append(mk('p', 'team-links-state-p', t));
    if (action) { const b = mk('button', 'btn', action.label); b.type = 'button'; b.addEventListener('click', action.run); box.append(b); }
    host.replaceChildren(box); host.hidden = false;
}

/** Draws the section into host (the team page's slot) for team: a loading line first, then the links, or an explanation of why there are none. */
export async function drawLinkedTeams(host, team, { isCurrent = () => true, onCount = () => {} } = {}) {
    if (!host) return;
    const mine = ++seq;
    const stop = (state, lines, action) => { if (mine === seq && isCurrent()) { note(host, state, lines, action); onCount(0); } };
    const retry = () => drawLinkedTeams(host, team, { isCurrent, onCount });
    note(host, 'loading', ['Loading linked teams…']);
    const server = splitKey(team).server;
    if (isCloud() || (server && server !== 'local')) return stop('other', ['Linked teams are set up on the computer this team runs on.', WHAT]);
    let state = null, hub = null, why = '';
    try {
        hub = await hubLinked();
        if (!hub) return stop('nohub', ['This computer is not linked to a Coral Hub yet.', WHAT, 'Connect this computer to Coral Hub to start; then add the link to another team in Coral Hub.'], { label: 'Connect to Coral Hub', run: () => importOnce('./editions.js').then(m => m.showHubSetup('connect')).catch(() => {}) });
        const r = await boardFetch(team, '/cross-team-state');
        if (!r.ok) why = r.status === 403 ? 'only the team owner can read its links (403)' : 'Coral answered ' + r.status;
        else state = await r.json();
    } catch { why = 'Coral did not answer'; }
    if (!isCurrent() || mine !== seq) return;
    if (why || !state || typeof state !== 'object') return stop('error', ['Linked teams could not be read.', 'Why: ' + (why || 'the answer was not understood') + '.'], { label: 'Try again', run: retry });
    if (state.linkable === false) return stop('other', ['This team cannot be linked to teams on other computers.', WHAT]);
    const rows = rowsOf(state, hub);
    const head = mk('div', 'team-links-head');
    const summary = mk('p', 'team-links-h team-links-summary', `${rows.length} linked team${rows.length === 1 ? '' : 's'}`);
    summary.append(mk('span', 'team-links-description', ' · cross-team messaging and artifact sharing via Coral Hub')); head.append(summary);
    if (hub.url) {
        const a = mk('a', 'btn btn-primary team-link-hub');
        a.setAttribute('aria-label', 'Manage linked teams in Coral Hub (opens in a new tab)');
        a.append(mk('span', 'team-link-hub-wide', 'Manage in Coral Hub ↗'), mk('span', 'team-link-hub-short', 'Hub ↗'));
        a.href = hub.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        a.append(mk('span', 'sr-only', ' (opens Coral Hub in a new tab)'));
        head.append(a);
    }
    host.replaceChildren(head);
    if (!rows.length) host.append(mk('p', 'team-links-none', 'No linked teams yet.'), mk('p', 'team-links-state-p', WHAT + (hub.url ? ' Add one in Coral Hub.' : '')));
    else {
        const { rowOf } = await importOnce('./inbox_row.js'); // a peer team is a row of the shared library: the peer is the title, the computer its line, the direction its status; no agent, no time (spec 12, mock v4)
        if (!isCurrent() || mine !== seq) return;
        const list = modeRows.rowList({ label: 'Linked teams', cls: 'team-links-list' });
        const openHub = () => window.open(hub.url, '_blank', 'noopener,noreferrer');
        list.append(...rows.map(l => {
            const actions = [];
            if (l.local) actions.push({ label: 'Open team', run: () => importOnce('./nav.js').then(m => m.go({ view: 'team', id: l.teamId, sub: 'goals' })) });
            if (hub.url) actions.push({ label: 'Hub ↗', title: 'Manage link in Coral Hub (opens in a new tab)', run: openHub });
            const more = [{ label: 'Copy team name', run: async () => { const ok = await copyText(l.team); showToast(ok ? 'Team name copied' : 'Could not copy team name', !ok); } }];
            // The shared badge and literal R4 APIs keep the host and scope in the accessible row name.
            return modeRows.rowOf({ kind: 'peer', kindLabel: 'Linked team', key: `peer:${l.key}`, icon: linkIcon(), title: l.team, badges: [{ text: l.machine, tone: 'neutral' }], context: isPhoneLayout() ? [l.machine, CAPABILITY[l.dir]] : [CAPABILITY[l.dir]], time: { label: l.local ? 'Local' : 'Hub linked' }, status: { text: SAID[l.dir], tone: TONE[l.dir] }, actions, more }).row;
        }));
        host.append(list);
    }
    host.hidden = false; onCount(rows.length);
}
