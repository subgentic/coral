/* The approved Goals-page columns (#23923). Keep shared row models and their
 * delegated navigation; only place the existing controls in this page's grid. */
import { importOnce } from './import_once.js';
const { el } = await importOnce('./dom_el.js');
const { modelOf } = await importOnce('./inbox_row.js');
const { isBacklog, heldText } = await importOnce('./goal_backlog.js');
const columns = [['name', 'Goal'], ['status', 'Status'], ['tasks', 'Tasks'], ['review', 'To review'], ['team', 'Team'], ['age', 'Age'], ['updated', 'Updated']];
export function compactHeader() {
    const row = el('div', 'gc-heading'); row.setAttribute('aria-hidden', 'true');
    for (const [key, name] of columns) row.append(el('span', `gc-${key}`, name));
    return row;
}
function age(at) {
    const time = Date.parse(at); if (!Number.isFinite(time)) return '';
    const days = Math.max(0, Math.floor((Date.now() - time) / 86400000));
    return days < 1 ? '<1 d' : days < 7 ? `${days} d` : `${Math.floor(days / 7)} wk`;
}
export function compactRow(row, { goal = null, reviews = 0, start = null } = {}) {
    const model = modelOf(row), title = row.querySelector('.ir-title'), name = row.querySelector('.ir-name'), icon = row.querySelector(':scope > .ir-kind');
    if (!model || !title) return row;
    row.classList.add('gc-row'); if (icon) { title.prepend(icon); if (row.classList.contains('gl-held')) icon.setAttribute('aria-label', 'Task waits for start'); }
    if (name) { name.title = model.title || ''; const id = name.querySelector('.ir-id'); if (id) { if (goal) { id.textContent = `#G-${goal.id}`; name.before(id); } else { id.textContent = `task ${id.textContent}`; title.append(id); } } }
    const side = row.querySelector(':scope > .ir-side');
    if (goal) {
        const held = isBacklog(goal);
        row.setAttribute('aria-expanded', String(!!model.fold?.open)); row.setAttribute('aria-controls', model.fold?.controls || '');
        side.querySelector('.ir-agent')?.remove();
        const review = el('span', `gc-review${reviews ? ' has-reviews' : ''}`); review.append(el('span', reviews ? 'gc-review-count' : '', reviews ? String(reviews) : '—')); review.setAttribute('aria-label', `${reviews} files to review`);
        const made = el('time', 'gc-age', age(goal.created_at || goal.createdAt)); made.dateTime = goal.created_at || goal.createdAt || ''; if (Number.isFinite(Date.parse(made.dateTime))) made.title = new Date(made.dateTime).toLocaleString();
        side.append(review, made);
        if (start) { const action = el('button', 'btn btn-small gc-start-action goals-start', 'Start goal'); action.type = 'button'; action.dataset.irOwn = ''; action.addEventListener('click', start); side.append(action); }
        if (goal.new_comments > 0) {
            const comments = el('span', 'gc-comments'), icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('aria-hidden', 'true'); path.setAttribute('d', 'M2.5 2.5h11v8H7l-3.5 3v-3H2.5z'); path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor'); icon.append(path); comments.append(icon, String(goal.new_comments));
            comments.setAttribute('aria-label', `${goal.new_comments} new comments`); title.append(comments);
        }
        const meta = el('div', 'gc-phone-meta');
        for (const [kind, text] of [['number', `#G-${goal.id}`], ['team', model.team?.text], ['state', model.status?.text], ['tasks', held ? heldText(goal.rollup) : model.progress ? `${model.progress.done}/${model.progress.total} tasks` : ''], ['review', reviews ? `${reviews} to review` : '']]) {
            if (!text) continue;
            const part = el('span', `gc-phone-${kind}`, text); if (kind === 'state') part.dataset.tone = model.status?.tone || 'neutral'; meta.append(part);
        }
        row.querySelector('.ir-main').append(meta);
        const time = side.querySelector('.ir-time'); if (time) time.textContent = time.textContent.replace(/\s+ago$/, '');
        const progress = side.querySelector('.ir-prog'); if (progress) { const count = progress.querySelector('b'); if (count) progress.replaceChildren(count, ' ', el('span', 'gc-task-words', 'tasks done'));  }
    } else {
        const agent = row.querySelector('.ir-agent'); agent?.classList.add('gc-assignee');
        const agentControl = agent?.matches('a,button') ? agent : agent?.querySelector('a,button'); if (agentControl && model.agent?.name) agentControl.textContent = model.agent.name;
        const quote = row.querySelector('.ir-quote'); if (quote) title.append(quote);
        if (model.kind === 'task' && model.agent?.name) row.querySelector('.ir-status')?.append(el('span', 'gc-phone-assignee', model.agent.name));
        const version = row.querySelector('.ir-ver'); if (version) row.querySelector('.ir-status')?.append(el('span', 'gc-phone-version', version.textContent));
        if (model.kind === 'item' || model.kind === 'question') {
            const open = el('button', 'btn btn-small gc-review-action', model.kind === 'question' ? (model.done ? 'Open' : 'Answer') : model.status?.text === 'To review' ? 'Review' : 'Open'); open.type = 'button'; open.dataset.irOwn = ''; open.addEventListener('click', () => model.open?.run(open)); if (model.kind === 'question') { const actions = side.querySelector('.ir-actions'); actions?.prepend(open); } else side.append(open);
        }
    }
    return row;
}
export function compactChildren(group) { for (const row of group.querySelectorAll('.ir-row')) compactRow(row); }
