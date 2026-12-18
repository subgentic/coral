// `npm run test:cloud`: runs every line of cloud_checks.txt in order: a red check no longer hides the ones after it (#17620). The run ends with a
// summary of every failure and exits with the first failing code (what the `&&` chain did stopped at the first). The list is a file, not one package.json script, because Windows refuses a command line over 8,191 characters (#11042).
//   node run_cloud_checks.mjs            run every check
//   node run_cloud_checks.mjs --list     print the checks and exit
//   node run_cloud_checks.mjs --dir D    use D's cloud_checks.txt and run from D (the runner's own test)
import { spawnSync } from './helpers/child_process.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// cloudChecks returns the commands of cloud_checks.txt: one per line, blank lines and # comments skipped.
// checkEnv is the environment each check runs with: NODE_OPTIONS also loads helpers/app_timers.mjs, so a check that imports the page's modules ends when its checks do, not
// when a 30 s page timer fires (task #27576: 32 checks sat 30 s each). Kept beside any NODE_OPTIONS already set.
export const APP_TIMERS = pathToFileURL(path.join(here, 'helpers', 'app_timers.mjs')).href;
export function checkEnv(env = process.env) {
  const opts = env.NODE_OPTIONS || '';
  return { ...env, NODE_OPTIONS: opts.includes(APP_TIMERS) ? opts : `${opts} --import ${APP_TIMERS}`.trim() };
}

export function cloudChecks(dir = here) {
  return fs.readFileSync(path.join(dir, 'cloud_checks.txt'), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--dir');
  const dir = at > 0 ? path.resolve(process.argv[at + 1]) : here;
  const checks = cloudChecks(dir);
  if (process.argv.includes('--list')) { console.log(checks.join('\n')); process.exit(0); }
  const failed = [];
  for (const command of checks) {
    // A shell, so `npm run ...` finds npm.cmd on Windows; each command is one short line of this file.
    const r = spawnSync(command, { cwd: dir, shell: true, stdio: 'inherit', env: checkEnv() });
    if (r.status !== 0) {
      failed.push({ command, code: r.status || 1 });
      console.error(`test:cloud FAILED at: ${command}${r.error ? ` (${r.error.message})` : ''}`);
    }
  }
  if (failed.length) {
    console.error(`\ntest:cloud: ${failed.length} of ${checks.length} checks FAILED:\n` + failed.map(f => `  exit ${f.code}  ${f.command}`).join('\n'));
    process.exit(failed[0].code);
  }
}
