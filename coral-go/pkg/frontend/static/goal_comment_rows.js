/* A goal's Comments tab as rows of the shared library (task #23710): one row per thread, as Needs you draws its items. The row's title is the first line of the comment, its agent the author, its context
 * "N replies", its status Open or Resolved and its time the thread's latest comment. Above them, the team toolbar: a search, the Open / Resolved / All pills and + Comment. A row opens its thread, and
 * + Comment the goal's comment panel, in the goal page's detail pane (goal_view.js): the panel (artifact_comments.js) keeps Reply, Resolve, Mark up and the agent's thread. Text is set as text. Lazy. */
import { importOnce } from './import_once.js';
import { splitKey } from './server_base.js';
import { markHidden } from './visible_marks.js';
const R = await importOnce('./inbox_row.js');
const Toolbar = await importOnce('./team_toolbar.js');
const { listComments } = await importOnce('./artifact_comments_api.js');
const { goalSubject } = await importOnce('./goal_comments.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const firstLine = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || '';
const clean = s => markHidden(String(s || ''), { strict: true }); /* an author's name or a first line with a hidden character shows it written out, in the row and the pane title (task #23792) */

/** The threads of a goal's comments, newest activity first: a thread is a comment with no parent and the replies under it (a deleted one is not a row). */
export function threadsOf(comments) {
    return comments.filter(c => c.parentId == null && !c.deleted).map(c => {
        const replies = comments.filter(r => r.parentId === c.id && !r.deleted), at = [c, ...replies].map(x => x.createdAt).filter(Boolean).sort().pop() || '';
        return { c, replies: replies.length, at, title: clean(firstLine(c.body)) || (c.images?.length ? 'A picture' : 'Comment'), who: clean(c.authorName) || 'Someone', resolved: !!c.resolved };
    }).sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Draw the Comments tab of goal `goalId` into `host`. onCount(n) hears the open threads; onOpen(thread, opener) and onCompose(opener) open the pane. Returns { refresh, destroy }. */
export function mountGoalCommentRows(host, { team, goalId, onCount = () => {}, onOpen = () => {}, onCompose = () => {} }) {
    const { server, name } = splitKey(team), view = { filter: 'open', q: '', data: null, error: '' }; // Open first, as the Tasks tab
    let gone = false, seq = 0;
    function draw() {
        if (gone) return;
        host.replaceChildren();
        const threads = view.data ? threadsOf(view.data.comments) : [], q = view.q.trim().toLowerCase();
        const count = { open: threads.filter(t => !t.resolved).length, resolved: threads.filter(t => t.resolved).length, all: threads.length };
        const write = el('button', 'btn btn-primary goal-comment-new'); write.type = 'button'; write.setAttribute('aria-label', 'Comment on this goal');
        const plus = el('span', null, '+'); plus.setAttribute('aria-hidden', 'true'); write.append(plus, ' Comment');
        // The first permission read redraws this toolbar. Do not offer a press on the
        // loading button that would be replaced between pointer down and up.
        write.disabled = !view.data || !view.data.canComment;
        if (view.data && !view.data.canComment) write.title = view.data.reason || 'You cannot comment here.';
        write.addEventListener('click', () => onCompose(write));
        const bar = Toolbar.build({ id: `goal-comments-search-${goalId}`, label: 'Search the comments of this goal', placeholder: 'Search comments', value: view.q, onSearch: text => { view.q = text; draw(); },
            pills: { label: 'Show comments that are', current: view.filter, items: [['open', 'Open'], ['resolved', 'Resolved'], ['all', 'All']].map(([key, label]) => ({ key, label, count: view.data ? count[key] : null })), onPick: key => { view.filter = key; draw(); } }, action: write });
        bar.classList.add('goal-comments-bar');
        host.append(bar);
        if (view.error) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); const again = el('button', 'btn btn-small', 'Retry'); again.type = 'button'; again.addEventListener('click', load); f.append(el('span', null, view.error), again); host.append(f); return; }
        if (!view.data) { host.append(el('p', 'goals-note', 'Loading comments…')); return; }
        const shown = threads.filter(t => (view.filter === 'all' || (view.filter === 'resolved') === t.resolved) && (!q || t.title.toLowerCase().includes(q) || t.who.toLowerCase().includes(q) || t.c.body.toLowerCase().includes(q)));
        if (!shown.length) {
            const e = el('div', 'empty-state empty-state-tight');
            e.append(el('p', 'empty-state-line', !threads.length ? 'No comments yet. Your comment goes to the goal’s owner, who answers here.' : q ? 'No comments match this search.' : 'No comments match this filter.'));
            if (threads.length) { const all = el('button', 'btn empty-state-action', 'Show all'); all.type = 'button'; all.addEventListener('click', () => { view.filter = 'all'; view.q = ''; draw(); }); e.append(all); }
            host.append(e); return;
        }
        const list = R.rowList({ label: `Comments, ${shown.length}`, cls: 'goal-comment-rows' });
        for (const t of shown) {
            const opener = () => list.querySelector(`.ir-row[data-comment-id="${t.c.id}"] .ir-name`);
            const { row } = R.rowOf({ kind: 'message', kindLabel: 'Comment', icon: 'message', key: `c${t.c.id}`, title: t.title, cls: 'goal-comment-row', data: { 'comment-id': String(t.c.id) },
                context: [t.who, t.replies ? `${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}` : 'No replies'], /* who wrote it, as Needs you names the asker under the title */ agent: { name: t.who }, status: t.resolved ? { text: 'Resolved', tone: 'green' } : { text: 'Open', tone: 'blue' },
                time: t.at ? { at: t.at } : undefined, done: t.resolved, open: { run: () => onOpen(t, opener()) }, actions: [{ label: 'Open', title: 'Open this comment and its replies', run: () => onOpen(t, opener()) }] });
            list.append(row);
        }
        host.append(list);
    }
    async function load() {
        const mine = ++seq;
        try {
            const d = await listComments(goalSubject(name, goalId), server, name);
            if (gone || mine !== seq) return;
            view.data = d; view.error = '';
            onCount(threadsOf(d.comments).filter(t => !t.resolved).length);
        } catch { if (gone || mine !== seq) return; view.error = 'The comments could not be read.'; }
        draw();
    }
    draw(); load();
    return { refresh: load, destroy() { gone = true; host.replaceChildren(); } };
}
