// A file preview reads only the selected path. Explain failures without probing other folders.
import { retryOnce } from './overload.js';
import { worktreeMode } from './agent_file_api.js';
import { state } from './state.js';
import { escapeHtml } from './utils.js';
import { importOnce } from './import_once.js';

export async function readPreview(tab, fileUrl, current, setBody, renderToolbar) {
    if (!current()) return false;
    const session = state.currentSession;
    if (!session?.name) return false;
    const url = fileUrl('file-content', tab.filepath);
    const folder = worktreeMode(session.session_id) === 'launch' ? session.working_directory
        : session.current_directory || session.working_directory;
    const resp = await retryOnce(() => fetch(url));
    const outside = (resp.status === 403 || resp.status === 404) &&
        (await importOnce('./hub_file_ref.js')).outsidePreview(tab.filepath, folder);
    const data = outside ? { error: 'Outside this agent’s folder' } : await resp.json();
    if (!current()) return false;
    if (data.error || !resp.ok) {
        if (data.binary) { tab.binary = true; renderToolbar(tab); }
        setBody(`<div class="preview-pane-error">${escapeHtml(data.error || 'Failed to load file')}</div>`);
        return false;
    }
    tab.content = data.content || '';
    tab.savedContent = tab.content;
    return true;
}
