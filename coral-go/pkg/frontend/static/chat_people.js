// Dashboard-only bylines. Person keys come from the server, never from message text.
import { importOnce } from './import_once.js';
let personUI, writerUI;
// Whether a byline can show: the people and the writers are read only once someone other than this computer's own person wrote in the agent (task #25446).
async function ready(server, session) {
    [personUI, writerUI] = await Promise.all([importOnce('./people.js'), importOnce('./agent_writers.js')]);
    if (!writerUI.writersNeeded(session, server)) return false;
    await Promise.all([personUI.loadPeople(false, server), writerUI.loadWriters(session, server, true), loadStyles('chat_people.css')]);
    return true;
}
import { loadStyles } from './lazy_styles.js';

const bubbles = new WeakMap();
function paintBubble(el) {
    const entry = bubbles.get(el), label = el.querySelector('.role-label');
    if (!entry || !label || !personUI || !writerUI) return;
    const p = writerUI.hasMultipleWriters(entry.session, entry.server) && !personUI.onlyMe(writerUI.writerKeys(entry.session, entry.server), entry.server) && personUI.personOf(entry.key, entry.server); // one person on two keys (here and through a Hub) is still "You" (task #26894)
    const time = el.querySelector('.message-time');
    label.innerHTML = p ? personUI.bylineHtml(p, { withMark: true, here: false }) : 'You'; // a message typed here says no "this computer" (task #26738)
    if (time) { if (p) label.append(' ', time); else el.append(time); }
    label.classList.toggle('chat-person-label', !!p);
}
export async function decorateBubble(el, key, server, session) {
    bubbles.set(el, { key, server, session });
    const first = (await importOnce('./agent_writers.js')).noteWriter(session, server, key);
    if (!await ready(server, session)) return;
    if (first) repaint(); // the bubbles drawn before it now know there is someone else
    else if (el.isConnected) paintBubble(el);
}
function repaint() {
    for (const el of document.querySelectorAll('.chat-bubble.human')) if (bubbles.has(el)) paintBubble(el);
}
document.addEventListener('coral:people', repaint);
document.addEventListener('coral:agent-writers', repaint);
