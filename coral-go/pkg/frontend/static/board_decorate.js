/* Post-draw text passes, loaded on first board use, off the startup path.
 * Each pass can fail independently; artifact links still work if meanings fail. */
import { importOnce } from './import_once.js';
import { splitKey } from './server_base.js';
export function decorate(root, server, after, board = '') {
    importOnce('./short_artifact_refs.js').then(m => m.upgradeShortArtifactRefs(root, server, after, board)).catch(() => {});
    if (board) importOnce('./glossary.js').then(m => m.decorateBoardGlossary(root, { server, board: splitKey(board).name })).catch(() => {});
}
