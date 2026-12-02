/* The artifacts of a task, on its page (#7739): what the team's Artifacts list holds for this task, the files an agent uploaded while it worked on it and the ones attached to its result, plus the web
 * addresses on its result. Rows of the shared library (task #23711), as the team's Artifacts tab: names and producers are written by agents and enter as text. The section is not drawn when the task has
 * no artifact or the list cannot be read (a Coral Hub viewer's: the team's artifacts are the owner's alone). Lazy: team_tasks_page.js imports it. */
import { boardFetch, pathId, splitKey, serverFetch } from './server_base.js';
import { copyText } from './utils.js';
import { showToast } from './notifications.js';
import { importOnce } from './import_once.js';
const { fileContext } = await importOnce('./artifact_file_context.js');
const { serverArtifactSort } = await importOnce('./artifact_table.js');
const { artifactsTable } = await importOnce('./inbox_artifacts_table.js');
const { managedHex, readableName, isUnverified, linkOfItem } = await importOnce('./artifact_item.js');
const { reviewWords } = await importOnce('./artifact_tags.js');
const { el, link, tableState } = await importOnce('./data_table.js');
const { numbered } = await importOnce('./goal_task_words.js'); // lazy: its failure is retried

const SHOWN = 50;
const HEX = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i;

/** Opens the artifact the way the Artifacts tab's Open does: a task result's inline text in the preview, a stored file in the viewer. */
function openIt(item, project, items = [], opener) {
    const { server, name: board } = splitKey(project || ''); // the task's own team: opening a file reads that team's review state only (#13489)
    const name = String(item.name || 'Artifact');
    const m = HEX.exec(String(item.uri || ''));
    if (item.inline && item.content_url) return importOnce('./preview_pane.js').then(p => p.openArtifactTab(item.uri || '', { contentURL: item.content_url, mediaType: item.media_type, filename: name, phoneFull: true, server, board }));
    if (m) return importOnce('./artifact_viewer.js').then(v => v.openArtifactViewer(m[1].toLowerCase(), { server, board, filename: name, mediaType: item.media_type, ...fileContext(items, item, { key: r => r.uri, opener, options: r => ({ hex: HEX.exec(String(r.uri || ''))?.[1], server, board, filename: r.name, mediaType: r.media_type }) }) }));
    return null;
}

/** The section for `task` on `project`'s board, or null when there is nothing to show: rows of the shared library, as the team's Artifacts tab draws them (inbox_artifacts_table.js: the same columns, sort,
 * phone fact strip, row menu, status pills and selection; task #23711). The task's evidence that is not a stored file (a web address on its result or its review) is a row of the same table. */
export async function taskArtifactsSection(project, task, sort = serverArtifactSort()) {
    let data = null; // the stored files; when they cannot be read the task's web addresses are still its rows, never lost from the page (task #23711)
    try {
        const resp = await boardFetch(project, `/artifacts?task=${pathId(task.id)}&limit=${SHOWN}&sort=${encodeURIComponent(sort)}`);
        if (resp.ok) data = await resp.json();
    } catch { /* evidence only */ }
    const stored = (Array.isArray(data && data.artifacts) ? data.artifacts : []).filter(a => a && Number(a.task_id) === Number(task.id));
    const seen = new Set(stored.map(a => String(a.uri || '')));
    const wf = task.workflow || {}, evidence = [...(wf.artifacts || []), ...((wf.completion_review || {}).artifacts || [])].filter(a => a && /^https?:\/\//i.test(String(a.uri || '')) && !seen.has(String(a.uri)) && seen.add(String(a.uri)))
        .map(a => ({ name: String(a.name || a.uri), uri: String(a.uri), task_id: task.id, source: 'task', produced_by: task.assigned_to || '', created_at: task.completed_at || task.updated_at || '' }));
    const items = [...stored, ...evidence];
    if (!items.length) return null;
    const section = el('div', 'team-task-artifacts');
    const head = el('h3', 'goals-sub', 'Artifacts'); head.id = `team-task-artifacts-head-${Number(task.id)}`;
    const state = tableState(), server = splitKey(project || '').server;
    const linkOf = item => linkOfItem(item, { server, project });
    const total = Number(data?.total);
    let table = null, group = '';
    const goalCell = item => { if (!item.goal_id || !item.goal_title) return ''; const b = numbered(link('', () => window.openTeamPage?.(project, { tab: 'goals', item: Number(item.goal_id) })), 'goal', item.goal_id, item.goal_title); b.dataset.goalLink = String(item.goal_id); return b; }; // as the team's Goal column (#9274)
    function draw() {
        table = artifactsTable({ label: 'Task artifacts', rows: items, state, noTeam: true, group, total: Number.isFinite(total) ? total : items.length, redraw: draw,
            goalCell, placeOf: () => '', isUnverified, statusOf: item => reviewWords(item.tags, item.review, item.produced_by),
            setGroup: g => { group = g; draw(); }, readGoal: null,
            onPageSort: next => { taskArtifactsSection(project, task, next).then(updated => { if (updated && section.isConnected) section.replaceWith(updated); }).catch(() => {}); },
            open: (item, tr) => { if (!managedHex(item) && !item.inline) { const l = linkOf(item); if (l) window.open(l.url, '_blank', 'noopener,noreferrer'); return; } const p = openIt(item, project, items, tr); if (p) p.catch(() => {}); },
            copy: async item => { const l = linkOf(item), ok = !!l && await copyText(new URL(l.url, location.origin).href); showToast(ok ? 'Artifact link copied' : 'Could not copy artifact link', !ok); },
            download: async item => { const l = linkOf(item); if (!l?.preview) { showToast('The artifact is unavailable for download', true); return; } try { await (await importOnce('./artifact_download.js')).downloadArtifact(l.url, readableName(item)); } catch { showToast('The artifact could not be downloaded', true); } },
            starRun: async item => { const on = !item.starred, r = await serverFetch(server, `/api/artifacts/${managedHex(item)}/star`, { method: on ? 'PUT' : 'DELETE' }).catch(() => null); if (!r || !r.ok) { showToast(`Couldn't ${on ? 'star' : 'unstar'} ${readableName(item)}.`, true); return; } item.starred = on; document.dispatchEvent(new CustomEvent('artifact-star-changed')); },
            selectable: { contextKey: `${project}:task:${task.id}`, canSelect: item => !!linkOf(item)?.preview, actions: [{ label: 'Download', run: async rows => { const dl = await importOnce('./artifact_download.js'); for (const item of rows) { const l = linkOf(item); if (l?.preview) await dl.downloadArtifact(l.url, readableName(item)).catch(() => {}); } state.selected.clear(); draw(); } }], onChange: () => {} },
            footer: Number.isFinite(total) && total > items.length ? { text: `Showing ${stored.length} of ${total}. The rest are in the team's Artifacts tab.` } : null,
        });
        if (!table.el.isConnected) section.append(table.el);
        if (table.bar && !table.bar.isConnected) table.el.before(table.bar);
    }
    section.append(head); draw();
    return section;
}

/** The task's results as links for its completion form (up to 5: the name opens the artifact), or [] when it has none or the list cannot be read. */
export async function taskResultLinks(project, task) {
    try {
        const resp = await boardFetch(project, `/artifacts?task=${pathId(task.id)}&limit=5&sort=${encodeURIComponent(serverArtifactSort())}`);
        if (!resp.ok) return [];
        const data = await resp.json();
        const items = (Array.isArray(data && data.artifacts) ? data.artifacts : []).filter(a => a && Number(a.task_id) === Number(task.id));
        return items.map(item => { const b = el('button', 'team-link', String(item.name || 'Artifact')); b.type = 'button'; b.addEventListener('click', () => { const p = openIt(item, project, items, b); if (p) p.catch(() => {}); }); return b; });
    } catch { return []; }
}
