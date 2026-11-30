// A goal or task in a row's context line is only its number: "#345" and "task #22493", never a title (task #22609, the Operator: "only show the goal and task number nothing else").
// The whole title stays in the link's hover text and accessible name. Built once in the row library's context renderer (inbox_row.js segNode); this census (1) draws a context with long titles
// and checks the words, the hover text and the accessible name, (2) fails when a module that draws rows with the library draws its own goal or task link with a title in its text. jsdom, no browser: node context_numbers_census.test.mjs.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../coral-go/pkg/frontend/static');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://127.0.0.1:8420/' });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'CustomEvent', 'localStorage', 'sessionStorage', 'getComputedStyle', 'CSS', 'location', 'history']) if (!(k in globalThis) || k === 'navigator') Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
const { parts } = await import(pathToFileURL(path.join(dir, 'inbox_row.js')).href);

const GOAL = 'v2.1.23 new-UI release fixes (rc7 onward) '.repeat(3).trim(), TASK = 'Artifacts view: fix the star and the select box '.repeat(3).trim();
for (const via of ['run', 'href']) {
    const o = via === 'run' ? { run() {} } : { href: '/inbox/tasks/team/1' };
    const line = parts.contextLine([{ agent: { name: 'Orchestrator' } }, { goal: { id: 345, title: GOAL, ...o } }, { task: { id: 22493, title: TASK, ...o } }]);
    const links = [...line.querySelectorAll('.ir-link')];
    assert.equal(links.length, 2, `${via}: a goal link and a task link`);
    assert.deepEqual(links.map(a => a.textContent.trim()), ['#345', 'task #22493'], `${via}: only the numbers are shown`);
    assert.deepEqual(links.map(a => a.title), [`#345 ${GOAL}`, `task #22493 ${TASK}`], `${via}: the whole name is the hover text`);
    assert.deepEqual(links.map(a => a.getAttribute('aria-label')), [`#345 ${GOAL}`, `task #22493 ${TASK}`], `${via}: and the accessible name`);
    assert.ok(!line.textContent.includes('release') && !line.textContent.includes('Artifacts view'), `${via}: no title in the line: ${line.textContent}`);
    assert.match(line.textContent, /^Orchestrator · #345 · task #22493$/, `${via}: the asker, the goal and the task on one line`);
}

// A module that draws rows with the row library must not draw its own goal or task link with a title as its text: it hands { goal } / { task } to the context renderer.
const users = fs.readdirSync(dir).filter(f => f.endsWith('.js') && /'\.\/inbox_row\.js'/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
assert.ok(users.length >= 8, 'the census sees the library users: ' + users.join(', '));
const OWN = /(?:DT\.link|linkOr|\blink)\(\s*[^)\n]*?(?:goal_?[tT]itle|task_?[tT]itle|goalTitleOf|\.title\b)/;
const bad = [];
for (const f of users) fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l, i) => { if (/goal|task/i.test(l) && OWN.test(l) && !/\/\/ census-ok/.test(l)) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 140)}`); });
assert.deepEqual(bad, [], 'a goal or task link with a title in its text, drawn outside the row library context renderer (move it onto { goal } / { task }, or mark a line that is not a context line with // census-ok):\n' + bad.join('\n'));
console.log('context_numbers_census: ok (' + users.length + ' modules)');
