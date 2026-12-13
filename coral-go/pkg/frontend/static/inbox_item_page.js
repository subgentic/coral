// Inbox owns the navigation shell; the task and Board retain their existing renderers.
import { importOnce } from './import_once.js';
import { build, keyRoute } from './routes.js';
import { keyLabel, isCloud, nativeTasks, splitKey, personalInboxAllowed, pathId } from './server_base.js';
import { go } from './nav.js';
const el = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text) e.textContent = text; return e; };

export function mountInboxItem(host, { kind, team, id, back, onChanged, backLabel = '' }) {
    let disposed = false, leaveBoard = null, personalPanel = null;
    const task = kind === 'tasks';
    const teamURL = build(keyRoute('team', team, task ? 'tasks' : 'messages', task ? id : null));
    const backButton = () => {
        const b = el('button', 'back-link goals-back'); b.append(el('span', null, `← ${backLabel || (task ? 'Tasks' : 'Teams')}`)); b.type = 'button'; /* the words are in a span: a phone's bar draws the arrow and hides them (layout.css) */ b.addEventListener('click', back); return b;
    };
    const links = () => {
        const row = el('div', 'goal-back-row'), link = el('a', 'btn btn-small goal-team-link inbox-team-link', 'Open on team page');
        link.href = teamURL; link.setAttribute('data-route', ''); link.setAttribute('aria-label', `Open ${keyLabel(team)} on team page`);
        row.append(backButton(), link); return row;
    };
    // A task this viewer cannot read (#26242): no Try again (another read gets the same answer), and a way back to Needs you.
    const notAvailable = () => {
        const row = el('div', 'goal-back-row'), needs = el('a', 'btn btn-small inbox-needs-link', 'Open Needs you');
        needs.href = build({ view: 'inbox-folder', folder: 'needs' }); needs.setAttribute('data-route', '');
        row.append(backButton()); host.replaceChildren(row, el('p', 'goals-note', "This task isn't available to you."), needs);
    };
    async function load() {
        host.replaceChildren(links(), el('p', 'goals-note', 'Loading…'));
        try {
            if (task && isCloud() && nativeTasks()) {
                const source = splitKey(team).server;
                const requireOwner = () => { if (!personalInboxAllowed(source)) throw new Error('Only the computer owner can read these tasks; ownership and connection must be known.'); };
                requireOwner(); pathId(id);
                const [I, C, L] = await Promise.all([importOnce('./inbox_panel.js'), importOnce('./inbox_coral.js'), importOnce('./task_label.js')]);
                const full = await C.coralInboxAdapter.getTask(team, id);
                requireOwner();
                if (disposed) return;
                const row = { ...full, id: pathId(id), server: source, project: team, board: keyLabel(team),
                    goal: Number.isSafeInteger(Number(full.goal_id)) && Number(full.goal_id) > 0 && full.goal_title ? { id: Number(full.goal_id), title: String(full.goal_title) } : null };
                const head = links(), h = el('h2', 'goals-detail-title', L.taskPhrase(row.id, full.title, '')); h.tabIndex = -1; h.id = 'team-task-title'; // the title, as the local task page draws it: the panel hides its own heading on a one-task page (task #26086)
                if (full.version > 1) h.append(el('span', 'text-muted-sm', ` edited, v${full.version}`));
                head.append(h); host.replaceChildren(head);
                if (row.parked_reason || row.parked_until) host.append(el('p', 'goals-note', ['Parked', row.parked_reason, row.parked_until].filter(Boolean).join(' · ')));
                const panel = el('div', 'inbox-task-mount'); host.append(panel);
                const adapter = { ...C.coralInboxAdapter,
                    listTasks: async () => { requireOwner(); return [row]; },
                    getTask: async () => { requireOwner(); return full; },
                    listTaskMessages: async (project, taskId) => { requireOwner(); return C.coralInboxAdapter.listTaskMessages(project, taskId); },
                };
                personalPanel = I.mountInbox(panel, adapter, { region: false, only: { project: team, id } });
            } else if (task) {
                const m = await importOnce('./team_tasks_page.js');
                let failed = false;
                const full = await m.readTask(team, id, null, () => { failed = true; });
                if (disposed) return;
                if (!full && !failed && isCloud()) { notAvailable(); return; } // a 404 or a refused read on the Hub (#26242): the same words for both, so the page never says the task exists
                if (!full) throw new Error('This task could not be read.');
                m.renderTaskPage(host, full, { project: team, backLabel: backLabel || 'Tasks', onBack: back, onChanged, teamLink: teamURL,
                    openGoal: goal => go({ view: 'inbox-goals', sub: 'goals', id: team, item: Number(goal) }, { from: `#${full.id} ${full.title}` }), // the goal opens in the Inbox, Back returns to the task (#8861)
                    openTask: t => go({ view: 'inbox-tasks', sub: 'tasks', id: team, item: t.id }, { from: `#${full.id} ${full.title}` }),
                });
            } else {
                const m = await importOnce('./message_board.js');
                if (disposed) return;
                const head = el('div', 'inbox-board-head'), title = el('h2', 'goals-detail-title', keyLabel(team));
                title.tabIndex = -1; head.append(links(), title);
                const board = el('div', 'team-panel inbox-board-body'); host.replaceChildren(head, board);
                m.showBoardInPage(team, board);
                leaveBoard = () => { if (board.contains(document.getElementById('mb-board'))) m.leaveBoardPage(); };
                title.focus({ preventScroll: true });
            }
        } catch (error) {
            if (disposed) return;
            const retry = el('button', 'btn', 'Try again'); retry.type = 'button'; retry.addEventListener('click', load);
            host.replaceChildren(links(), el('p', 'goals-note', error.message || 'This item could not be read.'), retry);
        }
    }
    load();
    return { dispose() {
        disposed = true;
        personalPanel?.destroy(); personalPanel = null;
        host._taskConversation?.destroy({ keepDrafts: true }); host._taskConversation = null;
        leaveBoard?.(); host.replaceChildren();
    } };
}
