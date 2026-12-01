// Team files' bulk actions take turns (task #23523, after task #23510): a Tag that throws still ends its turn, so a later Remove from review runs;
// and a bulk press made while another one is running waits for it and then runs, never silently lost.
// Run: node team_artifacts_bulk_turns.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const hex = 'c'.repeat(64);
const artifacts = [{ id: hex, name: 'plan.txt', uri: `coral://artifacts/${hex}`, media_type: 'text/plain', source: 'upload', tags: ['for review'] }];
globalThis.fetch = window.fetch = async (url) => {
    if (String(url).endsWith('/kept')) return { ok: true, json: async () => ({ kept: [] }) };
    return { ok: true, status: 200, json: async () => ({ project: 'test', artifacts, has_more: false }) };
};
// the tag and review modules are stand-ins: the Tag can throw, and a review change can be held
const realTags = await importUi('artifact_tags');
let tagMode = 'throw'; const tagCalls = [], reviewCalls = []; let hold = null;
const tags = { ...realTags, bulkTag: async (project, files, word, adding) => { tagCalls.push({ word, adding }); if (tagMode === 'throw') throw new Error('broken'); return { ok: new Map(files.map(f => [f.hex, [...(f.tags || []), word]])), failed: 0 }; } };
const review = {
    reviewKey: (project, h) => JSON.stringify([project, h]),
    askReviewQuestion: async () => '',
    changeMany: async (files, { remove }) => { reviewCalls.push(remove ? 'remove' : 'send'); if (hold) await hold.promise; return { ok: new Map(files.map(f => [JSON.stringify([f.project, f.hex]), remove ? [] : ['for review']])), failed: 0, why: '' }; },
};
const { registerBundled } = await importUi('import_once');
registerBundled({ 'artifact_tags.js': tags, 'artifact_send_review.js': review });
process.on('unhandledRejection', () => {}); // the base let the Tag's throw escape its press; that is not what is measured here

const { showArtifacts } = await importUi('team_artifacts_page');
const view = document.createElement('div'); document.body.append(view);
await showArtifacts(view, 'test', {});
const until = async (f, ms = 2000) => { for (let i = 0; i < ms / 10 && !f(); i++) await new Promise(r => setTimeout(r, 10)); return f(); };
assert.ok(await until(() => view.querySelector('.ir-row[data-key] [data-ir-ctl=select]')), 'the file is listed');
const select = () => { const cb = view.querySelector('.ir-row[data-key] [data-ir-ctl=select]'); if (!cb.checked) { cb.checked = true; cb.dispatchEvent(new window.Event('change', { bubbles: true })); } };
const action = label => [...view.querySelectorAll('.dt-bar-action')].find(b => b.textContent === label);
const tagWith = async word => { action('Tag').click(); assert.ok(await until(() => view.querySelector('.dt-bar-choice')), 'the Tag step asks for a word'); const c = view.querySelector('.dt-bar-choice'); c.value = word; c.dispatchEvent(new window.Event('change', { bubbles: true })); view.querySelector('.dt-bar-apply').click(); };

// 1. A Tag that throws ends its turn: Remove from review, pressed after it, runs
select(); assert.ok(await until(() => action('Tag')), 'the bar offers Tag');
await tagWith('draft');
assert.ok(await until(() => tagCalls.length === 1), 'the Tag ran');
await until(() => !view.querySelector('.dt-bar-step'), 300); view.querySelector('.dt-bar-keep')?.click(); // the base left its Tag step open after the throw: put it away, as a person would
select(); assert.ok(await until(() => action('Remove from review') && !action('Remove from review').disabled), 'Remove from review is offered');
action('Remove from review').click();
assert.ok(await until(() => reviewCalls.length === 1), `after a Tag that threw, Remove from review still runs (calls: ${JSON.stringify(reviewCalls)})`);
assert.equal(reviewCalls[0], 'remove');

// 2. A bulk press made while another runs waits for it, then runs: Send for review is held, Tag is pressed meanwhile
tagMode = 'ok'; let release; hold = { promise: new Promise(r => { release = r; }) };
select(); assert.ok(await until(() => action('Send for review') && !action('Send for review').disabled), 'Send for review is offered');
action('Send for review').click();
assert.ok(await until(() => reviewCalls.length === 2), 'the send started');
select(); await tagWith('final');
await new Promise(r => setTimeout(r, 100));
assert.equal(tagCalls.length, 1, 'the Tag waits while the send runs');
release();
assert.ok(await until(() => tagCalls.length === 2), 'the Tag pressed during the send runs once the send is done, not dropped');
assert.deepEqual(tagCalls[1], { word: 'final', adding: true });
console.log('team_artifacts_bulk_turns: ok');
process.exit(0);
