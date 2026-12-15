// appendContent cost guard (task #25535). The chat draws every turn through appendContent; it used to find the first trailing row (Working, pending, ...) with
// Array.from(container.children).find(...), a walk over every turn per insert. A 1,500-turn chat that loads older turns grew to 8,000 rows, and scrolling up spent
// 2-4.5 s a pass there (390 x1: 359 ms a frame). The trailing rows always sit at the end, so the insert walks back from the end: its cost is the trailing rows, not the turns.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const { appendContent, TRAILING_CHROME } = await import(pathToFileURL(path.join(STATIC, 'chat_content.js')).href);
const CHROME = TRAILING_CHROME.split(',').map(s => s.trim().slice(1));

let calls = 0;
function container(kinds) { // a list of 'turn' or a trailing class; just enough of the DOM for appendContent
    const c = { kids: [] };
    const node = kind => {
        const n = { kind, matches(sel) { calls++; assert.equal(sel, TRAILING_CHROME); return CHROME.includes(kind); } };
        Object.defineProperty(n, 'previousElementSibling', { get: () => c.kids[c.kids.indexOf(n) - 1] || null });
        Object.defineProperty(n, 'nextElementSibling', { get: () => c.kids[c.kids.indexOf(n) + 1] || null });
        return n;
    };
    c.kids = kinds.map(node);
    Object.defineProperty(c, 'lastElementChild', { get: () => c.kids[c.kids.length - 1] || null });
    Object.defineProperty(c, 'firstElementChild', { get: () => c.kids[0] || null });
    Object.defineProperty(c, 'children', { get: () => c.kids });
    c.insertBefore = (el, ref) => { const i = ref ? c.kids.indexOf(ref) : c.kids.length; assert.ok(i >= 0, 'ref is a child'); c.kids.splice(i, 0, el); };
    c.node = node;
    return c;
}
const order = c => c.kids.map(k => k.kind).join(' ');

// 8,000 turns and two trailing rows: the new turn goes before the trailing rows, and only the end is read.
const big = container([...Array(8000).fill('turn'), 'chat-needs-input', 'pending-messages']);
calls = 0;
appendContent(big, big.node('new'));
const bigReads = calls;
assert.equal(order(big).split(' ').slice(-4).join(' '), 'turn new chat-needs-input pending-messages');
assert.ok(bigReads <= 4, `appendContent read ${bigReads} rows of an 8,000-turn chat; it must read only the trailing rows (task #25535)`);

// No trailing rows: appended at the end.
const plain = container(['turn', 'turn']);
appendContent(plain, plain.node('new'));
assert.equal(order(plain), 'turn turn new');

// Only trailing rows (an empty chat): the first turn goes above them.
const empty = container(['chat-empty', 'chat-needs-input']);
appendContent(empty, empty.node('new'));
assert.equal(order(empty), 'new chat-empty chat-needs-input');

// Empty container.
const none = container([]);
appendContent(none, none.node('new'));
assert.equal(order(none), 'new');

console.log('ok - appendContent reads only the trailing rows, not the turns (8,000 turns: ' + bigReads + ' reads)');
