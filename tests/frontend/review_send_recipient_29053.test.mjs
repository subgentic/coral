// Task #29053 (the Operator): every Send of review comments says WHICH agent gets them: the comment box's hint, the draft bar and the decision dialog. "the agent" is only the words when no recipient is known.
//   node review_send_recipient_29053.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { recipientNames, recipientWords } = await importUi('artifact_review_drafts_api');
const { createComposer } = await importUi('artifact_comment_composer');
const { draftPanel } = await importUi('artifact_review_drafts_panel');
const HEX = 'a'.repeat(64);

// 1. The words: one, two, three, more than three, none; an agent's name is drawn with its hidden characters written out.
assert.equal(recipientWords(['Frontend Dev']), 'Frontend Dev');
assert.equal(recipientWords(['Builder', 'QA']), 'Builder and QA');
assert.equal(recipientWords(['Builder', 'QA', 'Designer']), 'Builder, QA and Designer');
assert.equal(recipientWords(['Builder', 'QA', 'Designer', 'Reviewer']), 'Builder, QA and 2 more');
for (const none of [[], undefined, null, 'Builder', ['', '   ', 7, null]]) assert.equal(recipientWords(none), 'the agent', `no recipient known (${JSON.stringify(none)}): the plain words`);
assert.deepEqual(recipientNames([' Builder ', '', 3, 'Q\u202eA']), ['Builder', 'Q<U+202E>A'], 'blank and non-text entries are left out; a hidden character is written out');

// 2. The comment box: its hint and its Send button name the agent, and follow the recipients when they load later.
const box = (targets) => {
    const data = { drafts_supported: true, can_write: true, can_send: true, count: 0, targets };
    const st = { server: 'local', hex: HEX, board: 'team', composing: { anchor: { whole: true }, draft: '' }, reviewDrafts: { snapshot: () => ({ pending: false, data }), create: async () => ({}) } };
    const { composer } = createComposer({ st, render() {}, run() {}, ownHex: () => st.hex });
    const form = composer(null, st.composing);
    document.body.append(form);
    return { form, data, hint: () => form.querySelector('.ac-draft-save-hint').textContent, send: () => form.querySelector('.ac-save-send') };
};
const hintFor = name => `Save keeps this comment private until you send it. Send delivers it to ${name} now.`;
assert.equal(box(['Frontend Dev']).hint(), hintFor('Frontend Dev'), 'one recipient is named');
assert.equal(box(['Builder', 'QA']).hint(), hintFor('Builder and QA'), 'two recipients are both named');
assert.equal(box(['Builder', 'QA', 'Designer', 'Reviewer']).hint(), hintFor('Builder, QA and 2 more'), 'a long list is cut short');
assert.equal(box([]).hint(), hintFor('the agent'), 'no recipient known: the plain words');
assert.equal(box(undefined).hint(), hintFor('the agent'), 'an older computer sends no list: the plain words');
const late = box([]);
assert.equal(late.send().title, 'Send this comment to the agent now');
late.data.targets = ['Frontend Dev'];
const ta = late.form.querySelector('textarea'); ta.value = 'Please tighten the intro.'; ta.dispatchEvent(new window.Event('input', { bubbles: true }));
assert.equal(late.hint(), hintFor('Frontend Dev'), 'the hint follows the recipients once they load');
assert.equal(late.send().title, 'Send this comment to Frontend Dev now', 'the Send button says who gets it');
assert.equal(late.send().getAttribute('aria-label'), 'Send comment', 'the button keeps its name');

// 3. The draft bar: "To:" line and the Send comments button name the same agents.
const bar = (targets, count = 2) => {
    const node = document.createElement('div');
    draftPanel({ review: { snapshot: () => ({ pending: null, busy: false, data: { drafts_supported: true, can_write: true, can_send: true, count, drafts: [], targets } }) }, run() {}, refresh() {}, server: 'local', composing: false, bar: node });
    return { to: node.querySelector('.ac-draft-recipients'), send: [...node.querySelectorAll('button')].find(b => b.textContent === 'Send comments') };
};
let b = bar(['Frontend Dev'], 1);
assert.equal(b.to.textContent, 'To: Frontend Dev'); assert.equal(b.send.title, 'Send this comment to Frontend Dev');
b = bar(['Builder', 'QA']);
assert.equal(b.to.textContent, 'To: Builder, QA'); assert.equal(b.send.title, 'Send these 2 comments to Builder and QA');
b = bar(['Builder', 'QA', 'Designer', 'Reviewer']);
assert.equal(b.to.querySelector('summary').textContent, 'To: Builder, QA and 2 more'); assert.equal(b.send.title, 'Send these 2 comments to Builder, QA and 2 more');
b = bar([]);
assert.equal(b.to, null, 'no recipient known: no To line'); assert.equal(b.send.title, 'Send these 2 comments to the agent');
b = bar(['Q\u202eA']);
assert.equal(b.to.textContent.replace(/[\u2066-\u2069\u200e\u200f]/g, ''), 'To: Q<U+202E>A', 'a hidden character in a name is written out in the bar');

// 4. The decision dialog (Approve or Request changes with drafts waiting) names them too.
const { approveRow } = await importUi('artifact_review');
const { hideConfirmModal } = await importUi('confirm_dialog');
const dialogFor = async (targets, count) => {
    const real = globalThis.fetch;
    globalThis.fetch = window.fetch = async (url) => {
        if (String(url).includes('/review-drafts')) return new Response(JSON.stringify({ drafts_supported: true, drafts: [], count, revision: 1, can_write: true, can_send: true, targets }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        return new Response(JSON.stringify({ error: 'not in this test' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    };
    try {
        const message = document.getElementById('confirm-modal-message'); message.textContent = ''; // the last question's words are not this one's
        const going = approveRow('team', { id: HEX, uri: `coral://artifacts/${HEX}`, name: 'Release plan', produced_by: 'Frontend Dev' }).catch(e => e);
        for (let i = 0; i < 5000 && !/draft comment/.test(message.textContent); i++) await new Promise(r => setImmediate(r)); // setImmediate: the page's timers are unref'd in these tests, so a setTimeout wait would let node exit
        const words = message.textContent;
        assert.ok([...document.querySelectorAll('#confirm-modal button')].some(x => x.textContent === 'Back to review'), 'the dialog offers the way back');
        hideConfirmModal(); // what Back to review does (its click is wired by the page's action table, which this test does not load)
        const out = await going; assert.match(String(out?.message), /Decision cancelled/, 'Back to review sends nothing');
        return words;
    } finally { globalThis.fetch = window.fetch = real; }
};
assert.equal(await dialogFor(['Frontend Dev'], 1), 'Send your draft comment to Frontend Dev with this decision as one review message. Going back keeps your drafts.');
assert.equal(await dialogFor(['Builder', 'QA'], 3), 'Send all 3 draft comments to Builder and QA with this decision as one review message. Going back keeps your drafts.');
assert.equal(await dialogFor([], 2), 'Send all 2 draft comments to the agent with this decision as one review message. Going back keeps your drafts.');
console.log('review_send_recipient_29053: ok');
