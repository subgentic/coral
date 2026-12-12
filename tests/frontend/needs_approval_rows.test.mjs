// Task #25971: a computer this hub is not approved on refuses the person-only reads with operator_only. Needs you says so in one plain row per computer, never silently empty:
// "<computer>: its items are hidden until this hub is approved there. Approve this hub on <computer> to see them." A grantee's owner_only gets no row, an approved computer
// (a good read, even an empty one) gets none, and a computer with nothing refused gets none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { installDom, importUi } from './helpers/jsdom_env.mjs';
installDom({ mode: 'local' });
const N = await importUi('needs_incomplete'), R = await importUi('needs_refused'), { state } = await importUi('state');
const settle = async () => { for (let i = 0; i < 3; i++) { N.incompleteNote(); R.approvalRows(); await new Promise(r => setTimeout(r, 30)); } };
const refused = code => Response.json({ code }, { status: 403 });
const texts = () => R.approvalRows().map(r => r.textContent);

test('an unapproved computer gets one row that names it and says what to do', async () => {
    state.hub = true; state.servers = [{ id: 'b-1', label: 'Build box', status: 'online' }];
    N.readOutcome('questions', 'b-1', false, refused('operator_only'));
    N.readOutcome('proposals', 'b-1', false, refused('operator_only'));
    await settle();
    const rows = R.approvalRows();
    assert.equal(rows.length, 1, 'one row per computer, not one per kind');
    assert.match(rows[0].textContent, /^Build box: its items are hidden until this hub is approved there\. Approve this hub on Build box to see them\./);
    assert.match(rows[0].textContent, /Settings > Computers/);
    assert.ok(rows[0].querySelector('button'), 'a button to the steps');
});
test('a grantee\'s owner_only refusal, and a failed read, get no row', async () => {
    N.readOutcome('questions', 'b-1', true); N.readOutcome('proposals', 'b-1', true);
    state.servers = [{ id: 'g-1', label: 'Shared', status: 'online' }, { id: 'f-1', label: 'Down', status: 'online' }];
    N.readOutcome('questions', 'g-1', false, refused('owner_only'));
    N.readOutcome('questions', 'f-1', false);
    await settle();
    assert.deepEqual(texts(), []);
    N.readOutcome('questions', 'g-1', true); N.readOutcome('questions', 'f-1', true);
});
test('an approved computer lists its items and has no row; a computer with nothing has none', async () => {
    N.readOutcome('questions', 'b-1', false, refused('operator_only'));
    await settle();
    assert.equal(texts().length, 1);
    N.readOutcome('questions', 'b-1', true); // approved now: the read is a 200 (an empty list too)
    await settle();
    assert.deepEqual(texts(), []);
    assert.deepEqual(R.approvalRows(), [], 'no gaps at all, no rows');
});
test('the row\'s button opens the steps and a computer\'s label is cleaned', async () => {
    state.servers = [{ id: 'o-1', label: 'Odd\u202e box', status: 'online' }];
    N.readOutcome('questions', 'o-1', false, refused('operator_only'));
    await settle();
    let opened = 0;
    window.showSettingsModal = () => { opened++; };
    const [row] = R.approvalRows();
    assert.match(row.textContent, /^Odd box: /);
    row.querySelector('button').click();
    assert.equal(opened, 1);
    N.readOutcome('questions', 'o-1', true);
});
