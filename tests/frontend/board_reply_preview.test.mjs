// Malformed or deeply nested reply graphs must not exhaust the browser stack.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom();
const { fillReplies } = await importUi('board_reply_preview.js');
const row = (id, parent) => {
    const n = document.createElement('div'); n.className = 'mb-message';
    n.dataset.messageId = String(id); n.dataset.replyTo = String(parent);
    n.innerHTML = '<div class="mb-message-body">Reply words</div><div class="mb-row-replies"></div>';
    return n;
};
const root = row(0, -1), chain = Array.from({ length: 12 }, (_, i) => row(i + 1, i));
fillReplies(root, [chain[0]], chain);
assert.equal(root.querySelectorAll('.mb-row-reply').length, 8, 'deep replies stop after eight levels');
assert.equal(root.querySelector('.mb-row-reply').dataset.messageId, '1', 'the original reply id survives');
const cycle = row(1, 1);
fillReplies(root, [cycle], [cycle]);
assert.equal(root.querySelectorAll('.mb-row-reply').length, 8, 'a self-cycle is bounded too');
console.log('PASS reply previews: deep threads and cycles stop after eight levels');
