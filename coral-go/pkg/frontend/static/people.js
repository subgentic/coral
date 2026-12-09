/* Who sent what on a shared Coral (task #25340, the approved mock "who-sent-what" v2). One byline everywhere a person's work shows: a square mark with their initials, their name (the one they typed on
 * a self-hosted Hub, their account email on Coral Hub, "Operator" when there is none), then where they come from in small grey ("this computer", or the Hub's name as Coral knows it).
 *
 * A message carries only an opaque key (m.person, set by the server); the names come from GET /api/people, which only this computer's dashboard may read. Agents never see a name. A Coral with no
 * one on a Hub is not shared: nothing changes there (people() says shared: false and every caller keeps its old look). Every text is escaped; nothing here builds HTML from a name unescaped.
 * Loaded by the surfaces that draw people, not at start. */
import { escapeHtml, escapeAttr } from './html_escape.js';
import { loadStyles } from './lazy_styles.js';
import { registerActions } from './actions.js';
import { isCloud, isLocalServer } from './server_base.js';
import { importOnce } from './import_once.js';

const COLOURS = 6; // the mock's six person colours, given in the order people first appeared
const REFRESH_MS = 60000;
let _state = { shared: false, me: '', list: [], byKey: new Map() };
let _loading = null, _at = 0;

/** The initials a mark shows: two letters of a name (first and last word), of an email's local part (dev.patel -> DP), "Op" for no name. */
export function initialsOf(name) {
    const n = String(name || '').trim();
    if (!n) return 'Op';
    const words = (n.includes('@') ? n.split('@')[0] : n).split(/[\s._-]+/).filter(Boolean);
    const first = w => (Array.from(w)[0] || '').toUpperCase();
    if (words.length >= 2) return first(words[0]) + first(words[words.length - 1]);
    const chars = Array.from(words[0] || n);
    return (chars[0] || '?').toUpperCase() + (chars[1] || '').toLowerCase();
}

function build(data) {
    const list = Array.isArray(data?.people) ? data.people : [];
    const me = String(data?.me || '');
    const counts = new Map();
    for (const p of list) if (p.name) counts.set(p.name.toLowerCase(), (counts.get(p.name.toLowerCase()) || 0) + 1);
    const byKey = new Map();
    list.forEach((p, i) => {
        const name = String(p.name || ''), anon = !name;
        byKey.set(String(p.key), {
            key: String(p.key), name: name || 'Operator', anon, from: String(p.from || ''), kind: String(p.kind || ''), n: Number(p.n) || 0, set: String(p.set || ''),
            first: String(p.first || ''), last: String(p.last || ''), today: Number(p.today) || 0,
            color: i % COLOURS + 1, initials: initialsOf(name), you: String(p.key) === me,
            strong: !anon && counts.get(name.toLowerCase()) > 1, // two people typed the same name: where they come from is shown in the normal text colour (mock part 5)
        });
    });
    const perHub = new Map(); // how many people each Hub has: a clashing name names its person when the Hub has several
    for (const p of byKey.values()) perHub.set(p.from, (perHub.get(p.from) || 0) + 1);
    for (const p of byKey.values()) p.via = p.strong && p.kind === 'self-hosted' && perHub.get(p.from) > 1 ? `${p.from}, person ${p.n}` : p.from;
    return { shared: list.some(p => p.kind && p.kind !== 'local'), me, list: [...byKey.values()], byKey };
}

/** The people as last read (shared: false until read, or when the read was refused). */
export function people() { return _state; }

/** Read GET /api/people (at most once a minute unless forced). Resolves the state; tells the page with a coral:people event when it changed. A refused read (an agent's token, or through a Hub) leaves bylines off. */
export function loadPeople(force = false, server) {
    if (isCloud()) { // the Hub's dashboard: GET /api/people is the computer's own dashboard's alone, so no one is named here ("Operator via Coral Hub" as before); a computer's board asks for the person's name there
        if (!isLocalServer(server)) importOnce('./people_prompt.js').then(m => m.askName(server)).catch(() => {});
        return Promise.resolve(_state);
    }
    if (_loading) return _loading;
    if (!force && _at && Date.now() - _at < REFRESH_MS) return Promise.resolve(_state);
    _loading = (async () => {
        try {
            await loadStyles('people.css');
            const r = await fetch('/api/people', { headers: { Accept: 'application/json' } });
            const next = r.ok ? build(await r.json()) : build(null);
            const changed = JSON.stringify(next.list) !== JSON.stringify(_state.list) || next.me !== _state.me;
            _state = next;
            _at = Date.now();
            if (changed) document.dispatchEvent(new CustomEvent('coral:people'));
        } catch { /* offline: keep what we had */ } finally { _loading = null; }
        return _state;
    })();
    return _loading;
}

/** The person behind a message, task event or version (its person key), or null: not shared, no key (an agent, Coral, a post from before bylines), or a key this read does not know yet (a new
 *  person: the next read brings them; until then the old look). */
export function personOf(key, server) {
    if (!_state.shared || !key || !isLocalServer(server)) return null; // the people are this computer's: a board on another computer (its keys, its "local") names no one here
    const p = _state.byKey.get(String(key));
    if (!p && _at && Date.now() - _at > 5000) loadPeople(true);
    return p || null;
}

/** The square mark: initials on the person's colour (dashed and grey for "Operator"). Decorative: the name beside it says who. */
export function markHtml(p, { big = false } = {}) {
    if (!p) return '';
    return `<span class="pav p${Number(p.color)}${big ? ' big' : ''}${p.anon ? ' anon' : ''}" aria-hidden="true">${escapeHtml(p.anon ? 'Op' : p.initials)}</span>`;
}

/** The byline: name, "(you)" for the person looking, then where they come from. withMark puts the mark first (rows that have no mark of their own). It opens the person's card (a button for the
 *  keyboard and a screen reader). */
export function bylineHtml(p, { withMark = false, you = true, card = true } = {}) {
    if (!p) return '';
    const label = `${p.name}${p.you && you ? ' (you)' : ''}, ${p.via}`;
    const opens = card ? ` role="button" tabindex="0" data-key-click data-on-click="person-card" aria-label="${escapeAttr(label)}"` : ''; // not inside another button (a row's head): there the row opens
    return `<span class="by" data-person="${escapeAttr(p.key)}"${opens}>${withMark ? markHtml(p) : ''}<b>${escapeHtml(p.name)}</b>${p.you && you ? '<i>(you)</i>' : ''}<span class="via${p.strong ? ' strong' : ''}">${escapeHtml(p.via)}</span></span>`;
}

/** "Comes from" as the card and Settings say it: set by Coral, never typed. */
export function comesFrom(p) {
    if (!p) return '';
    if (p.kind === 'local') return 'At this computer';
    if (p.kind === 'coral-hub') return 'Coral Hub account';
    return `Hub ${p.from}, person ${p.n}`;
}

const ABOUT = {
    local: () => 'The person at this computer. Name set in Settings.',
    'coral-hub': () => 'The email of their Coral Hub account.',
};
function about(p) {
    if (p.anon) return 'No name yet, so shown as Operator.';
    if (ABOUT[p.kind]) return ABOUT[p.kind]();
    return p.set === 'here' ? 'A name set at this computer.' : 'A name this person typed. Coral has not checked it.';
}

function firstSeen(p) {
    if (p.kind === 'local' || !p.first) return '\u2014';
    const d = new Date(p.first);
    if (Number.isNaN(d.getTime())) return '\u2014';
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return d.toDateString() === new Date().toDateString() ? `today ${hm}` : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hm}`;
}

/** The person's card, beside the byline that opened it. One at a time; Escape, a click elsewhere or the byline again closes it, and the focus goes back to the byline. */
function closeCard(back = false) {
    const open = document.querySelector('.person-card');
    if (!open) return;
    const from = open._from;
    open.remove();
    if (back && from?.isConnected) from.focus();
}
function openCard(el) {
    const p = personOf(el.dataset.person);
    const already = document.querySelector('.person-card');
    if (already && already._from === el) { closeCard(true); return; }
    closeCard();
    if (!p) return;
    const card = document.createElement('div');
    card.className = 'person-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', `${p.name}, ${p.via}`);
    card.tabIndex = -1;
    const today = p.today === 0 ? 'Nothing yet' : `${p.today} ${p.today === 1 ? 'post or action' : 'posts and actions'}`;
    card.innerHTML = `<div class="hh">${markHtml(p, { big: true })}<div><b>${escapeHtml(p.name)}</b><span>${escapeHtml(about(p))}</span></div></div>`
        + `<dl><dt>Comes from</dt><dd>${escapeHtml(comesFrom(p))}</dd><dt>First seen</dt><dd>${escapeHtml(firstSeen(p))}</dd><dt>Today</dt><dd>${escapeHtml(today)}</dd></dl>`
        + '<div class="gfoot"><span>The line "Comes from" is set by Coral and cannot be typed.</span></div>';
    card._from = el;
    document.body.appendChild(card);
    const r = el.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
    const left = Math.max(12, Math.min(r.left, innerWidth - w - 12));
    const top = r.bottom + 6 + h > innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6;
    card.style.left = `${left}px`; card.style.top = `${top}px`;
    card.focus({ preventScroll: true });
}
registerActions({ 'person-card': el => openCard(el) });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.querySelector('.person-card')) { e.preventDefault(); closeCard(true); } });
document.addEventListener('mousedown', e => { const c = document.querySelector('.person-card'); if (c && !c.contains(e.target) && !c._from?.contains(e.target)) closeCard(); }, true);
