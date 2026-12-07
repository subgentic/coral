/* The Goals page's task, file and question rows on the shared row library (goal #347, task #22407, the approved mock v4 "Unified Row Grammar"): a goal's tasks sit at depth 1, the files and questions
 * under a task at depth 2 (under the goal at depth 1 when they have no task), each a RowModel for rowOf. Team is inherited from the goal (R1 empty); Flat tasks draws every task at depth 0 with its team and a goal link. */
import { importOnce } from './import_once.js';
import { markHidden } from './visible_marks.js';
import { isParked } from './goal_words.js';
const { rowOf, taskState } = await importOnce('./inbox_row.js');
const { taskHref, openTask } = await importOnce('./task_navigation.js');
const { readableName, itemKey } = await importOnce('./artifact_item.js');
const { isHeld, WAITS, NO_ONE } = await importOnce('./goal_backlog.js');
const { artifactTypeTone } = await importOnce('./artifact_icon_kind.js');
const clean = s => markHidden(String(s || ''), { strict: true });
const stamp = s => s || '';
const FILE = a => /image/.test(a.media_type || '') ? 'image' : /html/.test(a.media_type || '') ? 'html' : /csv|tab-separated|spreadsheet/.test(a.media_type || '') ? 'table' : /json|javascript|x-sh|x-python|x-go|xml/.test(a.media_type || '') ? 'code' : 'doc';
const DECISION = { review: ['To review', 'blue'], approved: ['✓ Approved', 'green'], sentback: ['↺ Sent back', 'amber'], denied: ['× Denied', 'red'], shared: ['Shared', 'neutral'] };
const taskDone = t => ['completed', 'skipped'].includes(t.status);
/** A task's status words for the shared pill: parked is its own word whatever the server's status (the task page's rule). */
const stateOfTask = t => t.status === 'skipped' ? 'skipped' : t.status === 'parked' || isParked(t) ? 'parked' : t.status;
const copy = (kind, text) => importOnce('./agent_copy_button.js').then(m => m.copyForAgent(kind, text));

/** The row of one task. depth 1 under its goal; 0 in Flat tasks (the team and a goal link then show). opts: { team, goalTitle, goalId, goalRun, teamNode, context, depth } */
export function taskModel(t, { team, goalTitle = '', goalId = 0, goalRun = null, teamNode = null, context = [], depth = 1, held = false }) {
    const state = stateOfTask(t), waits = held && isHeld(t), owner = t.assigned_to || t.completed_by, noOne = !owner && (waits || state === 'pending'); // a task of a backlog goal waits for its start (#23898)
    const word = waits ? { text: WAITS, tone: 'neutral' } : noOne ? { text: 'Unassigned', tone: 'neutral' } : taskState(state), run = opener => openTask(team, t.id, opener, { from: goalTitle });
    const blocker = waits ? [] : state === 'blocked' && t.blocked_on ? [clean(t.blocked_on)] : state === 'parked' && t.parked_reason ? [clean(t.parked_reason)] : []; // why it waits: the blocker, or the park reason (mock v4)
    return { kind: 'task', key: `t:${team}:${t.id}`, depth, id: t.id, title: clean(t.title), state: waits ? 'parked' : state, done: taskDone(t), cls: `list-row gl-row gl-task${taskDone(t) ? ' gl-done' : ''}${waits ? ' gl-held' : ''}`,
        data: { 'task-id': String(t.id) }, open: { href: taskHref(team, t.id), run }, context: [...(depth === 0 && goalId ? [{ goal: { id: goalId, title: goalTitle, long: true, ...(goalRun ? { run: goalRun } : {}) } }] : []), ...context, ...blocker],
        ...(depth ? { inheritTeam: true } : { team: teamNode }), status: word ? { text: word.text, tone: word.tone } : undefined,
        agent: owner ? { name: owner } : noOne ? { name: NO_ONE, node: Object.assign(document.createElement('span'), { className: 'ir-no-one', textContent: NO_ONE }) } : undefined, time: t.updated_at || t.created_at ? { at: stamp(t.updated_at || t.created_at) } : undefined,
        actions: [{ label: 'Open task', run }, { label: 'Copy', title: `Copy #${t.id}`, run: () => copy('task', `Task #${t.id}: ${t.title}. Team ${team}. Run coral-board task detail ${t.id}.`) }] };
}

/** The rows of the files and questions of one parent: questions first, the settled ones last. depth 2 under a task, 1 under the goal. */
export function subjectModels(files, questions, { team, stateOf, openFile, openQuestion, dismissQuestion, fileContext, depth = 2 }) {
    const dealt = r => r.question ? !!r.a.answered : ['approved', 'denied', 'sentback'].includes(stateOf(r.a));
    const all = [...questions.map(a => ({ a, question: true })), ...files.map(a => ({ a, question: false }))].sort((a, b) => Number(dealt(a)) - Number(dealt(b)));
    return all.map(({ a, question }) => {
        if (question) {
            const done = !!a.answered, open = opener => openQuestion(a, opener), text = clean(a.text || 'Question').replace(/^@Operator\s+/, ''), first = text.split('\n')[0]; // the title leaves out the '@Operator ' that addressed it
            const quote = done ? a.answer_text ? `You: “${clean(a.answer_text)}”` : '' : clean(a.preview || '').trim() && clean(a.preview).trim() !== first.trim() ? `“${clean(a.preview)}”` : '';
            return { kind: 'question', key: `q:${team}:${a.id}`, depth, title: first, done, cls: `list-row gl-row gl-subject${done ? ' gl-done' : ''}`, data: { 'subject-kind': 'question' }, inheritTeam: true,
                open: { run: open }, context: [...(a.asker ? [{ agent: { name: a.asker } }] : []), ...(quote ? [{ node: Object.assign(document.createElement('span'), { className: 'ir-quote', textContent: quote }) }] : [])],
                status: { text: done ? 'Replied' : a.unread === false ? 'Waiting' : 'New', tone: done ? 'neutral' : a.unread === false ? 'neutral' : 'blue' }, agent: a.asker ? { name: a.asker } : undefined,
                time: (a.answered_at || a.at) ? { at: a.answered_at || a.at } : undefined, actions: done ? [{ label: 'Open', run: open }] : [{ label: 'Answer', run: open }, ...(dismissQuestion ? [{ label: 'Dismiss', run: () => dismissQuestion(a) }] : [])] };
        }
        const state = stateOf(a), [word, tone] = DECISION[state] || DECISION.shared, open = opener => openFile(a, opener, fileContext(a)), version = Number(a.version_number || a.version || a.file_latest_n || 0);
        const note = a.review_note || a.review_question;
        return { kind: 'item', key: `f:${team}:${itemKey(a)}`, depth, file: FILE(a), kindTone: artifactTypeTone({ ...a, name: readableName(a) }), title: clean(readableName(a)), ...(version >= 1 ? { version: `version ${version}` } : {}), done: ['approved', 'denied', 'sentback'].includes(state),
            cls: `list-row gl-row gl-subject${['approved', 'denied', 'sentback'].includes(state) ? ' gl-done' : ''}`, data: { 'file-key': itemKey(a), 'artifact-id': itemKey(a) }, inheritTeam: true,
            open: { run: open }, context: note ? [{ quote: clean(note) }] : [], status: { text: word, tone },
            agent: a.produced_by || a.uploaded_by || a.uploader ? { name: a.produced_by || a.uploaded_by || a.uploader, session: a.session_id } : undefined,
            time: (a.review?.at || a.created_at) ? { at: a.review?.at || a.created_at } : undefined, actions: [{ label: 'Open', run: open }] };
    });
}

/** The old hooks the Goals suites and the page's other code select on, kept on the shared row's nodes: the name, the quote, the status pill, the task id on the name. */
function hooks(row, taskId, compact = false) {
    if (compact && ['task', 'item'].includes(row.dataset.irKind)) {
        row.classList.add('ir-force-compact');
        const quote = row.querySelector('.ir-quote');
        if (quote) {
            quote.title = quote.textContent;
            const name = row.querySelector('.ir-name'), line = document.createElement('span');
            line.className = 'ir-fileline ir-mode-field'; line.style.setProperty('--ir-mode-column', name.style.getPropertyValue('--ir-mode-column'));
            name.before(line); name.classList.remove('ir-mode-field'); line.append(name, quote);
        }
        const details = row.querySelector('.ir-mode-details');
        if (details?.textContent.trim()) row.title = details.textContent.trim();
    }
    const name = row.querySelector('.ir-name'); name?.classList.add('gl-name'); if (taskId != null && name) name.dataset.taskId = String(taskId);
    row.querySelector('.ir-quote')?.classList.add('gl-preview'); row.querySelector('.ir-status .chip')?.classList.add('gl-tag');
    if (taskId != null) row.querySelector('.ir-status .chip')?.classList.add('goal-ledger-task-state');
    return row;
}

/** Nodes for a goal's tasks (depth 1) each followed by its files and questions (depth 2). opts: { team, goalTitle, files, questions, ...subject options }. */
export function taskRows(tasks, { team, goalTitle, files, questions, held = false, modes, compact = false, ...opts }) {
    const nodes = [];
    for (const t of [...tasks].sort((a, b) => Number(taskDone(a)) - Number(taskDone(b)))) {
        nodes.push(hooks(rowOf(taskModel(t, { team, goalTitle, held }), { modes }).row, t.id, compact));
        const mine = a => Number(a.task_id) === Number(t.id);
        for (const m of subjectModels(files.filter(mine), questions.filter(mine), { team, ...opts })) nodes.push(hooks(rowOf(m, { modes }).row, undefined, compact));
    }
    return nodes;
}

/** Nodes for the files and questions that belong to the goal itself, not to a task (depth 1). */
export const subjectRows = (files, questions, opts) => subjectModels(files, questions, { ...opts, depth: 1 }).map(m => hooks(rowOf(m, { modes: opts.modes }).row, undefined, opts.compact));
