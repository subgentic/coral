/* Task content inside the shared file/artifact preview pane. */
import { importOnce } from './import_once.js';
export async function mountTaskPreview(body, tab, hooks) {
    const { readTask, renderTaskPage } = await importOnce('./team_tasks_page.js');
    if (!hooks.current()) return;
    const task = await readTask(tab.project, tab.taskId);
    if (!hooks.current()) return;
    if (!task) { body.textContent = 'This task is unavailable.'; return; }
    const host = document.createElement('div');
    body.replaceChildren(host);
    body._taskPreviewDispose = () => { host._taskConversation?.destroy({ keepDrafts: true }); host.replaceChildren(); };
    hooks.title(task.title);
    renderTaskPage(host, task, {
        project: tab.project, backLabel: 'Tasks', onBack: hooks.close, hideBack: true,
        focusTarget: () => document.querySelector('#preview-pane .preview-tab.active .preview-tab-close'),
        openGoal: id => importOnce('./task_goals.js').then(m => m.openGoalOnTeamPage(tab.project, id)),
        openTask: t => importOnce('./preview_pane.js').then(p => p.openTaskPreview(tab.project, Number(t.id), t.title || `Task ${t.id}`)), // a Linked row (a dependency, a follow-up) opens its task here, in a tab of its own, as the dependency line did (task #24035)
    });
}

/** A task's tab in the preview pane: "Loading task…" while it is read, a line when it cannot be (moved here from preview_pane.js, which every page loads). */
export async function mountTaskTab(body, tab, hooks) {
    body.replaceChildren();
    const loading = document.createElement('p'); loading.className = 'goals-note'; loading.textContent = 'Loading task…'; body.append(loading);
    const title = value => { tab.title = tab.filepath = value; hooks.tabs(); };
    try { if (hooks.current()) await mountTaskPreview(body, tab, { ...hooks, title }); } catch { if (hooks.current()) loading.textContent = 'The task could not be loaded. Close it and try again.'; }
}
