/* coral://artifacts/<64 hex> printed in an agent's terminal is a link (task #26602): a click opens the file in Coral's artifact viewer, as the same words do in chat and on the board. Only that exact shape
 * (the scheme, the host "artifacts" and 64 hex digits, not glued to more hex or letters) is a link; the digest is used only to open the viewer through the existing artifact route, whose owner and readability
 * checks are unchanged. One web-links add-on takes both kinds, so xterm finds a link across wrapped rows and draws the hover the same way: a web address opens in a new tab, a coral:// one in the viewer. Two add-ons would not do: xterm asks its link providers in order and an earlier one that answers with an empty list hides a later one's links. Nothing else is run or fetched here. */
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

const LINK_RE = /(?:https?:[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]|coral:\/\/artifacts\/[a-f0-9]{64}(?![a-z0-9]))/i;

/** Open a web address from the terminal in the system browser: a primary click, http(s) only (never javascript:, file: or data:), a new window with no opener; the app window sends a _blank one to the system browser (task #26568, #26677). */
export function openExternal(event, uri) {
    if (event && event.button > 0) return;
    if (/^https?:\/\//i.test(String(uri || ''))) window.open(uri, '_blank', 'noopener,noreferrer');
}

/** The terminal's links: one web-links add-on for a web address (new window) and a coral://artifacts/<64 hex> (the artifact viewer), and the handler for OSC 8 hyperlinks a program prints (xterm itself leaves out every scheme but http and
 *  https; its own handler asks with confirm() and opens a window with no target, which the app window drops). */
export function loadLinks(terminal, WebLinks) {
    terminal.loadAddon(new WebLinks((event, uri) => (/^coral:/i.test(uri) ? openArtifactLink(event, uri) : openExternal(event, uri)), { urlRegex: LINK_RE }));
    terminal.options.linkHandler = { activate: (event, uri) => openExternal(event, uri) };
}
