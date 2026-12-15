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
const composers = new WeakMap();
function paintBubble(el) {
    const entry = bubbles.get(el), label = el.querySelector('.role-label');
    if (!entry || !label || !personUI || !writerUI) return;
    const p = writerUI.hasMultipleWriters(entry.session, entry.server) && personUI.personOf(entry.key, entry.server);
    const time = el.querySelector('.message-time');
    label.innerHTML = p ? personUI.bylineHtml(p, { withMark: true, here: false }) : 'You'; // a message typed here says no "this computer" (task #26738)
    if (time) (p ? label : el).append(time);
    label.classList.toggle('chat-person-label', !!p);
}
export async function decorateBubble(el, key, server, session) {
    bubbles.set(el, { key, server, session });
    const first = (await importOnce('./agent_writers.js')).noteWriter(session, server, key);
    if (!await ready(server, session)) return;
    if (first) repaint(); // the bubbles and the composer drawn before it now know there is someone else
    else if (el.isConnected) paintBubble(el);
}
function paintAs(el) {
    const { server, session } = composers.get(el), slot = el.querySelector('.agent-send-as');
    if (!slot || !personUI || !writerUI) return;
    const st = personUI.people(server), p = writerUI.hasMultipleWriters(session, server) && st.shared && personUI.personOf(st.me, server);
    let mobile = el.closest('#command-pane')?.querySelector('.agent-send-as-mobile');
    const editor = el.closest('#command-pane')?.querySelector('.command-editor');
    if (!mobile && editor) {
        mobile = document.createElement('div');
        mobile.className = 'agent-send-as agent-send-as-mobile';
        editor.before(mobile);
    }
    for (const target of [slot, mobile].filter(Boolean)) {
        target.innerHTML = p ? `as ${personUI.bylineHtml(p, { withMark: true, you: false })}` : '';
        target.hidden = !p;
    }
}
export async function paintComposer(toolbar, server, session) {
    composers.set(toolbar, { server, session });
    if (await ready(server, session) && toolbar.isConnected) paintAs(toolbar);
}

function repaint() {
    for (const el of document.querySelectorAll('.chat-bubble.human')) if (bubbles.has(el)) paintBubble(el);
    for (const el of document.querySelectorAll('#command-toolbar')) if (composers.has(el)) paintAs(el);
}
document.addEventListener('coral:people', repaint);
document.addEventListener('coral:agent-writers', repaint);
