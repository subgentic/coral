// The local agent header's shortcut. Read once per selection; shared editor writes refresh the count.
import { isCloud, isLocalServer, sessionServer, sessionTeamKey, splitKey, serverFetch } from './server_base.js';
import { markHidden } from './visible_marks.js';
let selected = '', generation = 0, agentName = '', currentCount = 0;
export async function syncRemindersEntry(s) {
    const button = document.getElementById('agent-reminders-open');
    if (!button) return;
    const eligible = s?.type !== 'history' && s?.session_id && s.agent_type !== 'terminal' && !isCloud() && isLocalServer(sessionServer(s));
    const key = eligible ? `${s.session_id}:${sessionTeamKey(s)}` : '';
    agentName = markHidden(s?.name || 'this agent', { strict: true });
    if (key === selected) { paint(currentCount); return; }
    selected = key; const current = ++generation;
    button.hidden = !eligible;
    if (!eligible) return;
    paint(0);
    try {
        const response = await serverFetch(sessionServer(s), '/api/reminders');
        if (!response.ok || current !== generation) return;
        const { reminders = [] } = await response.json();
        if (current !== generation) return;
        const board = splitKey(sessionTeamKey(s)).name;
        paint(reminders.filter(r => r.target_session === s.session_id && r.target_board === board && !r.paused && r.state !== 'off' && !(r.state === 'done' && r.schedule_kind === 'once')).length);
    } catch { /* The section reports availability when opened. */ }
}
function paint(count) {
    currentCount = count;
    const button = document.getElementById('agent-reminders-open');
    const badge = document.getElementById('agent-reminders-count');
    if (badge) { const text = String(count), hidden = count === 0; if (badge.textContent !== text) badge.textContent = text; if (badge.hidden !== hidden) badge.hidden = hidden; }
    if (button) {
        const label = `Reminders for ${agentName}, ${count} set`;
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
        if (button.title !== label) button.title = label;
    }
}
document.addEventListener('coral:reminders-changed', e => {
    if (selected === `${e.detail.session}:${e.detail.team}`) paint(e.detail.count);
}); // listener-ok: one shortcut listener for the page's life
