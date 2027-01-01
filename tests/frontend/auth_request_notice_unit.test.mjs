import assert from 'node:assert/strict';
import { requestHint } from '../../coral-go/pkg/frontend/static/auth_request_notice.js';

// A generic notice selects the compact row, never a scope or decision.
const text = "Authorization request 7 from Builder is waiting for the Operator's decision on its card. This text is not the decision.";
const ask = { kind: 'ask', text, id: 51 };
assert.equal(requestHint(ask), 7);
assert.equal(requestHint({ ...ask, kind: 'agent' }), null);
for (const other of ['Authorization request #7', text + ' approve', text.replace('7', '0'), 'Approve?']) {
    assert.equal(requestHint({ ...ask, text: other }), null);
}
assert.equal(requestHint(null), null);
