// A long suite may ask for more than the runner's --timeout (#9968): a scene-walking census takes 65 to 115 s on its own and went past the 120 s default on a loaded Mac, which is a TIMEOUT, not a failing assertion.
// It says so in its first lines, `// cdp-timeout: 300`, in seconds; the limit is the larger of that and --timeout, never lower than what the run asked for.
import fs from 'node:fs';
import path from 'node:path';

const HEADER = /^\/\/ cdp-timeout: (\d+)\b/m;

/** The limit in seconds for one suite file: `defaultS` (the run's --timeout), or the file's own `cdp-timeout` when that is larger. */
export function suiteTimeoutS(dir, file, defaultS) {
  let head = '';
  try { head = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').slice(0, 40).join('\n'); } catch { return defaultS; }
  const m = HEADER.exec(head);
  return m ? Math.max(defaultS, Number(m[1])) : defaultS;
}

/** The longest limit a suite in a gate part may ask for (s). A part has one job timeout (50 min) for ~270 suites, so a suite that asks for more is not a gate suite: it is in MANUAL_SUITES (task #25342). */
export const MAX_GATE_TIMEOUT_S = 900;

/**
 * Suites that run only when a person names them (`--only <name>`), never in the default run or a CI part: diagnostics that take far longer than a part can give (the 60 s idle sweep of every polled
 * screen at two widths, task #25228, is over an hour and held cdp part 3/9 to its job timeout twice on v2.1.35, task #25342). The reason is printed by every run that leaves them out.
 */
export const MANUAL_SUITES = {
  'artifact_first_open_probe_browser.test.js': 'first-open diagnostic for task #25608; compare isolated builds explicitly',
  'artifact_reopen_perf_browser.test.js': 'populated viewer profiling diagnostic (#25508); run explicitly with --only artifact_reopen_perf --timeout 2400',
  'polled_screen_scroll_sweep_browser.test.js': 'a diagnostic: 60 s untouched on each of about 40 polled screens at two widths (over an hour); run it by hand with --only polled_screen_scroll_sweep --timeout 6000 (task #25228)',
};
