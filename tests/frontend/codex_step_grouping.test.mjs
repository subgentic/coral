// Task #30592: consecutive Codex tool steps (one exec_command per assistant message, no prose between) are ONE work group, drawn all at once or message by message as a live poll brings them.
//   node codex_step_grouping.test.mjs
process.env.CORAL_TELEMETRY_DISABLED = '1'; // a jsdom unit test: starts no Coral; kept set for the telemetry census (#30000)
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
if (!globalThis.CSS || typeof globalThis.CSS.escape !== 'function') globalThis.CSS = { escape: s => String(s).replace(/["\\]/g, '\\$&') };
globalThis.DOMPurify = window.DOMPurify = { sanitize: s => String(s) };

const { renderMessage, renderTranscript } = await importUi('chat_messages');

const call = (n, extra = {}) => ({ type: 'assistant', timestamp: `2027-01-01T00:00:0${n}Z`, content: '', text: '', tool_uses: [{ name: 'exec_command', operation: 'exec_command', tool_use_id: `call_${n}`, input_summary: `cmd ${n}` }], ...extra });
const out = n => ({ type: 'tool_result', timestamp: `2027-01-01T00:00:0${n}Z`, content: `out ${n}`, tool_name: 'exec_command', tool_use_id: `call_${n}` });
const shape = box => [...box.children].map(n => n.classList.contains('work-group') ? `group(${n.querySelectorAll(':scope > .work-group-body > .tool-call').length})` : n.classList.contains('work-rollup') ? 'rollup' : n.className.split(' ')[0]);
const fresh = () => { const b = document.createElement('div'); b.id = 'live-history-messages'; document.body.appendChild(b); return b; };

// 1. A history load: six steps, no prose between.
{
    const box = fresh();
    renderTranscript([1, 2, 3, 4, 5, 6].map(n => call(n)), box, 'codex');
    assert.deepEqual(shape(box), ['group(6)'], 'history: six consecutive Codex steps are one group');
}
// 2. Live: the same steps one poll at a time, with their outputs arriving between, and the chat's trailing rows on the page. The waiting-messages marker (waiting_options.js) sits last in the chat while team messages wait: it is a trailing row too (#30592).
for (const chrome of [[], ['pending-messages'], ['chat-answer-receipt'], ['chat-needs-input'], ['pending-messages', 'chat-answer-receipt'], ['composer-waiting composer-waiting-empty'], ['pending-messages', 'composer-waiting']]) {
    const box = fresh();
    for (const cls of chrome) { const d = document.createElement('div'); d.className = cls; box.appendChild(d); }
    // waiting_options.js keeps its marker the chat's last element: whatever the chat adds after it goes before it (a MutationObserver, put()).
    const marker = box.querySelector('.composer-waiting');
    const keepMarkerLast = () => { if (marker) for (let n = marker.nextSibling; n; n = marker.nextSibling) box.insertBefore(n, marker); };
    for (const n of [1, 2, 3, 4, 5, 6]) {
        renderMessage(call(n), box, 'codex'); keepMarkerLast();
        if (n % 2) { renderMessage(out(n), box, 'codex'); keepMarkerLast(); }
    }
    assert.deepEqual(shape(box).filter(s => !chrome.some(c => c.split(' ')[0] === s)), ['group(6)'], `live (${chrome.join('+') || 'no trailing rows'}): six consecutive Codex steps are one group`);
}
// 3. Real replies and the person's messages still end a run (#4105, #7419).
{
    const box = fresh();
    for (const m of [call(1), call(2), { type: 'assistant', text: 'Done with these.', content: 'Done with these.', phase: 'final_answer' }, call(3), call(4)]) renderMessage(m, box, 'codex');
    assert.deepEqual(shape(box), ['group(2)', 'chat-bubble', 'group(2)'].map((s, i) => i === 0 ? s : s), 'a reply between steps splits the run');
}
console.log('codex_step_grouping.test.mjs: ok');
