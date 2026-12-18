#!/usr/bin/env node
// Drive mock agents on an isolated test server (#27255, goal #457). Command and library; no live agent is ever started.
//
//   node coral_mock.mjs up [--agents 2] [--board demo] [--bin <dir of a -tags dev build>] [--replies f] [--dialogs f] [--env K=V]...
//     -> {"run":"<temp dir>","base_url":"http://127.0.0.1:<port>","agents":[{"name":"a1","session_name":"...","session_id":"..."}]}
//   node coral_mock.mjs push --run <dir> [--agent a1] <verb> [...] [--after 2s]
//     say --text <t> | --file <f>          user --text <t>
//     tool --command <c> [--name Bash] [--output <o>] [--error] [--delay 500ms]
//     busy [30s]    idle    ask question|question-text|permission|dialog <name>
//     say --sample code|wide-code|table|image|mermaid|long     stream [--sample long] [--chunk 400] [--every 100ms]     burst [--count 20] [--over 2s]
//   library only (a browser suite hands over its CDP evaluate function or client): jumpRecorder(ev), focusCheck(ev), shot(client, width, name)
//     artifact --file x.png      board post --text <t> | board task --title <t> [--assignee a1] | board reminder --id <task> | board delete --id <message>
//   node coral_mock.mjs down --run <dir>
//
// up: its own CORAL_DATA_DIR, HOME and tmux socket under the run folder, --cloud-url off, --no-browser, telemetry off, every agent CLI the mock or a stub (helpers/test_server.mjs, #4354).
// push: through the files the mock reads (cmd/mock-agent/control.go); each prints {"id": ...}.
// down: stops only the processes recorded in the run folder, and removes only a folder that carries its marker.
import { execFileSync, spawnSync } from './helpers/child_process.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STUB_MARKER_NAME, cleanedEnv, writeStubs, seedCliPaths, serverEnvFor, spawnCoral, waitBound, verifyCliPaths } from './helpers/test_server.mjs';
import { profileEnv } from './sandbox_profile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { sqliteExec, sqliteText } = createRequire(import.meta.url)('./helpers/sqlite.js');
const goDir = path.resolve(here, '../../coral-go');
const EXE = process.platform === 'win32' ? '.exe' : '';
const MARKER = '.coral-mock-run';
const PREFIX = 'coral-mock-';
const PACKAGES = ['./cmd/coral', './cmd/coral-board', './cmd/coral-agent', './cmd/coral-hook-agentic-state', './cmd/coral-hook-session-start', './cmd/coral-hook-message-check', './cmd/coral-hook-task-sync', './cmd/mock-agent'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function build(run) {
  const sync = spawnSync('bash', [path.resolve(goDir, '../tools/sync-agent-docs.sh')], { stdio: ['ignore', 2, 2] });
  if (sync.status !== 0) throw new Error('sync-agent-docs.sh failed');
  const bin = path.join(run, 'bin') + path.sep;
  execFileSync('go', ['build', '-tags', 'dev', '-o', bin, ...PACKAGES], { cwd: goDir, stdio: ['ignore', 2, 2] });
  return bin;
}

/** Starts a server with `agents` ready mock agents. bin: a folder that already holds a -tags dev build of coral, its tools and mock-agent. */
export async function up({ agents = 1, board = '', bin = '', replies = '', dialogs = '', env = {} } = {}) {
  const run = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), PREFIX));
  fs.writeFileSync(path.join(run, MARKER), 'made by coral_mock.mjs; down removes this folder\n');
  const state = { run, base_url: '', pid: 0, board, agents: [] };
  const save = () => fs.writeFileSync(path.join(run, 'state.json'), JSON.stringify(state, null, 2) + '\n');
  save();
  try {
    const dir = bin ? path.resolve(bin) : build(run);
    const program = name => path.join(dir, name + EXE);
    for (const d of ['data', 'home', 'ctl', 'work', 'codex']) fs.mkdirSync(path.join(run, d));
    const data = path.join(run, 'data'), mockAgent = program('mock-agent');
    const stubBin = path.join(run, 'stub-bin'), stubReady = path.join(run, 'stub-ready');
    writeStubs(stubBin, stubReady, path.join(run, STUB_MARKER_NAME)); // the marker is REAL_CLI_WAS_CALLED (helpers/test_server.mjs)
    const password = path.join(run, 'initial-password'); // so the first-run "Set a password" prompt never covers a page
    fs.writeFileSync(password, crypto.randomBytes(18).toString('base64url') + '\n', { mode: 0o600 });
    const serverEnv = serverEnvFor({
      ...cleanedEnv(), ...profileEnv(path.join(run, 'home')), CODEX_HOME: path.join(run, 'codex'), CORAL_DATA_DIR: data, CORAL_INITIAL_PASSWORD_FILE: password,
      CORAL_TELEMETRY_DISABLED: '1', CORAL_NO_DEMO_SEED: '1', CORAL_NO_WELCOME: '1', ...env,
      MOCK_AGENT_READY: '1', MOCK_AGENT_CONTROL_DIR: path.join(run, 'ctl'),
      ...(replies ? { MOCK_AGENT_REPLIES: path.resolve(replies) } : {}), ...(dialogs ? { MOCK_AGENT_DIALOGS: path.resolve(dialogs) } : {}),
    }, stubBin);
    const port = await freePort(), log = path.join(run, 'coral.log');
    const seeded = seedCliPaths(data, mockAgent);
    const coral = spawnCoral(program('coral'), { data, port, env: serverEnv, log, extra: ['--strict-local-auth=false'], detached: process.platform !== 'win32' });
    let exit = null;
    coral.on('exit', (code, sig) => { exit = `exit code ${code} signal ${sig}`; });
    coral.on('error', e => { exit = e.message; });
    coral.unref();
    state.pid = coral.pid;
    state.base_url = `http://127.0.0.1:${port}`;
    save();
    await waitBound(program('coral'), port, log, () => exit);
    await verifyCliPaths({ port, data, mockAgent, seedViaApi: !seeded });
    fs.writeFileSync(stubReady, '');
    for (let i = 1; i <= agents; i++) {
      const name = `a${i}`;
      const a = await api(state, 'POST', '/api/sessions/launch', { agent_type: 'claude', working_dir: path.join(run, 'work'), display_name: name, ...(board ? { board_name: board } : {}) });
      state.agents.push({ name, session_name: a.session_name, session_id: a.session_id });
      save();
      const inbox = path.join(run, 'ctl', a.session_id);
      for (const end = Date.now() + 60000; !fs.existsSync(inbox); await sleep(100)) {
        if (Date.now() > end) throw new Error(`agent ${name} did not start its control folder within 60s; see ${log}`);
      }
    }
    return state;
  } catch (e) {
    const log = path.join(run, 'coral.log');
    if (fs.existsSync(log)) e.message += `\ncoral.log (end):\n${fs.readFileSync(log, 'utf8').slice(-3000)}`;
    await down(run);
    throw e;
  }
}

async function api(state, method, route, body) {
  const r = await fetch(state.base_url + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${route}: HTTP ${r.status} ${text}`);
  return text ? JSON.parse(text) : {};
}

/** The state of a run folder; refuses a folder that up did not make. */
export function readRun(run) {
  const dir = path.resolve(run || '');
  if (!run || !path.basename(dir).startsWith(PREFIX) || !fs.existsSync(path.join(dir, MARKER))) throw new Error(`not a coral_mock run folder: ${run || '(none)'}`);
  return { ...JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), run: dir };
}

let sequence = 0;
/** Sends one command (cmd/mock-agent/control.go) to an agent of the run, by name or session id, and returns its reply. */
export async function push(run, agent, command, { timeoutMs = 30000 } = {}) {
  const state = readRun(run);
  const a = agent ? state.agents.find(x => x.name === agent || x.session_id === agent) : state.agents[0];
  if (!a) throw new Error(`no agent ${agent} in this run (have ${state.agents.map(x => x.name).join(', ')})`);
  const name = `${String(Date.now()).padStart(15, '0')}-${process.pid}-${String(++sequence).padStart(6, '0')}`;
  const base = path.join(state.run, 'ctl', a.session_id, name);
  fs.writeFileSync(base + '.tmp', JSON.stringify(command));
  fs.renameSync(base + '.tmp', base + '.json');
  for (const end = Date.now() + timeoutMs + (command.delay_ms || 0); !fs.existsSync(base + '.done'); await sleep(20)) {
    if (Date.now() > end) throw new Error(`no reply from ${a.name} to ${command.verb} in ${timeoutMs} ms (is the agent still running?)`);
  }
  const reply = JSON.parse(fs.readFileSync(base + '.done', 'utf8'));
  fs.rmSync(base + '.done');
  if (reply.error) throw new Error(`${command.verb}: ${reply.error}`);
  return reply;
}

/** Whether pid is still a process of this run: its command line names the run folder. A pid since given to something else is left alone. */
function ofRun(pid, run) {
  if (process.platform === 'win32') {
    const q = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8' });
    return q.status === 0 && q.stdout.toLowerCase().includes(run.toLowerCase());
  }
  const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.includes(run);
}

/** Stops the run's agents and server and removes its folder. Returns {stopped, real_cli_called}. */
export async function down(run) {
  const state = readRun(run);
  for (const a of state.agents) {
    try { await api(state, 'POST', `/api/sessions/live/${encodeURIComponent(a.session_name)}/kill`, { agent_type: 'claude', session_id: a.session_id }); } catch { /* the server or the agent is gone */ }
  }
  let stopped = false;
  if (state.pid && ofRun(state.pid, state.run)) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(state.pid), '/T', '/F'], { stdio: 'ignore' });
    else try { process.kill(-state.pid, 'SIGKILL'); } catch { /* gone */ }
    stopped = true;
  }
  const sock = path.join(state.run, 'data', 'tmux.sock'); // the run's own tmux server, which leaves Coral's process group (#3550); never bare tmux
  if (fs.existsSync(sock)) spawnSync('tmux', ['-S', sock, 'kill-server'], { env: cleanedEnv(), stdio: 'ignore', timeout: 5000 });
  const real = fs.existsSync(path.join(state.run, STUB_MARKER_NAME));
  fs.rmSync(state.run, { recursive: true, force: true });
  return { stopped, real_cli_called: real };
}


// ---- content and board verbs (#27256) ----

/** Text for the content samples: what a chat has to lay out that a short sentence does not. */
export function sampleText(name) {
  const para = i => `Paragraph ${i}: the mock agent keeps writing so the page has something to scroll through, with a few words in **bold**, some \`inline code\` and a sentence long enough to wrap on a phone.`;
  switch (name) {
    case 'code': return 'A code block:\n\n```js\n' + Array.from({ length: 30 }, (_, i) => `function step${i}(input) { return input.map(x => x * ${i + 2}).filter(Boolean); }`).join('\n') + '\n```';
    case 'wide-code': return 'A code block with one very long line:\n\n```\n' + 'wide_code_line_'.repeat(40) + '\n```';
    case 'table': return ['A table:', '', '| Name | Role | Status | Owner | Notes | Updated |', '| --- | --- | --- | --- | --- | --- |',
      ...Array.from({ length: 8 }, (_, i) => `| item-${i + 1} | reviewer | in review | a${(i % 3) + 1} | ${'a longer note for the cell '.repeat(2)}| 2026-12-0${(i % 9) + 1} |`)].join('\n');
    case 'mermaid': return 'A diagram, which the dashboard shows as a code block:\n\n```mermaid\ngraph TD\n  A[Start] --> B{Choice}\n  B -->|yes| C[Done]\n  B -->|no| D[Again]\n```';
    case 'long': return Array.from({ length: 60 }, (_, i) => para(i + 1)).join('\n\n');
    case 'image': throw new Error('the image sample needs a run: use say --sample image');
    default: throw new Error(`unknown sample ${name} (code, wide-code, table, image, mermaid, long)`);
  }
}
export const SAMPLES = ['code', 'wide-code', 'table', 'image', 'mermaid', 'long'];

/** A PNG of w x h pixels, a diagonal gradient, so the image has a real size and is not one flat colour. */
export function samplePng(w = 640, h = 320) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = (x * 255 / w) | 0; raw[o + 1] = (y * 255 / h) | 0; raw[o + 2] = 160; }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const agentOf = (state, agent) => {
  const a = agent ? state.agents.find(x => x.name === agent || x.session_id === agent) : state.agents[0];
  if (!a) throw new Error(`no agent ${agent} in this run (have ${state.agents.map(x => x.name).join(', ')})`);
  return a;
};

/** Uploads a file as an artifact through the agent's own tool (the upload route takes no other caller, so the mock runs coral-agent as that agent) and returns {uri, digest}. The file must be inside the run folder. */
export async function upload(run, agent, file, { name = 'sample.png' } = {}) {
  const state = readRun(run);
  let at = file;
  if (Buffer.isBuffer(file)) { at = path.join(state.run, 'work', name); fs.writeFileSync(at, file); }
  if (!path.resolve(at).startsWith(state.run + path.sep)) { const copy = path.join(state.run, 'work', path.basename(at)); fs.copyFileSync(at, copy); at = copy; }
  const uri = (await push(state.run, agent, { verb: 'upload', file: path.resolve(at) })).id;
  return { uri, digest: String(uri).replace('coral://artifacts/', '') };
}

/** say, with a sample or a file: the entry id. The image sample uploads a picture first and shows it inline. */
export async function say(run, agent, { text, sample, file } = {}) {
  if (sample === 'image') {
    const up = await upload(run, agent, samplePng());
    const r = await push(run, agent, { verb: 'say', text: `A picture:\n\n![a sample picture](/api/artifacts/${up.digest})\n\nThe line after it.` });
    return { ...r, uri: up.uri };
  }
  return push(run, agent, { verb: 'say', text: sample ? sampleText(sample) : file ? fs.readFileSync(file, 'utf8') : text });
}

/** artifact: uploads the file, then says its coral:// link so the chat draws the card. Returns {id, uri}. */
export async function artifact(run, agent, file) {
  const up = await upload(run, agent, file);
  const r = await push(run, agent, { verb: 'say', text: `Here is ${path.basename(file)}: ${up.uri}` });
  return { id: r.id, uri: up.uri };
}

/** stream: the text (a sample, 'long' by default) in successive assistant entries of `chunk` characters, one every `every`. Returns the ids. */
export async function stream(run, agent, { text, sample = 'long', chunk = 400, every = '100ms' } = {}) {
  const whole = text ?? sampleText(sample), gap = duration(every), ids = [];
  if (!(chunk > 0)) throw new Error('--chunk takes a number of characters');
  for (let at = 0; at < whole.length; at += chunk) {
    if (at) await sleep(gap);
    ids.push((await push(run, agent, { verb: 'say', text: whole.slice(at, at + chunk) })).id);
  }
  return { ids };
}

/** burst: `count` says spread over `over`. Returns the ids. */
export async function burst(run, agent, { count = 20, over = '2s', text = '' } = {}) {
  if (!Number.isInteger(count) || count < 1 || count > 500) throw new Error('--count takes 1 to 500');
  const gap = count > 1 ? duration(over) / (count - 1) : 0, ids = [];
  for (let i = 1; i <= count; i++) {
    if (i > 1) await sleep(gap);
    ids.push((await push(run, agent, { verb: 'say', text: text ? `${text} ${i}` : `Burst message ${i} of ${count}.` })).id);
  }
  return { ids };
}

/** board post | task | reminder | delete on the run's own board (up --board). post and task go through the real API as the Operator; reminder writes a queue row into the run's own board database. */
export async function board(run, verb, { text, title, assignee, id, agent, priority = 'medium' } = {}) {
  const state = readRun(run);
  if (!state.board) throw new Error('the board verbs need a board: start the run with up --board <name>');
  const B = encodeURIComponent(state.board);
  if (verb === 'post') { const r = await api(state, 'POST', `/api/board/${B}/messages`, { subscriber_id: 'Operator', as: 'Operator', content: text }); return { id: r.id ?? r.message?.id }; }
  if (verb === 'task') {
    const who = assignee || agentOf(state, agent).name;
    const r = await api(state, 'POST', `/api/board/${B}/tasks`, { title, assigned_to: who, created_by: 'Operator', priority });
    return { id: r.id ?? r.task?.id };
  }
  if (verb === 'delete') { await api(state, 'DELETE', `/api/board/${B}/messages/${Number(id)}`); return { id: Number(id) }; }
  if (verb === 'reminder') {
    if (!Number.isInteger(Number(id)) || Number(id) < 1) throw new Error('board reminder needs --id <task number>');
    const db = path.join(state.run, 'data', 'messageboard.db'), who = agentOf(state, agent).name;
    const listed = await api(state, 'GET', `/api/board/${B}/messages/all`), rows = Array.isArray(listed) ? listed : listed.messages || [];
    const project = rows.find(m => m.project)?.project; // the board's own id: the name given to up is only what the board is called
    if (!project) throw new Error('the board has no message yet, so its id is not known');
    const content = `@${who} [Task #${Number(id)} (medium)] A task is waiting for you, run 'coral-board task claim ${Number(id)}' to start`.replace(/'/g, "''");
    sqliteExec(db, `INSERT INTO board_messages(project,session_id,subscriber_id,content,created_at,is_system) VALUES('${String(project).replace(/'/g, "''")}','Coral Task Queue','Coral Task Queue','${content}',strftime('%Y-%m-%dT%H:%M:%fZ','now'),1);`);
    return { id: Number(sqliteText(db, `SELECT max(id) FROM board_messages WHERE subscriber_id='Coral Task Queue'`).trim()) };
  }
  throw new Error(`unknown board verb ${verb || '(none)'}: post, task, reminder, delete`);
}


// ---- UI check helpers (#27257): measured, not guessed ----

const PANE = '#live-history-messages', COMPOSER = '#command-input', ROW = '.chat-bubble[data-msg-key]';

/**
 * Watches the chat while something is pushed. ev(expression) evaluates in the page (awaiting a promise, throwing on an exception).
 * start({follow}): follow true = the person is reading at the bottom (new messages are meant to move the view there), so only the pane's and the composer's own places are checked;
 * follow false = scrolled up: the first visible row is the anchor and it must stay where it was in the pane. Samples every 16 ms.
 * stop() -> {maxShift, worstFrame, anchorLost, frames}: maxShift in px over the pane top, the composer top and (when not following) the anchor's offset in the pane.
 */
export function jumpRecorder(ev, { pane = PANE, composer = COMPOSER, row = ROW } = {}) {
  return {
    async start({ follow = false } = {}) {
      await ev(`(() => {
        const pane = document.querySelector(${JSON.stringify(pane)}), comp = document.querySelector(${JSON.stringify(composer)});
        if (!pane) throw new Error('no chat pane (${pane})');
        const follow = ${!!follow}, top = e => e ? Math.round(e.getBoundingClientRect().top * 10) / 10 : null;
        const first = [...pane.querySelectorAll(${JSON.stringify(row)})].find(e => e.getBoundingClientRect().bottom > pane.getBoundingClientRect().top + 1);
        const anchor = follow ? null : first, key = anchor && anchor.getAttribute('data-msg-key');
        const rec = window.__jr = { frames: 0, lost: false, stop: false, base: { pane: top(pane), comp: top(comp), anchor: anchor ? top(anchor) - top(pane) : null }, max: 0, worst: null };
        const tick = () => {
          rec.frames++;
          let cur = { pane: top(pane), comp: top(comp), anchor: null };
          if (key) { const a = pane.querySelector('[data-msg-key="' + CSS.escape(key) + '"]'); if (a) cur.anchor = top(a) - top(pane); else rec.lost = true; }
          for (const k of ['pane', 'comp', 'anchor']) if (cur[k] !== null && rec.base[k] !== null) { const d = Math.abs(cur[k] - rec.base[k]); if (d > rec.max) { rec.max = d; rec.worst = { frame: rec.frames, what: k, from: rec.base[k], to: cur[k] }; } }
          if (!rec.stop) setTimeout(tick, 16); // a timer, not animation frames: a hidden page (the Mac) runs none
        };
        setTimeout(tick, 0);
        return true; })()`);
    },
    async stop() {
      const r = await ev(`(() => { const r = window.__jr; r.stop = true; return { maxShift: r.max, worstFrame: r.worst, anchorLost: r.lost, frames: r.frames }; })()`);
      return r;
    },
  };
}

/** The focused element and the caret before and after something; check() says what changed. */
export function focusCheck(ev) {
  const read = () => ev(`(() => { const e = document.activeElement; return { tag: e && e.tagName, id: e && e.id, start: e && e.selectionStart, end: e && e.selectionEnd, value: e && typeof e.value === 'string' ? e.value.length : null }; })()`);
  let before = null;
  return {
    async begin() { before = await read(); return before; },
    async check() { const after = await read(); return { changed: JSON.stringify(before) !== JSON.stringify(after), before, after }; },
  };
}

/** A screenshot at a width (phone emulation under 500 px) after two frames. Written to CORAL_SCREENSHOT_DIR when it is set (else not at all); returns the path or null. */
export async function shot(client, width, name, { height = 844 } = {}) {
  const { Emulation, Page, Runtime } = client;
  await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile: width < 500 });
  await Runtime.evaluate({ expression: 'new Promise(r => setTimeout(r, 100))', awaitPromise: true }); // two frames' worth: frames are not waited on (raf_hygiene)
  const dir = process.env.CORAL_SCREENSHOT_DIR;
  if (!dir) return null;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${width}.png`);
  fs.writeFileSync(file, Buffer.from((await Page.captureScreenshot({ format: 'png' })).data, 'base64'));
  return file;
}

/** "500ms", "30s", "2m" or a bare number of seconds, in ms. */
export function duration(text) {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(String(text));
  if (!m) throw new Error(`not a duration: ${text} (500ms, 30s, 2m)`);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2] || 's'];
}

const FLAGS = { up: ['agents', 'board', 'bin', 'replies', 'dialogs', 'env'], down: ['run'], push: ['run', 'agent', 'text', 'file', 'name', 'command', 'output', 'error', 'delay', 'after', 'sample', 'chunk', 'every', 'count', 'over', 'title', 'assignee', 'id', 'priority'] };

/** The command line as {verb, flags, args}; an unknown flag is refused. */
export function parseArgs(argv) {
  const [verb, ...rest] = argv;
  if (!FLAGS[verb]) throw new Error('usage: coral_mock.mjs up|push|down (see the top of the file)');
  const flags = {}, args = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) { args.push(rest[i]); continue; }
    const k = rest[i].slice(2);
    if (!FLAGS[verb].includes(k)) throw new Error(`unknown flag ${rest[i]} for ${verb}`);
    if (k === 'error') { flags.error = true; continue; }
    if (i + 1 >= rest.length) throw new Error(`${rest[i]} needs a value`);
    if (k === 'env') (flags.env ||= []).push(rest[++i]);
    else flags[k] = rest[++i];
  }
  return { verb, flags, args };
}

/** The control command a push line says. */
export function commandFrom(flags, args) {
  const [verb, first, second] = args;
  switch (verb) {
    case 'say': case 'user': return { verb, text: flags.file ? fs.readFileSync(flags.file, 'utf8') : flags.text };
    case 'tool': return { verb, name: flags.name, command: flags.command || '', output: flags.output || '', is_error: !!flags.error, delay_ms: flags.delay ? duration(flags.delay) : 0 };
    case 'busy': return { verb, seconds: first ? duration(first) / 1000 : 30 };
    case 'idle': return { verb };
    case 'ask': return { verb, kind: first || 'question', name: second };
    default: throw new Error(`unknown verb ${verb || '(none)'}: say, user, tool, busy, idle, ask, stream, burst, artifact, board`);
  }
}

async function main(argv) {
  const { verb, flags, args } = parseArgs(argv);
  if (verb === 'up') {
    const env = Object.fromEntries((flags.env || []).map(kv => [kv.split('=')[0], kv.slice(kv.indexOf('=') + 1)]));
    const agents = flags.agents ? Number(flags.agents) : 1;
    if (!Number.isInteger(agents) || agents < 1 || agents > 20) throw new Error('--agents takes 1 to 20');
    const s = await up({ ...flags, agents, env });
    return { run: s.run, base_url: s.base_url, agents: s.agents };
  }
  if (verb === 'down') return down(flags.run);
  if (flags.after) await sleep(duration(flags.after));
  const [what, sub] = args, text = flags.file ? fs.readFileSync(flags.file, 'utf8') : flags.text;
  if (what === 'say' && (flags.sample || flags.file)) return say(flags.run, flags.agent, { sample: flags.sample, file: flags.file });
  if (what === 'stream') return stream(flags.run, flags.agent, { text, sample: flags.sample, chunk: flags.chunk ? Number(flags.chunk) : undefined, every: flags.every });
  if (what === 'burst') return burst(flags.run, flags.agent, { count: flags.count ? Number(flags.count) : undefined, over: flags.over, text: flags.text });
  if (what === 'artifact') return artifact(flags.run, flags.agent, flags.file);
  if (what === 'board') return board(flags.run, sub, { text, title: flags.title, assignee: flags.assignee, id: flags.id, agent: flags.agent, priority: flags.priority });
  return push(flags.run, flags.agent, commandFrom(flags, args));
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(out => console.log(JSON.stringify(out)), e => { console.error(e.message); process.exit(1); });
}
