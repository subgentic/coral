// The safe start of an isolated test Coral server (#4354), shared by run_cdp_suites.mjs and coral_mock.mjs (#27255): a stub for every agent CLI first on the server's PATH (marker REAL_CLI_WAS_CALLED),
// every cli_path_<type> seeded at the mock-agent before the server starts and read back, no inherited production pointers, the Hub off, no browser.
import { spawn } from './child_process.js';
import fs from 'node:fs';
import path from 'node:path';
import { sqliteAvailable, sqliteExec } from './sqlite.js';
import { writeStub } from '../sandbox_profile.mjs';

// Every CLI-backed agent type (agenttypes minus 'terminal'), matching tests/lib/mock_sandbox.sh's CORAL_TEST_STUB_CLIS: each test server points cli_path_<type> at the built mock-agent, so a
// suite that opens the Launch dialog, probes a CLI version or lists models uses the mock; the stub only fires on a genuine PATH fallback.
export const CLI_TYPES = ['claude', 'codex', 'gemini', 'agy', 'pi', 'antigravity', 'opencode', 'hermes'];
export const STUB_MARKER_NAME = 'REAL_CLI_WAS_CALLED';

// An agent shell's identity and production links (Cloud Hub URL, hub mode, tmux socket, workflow context) never reach a test server.
// Keep in step with tests/lib/agent_env.sh and agentShellVars in coral-go/internal/testguard.
const AGENT_SHELL_VARS = ['CORAL_SESSION_NAME', 'CORAL_SESSION_ID', 'CORAL_SESSION_TOKEN', 'CORAL_SESSION_AUTH_FILE', 'CORAL_SUBSCRIBER_ID', 'CORAL_CLOUD_URL', 'CORAL_HUB', 'CORAL_SHELL', 'CORAL_TMUX_SOCKET',
  'CORAL_TMUX_FALLBACK', 'CORAL_AGENT_HELPER', 'CORAL_AGENT_ARGS', 'CORAL_BOARD_HELPER', 'CORAL_BOARD_ARGS'];
export const cleanedEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => ![
  'CORAL_PORT', 'CORAL_URL', 'CORAL_HOST', 'CORAL_DATA_DIR', 'CORAL_DIR', 'CORAL_TEST_URL', 'TMUX', 'TMUX_PANE', ...AGENT_SHELL_VARS,
].includes(k) && !k.startsWith('CORAL_WORKFLOW_') && !k.startsWith('CORAL_PREV') && !k.startsWith('CORAL_STEP_')));
// Host-data locations the server would otherwise read from this machine (agent transcripts, settings): stripped from what it inherits, and its HOME points elsewhere.
export const HOST_DATA_VARS = ['CLAUDE_PROJECTS_DIR', 'GEMINI_TMP_DIR', 'ANTIGRAVITY_DATA_DIR', 'PI_CODING_AGENT_DIR'];

export const writeStubs = (binDir, readyPath, marker) => {
  fs.mkdirSync(binDir, { recursive: true });
  for (const cli of CLI_TYPES) writeStub(binDir, cli, readyPath, marker);
};

/** Seeds cli_path_<type> in <data>/sessions.db before the server starts, so it resolves the mock from its first request. False when this machine has no SQLite: verifyCliPaths then PUTs them. */
export function seedCliPaths(data, mockAgent) {
  // user_settings is (key TEXT PRIMARY KEY, value TEXT NOT NULL) created IF NOT EXISTS, so pre-creating it and the rows is safe; the server opens the DB and keeps these rows.
  const vals = CLI_TYPES.map(t => `('cli_path_${t}','${mockAgent.replace(/'/g, "''")}')`).join(',');
  const sql = `CREATE TABLE IF NOT EXISTS user_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);\nINSERT OR REPLACE INTO user_settings (key,value) VALUES ${vals};`;
  try {
    // The sqlite3 tool when it is on PATH, else Node's own SQLite (helpers/sqlite.js).
    if (!sqliteAvailable()) return false;
    sqliteExec(path.join(data, 'sessions.db'), sql);
    return true;
  } catch (e) {
    throw new Error(`#4354: could not seed cli_path into ${path.join(data, 'sessions.db')}: ${e.stderr || e.message}`);
  }
}

/** The server's environment: env with the stub CLIs first on PATH and no host data locations. */
export function serverEnvFor(env, stubBin) {
  const out = { ...env, PATH: stubBin + path.delimiter + (env.PATH || process.env.PATH || '') };
  for (const k of HOST_DATA_VARS) delete out[k];
  return out;
}

/** Starts the built coral on 127.0.0.1:port with its data in data, the Hub off and no browser. extra is added after those flags. */
export const spawnCoral = (bin, { data, port, env, log, extra = [], detached }) => spawn(bin, ['--home', data, '--host', '127.0.0.1', '--port', String(port), '--no-browser', '--cloud-url', 'off', ...extra],
  { env, stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')], detached });

/** Waits for coral's own log to say it bound the port (a port that answers is not proof that this server owns it); exit() is why it stopped, once it has. */
export async function waitBound(bin, port, log, exit) {
  const bound = `Coral dashboard: http://localhost:${port}\n`;
  for (const end = Date.now() + 30000; !exit() && !fs.readFileSync(log, 'utf8').includes(bound); await new Promise(r => setTimeout(r, 100))) {
    if (Date.now() > end) throw new Error(`coral did not bind :${port} within 30s; see ${log}`);
  }
  if (exit()) throw new Error(`coral exited during startup (${exit()}); see ${log}`);
}

/** Checks that the server reads every cli_path_<type> as the mock (#4354), PUTting them first when the database could not be seeded. */
export async function verifyCliPaths({ port, data, mockAgent, seedViaApi }) {
  const key = fs.readFileSync(path.join(data, 'api_key'), 'utf8').trim();
  if (seedViaApi) {
    const put = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: 'PUT', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(CLI_TYPES.map(t => ['cli_path_' + t, mockAgent]))) });
    if (!put.ok) throw new Error(`#4354: could not PUT the cli_path seed on :${port} (no sqlite3 to seed the database): HTTP ${put.status} ${await put.text()}`);
  }
  const r = await fetch(`http://127.0.0.1:${port}/api/settings`, { headers: { authorization: 'Bearer ' + key } });
  if (!r.ok) throw new Error(`#4354: could not read settings on :${port} to verify the cli_path seed: HTTP ${r.status} ${await r.text()}`);
  const s = (await r.json()).settings || {}; // GET /api/settings answers { settings: {...} }
  const bad = CLI_TYPES.filter(t => s['cli_path_' + t] !== mockAgent);
  if (bad.length) throw new Error(`#4354: the cli_path seed did not take on :${port} (the server ignored the pre-seeded DB?); wrong for: ${bad.join(', ')}; got ${JSON.stringify(Object.fromEntries(CLI_TYPES.map(t => ['cli_path_' + t, s['cli_path_' + t]])))}`);
}
