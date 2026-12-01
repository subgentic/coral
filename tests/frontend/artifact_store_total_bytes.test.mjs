// Task #23438 (QA2's SHOULD on task #23427): the 1 MB total of kept preview data counts bytes, not string length, so non-ASCII data takes its real share.
import assert from 'node:assert/strict';
const m = new Map(); // the page's own storage, as a browser has it
globalThis.localStorage = { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: k => { m.delete(k); }, key: i => [...m.keys()][i] ?? null, get length() { return m.size; } };
const { applyStoreChange, readStore, STORE_TOTAL_BYTES } = await import('../../coral-go/pkg/frontend/static/artifact_scripts.js');
const hex = i => i.toString(16).padStart(64, '0');
// 3-byte characters: 80,000 of them are 240,000 bytes (under the 256 KB per-file cap) but only 80,000 string units
const value = '€'.repeat(80000);
for (let i = 1; i <= 6; i++) assert.equal(applyStoreChange(hex(i), { op: 'set', key: 'k', value }), true, 'file ' + i + ' is kept');
const kept = [1, 2, 3, 4, 5, 6].filter(i => readStore(hex(i)).k === value);
assert.ok(kept.length * 240000 <= STORE_TOTAL_BYTES, 'the files kept fit 1 MB in bytes: ' + kept.length);
assert.ok(kept.length <= 4 && kept.includes(6) && !kept.includes(1), 'the oldest went first: ' + JSON.stringify(kept));
console.log('artifact_store_total_bytes: ok (non-ASCII data is counted in bytes)');
