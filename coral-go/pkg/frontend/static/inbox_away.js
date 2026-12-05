const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes(['name','status','team','agent','updated']);
/* "While you were away" (#17537): one quiet line at the top of Needs you when the person comes back after five minutes or more without touching the page: how many tasks and goals were finished
 * meanwhile and how many agents are idle. Completion details expand below the line. Nothing of it is in the start code: this lazy module watches the person's input from the first time Needs you is drawn; after a gap of five
 * minutes the input before the gap is when they went away. It asks the server once for what happened since then (GET /api/away, this computer's, the person's alone), says it, and keeps it until Dismiss or the next gap.
 * Switched off in Settings > Inbox (inbox_away). It is no item of Needs you and changes no count. Built with textContent only. */
import { state } from './state.js';
import { serverFetch, isCloud, LOCAL_SERVER, personalInboxSources, personalInboxAllowed, boardTeamKey } from './server_base.js';
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';
import { settingBool } from './settings_core.js';
import { importOnce } from './import_once.js';
import { presentationSessionState } from './session_state.js';

let banner = null, observer = null;
let result = null, asking = 0, dismissed = 0, lastInput = 0, away = 0, newest = null; // result: { from, text }; newest: the last slot to ask for the line

const idleAgents = () => (state.liveSessions || []).filter(s => s && s.session_id && s.agent_type !== 'terminal' && !s.sleeping && !s.archived && !s.not_started && s.starting === false && s.working === false && presentationSessionState(s) === 'idle').length;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const span = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };

/** The words of the line for the counts, "" when nothing happened. */
export function awayText(away, idle, ms) {
    const parts = [];
    if (away.tasks_done > 0) parts.push(`${plural(away.tasks_done, 'task', 'tasks')} done`);
    if (away.goals_done > 0) parts.push(`${plural(away.goals_done, 'goal', 'goals')} done`);
    if (idle > 0) parts.push(`${plural(idle, 'agent', 'agents')} idle`);
    return parts.length ? `While you were away (${span(ms)}): ${parts.join(', ')}.` : '';
}

let rowTools = null, routeTools = null, navTools = null;
function draw(slot) {
    if (!result || !result.text || result.from !== away || result.from === dismissed || !settingBool(state.settings?.inbox_away, true)) { slot.replaceChildren(); return; }
    const box = el('div', 'inbox-away'); box.setAttribute('role', 'status');
    const close = el('button', 'btn btn-small inbox-away-dismiss', 'Dismiss'); close.type = 'button'; close.setAttribute('aria-label', 'Dismiss the while you were away line');
    close.addEventListener('click', () => { dismissed = result.from; for (const n of document.querySelectorAll('.inbox-away')) n.remove(); });
    const words = el('span', 'inbox-away-text'), cut = result.text.indexOf('):'); // the lead is strong, the counts plain: the approved strip (#19833); the text is the same words
    if (cut > 0) words.append(el('strong', '', result.text.slice(0, cut + 2)), result.text.slice(cut + 2)); else words.textContent = result.text;
    if (result.items.length) {
        const count = el('button', 'inbox-away-expand', result.countText); count.type = 'button';
        count.setAttribute('aria-expanded', String(!!result.expanded)); count.setAttribute('aria-controls', 'inbox-away-details');
        words.replaceChildren(el('strong', '', result.text.slice(0, cut + 2)), ' ', count, result.tail);
        count.addEventListener('click', () => { result.expanded = !result.expanded; draw(slot); slot.querySelector('.inbox-away-expand')?.focus(); });
    }
    box.append(words, close);
    if (result.expanded && result.items.length && rowTools) {
        const details = el('div', 'inbox-away-details'); details.id = 'inbox-away-details';
        const list = modeRows.rowList({ label: 'Work finished while you were away' });
        for (const item of result.items) {
            const team = boardTeamKey(item.server, item.board_id), route = { view: item.kind === 'task' ? 'inbox-tasks' : 'inbox-goals', sub: item.kind === 'task' ? 'tasks' : 'goals', id: team, item: item.id };
            list.append(modeRows.rowOf({ kind: item.kind, key: `${item.server}:${item.kind}:${item.board_id}:${item.id}`, id: item.id, title: item.title, done: true, state: 'completed', team: { key: team }, time: { at: item.at }, status: { text: 'Done', tone: 'green' }, open: { href: routeTools.build(route), run: () => navTools.go(route) } }).row);
        }
        details.append(list);
        if (result.total > result.items.length) details.append(el('p', 'inbox-away-limit', `Showing ${result.items.length} of ${result.total} finished tasks and goals.`));
        box.append(details);
    }
    slot.replaceChildren(box);
}

/** Fills `slot` with the line, or leaves it empty. Safe to call at every redraw: the answer is asked for once per gap. */
function fill(slot) {
    if (!slot) return;
    newest = slot;
    if (!lastInput) {
        lastInput = Date.now();
        for (const t of ['pointerdown', 'click', 'keydown', 'touchstart']) document.addEventListener(t, () => { const n = Date.now(), gap = n - lastInput > 3e5; if (gap) away = lastInput; lastInput = n; if (gap && newest && newest.isConnected) fill(newest); }, true); // the person's return is an input: the gap is known only then
    }
    const from = away;
    if (!(from > 0) || from === dismissed || !settingBool(state.settings?.inbox_away, true)) { slot.replaceChildren(); return; }
    if (result && result.from === from) { if (!slot.firstChild) draw(slot); return; }
    slot.replaceChildren();
    if (asking === from) return;
    asking = from;
    loadStyles('inbox_away.css').catch(() => {});
    // On this computer's own dashboard the one server is "local". Through the Hub the page's own origin is the Hub, which has no /api/away: the question goes to each computer the person owns that is online
    // (as the rest of Needs you does, personalInboxAllowed) and the counts are added (#19645).
    const servers = isCloud() ? personalInboxSources().map(x => x.id).filter(id => personalInboxAllowed(id)) : [LOCAL_SERVER];
    const since = encodeURIComponent(new Date(from).toISOString());
    Promise.all(servers.map(sv => serverFetch(sv, `/api/away?since=${since}`).then(r => (r.ok ? r.json() : null)).then(data => data && ({ ...data, server: sv })).catch(() => null))).then(async all => {
        const got = all.filter(a => a && typeof a.tasks_done === 'number');
        if (!got.length) { asking = 0; return; }
        const a = { tasks_done: got.reduce((n, x) => n + x.tasks_done, 0), goals_done: got.reduce((n, x) => n + (Number(x.goals_done) || 0), 0) };
        const items = got.flatMap(x => ['task', 'goal'].flatMap(kind => (Array.isArray(x[kind + 's']) ? x[kind + 's'].slice(0, 20) : []).filter(t => t && Number.isSafeInteger(t.id) && t.id > 0 && typeof t.title === 'string' && typeof t.board_id === 'string' && t.board_id && Number.isFinite(Date.parse(t.at))).map(t => ({ ...t, kind, server: x.server })))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.server.localeCompare(b.server) || a.kind.localeCompare(b.kind) || b.id - a.id).slice(0, 20);
        if (items.length) [rowTools, routeTools, navTools] = await Promise.all([importOnce('./inbox_row.js'), importOnce('./routes.js'), importOnce('./nav.js')]);
        if (from !== away || from === dismissed) return;
        const idle = idleAgents(), total = a.tasks_done + a.goals_done;
        const countText = [a.tasks_done > 0 && `${plural(a.tasks_done, 'task', 'tasks')} done`, a.goals_done > 0 && `${plural(a.goals_done, 'goal', 'goals')} done`].filter(Boolean).join(', ');
        result = { from, text: awayText(a, idle, Date.now() - from), items, total, countText, tail: idle ? `, ${plural(idle, 'agent', 'agents')} idle.` : '.' };
        if (newest && newest.isConnected) draw(newest);
    }).catch(() => { asking = 0; });
}

/** The Needs you list's banner: the line, then the signed-out notice when Claude is signed out (that notice's module is loaded from here so the start code holds one import for both). */
export function mountAway(slot, signedOut) {
    // The table supplies a fresh banner on redraw. Retire its previous mount,
    // including the observer and sign-in notice, instead of leaving old rows.
    observer?.disconnect();
    if (banner && banner !== slot) banner.remove();
    banner = slot; slot.replaceChildren();
    const aw = el('div'), sg = el('div'); slot.append(aw, sg);
    // An empty banner is no row of the list: it was a 24 px gap above the table (the rows moved when the list drew again) when neither the line nor the sign-in notice is there.
    const sync = () => { slot.hidden = !(aw.firstChild || sg.firstChild); }; sync();
    observer = new MutationObserver(sync); observer.observe(slot, { childList: true, subtree: true });
    if (signedOut) importOnce('./inbox_signin_notice.js').then(m => m.mountInboxSigninNotice(sg)).catch(() => {});
    fill(aw);
}
