// The Hub's pinned Coral version in the account menu (task #25573): only a plain version is ever drawn.
import assert from 'node:assert/strict';
import { pinnedVersionLabel } from '../../coral-go/pkg/frontend/static/account_pinned.js';

assert.equal(pinnedVersionLabel({ coral_pinned: '2.1.36' }), 'Coral v2.1.36 (Hub)');
assert.equal(pinnedVersionLabel({ coral_pinned: '2.1.40-rc12' }), 'Coral v2.1.40-rc12 (Hub)');
for (const bad of [undefined, null, '', 2.1, {}, [], '2.1.36<script>', '99999.1.1', '2.1', 'v2.1.36', '2.1.36 ', '2.1.36-beta', '2.1.36-rc', '2.1.36\n<b>', '2.1.36-rc1234'])
    assert.equal(pinnedVersionLabel({ coral_pinned: bad }), '', JSON.stringify(bad));
for (const d of [null, undefined, 'x', [], {}]) assert.equal(pinnedVersionLabel(d), '');
console.log('account_pinned_version: ok');
