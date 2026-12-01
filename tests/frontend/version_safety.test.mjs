// Task #23438: a version row with a bad digest is skipped (never built into a path), and a text of unknown size is read only up to the limit.
import assert from 'node:assert/strict';
import { safeVersionRows, readTextBounded, COMPARE_MAX_BYTES } from '../../coral-go/pkg/frontend/static/version_safety.js';

const good = 'a'.repeat(64);
const rows = [
    { digest: good, version: 1 }, { digest: '../../etc/passwd', version: 2 }, { digest: 'A'.repeat(64), version: 3 }, { digest: good + '/x', version: 4 },
    { digest: 'a'.repeat(63), version: 5 }, { digest: 7, version: 6 }, { version: 7 }, null, { digest: 'b'.repeat(64), version: 8 },
];
assert.deepEqual(safeVersionRows(rows).map(r => r.version), [1, 8], 'only 64-digit lowercase hex digests are kept, in order');
assert.deepEqual(safeVersionRows(null), [], 'a list that is not a list is empty');

const stream = (chunks, headers = {}) => new Response(new ReadableStream({ start(c) { for (const k of chunks) c.enqueue(k); c.close(); } }), { headers });
assert.equal(await readTextBounded(new Response('hello')), 'hello', 'a short text is read');
assert.equal(await readTextBounded(new Response('é'.repeat(10)), 15), null, 'non-ASCII text is counted in bytes (20 bytes over 15)');
assert.equal(await readTextBounded(new Response('é'.repeat(10)), 20), 'é'.repeat(10), 'and read when it fits');
// no size anywhere: the reader stops at the limit and cancels
let pulled = 0;
const endless = new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(65536)); } }));
assert.equal(await readTextBounded(endless), null, 'an endless text with no size is cut at the limit');
assert.ok(pulled <= COMPARE_MAX_BYTES / 65536 + 3, 'and was not read further: ' + pulled + ' chunks');
assert.equal(await readTextBounded(stream([new TextEncoder().encode('ab')], { 'content-length': String(COMPARE_MAX_BYTES + 1) })), null, 'a declared length over the limit is refused before reading');
console.log('version_safety: ok (bad digests skipped, unknown-size text bounded, bytes counted)');
