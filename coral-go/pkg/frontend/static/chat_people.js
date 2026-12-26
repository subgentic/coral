// Dashboard-only bylines. Person keys come from the server, never from message text.
import { isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
let personUI, writerUI;
// Whether a byline can show: the people and the writers are read only once someone other than this computer's own person wrote in the agent (task #25446).
async function ready(server, session, inline) {
    [personUI, writerUI] = await Promise.all([importOnce('./people.js'), importOnce('./agent_writers.js')]);
    if (!inline && !writerUI.writersNeeded(session, server)) return false;
    await Promise.all([personUI.loadPeople(false, server), writerUI.loadWriters(session, server, true), loadStyles('chat_people.css')]);
    return true;
}
import { loadStyles } from './lazy_styles.js';

const bubbles = new WeakMap();
function paintBubble(el) {
    const entry = bubbles.get(el), label = el.querySelector('.role-label');
    if (!entry || !label || !personUI || !writerUI) return;
    const { session, server, key, inline } = entry;
    const shared = writerUI.hasMultipleWriters(session, server) && !personUI.onlyMe(writerUI.writerKeys(session, server), server);
    const p = (shared || inline) && (personUI.personOf(key, server) || inline);
    setLabel(el, label, p);
}

function setLabel(el, label, p) {
    const time = el.querySelector('.message-time');
    label.replaceChildren(p ? personUI.bylineNode(p, { here: false }) : 'You');
    if (time) { if (p) label.append(' ', time); else el.append(time); }
    label.classList.toggle('chat-person-label', !!p);
}
export async function decorateBubble(el, msg, server, session) {
    const key = msg.person;
    personUI = await importOnce('./people.js');
    const inline = personUI.inlinePerson(msg, server);
    // Cloud bylines belong to the message, never to the directory repaint set.
    if (isCloud()) {
        await Promise.all([loadStyles('people.css'), loadStyles('chat_people.css')]);
        const label = el.querySelector('.role-label');
        if (label) setLabel(el, label, inline);
        return;
    }
    bubbles.set(el, { key, server, session, inline });
    const first = (await importOnce('./agent_writers.js')).noteWriter(session, server, key);
    if (!await ready(server, session, inline)) return;
    if (first) repaint(); // the bubbles drawn before it now know there is someone else
    if (!first || !el.isConnected) paintBubble(el); // paginated history can still be detached
}
function repaint() {
    for (const el of document.querySelectorAll('.chat-bubble.human')) if (bubbles.has(el)) paintBubble(el);
}
document.addEventListener('coral:people', repaint);
document.addEventListener('coral:agent-writers', repaint);
