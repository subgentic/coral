/* A board message's row head in the Table view (task #22445, goal #347; the approved mock v4): the shared row's slots as the board's own markup, since the Chat view, the poll, Select, Export and the agent dock work on
 * the same .mb-message rows. L1 the kind (a question's hand, a post's bubble) · L2 the message's first words / L3 the context line (the task, whom it mentions or answers) · R2 the sender · R3 the status (an open or
 * answered Question, else the reply count) · R4 the time · R5 the chevron. The head is one button that opens the row in place. Strings only (escaped); loaded by the board's surfaces when they draw, not at start. */
import { escapeHtml, escapeAttr } from './html_escape.js';
import { askBadge } from './board_message_text.js';
import { tagsOf, chipsOf, layoutChips, contextHtml, snippetOf, isRowOpen, openParts } from './board_table.js';
import { importOnce } from './import_once.js';
import { pollEvery } from './overload.js';
const { rowTime } = await importOnce('./inbox_row.js'); // the shared rows' time: 14m ago, 2d ago (mock v4)
const { authorLabel } = await importOnce('./board_author.js'); // not a start module since task #22445 moved the row head out of board_table.js
const { personOf, markHtml, bylineHtml, loadPeople, people, onlyMeOn } = await importOnce('./people.js'); // who sent what (task #25340): the person behind a post on a shared Coral
const AGO = /(<time\b[^>]*)>[^<]*<\/time>/;
pollEvery(() => { for (const t of document.querySelectorAll('time.mb-row-ago[datetime]')) t.textContent = rowTime(t.getAttribute('datetime')); }, 60000)?.unref?.(); // (unref: a node test does not wait on it) the words stay true while the board is open (its rows are drawn once)

const svg = (d, w = 1.8) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const HAND = svg('M18 11V6a1.5 1.5 0 0 0-3 0v4M15 10V4.5a1.5 1.5 0 0 0-3 0V10M12 10V5.5a1.5 1.5 0 0 0-3 0V12M9 12V9.5a1.5 1.5 0 0 0-3 0V15a6 6 0 0 0 12 0v-4a1.5 1.5 0 0 0-3 0');
const BUBBLE = svg('M5 5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-4 3v-3H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z');
const CHEV = svg('M9 6l6 6-6 6', 2);

/** The fill of a sender's circle: the eight avatar tokens the tables' people use (variables.css, each 4.5:1 or more against white, the same in both themes). A name always gets the same one. */
function avatarColor(name) {
    let h = 0;
    for (const c of String(name || '')) h = (h * 31 + c.codePointAt(0)) >>> 0;
    return `var(--avatar-${h % 8 + 1})`;
}

/** What a message's row adds to the board's own markup, as strings: `toggle` (the one-button head), `tagsOpen` (the tags again at the top of the open message), `actions` (Reply, Copy link, More) and the row's classes.
 * agent is the sender's name, timeHtml the message's <time>, moreLabel the name of its More button, replies how many messages answer it (the status when it is not a Question). */
export function rowParts(m, { agent, timeHtml, moreLabel, replyName = '', self = 'operator', more = true, idp = 'mbd', replies = 0, server, all }) {
    const tags = tagsOf(m, { replyName, self }), open = isRowOpen(m.id), chips = chipsOf(m, tags), who = authorLabel(m, agent);
    const initial = (Array.from(String(who || '?'))[0] || '?').toUpperCase();
    const status = tags.ask ? askBadge(m, true) : replies > 0 ? `<span class="chip mb-row-n">${Number(replies)} ${replies === 1 ? 'reply' : 'replies'}</span>` : tags.mine && !replyName ? '<span class="chip mb-row-wait" title="It names you and nobody has replied">Waiting</span>' : ''; // a post that names you and has no answer waits on you (mock v4)
    if (m.person && m.person !== 'local') loadPeople(false, server); // a post from a person through a Hub: the board has more than one writer, so it reads the people (at most once a minute; through the Hub it asks the person's name on that computer, once). A board only this computer's Operator and its agents wrote fetches nothing new (task #25414)
    const person = shownPerson(m, server, all); // a person on a shared Coral: their mark and byline in the sender slot (mock part 1); else the round mark and the name as before
    const sender = person ? `${markHtml(person)}<span class="mb-row-who" title="${escapeAttr(agent)}" data-server="${escapeAttr(server || '')}">${bylineHtml(person, { card: false, here: false })}</span>` : `<span class="mb-row-avatar" style="--mb-avatar:${escapeAttr(avatarColor(agent))}" aria-hidden="true">${escapeHtml(initial)}</span><span class="mb-row-who" title="${escapeAttr(agent)}">${escapeHtml(who)}</span>`;
    const ago = timeHtml.replace(AGO, (_, open) => `${open.replace('class="message-time', 'class="message-time mb-row-ago')}>${escapeHtml(rowTime(m.created_at))}</time>`);
    const op = open ? openParts(m.id, agent, moreLabel, more, layoutChips(chips, { all: true })) : null;
    return {
        bodyId: `${idp}-${Number(m.id)}`, // each surface its own ids: the team page and the dock can show the same message at once
        classes: `${open ? ' mb-open' : ''}${tags.ask ? ' mb-q' : ''}${tags.mine ? ' mb-mine' : ''}${replyName ? ' mb-is-reply' : ''}`,
        toggle: `<button type="button" class="mb-row-toggle" data-on-click="mb-row-toggle" aria-expanded="${escapeAttr(String(open))}" aria-controls="${escapeAttr(idp)}-${Number(m.id)}"><span class="mb-row-kind${escapeAttr(tags.ask ? ' is-q' : '')}">${tags.ask ? HAND : BUBBLE}</span><span class="mb-row-main"><span class="mb-row-snippet">${escapeHtml(snippetOf(m.content))}</span><span class="mb-row-tags" data-chips="${escapeAttr(JSON.stringify(chips))}">${contextHtml(chips)}</span></span><span class="mb-row-sender">${sender}</span><span class="mb-row-status">${status}</span>${ago}<span class="mb-row-chev" aria-hidden="true">${CHEV}</span></button>`,
        tagsOpen: op ? (person ? bylineLine(person) : '') + op.tagsOpen : '', // an opened person's post: their byline, which opens their card (the head is one button, so it cannot)
        actions: op ? op.actions : '',
        attrs: more ? ` data-more="${escapeAttr(moreLabel)}"` : '', // what an opened row needs to build its actions (a collapsed row has none: a long board is a lot of rows)
    };
}

/** How many messages answer each one: { [id]: n }, built once a drawing. */
export function replyCounts(messages) {
    const n = Object.create(null);
    for (const m of messages || []) if (m && m.reply_to) n[m.reply_to] = (n[m.reply_to] || 0) + 1;
    return n;
}

/** The line an opened person's post starts with: their byline (it opens their card). */
export function bylineLine(p) { return p ? `<div class="mb-row-byline">${bylineHtml(p, { here: false })}</div>` : ''; }

/** The sender in an opened message's header: the person's byline (it opens their card) on a shared Coral, else the given HTML (the name as before). */
export function senderHtml(m, fallback, server, all) {
    const p = shownPerson(m, server, all);
    return p ? bylineHtml(p, { withMark: true, here: false }) : fallback; // the mark first, as each post in the mock; the Operator's own post from this computer says no "this computer" (task #26756, as #26738 for the chat)
}

/** A question's answered line on a shared Coral (task #25366, mock part 1): "Asked by Jonas Weber · answered by Sofia Rossi: "The copy from Monday."", grey under the text. The server names the
 *  answering post (m.ask.answer: who, an opaque person key, its first line); this only puts names on the keys. Nothing for an open question, one closed by hand, or a Coral nobody shares. */
export function askLineHtml(m, server) {
    const a = m && m.ask && m.ask.answered && m.ask.answer;
    if (!a || !people(server).shared) return '';
    const asker = personOf(m.person, server)?.name || String(m.job_title || m.subscriber_id || '');
    const answerer = personOf(a.person, server)?.name || String(a.from || '');
    const said = a.text ? `: "${a.text}"` : '';
    return `<div class="mb-ask-line"><span class="mute">${escapeHtml(`Asked by ${asker} \u00b7 answered by ${answerer}${said}`)}</span></div>`;
}

/** Whether the Hub's chip ("Operator via Coral Hub") still says something: not when the byline already says who and where from. */
/** The person a post shows a byline for: none on a board where only the person looking has written (task #26894: one person on two keys, through a Hub, is one). `all` is the board's loaded messages. */
function shownPerson(m, server, all) {
    const p = personOf(m && m.person, server);
    return p && all && onlyMeOn(all, server) ? null : p;
}
export const showsPerson = (m, server, all) => !!shownPerson(m, server, all);

// A row drawn closed and then opened gets its open parts from board_table.js (a start module, which knows nothing of people): its byline line is added here, after the head's press has opened it.
document.addEventListener('click', e => {
    const row = e.target instanceof Element ? e.target.closest('.mb-message.mb-open') : null;
    const by = row?.querySelector(':scope > .mb-row-toggle .by[data-person]'); // a head has a byline only when its computer's list named the person
    if (!by || row.querySelector(':scope > .mb-row-byline')) return;
    (row.querySelector(':scope > .mb-row-tags-open') || row.querySelector(':scope > .mb-message-body'))?.insertAdjacentHTML('beforebegin', bylineLine(personOf(by.dataset.person, by.closest('[data-server]')?.dataset.server))); // first, above the tags, as when the row is drawn open
});

/** Draw again when the people change (a new person, a new name): redraw is the surface's own draw. The read itself starts in rowParts, at the first post from a person through a Hub. */
export function watchPeople(redraw) {
    document.addEventListener('coral:people', () => redraw());
}
