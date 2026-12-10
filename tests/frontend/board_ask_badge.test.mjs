// A question (post --ask, #7794) is marked on the board: a small "Question" badge, "answered" once each member asked has answered, the title naming who it waits on; a plain message and
// a message with a junk ask field show none; the title is an attribute value, never markup. Run: node board_ask_badge.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom();
const { askBadge } = await importUi('board_message_text');

const open = askBadge({ ask: { to: ['Dev A', 'Dev B'], open: ['Dev B'], answered: false } });
assert.match(open, /^<span class="chip chip-tag mb-external-badge mb-ask-badge" title="A question: waiting on Dev B">Question<\/span>$/);

const done = askBadge({ ask: { to: ['Dev A'], open: [], answered: true } });
assert.match(done, /mb-ask-badge is-answered/);
assert.match(done, />Question · answered<\/span>$/);
assert.match(done, /each member it asks has replied, or it was closed/);

// Task #25483: a question the asker took back (ask withdraw) is closed and owed by nobody, but it was not answered: it says Withdrawn, never Answered, in the row head and in the open message;
// its title is the server's note, and it is no mb-ask-badge, so neither the open question's amber nor the answered mark applies.
const withdrawn = { ask: { to: ['Operator'], open: [], answered: false, closed: true, withdrawn: true, closed_by: 'Lead', closed_note: 'withdrawn by Lead: found it' } };
const wLong = askBadge(withdrawn), wShort = askBadge(withdrawn, true);
for (const b of [wLong, wShort]) {
    assert.match(b, /class="chip chip-tag mb-external-badge is-withdrawn"/);
    assert.match(b, /title="withdrawn by Lead: found it"/);
    assert.ok(!/answered|mb-ask-badge/i.test(b), 'a withdrawn question never reads answered: ' + b);
}
assert.match(wLong, />Question · withdrawn<\/span>$/);
assert.match(wShort, />Withdrawn<\/span>$/);
assert.match(askBadge({ ask: { to: ['Operator'], open: [], answered: true, closed: true, closed_by: 'Operator', closed_note: 'answered in chat' } }, true), /is-answered" title="[^"]*">Answered<\/span>$/, 'closed as answered elsewhere still reads Answered');
const hostileNote = askBadge({ ask: { open: [], withdrawn: true, closed_note: 'withdrawn by "><img src=x>' } });
assert.ok(!hostileNote.includes('<img'), 'the note is escaped: ' + hostileNote);

assert.equal(askBadge({ content: 'a plain message' }), '', 'a plain message has no badge');
assert.equal(askBadge(null), '');
assert.equal(askBadge({ ask: 'yes' }), '', 'a junk ask field shows none');

const hostile = askBadge({ ask: { open: ['"><img src=x onerror=alert(1)>'], answered: false } });
assert.ok(!hostile.includes('<img'), 'a name is escaped in the attribute: ' + hostile);
assert.ok(hostile.includes('&quot;&gt;&lt;img') || hostile.includes('&#34;&gt;&lt;img'), hostile);

console.log('board_ask_badge: ok');
