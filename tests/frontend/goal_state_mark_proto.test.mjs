// #15946 kept through the #16422 merge: a Hub-supplied goal state of 'constructor' or '__proto__' is an unknown state (idle), not a function on the prototype;
// the phone Goals list's goalStateMark and the State column both draw it without throwing.
//   node goal_state_mark_proto.test.mjs
import assert from 'node:assert';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { stateTone, stateWord } = await importUi('goal_words');
const { rowOf } = await importUi('inbox_row');
for (const state of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const g = { id: 1, title: 'g', state, rollup: {} };
    assert.equal(stateTone(g), 'neutral', `${state} stays neutral`);
    assert.doesNotThrow(() => rowOf({ kind: 'goal', key: state, title: 'g', status: { text: stateWord(g), tone: stateTone(g) } }), `shared row (${state})`);
}
assert.equal(stateTone({ state: 'Done' }), 'green', 'case-insensitive known state');
console.log('goal_state_mark_proto: ok');
