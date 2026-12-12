// Task #25986: on a computer this hub is not approved at, the comment box says WHY Send is off (approve this hub there), not only "not available here". An approved or own computer keeps the plain words.
//   node composer_unapproved_send.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { state } = await importUi('state');
const { createComposer } = await importUi('artifact_comment_composer');
state.hub = true;
const make = (server) => {
    const st = { server, hex: 'a'.repeat(64), board: 'team', composing: { anchor: { whole: true }, draft: '' }, reviewDrafts: { snapshot: () => ({ pending: false, data: { drafts_supported: true, can_write: true, can_send: false, count: 1 } }), create: async () => ({}) } };
    const { composer } = createComposer({ st, render() {}, run() {}, ownHex: () => st.hex });
    const box = composer(null, st.composing);
    document.body.append(box);
    return box.querySelector('.ac-composer-send-reason');
};
state.servers = [{ id: 'srv1', label: 'Studio One', status: 'online', owner_stamp: false, transport: 'url' }, { id: 'srv2', label: 'Studio Two', status: 'online', owner_stamp: true }];
assert.match(make('srv1').textContent, /This hub is not approved on this computer yet, so Send is off: in Settings > Computers, open it and press Approve through this hub\. You can save a draft\./);
assert.equal(make('srv2').textContent, 'Sending is not available here. You can save a draft.', 'an approved computer: the plain words');
assert.equal(make('local').textContent, 'Sending is not available here. You can save a draft.', "this computer's own: the plain words");
console.log('composer_unapproved_send: ok');
