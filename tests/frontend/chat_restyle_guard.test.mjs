// A long chat scrolls at 50 ms a frame or better (task #25762). A data-deep or data-kids change makes Chrome re-style the whole subtree of the
// element that changed (lazy inbox rules end in `> :not(...)` and `> *`, and Chrome keys that by the attribute's name, not its value): one
// has_flags.js name on the chat's wrapper re-styled all 1,500 turns each time the jump-to-latest button showed (51 -> 32 ms a frame at x4 on the mini).
// So no has_flags family sits on the box around the chat's turns, and the jump button's state is a plain class on the messages themselves.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const src = fs.readFileSync(path.join(STATIC, 'has_flags.js'), 'utf8');
const FAMILIES = JSON.parse(/export const FAMILIES = (\[[\s\S]*?\]);\nconst put/.exec(src)[1]);
const CHAT_BOX = ['.capture-wrapper', '#capture-wrapper', '#live-session-view', '.live-session-view', '#live-history-messages', '.live-history-panel', '.live-history-center', '.chat-messages'];
for (const f of FAMILIES) for (const at of f.at.split(',').map(s => s.trim()))
    assert.ok(!CHAT_BOX.includes(at), `has_flags family ${f.name} sits at ${at}, the box around the chat's turns: its data-deep changes re-style every turn (task #25762). Use a class set where the state changes.`);
const jump = fs.readFileSync(path.join(STATIC, 'chat_jump_latest.js'), 'utf8');
assert.match(jump, /container\.classList\.toggle\('jump-latest', /, 'the jump button\'s state is a class on the messages (chat_jump_latest.js)');
const css = fs.readFileSync(path.join(STATIC, 'css', 'chat_team_instructions.css'), 'utf8');
// the jump button floats over the chat (task #26640): no lane under the text that opens and closes with it, which moved what the reader was reading
assert.ok(!/d-jump-latest/.test(css) && !/\.jump-latest[^{]*\{[^}]*margin-bottom/.test(css), 'the jump button reads no has_flags name and takes no lane from the chat');
console.log(`ok - no has_flags family on the chat's box (${FAMILIES.length} families); the jump state is a class (task #25762)`);
