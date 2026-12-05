/* The three suggestions under the Orchestrator's first message (#23922): a tap sends it to the Orchestrator, as Send does (task #24408, beta walk #24155: a tap only filled the box and the person waited
 * for an answer that was never asked). They go once one is tapped or the person has written to the agent. Lazy: loaded by first_team.js after the launch. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { loadStyles } from './lazy_styles.js';

export const IDEAS = ['Build a small to-do web app', 'Work on a project I already have', 'Show me how a team works'];
let timer = 0, watch = null;

export async function offerIdeas(sessionId) {
    await loadStyles('first_team.css');
    const input = document.getElementById('command-input'), chat = document.getElementById('live-history-messages');
    if (!input || !chat) return;
    clearInterval(timer); watch?.disconnect();
    document.getElementById('first-team-ideas')?.remove();
    const row = document.createElement('div'); row.id = 'first-team-ideas'; row.className = 'first-team-ideas'; row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Suggestions');
    const done = () => { clearInterval(timer); watch?.disconnect(); row.remove(); };
    const back = () => { if (!row.isConnected && state.currentSession?.session_id === sessionId) document.getElementById('live-history-messages')?.append(row); }; // the chat is redrawn when its agent opens: the row goes straight back under the introduction, not up to 500 ms later
    for (const idea of IDEAS) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small'; b.textContent = idea;
        b.addEventListener('click', () => { input.value = idea; input.dispatchEvent(new Event('input', { bubbles: true })); done(); input.focus(); importOnce('./controls.js').then(m => m.sendCommand()).catch(() => {}); });
        row.append(b);
    }
    chat.append(row); // a trailing row of the chat (chat_content.js): it stays under the introduction, 12px below it, as the mock draws
    watch = new MutationObserver(back); watch.observe(chat, { childList: true });
    timer = setInterval(() => { // interval-ok: until a suggestion is tapped or the person writes; the chat's own message list has no event for the first one
        const mine = state.currentSession?.session_id === sessionId;
        back();
        if (mine && document.querySelector('#live-history-messages .chat-bubble.human')) { done(); return; } // they have written: the suggestions have done their work
        if (row.isConnected && row.hidden === mine) row.hidden = !mine; // another agent's chat does not show them
    }, 500);
}
