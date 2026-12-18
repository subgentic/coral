// A team an Orchestrator's seat started and linked (task #27315): one Needs you notice for a day, from the server's needs-you list, shown only to the person here. It is not a question: Open or Dismiss.
import { isCloud, serverFetch, LOCAL_SERVER } from './server_base.js';
import { state } from './state.js';
import { browserLocal } from './safe_storage.js';
import { el } from './dom_el.js';
import { readOutcome } from './needs_incomplete.js';
import { importOnce } from './import_once.js';
const { teamLabelLink } = await importOnce('./team_label_link.js');
let notices = [], pending = null, at = 0;
const local = () => !isCloud() && !state.hub;
const key = id => `coral-team-launch-dismissed:${id}`;
const changed = () => document.dispatchEvent(new CustomEvent('coral:grant-notices'));
export function rows() {
    if (!local()) return [];
    return notices.filter(n => !browserLocal.get(key(n.id))).map(n => ({ grantNotice: { teamLaunch: n }, session_id: n.id, server: LOCAL_SERVER, display_name: 'New team', waiting_kind: 'access', waiting_since: n.at, waiting_summary: n.line }));
}
export function refresh(force = false) {
    if (!local()) return Promise.resolve();
    if (pending) return force ? pending.then(() => refresh(true)) : pending;
    if (!force && state.inboxFresh('team_launches', at, 30000)) return Promise.resolve();
    at = Date.now();
    pending = (async () => {
        try {
            const r = await serverFetch(LOCAL_SERVER, '/api/needs-you?kind=team_launch&limit=50');
            if (!r.ok) throw Error('Notice read failed');
            const items = (await r.json()).items;
            if (!Array.isArray(items)) throw Error('Invalid notice list');
            readOutcome('new team notices', 'local', true);
            const next = items.filter(n => n?.kind === 'team_launch' && typeof n.id === 'string' && typeof n.line === 'string');
            if (local() && JSON.stringify(next) !== JSON.stringify(notices)) { notices = next; changed(); }
        } catch { state.inboxFailed?.('team_launches'); readOutcome('new team notices', 'local', false); }
        finally { pending = null; }
    })();
    return pending;
}
export function card(n) {
    const clean = s => String(s || '').replace(/[\p{Cc}\p{Cf}]/gu, '');
    const c = el('section', 'grant-notice'); c.setAttribute('data-team-launch', n.id);
    c.append(el('h2', null, 'New team started'), el('p', 'grant-lead', clean(n.line)), el('p', null, clean(n.detail)));
    const open = teamLabelLink(String(n.team)), link = open.querySelector('a'); link.textContent = 'Open'; link.classList.add('btn'); link.setAttribute('aria-label', `Open ${clean(n.from)} team page`);
    const dismiss = el('button', 'btn', 'Dismiss'); dismiss.type = 'button';
    dismiss.addEventListener('click', () => { browserLocal.set(key(n.id), '1'); c.remove(); changed(); });
    c.append(open, ' ', dismiss, el('p', 'grant-foot', 'Dismiss hides this notice in this browser only. To stop the two teams talking, remove the link under Messaging.'));
    return c;
}
