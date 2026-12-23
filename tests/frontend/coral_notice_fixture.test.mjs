// What Coral types into an agent and the dashboard's isCoralNudge (#10125, Security Reviewer's LOW on #10046): the Go side (agent.IsCoralDelivery) and this one keep their own lists of patterns, and both are
// tested against the one fixture, coral-go/internal/agent/testdata/coral_deliveries.json, so a new notice wording added there fails whichever side does not know it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'local' });
const { isCoralNudge } = await importUi('pending_messages');
const { splitDeliveryLines } = await importUi('chat_team_instructions');
const { unwrapPastedContent } = await importUi('pasted_content');
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../coral-go/internal/agent/testdata/coral_deliveries.json');
const cases = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.ok(cases.notices.length > 10 && cases.not_notices.length > 5, 'the fixture has its cases');
// the chat reads a turn the way chat_messages.js does: a paste's tags taken off first
const nudge = text => isCoralNudge(unwrapPastedContent(text));
for (const text of cases.notices) assert.equal(nudge(text), true, `a notice: ${JSON.stringify(text)}`);
for (const text of cases.not_notices) assert.equal(nudge(text), false, `not a notice: ${JSON.stringify(text)}`);
// a nudge with the person's own lines after it is theirs (#19534): not a notice, and the split gives their lines
for (const c of cases.mixed) { const m = splitDeliveryLines(unwrapPastedContent(c.text)); assert.ok(m, `split: ${JSON.stringify(c.text)}`); assert.equal(m.typed, c.typed); assert.ok(!isCoralNudge(m.typed), `their lines are not a notice: ${JSON.stringify(c.typed)}`); }
// a turn that is only notice lines, or notice lines then a notice with a body, is all Coral's: no split (#28728)
for (const text of cases.notices) assert.equal(splitDeliveryLines(unwrapPastedContent(text)) === null || isCoralNudge(splitDeliveryLines(unwrapPastedContent(text)).typed), true, `kept whole: ${JSON.stringify(text)}`);
console.log(`coral_notice_fixture: ok (${cases.notices.length} notices, ${cases.not_notices.length} not)`);
