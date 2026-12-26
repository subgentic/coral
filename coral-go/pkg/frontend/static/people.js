/* Who sent what on a shared Coral (task #25340, the approved mock "who-sent-what" v2). One byline everywhere a person's work shows: a square mark with their initials, their name (the one they typed on
 * a self-hosted Hub, their verified name or viewer-visible email on Coral Hub, "Operator" when there is none), then where they come from in small grey ("this computer", or the Hub's name as Coral knows it).
 *
 * A message carries only an opaque key (m.person, set by the server); the names come from GET /api/people of the computer the board is on: this computer's dashboard reads it whole, and the Hub's
 * dashboard reads each computer's through the Hub (names and where from only, Security 05:56Z). Agents never see a name. A Coral with no
 * one on a Hub is not shared: nothing changes there (people() says shared: false and every caller keeps its old look). Every text is escaped; nothing here builds HTML from a name unescaped.
 * Loaded by the surfaces that draw people, not at start. */
import { escapeHtml, escapeAttr } from './html_escape.js';
import { loadStyles } from './lazy_styles.js';
import { registerActions } from './actions.js';
import { isCloud, isLocalServer, normServer, serverFetch, serverHasCapability } from './server_base.js';
import { importOnce } from './import_once.js';

const COLOURS = 6; // the mock's six person colours, given in the order people first appeared
const REFRESH_MS = 60000;
const EMPTY = { shared: false, me: '', list: [], byKey: new Map() };
const _by = new Map(); // computer -> { state, loading, at }: each computer has its own people and its own keys
const slot = (server) => { const k = normServer(server); if (!_by.has(k)) _by.set(k, { state: EMPTY, loading: null, at: 0 }); return _by.get(k); };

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

// Stamped Coral Hub rows omit set. A nonempty name is already a local override.
// Only use viewer-visible fields from this read, never from a message or a previous viewer.
function visibleName(p) {
    if (p.kind !== 'coral-hub' || !isCloud()) return String(p.name || '');
    for (const value of [p.name, p.display_name, p.email]) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
}

// Display only. Never cache these labels, infer identity from them or trust the peer's person_from.
const sources = new Map([['local', 'this computer'], ['coral-hub', 'Coral Hub'], ['self-hosted', 'self-hosted']]);
export function inlinePerson(row, server) {
    const via = sources.get(row?.person_kind);
    if (typeof row?.person !== 'string' || !row.person) return null;
    // A legacy Cloud peer has only an opaque key. Never substitute a directory name
    // or accept a name without a recognized kind. Keep the local writer threshold.
    if (!via && !isCloud()) return null;
    const raw = via ? row.person_name : '';
    const safe = typeof raw === 'string' && Array.from(raw).length <= 40 &&
        !/[\p{C}<>@\u2028\u2029]|:\/\/|[\p{L}\p{N}-][.。．｡][\p{L}\p{N}-]/u.test(raw);
    const name = safe ? raw.trim() : '';
    const n = Number.isSafeInteger(row.person_n) && row.person_n > 0 ? row.person_n : 0;
    const numbered = !name && !!n;
    return {
        key: row.person, server: normServer(server), kind: row.person_kind, via, inline: true,
        name: name || (numbered ? `Operator ${n}` : 'Operator'), anon: !name, numbered,
        initials: numbered ? `O${n}` : initialsOf(name), color: n ? (n - 1) % COLOURS + 1 : 1,
        unverified: !!name,
    };
}

function build(data, server) {
    const list = Array.isArray(data?.people) ? data.people.map(p => ({
        ...p, name: visibleName(p),
        unverified: isCloud() && !!p.name && !p.set,
        account: isCloud() && p.kind === 'coral-hub' && p.name && typeof p.display_name === 'string' ? p.display_name.trim() : '', hubLabel: p.kind === 'coral-hub' && !p.name && isCloud(),
    })) : [];
    const me = String(data?.me || '');
    const counts = new Map();
    for (const p of list) if (p.name) counts.set(p.name.toLowerCase(), (counts.get(p.name.toLowerCase()) || 0) + 1);
    const anonHub = list.filter(p => !p.name && p.kind === 'coral-hub').length; // two or more unnamed Coral Hub people: each is told apart by the number Coral gave them (task #28913)
    const byKey = new Map();
    list.forEach((p, i) => {
        const name = String(p.name || ''), anon = !name, numbered = anon && p.kind === 'coral-hub' && anonHub > 1 && Number(p.n) > 0;
        byKey.set(String(p.key), {
            key: String(p.key), server: normServer(server), hubLabel: p.hubLabel, unverified: p.unverified, account: p.account, name: name || (numbered ? `Operator ${Number(p.n)}` : 'Operator'), anon, numbered, from: String(p.from || ''), kind: String(p.kind || ''), n: Number(p.n) || 0, set: String(p.set || ''),
            first: String(p.first || ''), last: String(p.last || ''), today: Number(p.today) || 0,
            color: i % COLOURS + 1, initials: numbered ? `O${Number(p.n)}` : initialsOf(name), you: String(p.key) === me,
            strong: !anon && counts.get(name.toLowerCase()) > 1, // two people typed the same name: where they come from is shown in the normal text colour (mock part 5)
        });
    });
    const perHub = new Map(); // how many people each Hub has: a clashing name names its person when the Hub has several
    for (const p of byKey.values()) perHub.set(p.from, (perHub.get(p.from) || 0) + 1);
    for (const p of byKey.values()) p.via = p.strong && p.kind === 'self-hosted' && perHub.get(p.from) > 1 ? `${p.from}, person ${p.n}` : p.from;
    return { shared: list.some(p => p.kind && p.kind !== 'local'), me, list: [...byKey.values()], byKey };
}

/** The people of `server` (this computer by default) as last read (shared: false until read, or when the read was refused). */
export function people(server) { return slot(server).state; }

/** Whether `server`'s people can be read from this page: this computer's at its own dashboard; a computer's through the Hub on the Hub's dashboard (stamped, names only); never the Hub itself,
 *  and never a computer this Coral reaches as a remote (that computer's dashboard is not here). */
const readable = (server) => isCloud() ? !isLocalServer(server) : isLocalServer(server);

/** Read `server`'s GET /api/people (at most once a minute unless forced). Resolves the state; tells the page with a coral:people event when it changed. A refused read (an agent's token, a request
 *  through a Hub with no stamp) leaves bylines off. Through the Hub, a computer's first board also asks the person's name there (people_prompt.js). */
export function loadPeople(force = false, server) {
    const s = slot(server);
    if (!readable(server)) return Promise.resolve(s.state);
    if (isCloud()) importOnce('./people_prompt.js').then(m => m.askName(server)).catch(() => {});
    if (s.loading) return s.loading;
    if (!force && s.at && Date.now() - s.at < REFRESH_MS) return Promise.resolve(s.state);
    s.loading = (async () => {
        try {
            await loadStyles('people.css');
            const r = await serverFetch(server, '/api/people', { headers: { Accept: 'application/json' } });
            const next = r.ok ? build(await r.json(), server) : build(null, server);
            const changed = JSON.stringify(next.list) !== JSON.stringify(s.state.list) || next.me !== s.state.me;
            s.state = next;
            s.at = Date.now();
            if (changed) document.dispatchEvent(new CustomEvent('coral:people'));
        } catch { /* offline: keep what we had */ } finally { s.loading = null; }
        return s.state;
    })();
    return s.loading;
}

/** The person behind a message, task event or version (its person key), or null: not shared, no key (an agent, Coral, a post from before bylines), or a key this read does not know yet (a new
 *  person: the next read brings them; until then the old look). */
export function personOf(key, server) {
    const s = slot(server);
    if (!key || (!s.state.shared && !isCloud())) return null; // each computer's keys are its own: a board names people from its own computer's list
    const p = s.state.byKey.get(String(key));
    if (!p && s.at && Date.now() - s.at > 5000) loadPeople(true, server);
    return p || null;
}

/** The square mark: initials on the person's colour (dashed and grey for "Operator"). Decorative: the name beside it says who. */
export function markHtml(p, { big = false } = {}) {
    if (!p) return '';
    return `<span class="pav p${Number(p.color)}${big ? ' big' : ''}${p.anon && !p.numbered ? ' anon' : ''}" aria-hidden="true">${escapeHtml(p.anon && !p.numbered ? 'Op' : p.initials)}</span>`;
}

/** The square mark as a node, for a row's owner slot (task #25367): the same look as markHtml, built with textContent (a name is never markup). Decorative: the row's second line says who. */
export function markNode(p, { label = true } = {}) {
    const s = document.createElement('span');
    s.className = `pav p${Number(p.color)}${p.anon && !p.numbered ? ' anon' : ''} row-person`;
    s.setAttribute('aria-hidden', 'true');
    s.textContent = p.anon && !p.numbered ? 'Op' : p.initials;
    if (label) s.title = `${p.name}, ${p.via}`;
    return s;
}

/** What a list row says about the people behind its item (task #25367, mock part 3): the mark is the person who acted last, the second line says who created it (grey) and what the last one did
 *  ("reassigned by ..."). item carries created_person, last_person and last_verb (opaque keys the server sets for a person's dashboard). Null when this Coral is not shared or the item has no person. */
export function rowPeople(item, server) {
    if (!item || !people(server).shared) return null;
    const last = personOf(item.last_person, server), made = personOf(item.created_person, server);
    if (!last && !made) return null;
    const segs = [];
    if (made) { const g = document.createElement('span'); g.className = 'row-made'; g.textContent = `created by ${made.name}`; segs.push({ node: g }); } // grey: who made it comes first (mock part 3)
    if (last && item.last_verb && (item.last_verb !== 'created' || !made)) { const d = document.createElement('span'); d.className = 'row-did'; d.textContent = `${item.last_verb} by ${last.name}`; segs.push({ node: d }); } // bold, in the normal text colour (mock part 3)
    return { last: last || made, made, segs };
}

/** One phrase of a row's second line, like "approved by Sofia Rossi" (bold, normal colour) or, with `grey`, "asked by Jonas Weber" (muted), as a segment a row model takes (task #25389, mock part 3). */
export function byPhrase(verb, p, { grey = false } = {}) {
    const n = document.createElement('span');
    n.className = grey ? 'row-made' : 'row-did';
    n.textContent = `${verb} by ${p.name}`;
    return { node: n };
}

/** The people a list holds, for the Person filter: each person who made or last touched one of the items, once, in the order they appear, with how many items they are behind. */
export function peopleIn(items, server) {
    const out = new Map();
    for (const it of items) {
        for (const k of new Set([it.created_person, it.last_person])) {
            const p = k ? personOf(k, server) : null;
            if (p) out.set(p.key, { person: p, n: (out.get(p.key)?.n || 0) + 1 });
        }
    }
    return [...out.values()];
}

/** Whether an item is behind this person (they made it or acted on it last). */
export const isBehind = (item, key) => !key || item.created_person === key || item.last_person === key;

/** Whether p is the person looking, at their own computer (task #26738): a message they typed here says only "(you)", not "this computer" (the Operator: "We don't need to show this when its just me
 *  typing"). Through the Hub, or from another computer, where they come from is still said. */
export const typedHere = p => !!p && p.you && p.key === 'local';

/** Whether these person keys are only the person looking (task #26894, the Operator: "the Operator (you) shouldn't show when it's just me"): no key is a named person whose name differs from theirs.
 *  A viewer-visible Hub label is never proof of identity. The same person typing through a Hub or the phone (another key, the same name) counts as one, and a self-hosted Hub person with no name yet is not someone else. Unnamed Coral Hub people are: each account is
 *  its own person, so two of them (or one beside the person looking) are more than one (task #28913). A key this read does not know yet asks for a fresh read (at most every 5 s, like personOf), so a person
 *  who just wrote is named within seconds, not at the next minute. True when the Coral is not shared. */
export function onlyMe(keys, server) {
    const s = slot(server).state;
    if (!s.shared) return true;
    const me = s.byKey.get(s.me), mine = me && !me.anon && !me.hubLabel ? me.name.toLowerCase() : '';
    const who = new Set();
    let unknown = false;
    for (const k of keys) {
        if (!k) continue;
        const p = s.byKey.get(String(k));
        if (!p) { unknown = true; continue; }
        if (p.you || (!p.anon && !p.hubLabel && p.name.toLowerCase() === mine)) who.add('me');
        else if (!p.anon) return false;
        else if (p.kind === 'coral-hub') who.add(`hub:${p.key}`);
    }
    if (unknown) { const at = slot(server).at; if (at && Date.now() - at > 5000) loadPeople(true, server); }
    return who.size < 2;
}
const onlyMeSeen = new WeakMap();
/** onlyMe over a board's loaded messages (their person keys), read again only when the list grows or the people change: a board draws row by row. */
export function onlyMeOn(messages, server) {
    if (!Array.isArray(messages)) return true;
    const at = slot(server).at, seen = onlyMeSeen.get(messages);
    if (seen && seen.n === messages.length && seen.at === at && seen.server === server) return seen.v;
    const v = onlyMe(new Set(messages.map(m => m && m.person)), server);
    onlyMeSeen.set(messages, { n: messages.length, at, server, v });
    return v;
}

const nameContext = p => [p.unverified && 'Unverified name', p.account && `Account: ${p.account}`].filter(Boolean).join(' · ');

/** The byline: name, "(you)" for the person looking, then where they come from (not with `here: false` for the person looking at their own computer, typedHere). withMark puts the mark first (rows
 *  that have no mark of their own). It opens the person's card (a button for the keyboard and a screen reader). */
export function bylineHtml(p, { withMark = false, you = true, card = true, here = true } = {}) {
    if (!p) return '';
    const via = here || !typedHere(p) ? p.via : '';
    const detail = nameContext(p);
    const label = `${p.name}${p.you && you ? ' (you)' : ''}${via ? `, ${via}` : ''}${detail ? `, ${detail}` : ''}`;
    const opens = card ? ` role="button" tabindex="0" data-key-click data-on-click="person-card" aria-label="${escapeAttr(label)}"` : ''; // not inside another button (a row's head): there the row opens
    return `<span class="by" data-person="${escapeAttr(p.key)}" data-server="${escapeAttr(p.server || 'local')}"${opens}>${withMark ? markHtml(p) : ''}<b>${escapeHtml(p.name)}</b>${p.you && you ? '<i>(you)</i>' : ''}${via ? `<span class="via${p.strong ? ' strong' : ''}">${escapeHtml(via)}</span>` : ''}${detail ? `<span class="person-context">${escapeHtml(detail)}</span>` : ''}</span>`;
}

/** The same byline as a node (task #25368, the file viewer, the version list and the comment panel): built with textContent, no markup. The mark comes first; it opens the person's card like bylineHtml's. */
export function bylineNode(p, { you = true, card = !p.inline, withMark = true, here = true } = {}) {
    const by = document.createElement('span'), name = document.createElement('b');
    by.className = 'by'; by.dataset.person = p.key; by.dataset.server = p.server || 'local';
    if (withMark) by.append(markNode(p, { label: false }));
    name.textContent = p.name; by.append(name);
    if (p.you && you) { const i = document.createElement('i'); i.textContent = '(you)'; by.append(i); }
    const via = document.createElement('span'); via.className = `via${p.strong ? ' strong' : ''}`; via.textContent = p.via;
    if (p.via && (here || !typedHere(p))) by.append(via);
    const detail = nameContext(p);
    if (detail) {
        by.classList.add('has-person-context');
        const note = document.createElement('span');
        note.className = 'person-context';
        note.textContent = detail;
        by.append(note);
    }
    if (card) { by.setAttribute('role', 'button'); by.tabIndex = 0; by.setAttribute('data-key-click', ''); by.setAttribute('data-on-click', 'person-card'); by.setAttribute('aria-label', `${p.name}${p.you && you ? ' (you)' : ''}${via.parentNode ? ', ' + p.via : ''}${detail ? ', ' + detail : ''}`); }
    return by;
}

const COLLAB_PEOPLE_CAP = 'server_collab_people/1';
const BOARD_RECORD_KINDS = new Set(['artifact_decision', 'artifact_version']);

/** Who made each of these records (task #25368): kind is artifact_decision, artifact_version, artifact_comment or terminal_input, `refs` the digests or comment ids, `board` the team (sent only for
 *  artifact_decision and artifact_version; omitted when empty). Resolves a Map of ref to the person's key (the newest maker). In cloud mode, called only when the target computer row advertises
 *  `server_collab_people/1` (fail-closed when absent/empty/malformed); otherwise empty and the old look stays. */
export async function actorsOf(kind, refs, { board = '', server } = {}) {
    const out = new Map();
    const cleanRefs = Array.isArray(refs) ? [...new Set(refs.map(r => String(r ?? '').trim()).filter(Boolean))].slice(0, 100) : [];
    if (!cleanRefs.length || !readable(server)) return out;
    if (isCloud() && !serverHasCapability(server, COLLAB_PEOPLE_CAP)) return out;
    try {
        const cleanBoard = BOARD_RECORD_KINDS.has(kind) ? String(board || '').trim() : '';
        const boardPart = cleanBoard ? `&board=${encodeURIComponent(cleanBoard)}` : '';
        const r = await serverFetch(server, `/api/record-actors?kind=${encodeURIComponent(kind)}${boardPart}&refs=${cleanRefs.map(encodeURIComponent).join(',')}`, { headers: { Accept: 'application/json' } });
        if (!r.ok) return out;
        for (const [ref, list] of Object.entries((await r.json())?.by_ref || {})) { const last = [...list].reverse().find(a => a.person); if (last) out.set(ref, last.person); }
    } catch { /* offline: the old look */ }
    return out;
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
    if (p.anon) return `No name yet, so shown as ${p.name}.`;
    if (nameContext(p)) return nameContext(p);
    if (p.hubLabel) return 'Coral Hub account';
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
    const p = personOf(el.dataset.person, el.dataset.server);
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
