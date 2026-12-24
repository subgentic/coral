// Task #29053: artifact comment composer, draft bar, and send-drafts confirmation name the recipient agent(s)
// for single target, multiple targets, dynamic target refresh, and empty-target fallback.
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
globalThis.matchMedia = window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const { formatReviewTargets, reviewRecipientLabel } = await importUi('artifact_review_drafts_api');
const { createComposer } = await importUi('artifact_comment_composer');
const { draftPanel } = await importUi('artifact_review_drafts_panel');

// 1. Pure target formatting & hidden/bidi marking
assert.deepEqual(formatReviewTargets(['Builder']), ['Builder']);
assert.deepEqual(formatReviewTargets([' Builder ', '', '   ', null, 'QA Reviewer 2']), ['Builder', 'QA Reviewer 2']);
assert.equal(reviewRecipientLabel(['Builder']), 'Builder');
assert.equal(reviewRecipientLabel(['Builder', 'QA Reviewer 2']), 'Builder, QA Reviewer 2');
assert.equal(reviewRecipientLabel([]), 'the agent');
assert.equal(reviewRecipientLabel(undefined), 'the agent');
assert.equal(reviewRecipientLabel(['   ']), 'the agent');
assert.ok(reviewRecipientLabel(['Bad\u202EName']).includes('U+202E'), 'hidden/bidi characters in agent names are visibly marked');

// 2. Composer hint: single target, multiple targets, empty fallback, and dynamic update via syncButtons
function mountComposer(initialData) {
    let data = initialData;
    const review = {
        snapshot: () => ({ data, busy: false, pending: null }),
        create: async () => {},
        send: async () => ({ status: 'sent' }),
    };
    const st = {
        hex: 'a'.repeat(64),
        server: '',
        board: 'team-1',
        error: '',
        composing: { anchor: { whole: true } },
        reviewDrafts: review,
    };
    const { composer } = createComposer({ st, render() {}, run: async fn => fn(), ownHex: () => st.hex });
    const form = composer();
    return { form, setData: next => { data = next; } };
}

{
    const { form } = mountComposer({ drafts_supported: true, can_write: true, can_send: true, count: 0, targets: ['Frontend Dev'] });
    assert.equal(
        form.querySelector('.ac-draft-save-hint').textContent,
        'Save keeps this comment private until you send it. Send delivers it to Frontend Dev now.',
    );
}
{
    const { form } = mountComposer({ drafts_supported: true, can_write: true, can_send: true, count: 0, targets: ['Frontend Dev', 'QA Reviewer 2'] });
    assert.equal(
        form.querySelector('.ac-draft-save-hint').textContent,
        'Save keeps this comment private until you send it. Send delivers it to Frontend Dev, QA Reviewer 2 now.',
    );
}
{
    const { form, setData } = mountComposer({ drafts_supported: true, can_write: true, can_send: true, count: 0, targets: [] });
    assert.equal(
        form.querySelector('.ac-draft-save-hint').textContent,
        'Save keeps this comment private until you send it. Send delivers it to the agent now.',
        'empty targets fall back to the agent',
    );
    // Simulate targets arriving later and syncButtons running on input
    setData({ drafts_supported: true, can_write: true, can_send: true, count: 0, targets: ['Lead Developer'] });
    const ta = form.querySelector('textarea');
    ta.value = 'Please clarify section 2.';
    ta.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(
        form.querySelector('.ac-draft-save-hint').textContent,
        'Save keeps this comment private until you send it. Send delivers it to Lead Developer now.',
        'composer hint refreshes dynamically in syncButtons when targets update',
    );
}

// 3. Draft panel recipient line: single, multiple, >3 summary, empty with can_send=true, empty with can_send=false
function mountDraftBar(data) {
    const bar = document.createElement('div');
    const review = { snapshot: () => ({ data, busy: false, pending: null }), send: async () => ({ status: 'sent' }) };
    draftPanel({ review, run: async fn => fn(), refresh() {}, server: '', composing: false, bar });
    return bar;
}

assert.equal(
    mountDraftBar({ drafts_supported: true, can_write: true, can_send: true, count: 1, drafts: [], targets: ['Builder'] }).querySelector('.ac-draft-recipients')?.textContent,
    'To: Builder',
);
assert.equal(
    mountDraftBar({ drafts_supported: true, can_write: true, can_send: true, count: 2, drafts: [], targets: ['Builder', 'QA'] }).querySelector('.ac-draft-recipients')?.textContent,
    'To: Builder, QA',
);
assert.equal(
    mountDraftBar({ drafts_supported: true, can_write: true, can_send: true, count: 2, drafts: [], targets: ['Builder', 'QA', 'Designer', 'Reviewer'] }).querySelector('.ac-draft-recipients summary')?.textContent,
    'To: Builder, QA and 2 more',
);
assert.equal(
    mountDraftBar({ drafts_supported: true, can_write: true, can_send: true, count: 1, drafts: [], targets: [] }).querySelector('.ac-draft-recipients')?.textContent,
    'To: the agent',
    'empty targets with can_send=true falls back to To: the agent',
);
assert.equal(
    mountDraftBar({ drafts_supported: true, can_write: true, can_send: false, reason: 'no_uploader', count: 1, drafts: [], targets: [] }).querySelector('.ac-draft-recipients'),
    null,
    'when sending is disabled with empty targets, refusal text explains why without a misleading To: line',
);

console.log('artifact_review_recipients: ok');
