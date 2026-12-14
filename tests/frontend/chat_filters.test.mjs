import fs from 'node:fs';
import { STATIC } from './helpers/jsdom_env.mjs';
// chat_filters.js: the Inbox chat folders' filters: what is kept, the fields each folder has, the history parameters they become, the chips (#8603).
import assert from 'node:assert/strict';

globalThis.localStorage = { _m: new Map(), getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v) { this._m.set(k, String(v)); }, removeItem(k) { this._m.delete(k); } };
const CF = await import('../../coral-go/pkg/frontend/static/chat_filters.js');

assert.deepEqual(CF.fieldsFor('chats'), ['cli', 'agent', 'tagId', 'dates', 'automated']);
assert.deepEqual(CF.fieldsFor('chats-starred'), ['cli', 'agent', 'tagId', 'dates', 'automated']);
assert.deepEqual(CF.fieldsFor('chats-archived'), ['cli', 'agent', 'tagId', 'dates', 'automated']);
assert.deepEqual(CF.fieldsFor('chats-cli-claude'), ['agent', 'tagId', 'dates', 'automated'], 'a CLI folder has no CLI field');
assert.deepEqual(CF.fieldsFor('chats-tag-7'), ['cli', 'agent', 'dates', 'automated'], 'a tag folder has no tag field');
assert.deepEqual(CF.fieldsFor('chats-group'), ['dates'], 'a board history has dates only');

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; // task #25813: the dates are days of the browser's zone (from, to, tz), the days the Calendar counts
const all = { ...CF.EMPTY, cli: 'codex', agent: 'Frontend Dev', tagId: '7', from: '2026-10-01', to: '2026-10-20' };
assert.deepEqual(CF.toParams('chats', all), { source_types: 'codex', agent_name: 'Frontend Dev', tag_ids: '7', from: '2026-10-01', to: '2026-10-20', tz: TZ });
assert.deepEqual(CF.toParams('chats', CF.EMPTY), {}, 'nothing set sends nothing');
assert.deepEqual(CF.toParams('chats-cli-claude', all), { agent_name: 'Frontend Dev', tag_ids: '7', from: '2026-10-01', to: '2026-10-20', tz: TZ }, 'the folder\'s own CLI is not asked again');
assert.deepEqual(CF.toParams('chats-tag-7', all), { source_types: 'codex', agent_name: 'Frontend Dev', from: '2026-10-01', to: '2026-10-20', tz: TZ }, 'nor its own tag');
assert.deepEqual(CF.toParams('chats-group', all), { from: '2026-10-01', to: '2026-10-20', tz: TZ }, 'a board history takes the dates and nothing else');
assert.deepEqual(CF.toParams('chats', { ...CF.EMPTY, q: 'words' }), {}, 'the search is the caller\'s own, not a parameter here');

assert.deepEqual(CF.clean({ cli: 'vim', agent: 5, tagId: 'x', from: 'soon', to: '2026-13-45' }), CF.EMPTY, 'what is not valid is dropped');
assert.equal(CF.clean({ tagId: '12' }).tagId, '12'); assert.equal(CF.clean({ tagId: '0' }).tagId, '', 'a tag id is a positive number');
assert.deepEqual(CF.clean({ from: '2026-10-20', to: '2026-10-01' }), { ...CF.EMPTY, from: '2026-10-01', to: '2026-10-20' }, 'a reversed range is put the right way round');

CF.setTagNames(new Map([['7', 'Release']]));
// task #25881: the Calendar's day words (cal_days.js) are not loaded at start; until they are, the chip shows the days as they are, and once the first list's Calendar loads them, its words
assert.deepEqual(CF.chips({ ...CF.EMPTY, from: '2026-10-01', to: '2026-10-20' }).map(c => c.label), ['Date: 2026-10-01 to 2026-10-20'], 'chat_filters.js does not load cal_days.js itself');
await (await import('../../coral-go/pkg/frontend/static/import_once.js')).importOnce('./cal_days.js');
assert.deepEqual(CF.chips({ ...CF.EMPTY, q: 'x', cli: 'agy', agent: 'QA', tagId: '7', from: '2026-10-01', to: '2026-10-20' }).map(c => c.label), ['CLI: Antigravity', 'Agent: QA', 'Tag: Release', 'Date: Thu 1 Oct to Tue 20 Oct'], 'the date chip has the Calendar\'s words (task #25813)');
assert.deepEqual(CF.chips({ ...CF.EMPTY, q: 'x' }), [], 'the search box shows the words: no chip of them (#10484)');
assert.deepEqual(CF.chips({ ...CF.EMPTY, from: '2026-10-01' }).map(c => c.label), ['Date: from Thu 1 Oct']);
assert.deepEqual(CF.chips({ ...CF.EMPTY, from: '2026-12-08', to: '2026-12-08' }).map(c => c.label), ['Date: Tue 8 Dec'], 'one day is one date');
assert.deepEqual(CF.chips({ ...CF.EMPTY, to: '2026-10-20' }).map(c => c.label), ['Date: until Tue 20 Oct']);
assert.deepEqual(CF.chips({ ...CF.EMPTY, tagId: '99' }).map(c => c.label), ['Tag: Tag'], 'a tag it does not know reads Tag');
assert.ok(CF.CLIS.some(c => c[0] === 'hermes' && c[1] === 'Hermes'), 'Hermes is in the Inbox\'s CLI list (#12169)');
assert.ok(CF.CLIS.some(c => c[0] === 'opencode' && c[1] === 'OpenCode'), 'and so is OpenCode, which had been left out too');
assert.equal(CF.clean({ ...CF.EMPTY, cli: 'hermes' }).cli, 'hermes', 'and a filter by it is kept');
const CSS = fs.readFileSync(STATIC + 'css/components.css', 'utf8');
assert.ok(CSS.includes('.agent-type-mark[data-mark]::before { content: attr(data-mark); }'), 'one rule draws the letter on a chip that carries one (the folder rows, the picker radios, the provider segments)');
const { markOf } = await import('../../coral-go/pkg/frontend/static/agent_marks.js');
assert.equal(markOf('hermes'), 'H', 'Hermes has its H'); assert.equal(markOf('opencode'), 'O', 'and OpenCode its O'); assert.equal(markOf('claude'), '', 'the others have their own CSS rule');
assert.deepEqual(CF.without({ ...CF.EMPTY, from: '2026-10-01', to: '2026-10-20', cli: 'pi' }, 'dates'), { ...CF.EMPTY, cli: 'pi' }, 'the dates are one chip');
assert.equal(CF.isFiltered({ ...CF.EMPTY, tagId: '7' }), true); assert.equal(CF.isFiltered(CF.EMPTY), false);

CF.saveFilters('chats-starred', { ...CF.EMPTY, cli: 'codex', q: 'not kept' });
assert.deepEqual(CF.loadFilters('chats-starred'), { ...CF.EMPTY, cli: 'codex' }, 'kept for the folder, without the search words');
assert.deepEqual(CF.loadFilters('chats'), CF.EMPTY, 'another folder keeps its own');
CF.saveFilters('chats-starred', CF.EMPTY);
assert.deepEqual(CF.loadFilters('chats-starred'), CF.EMPTY, 'nothing chosen keeps nothing');
console.log('chat_filters: ok');
