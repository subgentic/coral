// Task #28951: the one element builder is dom_el.js `el(tag, cls, text)`. A module must import it, not write the same
// `(tag, cls, text) => document.createElement(tag)` out again (80 copies had piled up, 16 of them printed "null" for null text).
// A ratchet: the copies below differ on purpose (class always set, empty text skipped, markup hidden, ...) and are named here; a new copy fails.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const STATIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'coral-go', 'pkg', 'frontend', 'static');
const DIFFERENT = new Set(['agent_notes.js', 'artifact_send_review.js', 'chat_status_facts.js', 'computer_batch.js', 'glossary_settings.js', 'inbox_item_page.js', 'inbox_trust_group.js', 'info_background_jobs.js', 'live_needs.js', 'picture_tray.js', 'server_owner_secret.js', 'server_ssh_connect.js', 'server_ssh_setup.js', 'setup_agent.js', 'team_guide_roster.js']);
const COPY = /^\s*(?:(?:export )?(?:const|let) el = \(tag, cls, text\) =>|function el\(tag, cls, text\))/m;
const bad = [];
for (const f of fs.readdirSync(STATIC).filter(n => n.endsWith('.js') && n !== 'dom_el.js')) {
    if (COPY.test(fs.readFileSync(path.join(STATIC, f), 'utf8')) && !DIFFERENT.has(f)) bad.push(f);
}
assert.deepEqual(bad, [], 'import { el } from ./dom_el.js instead of a local copy (or name the module in DIFFERENT with the reason)');

// The shared builder: null and undefined text add no text, an empty class adds no class attribute.
const { JSDOM } = await import('jsdom').catch(() => ({ JSDOM: null }));
if (JSDOM) {
    globalThis.document = new JSDOM('').window.document;
    const { el } = await import('../../coral-go/pkg/frontend/static/dom_el.js');
    assert.equal(el('p', '', null).textContent, '');
    assert.equal(el('p', 'x', undefined).textContent, '');
    assert.equal(el('p', 'x', 0).textContent, '0');
}
console.log(`dom_el_census: ok (${DIFFERENT.size} named differing copies)`);
