// Task #25983: "Use ~/Coral/<name> instead" on a team for ANOTHER computer fills the field with ~/Coral/<name>, unexpanded and still that computer's, never the Hub's own home folder.
//   node team_remote_folder.test.mjs
import assert from 'node:assert';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

const dom = installDom({ mode: 'cloud' }), doc = dom.window.document;
const field = (id, tag = 'input') => doc.getElementById(id) || doc.body.appendChild(Object.assign(doc.createElement(tag), { id }));
const dir = field('launch-team-dir'), name = field('team-board-name');
dir.dataset.coralRoot = '/Users/hubowner';
const { useNewFolder } = await importUi('team_folder_choice');
const { usesSuggestion } = await importUi('team_form');

// This computer: the Hub's own home folder, as before.
name.value = 'harbor-crew'; delete dir.dataset.dirServer;
useNewFolder();
assert.equal(dir.value, '/Users/hubowner/Coral/harbor-crew');

// Another computer (the field is marked with its server): ~ stays, so it means that computer's home when it launches.
dir.dataset.dirServer = 'studio-two'; dir.value = '/work/picked';
useNewFolder();
assert.equal(dir.value, '~/Coral/harbor-crew', 'the Hub home must not be typed into another computer');
assert.equal(dir.dataset.dirServer, 'studio-two', 'the field stays that computer\'s');
assert.equal(dir.dataset.whereMode, 'new');
assert.ok(usesSuggestion(dir), 'create_dir is asked for the suggested folder');

// No name yet: the base folder.
name.value = ''; dir.value = '/work/picked';
useNewFolder();
assert.equal(dir.value, '~/Coral');
console.log('team_remote_folder: ok');
