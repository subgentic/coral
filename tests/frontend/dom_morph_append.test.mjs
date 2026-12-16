// morphHtml appending (#3881): when the new markup is the old markup plus more top-level nodes, the old nodes are kept and only the
// tail is parsed (a message posted to the board). A change in an old node, a node removed, a foreign rewrite of the parent, or a tail
// the parser would reshape still gives exactly what innerHTML gives.
//   node dom_morph_append.test.mjs
import assert from 'node:assert';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { morphHtml, morphStats, resetMorph } = await importUi('dom_morph');
const item = (i, extra = '') => `<div class="m" data-i="${i}">message ${i}${extra}</div>`;
const items = (n, extra) => Array.from({ length: n }, (_, i) => item(i, extra)).join('');
const plain = html => { const d = document.createElement('div'); d.innerHTML = html; return d.innerHTML; };

const box = document.createElement('div');
document.body.appendChild(box);
let added = morphHtml(box, items(3));
assert.equal(added.length, 3, 'the first fill adds every node');
const first = [...box.children];
first.forEach((n, i) => { n.__tag = i; });

let before = { ...morphStats };
added = morphHtml(box, items(4));
assert.equal(box.innerHTML, plain(items(4)), 'the result is what innerHTML gives');
assert.deepEqual([...box.children].map(n => n.__tag ?? null), [0, 1, 2, null], 'the old nodes are the same nodes; the new one is new');
assert.equal(added.length, 1, 'only the new node is reported');
assert.equal(morphStats.appended - before.appended, 1);
assert.equal(morphStats.full - before.full, 0, 'no full rebuild');

before = { ...morphStats };
added = morphHtml(box, items(7));
assert.equal(box.innerHTML, plain(items(7)));
assert.deepEqual([...box.children].map(n => n.__tag ?? null).slice(0, 3), [0, 1, 2]);
assert.equal(added.length, 3);
assert.equal(morphStats.full - before.full, 0);

// An old node changed as well: not an append; same answer as innerHTML.
before = { ...morphStats };
morphHtml(box, item(0, '!') + items(8).slice(item(0).length));
assert.equal(box.innerHTML, plain(item(0, '!') + items(8).slice(item(0).length)));

// Fewer nodes: full.
morphHtml(box, items(2));
assert.equal(box.innerHTML, plain(items(2)));

// Someone else rewrote the parent: the next update is a full one, still right.
morphHtml(box, items(3));
box.innerHTML = '<p>foreign</p>';
morphHtml(box, items(4));
assert.equal(box.innerHTML, plain(items(4)));

// A tail the parser would reshape (a stray end tag swallowed) is not appended piecemeal.
resetMorph(box);
morphHtml(box, items(2));
const odd = items(2) + '</div>' + item(2);
morphHtml(box, odd);
assert.equal(box.innerHTML, plain(odd));
// Nodes inserted at the start or in the middle (a post that arrives at the top of a newest-first list, task #22599): the old nodes are kept, only the inserted markup is parsed.
morphHtml(box, items(3));
[...box.children].forEach((n, i) => { n.__tag = 'o' + i; });
before = { ...morphStats };
const top = item(9, ' (new)');
added = morphHtml(box, top + items(3));
assert.equal(box.innerHTML, plain(top + items(3)), 'a node inserted at the start: what innerHTML gives');
assert.deepEqual([...box.children].map(n => n.__tag ?? null), [null, 'o0', 'o1', 'o2'], 'the old nodes are the same nodes');
assert.equal(added.length, 1, 'only the inserted node is reported');
assert.equal(morphStats.full - before.full, 0, 'no full rebuild');
const mid = item(8, ' (mid)');
before = { ...morphStats };
morphHtml(box, top + item(0) + mid + item(1) + item(2));
assert.equal(box.innerHTML, plain(top + item(0) + mid + item(1) + item(2)), 'a node inserted in the middle');
assert.deepEqual([...box.children].map(n => n.__tag ?? null), [null, 'o0', null, 'o1', 'o2']);
assert.equal(morphStats.full - before.full, 0);
// An old node changed as well as one inserted: not an insert; still what innerHTML gives.
morphHtml(box, item(7) + item(0, '!') + mid + item(1) + item(2) + item(5));
assert.equal(box.innerHTML, plain(item(7) + item(0, '!') + mid + item(1) + item(2) + item(5)));
// Task #26982: a node inserted while an old one changed inside (a post arrives while a row is open): the old nodes stay, the changed
// one is updated in place, no full rebuild. An old node gone as well is still a full one.
await importUi('dom_morph_keyed'); // the keyed insert is a lazy module a board loads when it mounts
resetMorph(box);
const row = (i, open = '') => `<div class="m${open ? ' on' : ''}" data-id="${i}"><b>message ${i}</b>${open}</div>`; // an open row's class changes too
morphHtml(box, row(3) + row(2) + row(1));
[...box.children].forEach((n, i) => { n.__tag = 'r' + i; });
before = { ...morphStats };
const grown = row(4) + row(3) + row(2, '<i>Reply</i>') + row(1);
added = morphHtml(box, grown);
assert.equal(box.innerHTML, plain(grown), 'inserted and changed: what innerHTML gives');
assert.deepEqual([...box.children].map(n => n.__tag ?? null), [null, 'r0', 'r1', 'r2'], 'every old node is the same node, the changed one too');
assert.equal(morphStats.full - before.full, 0, 'no full rebuild');
assert.ok(added.some(n => n.dataset?.id === '4'), 'the inserted node is reported');
// Task #27039: what the page set on a kept node at run time stays (a glossary class and data attribute); what the old markup had and the new one has not goes.
{
    resetMorph(box);
    const r2 = (i, cls, extra = '') => `<div class="m ${cls}" data-id="${i}"${extra}><b>message ${i}</b></div>`;
    morphHtml(box, r2(2, 'closed', ' data-old="1"') + r2(1, 'x'));
    const kept = box.children[0]; kept.classList.add('glossary-item'); kept.dataset.glossarySelection = '1';
    morphHtml(box, r2(3, 'x') + r2(2, 'on') + r2(1, 'x'));
    assert.equal(box.children[1], kept, 'the node is kept');
    assert.deepEqual([...kept.classList].sort(), ['glossary-item', 'm', 'on'], 'the runtime class stays, the old markup class goes, the new one comes');
    assert.equal(kept.dataset.glossarySelection, '1', 'the runtime attribute stays');
    assert.ok(!kept.hasAttribute('data-old'), 'an attribute only the old markup had goes');
}
const gone = row(5) + row(4) + row(2, '<i>Reply</i>') + row(1);
morphHtml(box, gone);
assert.equal(box.innerHTML, plain(gone), 'an old node gone as well: what innerHTML gives');
console.log('dom_morph_append: ok');
