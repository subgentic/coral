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

let tip = null, armed = '';
const touchOnly = () => !!(globalThis.matchMedia && matchMedia('(hover: none)').matches);
/** The address an OSC 8 link really points to, near the pointer (a program can label a link "docs" and point it anywhere), as text. */
function showTip(event, uri) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'terminal-link-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true; document.body.appendChild(tip); }
    tip.textContent = String(uri).slice(0, 1000);
    tip.hidden = false;
    const x = Number.isFinite(event?.clientX) ? event.clientX : 16, y = Number.isFinite(event?.clientY) ? event.clientY : 16, r = tip.getBoundingClientRect();
    tip.style.left = `${Math.max(4, Math.min(x + 12, innerWidth - r.width - 4))}px`;
    tip.style.top = `${Math.max(4, Math.min(y + 18, innerHeight - r.height - 4))}px`;
}
function hideTip() { if (tip) tip.hidden = true; }

/** The terminal's links: one web-links add-on for a web address (new window) and a coral://artifacts/<64 hex> (the artifact viewer), and the handler for OSC 8 hyperlinks a program prints (xterm itself leaves out every scheme but
 *  http and https; its own handler asks with confirm() and opens a window with no target, which the app window drops). The real address shows on hover; where there is no hover (a phone) the first tap shows it and the second opens. */
export function loadLinks(terminal, WebLinks) {
    importOnce('./lazy_styles.js').then(m => m.loadStyles('terminal_link_tip.css')).catch(() => {});
    terminal.loadAddon(new WebLinks((event, uri) => (/^coral:/i.test(uri) ? openArtifactLink(event, uri) : openExternal(event, uri)), { urlRegex: LINK_RE }));
    let timer = 0;
    const disarm = () => { clearTimeout(timer); armed = ''; hideTip(); };
    terminal.options.linkHandler = {
        activate: (event, uri) => {
            if (touchOnly() && armed !== uri) { armed = uri; showTip(event, uri); clearTimeout(timer); timer = setTimeout(disarm, 6000); return; } // first tap: the address, for a few seconds; the same link again: open
            disarm(); openExternal(event, uri);
        },
        hover: (event, uri) => { if (!touchOnly() || armed !== uri) { armed = ''; showTip(event, uri); } },
        leave: () => { if (!touchOnly()) { armed = ''; hideTip(); } }, // xterm also says "leave" when it redraws under a tap: on a phone the 6 s timer ends it
    };
}
