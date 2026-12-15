/* coral://artifacts/<64 hex> printed in an agent's terminal is a link (task #26602): a click opens the file in Coral's artifact viewer, as the same words do in chat and on the board. Only that exact shape
 * (the scheme, the host "artifacts" and 64 hex digits, not glued to more hex or letters) is a link; the digest is used only to open the viewer through the existing artifact route, whose owner and readability
 * checks are unchanged. The pattern itself is in xterm_renderer.js, next to the web-address one, so xterm finds it across wrapped rows and draws the hover the same way. Nothing else is run or fetched here. */
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { sessionServer } from './server_base.js';
import { showToast } from './notifications.js';

const EXACT = /^coral:\/\/artifacts\/([a-f0-9]{64})$/i;

/** Open the artifact a clicked link names (nothing for any other text). */
export function openArtifactLink(event, uri) {
    if (event && event.button > 0) return;
    const m = EXACT.exec(String(uri || ''));
    if (!m) return;
    importOnce('./artifact_viewer.js').then(v => v.openArtifactViewer(m[1].toLowerCase(), { server: sessionServer(state.currentSession) })).catch(() => showToast('Could not open the artifact', true));
}
