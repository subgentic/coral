#!/usr/bin/env node
// Drive mock agents on an isolated test server (#27255, goal #457). Command and library; no live agent is ever started.
//
//   node coral_mock.mjs up [--agents 2] [--board demo] [--bin <dir of a -tags dev build>] [--replies f] [--dialogs f] [--env K=V]...
//     -> {"run":"<temp dir>","base_url":"http://127.0.0.1:<port>","agents":[{"name":"a1","session_name":"...","session_id":"..."}]}
//   node coral_mock.mjs push --run <dir> [--agent a1] <verb> [...] [--after 2s]
//     say --text <t> | --file <f>          user --text <t>
//     tool --command <c> [--name Bash] [--output <o>] [--error] [--delay 500ms]
//     busy [30s]    idle    ask question|question-text|permission|dialog <name>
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { STUB_MARKER_NAME, cleanedEnv, writeStubs, seedCliPaths, serverEnvFor, spawnCoral, waitBound, verifyCliPaths } from './helpers/test_server.mjs';
import { profileEnv } from './sandbox_profile.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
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
  const state = { run, base_url: '', pid: 0, agents: [] };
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
  fs.rmSync(state.run, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { stopped, real_cli_called: real };
}

/** "500ms", "30s", "2m" or a bare number of seconds, in ms. */
export function duration(text) {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(String(text));
  if (!m) throw new Error(`not a duration: ${text} (500ms, 30s, 2m)`);
  return Number(m[1]) * { ms: 1, s: 1000, m: 60000 }[m[2] || 's'];
}

const FLAGS = { up: ['agents', 'board', 'bin', 'replies', 'dialogs', 'env'], down: ['run'], push: ['run', 'agent', 'text', 'file', 'name', 'command', 'output', 'error', 'delay', 'after'] };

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
    default: throw new Error(`unknown verb ${verb || '(none)'}: say, user, tool, busy, idle, ask`);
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
  const command = commandFrom(flags, args);
  if (flags.after) await sleep(duration(flags.after));
  return push(flags.run, flags.agent, command);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(out => console.log(JSON.stringify(out)), e => { console.error(e.message); process.exit(1); });
}
