// Task #28904: AGY mid-turn prose placement, agy 1.6.3 tool cards (read_file, edit_file, write_file) alongside legacy tools, and Hub byline text spacing.
//   node agy_chat_tools.test.mjs
process.env.CORAL_TELEMETRY_DISABLED = '1'; // a jsdom unit test: starts no Coral; kept set for the telemetry census (#30000)
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
if (!globalThis.CSS || typeof globalThis.CSS.escape !== 'function') {
    globalThis.CSS = { escape: s => String(s).replace(/["\\]/g, '\\$&') };
}
globalThis.DOMPurify = window.DOMPurify = { sanitize: s => String(s) };

const { chatAgentAdapter } = await importUi('chat_agents');
const { renderToolCard, getToolIcon } = await importUi('chat_tool_cards');
const { renderTranscript } = await importUi('chat_messages');

// 1. Adapter preamble folding policy: AGY family and Codex keep assistant prose outside .work-group (#28904, #29906); Claude/Pi keep preamble folding.
for (const kind of ['agy', 'antigravity', 'gemini', 'codex']) {
    const adapter = chatAgentAdapter(kind);
    assert.equal(adapter.foldsToolPreamble(), false, `${kind} must not fold assistant prose emitted alongside tool_uses`);
}
for (const kind of ['claude', 'pi']) {
    const adapter = chatAgentAdapter(kind);
    assert.equal(adapter.foldsToolPreamble(), true, `${kind} keeps preamble folding for tool-call messages`);
}

// 2. agy 1.6.3 tool names + legacy tool names map to proper names, icons, and diff/write previews.
const agy = chatAgentAdapter('agy');
assert.deepEqual(agy.toolView({ name: 'read_file' }), { name: 'Read', icon: 'Read', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'edit_file' }), { name: 'Edit', icon: 'Edit', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'write_file' }), { name: 'Write', icon: 'Write', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'view_file' }), { name: 'View', icon: 'Read', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'replace_file_content' }), { name: 'Edit', icon: 'Edit', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'write_to_file' }), { name: 'Write', icon: 'Write', isQuestion: false, questionLabel: 'Question' });
assert.deepEqual(agy.toolView({ name: 'ask_question' }), { name: 'Question', icon: 'AskUserQuestion', isQuestion: true, questionLabel: 'Question' });

const readHtml = renderToolCard({ name: 'read_file', tool_use_id: 'r1', input_summary: '/repo/sample.txt' }, agy);
assert.ok(readHtml.includes(getToolIcon('Read')), 'read_file renders Read icon');
assert.ok(readHtml.includes('>Read<'), 'read_file renders Read display name');
assert.ok(readHtml.includes('/repo/sample.txt'), 'read_file renders file path label');

const editHtml = renderToolCard({ name: 'edit_file', tool_use_id: 'e1', input_summary: '/repo/notes.md', old_string: 'initial value', new_string: '4 lines verified' }, agy);
assert.ok(editHtml.includes(getToolIcon('Edit')), 'edit_file renders Edit icon');
assert.ok(editHtml.includes('>Edit<'), 'edit_file renders Edit display name');
assert.ok(editHtml.includes('class="diff-content"'), 'edit_file renders diff preview');
assert.ok(editHtml.includes('- initial value') && editHtml.includes('+ 4 lines verified'), 'edit_file renders deleted and added diff lines');

const writeHtml = renderToolCard({ name: 'write_file', tool_use_id: 'w1', input_summary: '/repo/out.txt', write_content: 'hello <coral>\nline 2' }, agy);
assert.ok(writeHtml.includes(getToolIcon('Write')), 'write_file renders Write icon');
assert.ok(writeHtml.includes('>Write<'), 'write_file renders Write display name');
assert.ok(writeHtml.includes('class="tool-result-content"'), 'write_file renders write preview');
assert.ok(writeHtml.includes('hello &lt;coral&gt;\nline 2'), 'write_file escapes HTML in write preview');

// 3. AGY transcript rendering: mid-turn prose and markdown summaries emitted with non-question tool_uses render outside .work-group in chronological order.
const agyBox = document.createElement('div');
const agyTranscript = [
    { type: 'user', content: 'Inspect sample.txt and update notes.md.' },
    { type: 'assistant', text: 'Checking sample.txt first to inspect the lines.', tool_uses: [{ name: 'read_file', tool_use_id: 'step-1-0', input_summary: '/repo/sample.txt' }] },
    { type: 'tool_result', tool_use_id: 'step-1-0', tool_name: 'read_file', content: 'line1\nline2' },
    { type: 'assistant', text: 'Now updating notes.md with the line count.', tool_uses: [{ name: 'edit_file', tool_use_id: 'step-3-0', input_summary: '/repo/notes.md', old_string: 'old', new_string: 'new' }] },
    { type: 'tool_result', tool_use_id: 'step-3-0', tool_name: 'edit_file', content: 'ok' },
    { type: 'assistant', text: '## Tool Run Summary\n\n- Updated notes.md', tool_uses: [{ name: 'write_file', tool_use_id: 'step-5-0', input_summary: '/repo/out.txt', write_content: 'done' }] },
    { type: 'tool_result', tool_use_id: 'step-5-0', tool_name: 'write_file', content: 'ok' },
    { type: 'assistant', text: '', tool_uses: [{ name: 'run_command', tool_use_id: 'step-7-0', command: 'echo ok', input_summary: 'echo ok' }] },
    { type: 'tool_result', tool_use_id: 'step-7-0', tool_name: 'run_command', content: 'ok' },
    { type: 'assistant', text: 'All finished.' },
];
renderTranscript(agyTranscript, agyBox, 'agy');
const agyKinds = [...agyBox.children].map(el => el.classList.contains('work-group') ? 'group' : el.classList.contains('human') ? 'user' : 'reply');
assert.deepEqual(agyKinds, ['user', 'reply', 'group', 'reply', 'group', 'reply', 'group', 'reply'], 'AGY prose stays top-level in chronological order around tool groups');
const agyGroups = [...agyBox.querySelectorAll(':scope > .work-group')];
assert.deepEqual(agyGroups.map(g => g.querySelectorAll(':scope > .work-group-body > .chat-bubble').length), [0, 0, 0], 'no AGY assistant bubble is swallowed into a work-group');
assert.deepEqual(agyGroups.map(g => g.querySelector('.work-group-count').textContent), ['1 step', '1 step', '2 steps'], 'tool-only follow-up merges cleanly into preceding work-group');

// Control: Claude still folds a one-line preamble emitted alongside a tool call.
const claudeBox = document.createElement('div');
renderTranscript([
    { type: 'user', content: 'Check CSS.' },
    { type: 'assistant', text: 'Checking CSS first.', tool_uses: [{ name: 'Read', tool_use_id: 'c1', input_summary: 'chat.css' }] },
    { type: 'tool_result', tool_use_id: 'c1', tool_name: 'Read', content: 'ok' },
    { type: 'assistant', text: 'Done.' },
], claudeBox, 'claude');
const claudeKinds = [...claudeBox.children].map(el => el.classList.contains('work-group') ? 'group' : el.classList.contains('human') ? 'user' : 'reply');
assert.deepEqual(claudeKinds, ['user', 'group', 'reply'], 'Claude still folds tool-message preambles into .work-group');
assert.equal(claudeBox.querySelectorAll(':scope > .work-group > .work-group-body > .chat-bubble').length, 1);

// Task #29906: Codex assistant prose emitted alongside tool_uses (exec_command / exec) stays top-level outside .work-group.
const codexBox = document.createElement('div');
renderTranscript([
    { type: 'user', content: 'Check the release evidence.' },
    { type: 'assistant', text: "I'll check the latest board messages and release evidence, then give you a go or no-go recommendation for the beta.", phase: 'commentary', tool_uses: [{ name: 'exec_command', tool_use_id: 'x1', input_summary: 'coral-board read' }] },
    { type: 'tool_result', tool_use_id: 'x1', tool_name: 'exec_command', content: 'ok' },
    { type: 'assistant', text: 'Running composite exec check.', tool_uses: [{ name: 'exec', tool_use_id: 'x2', input_summary: 'tool call' }] },
    { type: 'tool_result', tool_use_id: 'x2', tool_name: 'exec', content: 'ok' },
    { type: 'assistant', text: 'Go for beta.', phase: 'final_answer' },
], codexBox, 'codex');
const codexKinds = [...codexBox.children].map(el => el.classList.contains('work-group') ? 'group' : el.classList.contains('human') ? 'user' : 'reply');
assert.deepEqual(codexKinds, ['user', 'reply', 'group', 'reply', 'group', 'reply'], 'Codex prose with tool_uses stays top-level around work groups');
const codexGroups = [...codexBox.querySelectorAll(':scope > .work-group')];
assert.deepEqual(codexGroups.map(g => g.querySelectorAll(':scope > .work-group-body > .chat-bubble').length), [0, 0], 'no Codex assistant bubble is folded into a work-group');
assert.deepEqual(codexGroups.map(g => g.querySelector('.work-group-count').textContent), ['1 step', '1 step'], 'Codex tool calls stay folded in their own work groups');

console.log('agy_chat_tools: ok');
