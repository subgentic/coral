// Task #29250: Codex 0.180 asks with request_user_input_async; the chat shows it as a question like request_user_input.
//   node codex_question_async.test.mjs
import assert from 'node:assert/strict';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { chatAgentAdapter } = await importUi('chat_agents');
const codex = chatAgentAdapter('codex');
const questions = [{ question: 'Which?', options: [] }];
for (const name of ['request_user_input', 'request_user_input_async', 'functions.request_user_input_async']) {
    assert.deepEqual(codex.toolView({ name, questions }), { name: 'Question', icon: 'AskUserQuestion', isQuestion: true, questionLabel: 'Question' }, name);
}
assert.equal(codex.toolView({ name: 'request_user_input_async' }).isQuestion, false, 'no questions in the call: not a question card');
console.log('codex_question_async: ok');
