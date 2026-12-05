// #13172 (slice 2a): review_counts.js asks each computer's own list for how many files wait, so the badge needs no page read; ask_filter.unreadReviewCount is the full read's number once it has run, else the counted one, else 0.
import assert from 'node:assert/strict';

globalThis.location = new URL('https://hub.test/');
let asked = [], answers = {}, clock = 1e12;
Date.now = () => clock;
globalThis.window = { __coral: {} };
globalThis.document = { getElementById: () => null, querySelector: () => null };
globalThis.fetch = async (url) => {
    const u = new URL(String(url), location.href); asked.push(u.pathname + u.search);
    const m = /^\/api\/remote\/([^/]+)\//.exec(u.pathname), id = m ? m[1] : 'local';
    const a = answers[id];
    if (!a) return Response.json({}, { status: 500 });
    return a.status ? Response.json({ error: 'unknown parameter' }, { status: a.status }) : Response.json({ total: a.total, artifacts: [] });
};
const { state } = await import('../../coral-go/pkg/frontend/static/state.js');
let seq = 0;
const fresh = () => import('../../coral-go/pkg/frontend/static/review_counts.js?run=' + (++seq)); // a new module instance: nothing read yet
let C = await fresh();
const F = await import('../../coral-go/pkg/frontend/static/ask_filter.js');

// before anything is read: unknown, and the badge says 0
assert.equal(C.countedUnread(), null);
F.setReviewCounter(() => C.countedUnread()); // the bridge reads whichever instance is current
assert.equal(F.unreadReviewCount(), 0, 'nothing known: 0');

// this computer alone: one read, the count of its own list's waiting files, none of its pages
state.hub = false; answers.local = { total: 7 };
assert.equal(await C.refreshCounts(), true, 'the number changed (null to 7)');
assert.equal(C.countedUnread(), 7);
assert.equal(asked.length, 1, 'one request');
assert.equal(asked[0], C.COUNT_PATH);
const q = new URL(asked[0], 'http://x').searchParams;
assert.equal(q.get('waiting'), '1'); assert.equal(q.get('muted'), '0'); assert.equal(q.get('versions'), 'newest'); assert.equal(q.get('limit'), '1'); assert.equal(q.get('tag'), 'for review');
assert.equal(F.unreadReviewCount(), 7, 'the badge reads the counted number before the Inbox was ever opened');

// at most once in 30 s
asked = []; clock += 10000;
assert.equal(await C.refreshCounts(), false); assert.equal(asked.length, 0, 'within 30 s: no new read');
clock += 21000; answers.local = { total: 9 };
assert.equal(await C.refreshCounts(), true); assert.equal(C.countedUnread(), 9);

// a hub with computers: each one's count, summed; an offline one is not asked
C = await fresh(); asked = [];
state.hub = true; state.servers = [{ id: 'box-2', status: 'online' }, { id: 'box-3', status: 'offline' }]; answers['box-2'] = { total: 5 };
await C.refreshCounts();
assert.equal(C.countedUnread(), 14, 'this computer 9 + box-2 5');
assert.ok(asked.some(p => p.startsWith('/api/remote/box-2/api/team-artifacts?')), 'box-2 through the proxy');
assert.ok(!asked.some(p => p.includes('box-3')), 'an offline computer is not asked');

// a computer too old to know the words (it refuses them) or that does not answer: unknown, never a wrong number
C = await fresh(); answers['box-2'] = { status: 400 };
await C.refreshCounts();
assert.equal(C.countedUnread(), null, 'one computer refused: the number is not known');
assert.equal(F.unreadReviewCount(), 0, 'and with no full read the badge shows 0, as it always did');

// The authoritative count remains independent of a bounded loaded window.
answers['box-2'] = { total: 1 }; C = await fresh(); await C.refreshCounts();
assert.equal(C.countedUnread(), 10);
F.setReviewCacheReader(() => [1, 2, 3, 4], () => null, () => ({ attentionTotal: null }));
assert.equal(F.unreadReviewCount(), 10, 'the server total wins over four loaded rows');
F.setReviewCacheReader(() => [1, 2, 3, 4], () => null, () => null);
assert.equal(F.unreadReviewCount(), 10, 'before the full read it is the counted number (this computer 9 + box-2 1)');
console.log('review_counts: ok');

C = await fresh(); answers.local = { total: 9 }; answers['box-2'] = { status: 503 };
await C.refreshCounts();
assert.equal(C.countSummary().complete, false);
assert.equal(C.countSummary().knownTotal, 9);
assert.deepEqual(C.countSummary().sources.find(s => s.server === 'box-2'), { server: 'box-2', total: null });
answers['box-2'] = { total: 2.5 }; await C.refreshCounts(true);
assert.equal(C.countedUnread(), null, 'fractional metadata never becomes an authoritative count');

state.hub = false; C = await fresh();
let releaseOld; let countReads = 0;
globalThis.fetch = async () => {
    countReads++;
    if (countReads === 1) return new Promise(resolve => { releaseOld = () => resolve(Response.json({ total: 1 })); });
    return Response.json({ total: 9 });
};
const beforeWrite = C.refreshCounts(true);
await Promise.resolve();
const afterWrite = C.refreshCounts(true);
releaseOld(); await Promise.all([beforeWrite, afterWrite]);
assert.equal(countReads, 2, 'a write during an older count schedules one fresh read after it');
assert.equal(C.countedUnread(), 9, 'the pre-write reply never becomes the final certified count');

// #24543: the background attention pass reads Skills before Inbox is opened.
C = await fresh(); state.hub = false;
const skills = await import('../../coral-go/pkg/frontend/static/needs_skills.js');
let skillReads = 0, releaseSkills;
globalThis.fetch = async url => {
    assert.equal(String(url), '/api/skills?status=pending'); skillReads++;
    return new Promise(resolve => { releaseSkills = () => resolve(Response.json({ skills: [{ id: 'pending-one', name: 'Review me' }] })); });
};
const backgroundSkills = C.refreshSkills();
// Wait for the lazy loader to reach fetch, without imposing an elapsed-time assertion.
while (!releaseSkills) await new Promise(resolve => setImmediate(resolve));
const inboxSkills = skills.loadPendingSkills({ sources: ['local'] });
releaseSkills();
assert.equal(await backgroundSkills, true);
await inboxSkills;
assert.equal(skillReads, 1, 'background and Inbox share an in-flight read');
assert.equal(skills.skillCount(), 1, 'the shared count is ready off-page');
assert.equal(await C.refreshSkills(), false, 'ordinary refresh is throttled');
assert.equal(skillReads, 1);
globalThis.fetch = async () => Response.json({ skills: [] });
assert.equal(await C.refreshSkills(true), true, 'an approval moves the same count');
assert.equal(skills.skillCount(), 0);
