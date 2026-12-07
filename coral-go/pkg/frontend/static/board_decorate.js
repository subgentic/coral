/* Post-draw text passes, loaded on first board use, off the startup path.
 * Finish short-link resolution before another pass replaces its text nodes.
 * Each pass can fail independently. */
import { importOnce } from './import_once.js';
import { splitKey } from './server_base.js';
export async function decorate(root, server, after, board = '') {
    try { const m = await importOnce('./short_artifact_refs.js'); await m.upgradeShortArtifactRefs(root, server, after, board); } catch { /* meanings can still be drawn */ }
    if (board) return importOnce('./glossary.js').then(m => m.decorateBoardGlossary(root, { server, board: splitKey(board).name })).catch(() => {});
}
