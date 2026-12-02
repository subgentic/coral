/* A task's results as links for its completion form (#7739): the files the team's Artifacts list holds for this task; the name opens the artifact. Names are written by agents (textContent only).
 * The task's page lists them as rows of its Linked list (task_page_linked.js, task #23861). Lazy: team_task_actions.js imports it. */
import { boardFetch, pathId, splitKey } from './server_base.js';
import { importOnce } from './import_once.js';
const { fileContext } = await importOnce('./artifact_file_context.js');
const { serverArtifactSort } = await importOnce('./artifact_table.js');
const { el } = await importOnce('./data_table.js'); // lazy: its failure is retried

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
