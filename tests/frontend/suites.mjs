// Every *.test.js / *.test.mjs file in this folder belongs to exactly one runner, so a suite can't be
// silently left out of every run (#3405: a CDP suite without the phrase the runner looked for never ran,
// while the runs reported all green).
//
//   cdp    run_cdp_suites.mjs, against an isolated Coral server and a headless Chrome: a file named
//          *_browser.test.js/mjs, or one that uses chrome-remote-interface (through helpers/cdp.js since task #25265).
//   server run_cdp_suites.mjs too (it gets the same isolated server), for suites that drive the server
//          without Chrome. Listed by name in SERVER_SUITES below.
//   node   npm run test:cloud: plain node, no server. Listed by name in cloud_checks.txt (run by run_cloud_checks.mjs).
//
// A suite that only runs when a person names it carries `// cdp-manual: <why, and the command to run it>` in its first 40 lines (a marker in the suite, not a list of names, task #25765). classifySuites
// puts it in `manual` ({file: reason}) and leaves it out of `cdp` and `server`, so every full run built from those lists (the gate parts, a fail-fast, a split) skips it; run_cdp_suites.mjs adds the manual
// suites back only when an --only entry names one exactly (namesSuite): a broad list or a substring (--only scroll) never pulls in an hour-long diagnostic (task #27920).
//
// classifySuites reports the files that match no runner (unclassified), more than one (conflicts), and
// names listed in cloud_checks.txt or SERVER_SUITES with no such file (missing). run_cdp_suites.mjs refuses to
// run, and suite_census.test.mjs (part of test:cloud) fails, while any of them is non-empty.
import fs from 'node:fs';
import path from 'node:path';

export const SERVER_SUITES = ['agent_task_cli.test.js'];

const TEST_FILE = /\.test\.(js|mjs)$/;
const MANUAL_MARKER = /^\/\/ cdp-manual: (.+)$/m;
const BROWSER_NAME = /_browser\.test\.(js|mjs)$/;

// nodeSuites returns the files test:cloud runs ("node <file>" lines of cloud_checks.txt).
export function nodeSuites(dir) {
  const text = fs.readFileSync(path.join(dir, 'cloud_checks.txt'), 'utf8');
  return [...text.matchAll(/^\s*node\s+(\S+\.test\.(?:js|mjs))\s*$/gm)].map(m => m[1]);
}

/** The reason a suite file marks itself manual (`// cdp-manual: ...` in its first 40 lines), or '' when it does not. */
export function manualReason(dir, file) {
  let head = '';
  try { head = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').slice(0, 40).join('\n'); } catch { return ''; }
  const m = MANUAL_MARKER.exec(head);
  return m ? m[1].trim() : '';
}

/** Whether an --only entry names `file` exactly: the file name, or the name without .test.js/.test.mjs (`polled_screen_scroll_sweep_browser`), or without _browser too. */
export function namesSuite(entry, file) {
  const stem = file.replace(/\.test\.(js|mjs)$/, '');
  return entry === file || entry === stem || entry === stem.replace(/_browser$/, '');
}

/** Drops the suites that mark themselves manual from a list of suite names or paths (tests/frontend/x_browser.test.js, x_browser.test.js or x_browser): what a rule or tool hands
 *  to an author as "run these" leaves an hour-long diagnostic out, as the gate does (task #27920). Returns { kept, manual: [names left out] }. */
export function withoutManual(dir, list) {
  const kept = [], manual = [];
  for (const s of list) {
    const base = path.basename(s), file = TEST_FILE.test(base) ? base : [`${base}.test.js`, `${base}.test.mjs`].find(f => fs.existsSync(path.join(dir, f))) || base;
    (manualReason(dir, file) ? manual : kept).push(s);
  }
  return { kept, manual };
}

export function classifySuites(dir) {
  // macOS AppleDouble files (._x.test.js, from a Mac tarball or a copy to a non-HFS disk) are metadata, not suites.
  const files = fs.readdirSync(dir).filter(f => !f.startsWith('._') && TEST_FILE.test(f)).sort();
  const node = new Set(nodeSuites(dir));
  const server = new Set(SERVER_SUITES);
  const out = { cdp: [], cdpByName: 0, server: [], node: [], manual: {}, unclassified: [], conflicts: [], missing: [] };
  for (const f of files) {
    const kinds = [];
    if (BROWSER_NAME.test(f) || /chrome-remote-interface|require\('\.\/helpers\/cdp'\)/.test(fs.readFileSync(path.join(dir, f), 'utf8'))) kinds.push('cdp');
    if (server.has(f)) kinds.push('server');
    if (node.has(f)) kinds.push('node');
    if (kinds.length === 0) out.unclassified.push(f);
    else if (kinds.length > 1) out.conflicts.push(`${f} (${kinds.join(' + ')})`);
    else if ((kinds[0] === 'cdp' || kinds[0] === 'server') && manualReason(dir, f)) out.manual[f] = manualReason(dir, f);
    else {
      out[kinds[0]].push(f);
      if (kinds[0] === 'cdp' && BROWSER_NAME.test(f)) out.cdpByName++;
    }
  }
  for (const f of [...node, ...server]) if (!files.includes(f)) out.missing.push(f);
  return out;
}

// problems returns one line per problem, or [] when every suite has exactly one runner.
export function problems(c) {
  const lines = [];
  for (const f of c.unclassified) {
    lines.push(`unclassified: ${f} — name it *_browser.test.js (CDP), add a "node <file>" line to cloud_checks.txt (plain node), or to SERVER_SUITES in suites.mjs (needs the server, not Chrome)`);
  }
  for (const f of c.conflicts) lines.push(`in more than one runner: ${f}`);
  for (const f of c.missing) lines.push(`listed but no such file: ${f}`);
  return lines;
}
