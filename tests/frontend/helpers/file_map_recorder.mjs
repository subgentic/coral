// Records which dashboard files each browser suite uses (task #27659), for tools/devops/test-branch.sh: a changed file runs the suites that used it.
// run_cdp_suites.mjs turns it on with CDP_FILE_MAP_OUT=<folder>; tools/devops/update_cdp_file_map.mjs folds the folder into tests/frontend/cdp_file_map.json.
//
// One browser-level CDP session per shard attaches to every page the suites open (as throttlePages does) and, on each page:
//   - Network: every /static/ file the page asked for is "loaded" by the suite (scripts, stylesheets, the lazy modules, images);
//   - Profiler precise coverage (binary, best effort): a script is "ran" by the suite when a function in it other than the module's own top level ran.
//     The dashboard's ~130 startup modules are loaded by nearly every suite; "ran" is what tells which suites go past loading them.
//   - the API routes the page called (GET /api/sessions/:), so a changed Go handler runs the suites that call its route;
//   - CSS rule usage: a stylesheet is "ran" when one of its rules matched an element.
// Coverage is taken every POLL_MS and once more when a suite ends, so a page a suite closes loses at most its last POLL_MS of "ran" (its "loaded" is never lost):
// update_cdp_file_map.mjs keeps that risk small by falling back to "loaded" for a file that no suite was seen to run.
// The runner sets CORAL_NO_BUNDLE=1 on a recording run, so the server serves the original files and each URL names one file.
import fs from 'node:fs';
import path from 'node:path';

const POLL_MS = 300;
const SEND_MS = 5000; // a page that stops answering (paused, frozen, mid-crash) never holds a suite's end: each read gives up after this
const END_MS = 15000; // and end() writes what it has after this, whatever is still pending

/** The repository path of a URL the dashboard loads, or '' for one that is not a static file (an API call, a data: URL). */
export function repoPathOf(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const m = /^\/static\/(?:bb?\/[^/]+\/)?(.+)$/.exec(u.pathname);
  if (!m) return '';
  const rest = decodeURIComponent(m[1]);
  if (rest.split('/').some(s => s === '..' || s === '')) return '';
  return 'coral-go/pkg/frontend/static/' + rest;
}

/** The API route a URL calls, with ids folded to ':' (/api/sessions/7f3c.../kill -> /api/sessions/:/kill), or '' for one that is not an API call. Go handlers map to suites through it. */
export function apiPathOf(url) {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (!/^\/(api\/|ws(\/|$))/.test(u.pathname)) return '';
  return u.pathname.split('/').map(s => /\d|%|^[A-Za-z0-9_-]{24,}$/.test(s) ? ':' : s).join('/'); // a segment with a digit is an id or a test's made-up name (a11y-mxsrubr3), not a route
}

/** Whether a precise-coverage script entry ran more than its top level: one of its functions other than the first (the module or script itself) has a range with a count. */
export function ranBeyondTopLevel(script) {
  return (script.functions || []).some((f, i) => i > 0 && (f.ranges || []).some(r => r.count > 0));
}

// startRecorder attaches to the shard's Chrome. It returns { begin(suite), end(): Promise, close(): Promise }: begin and end bracket one suite on the shard, and end appends
// one JSON line { suite, loaded: [paths], ran: [paths] } to <outDir>/shard-<n>.jsonl.
// bounded: the CDP call's answer, or a rejection after SEND_MS (the caller's catch treats it as a closed page).
const bounded = (p, ms = SEND_MS) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`no answer in ${ms} ms`)), ms); })]).finally(() => clearTimeout(t)); };

export async function startRecorder(CDP, cdpPort, outDir, shardName) { // CDP: the runner's chrome-remote-interface (a copy on a remote box resolves it from tests/frontend only)
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `shard-${shardName}.jsonl`);
  const version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  const client = await CDP({ target: version.webSocketDebuggerUrl, local: true });
  const sessions = new Map(); // sessionId -> { sheets: Map(styleSheetId -> path) }
  const attached = new Set();
  let suite = null, loaded = new Set(), ran = new Set(), api = new Set(), fns = new Map(), rules = new Map(); // fns/rules: repo path -> Set of "start-end" offsets (a function, "start-end:name") that ran or matched

  const note = (set, url) => { const p = repoPathOf(url); if (p && suite) set.add(p); };
  const noteAt = (m, url, at) => { const p = repoPathOf(url); if (!p || !suite) return; if (!m.has(p)) m.set(p, new Set()); m.get(p).add(at); };
  client.on('event', ({ method, params, sessionId }) => {
    if (!sessionId || !sessions.has(sessionId)) return;
    if (method === 'Network.requestWillBeSent') { note(loaded, params.request.url); const a = apiPathOf(params.request.url); if (a && suite) api.add(params.request.method + ' ' + a); }
    else if (method === 'CSS.styleSheetAdded' && params.header.sourceURL) sessions.get(sessionId).sheets.set(params.header.styleSheetId, params.header.sourceURL);
  });
  client.on('Target.detachedFromTarget', ({ sessionId }) => { sessions.delete(sessionId); });

  const attach = async info => {
    if (info.type !== 'page' || attached.has(info.targetId)) return;
    attached.add(info.targetId);
    const { sessionId } = await client.send('Target.attachToTarget', { targetId: info.targetId, flatten: true });
    sessions.set(sessionId, { sheets: new Map() });
    await client.send('Network.enable', {}, sessionId);
    await client.send('Profiler.enable', {}, sessionId);
    await client.send('Profiler.startPreciseCoverage', { callCount: false, detailed: false }, sessionId);
    await client.send('DOM.enable', {}, sessionId);
    await client.send('CSS.enable', {}, sessionId);
    await client.send('CSS.startRuleUsageTracking', {}, sessionId);
  };
  client.on('Target.targetCreated', ({ targetInfo }) => { attach(targetInfo).catch(() => { /* the page is already gone */ }); });
  client.on('Target.targetDestroyed', ({ targetId }) => { attached.delete(targetId); });
  await client.send('Target.setDiscoverTargets', { discover: true });
  for (const info of (await bounded(client.send('Target.getTargets'))).targetInfos) await bounded(attach(info)).catch(() => {});

  const take = async () => {
    await Promise.all([...sessions].map(async ([sessionId, s]) => {
      try {
        const { result } = await bounded(client.send('Profiler.takePreciseCoverage', {}, sessionId));
        for (const script of result) {
          note(loaded, script.url); if (ranBeyondTopLevel(script)) note(ran, script.url);
          (script.functions || []).forEach((f, i) => { const r = (f.ranges || [])[0]; if (i > 0 && r && r.count > 0) noteAt(fns, script.url, `${r.startOffset}-${r.endOffset}:${f.functionName}`); }); // which functions: a change inside one runs only the suites that called it
        }
      } catch { /* the page closed or navigated away */ }
      try {
        const { coverage } = await bounded(client.send('CSS.takeCoverageDelta', {}, sessionId));
        for (const r of coverage) if (r.used && s.sheets.has(r.styleSheetId)) { note(ran, s.sheets.get(r.styleSheetId)); noteAt(rules, s.sheets.get(r.styleSheetId), `${r.startOffset}-${r.endOffset}`); }
      } catch { /* the page closed */ }
    }));
  };
  let busy = false;
  const timer = setInterval(() => { if (busy || !suite) return; busy = true; take().finally(() => { busy = false; }); }, POLL_MS);

  return {
    begin(name) { suite = name; loaded = new Set(); ran = new Set(); api = new Set(); fns = new Map(); rules = new Map(); },
    async end() {
      if (!suite) return;
      const until = Date.now() + END_MS;
      while (busy && Date.now() < until) await new Promise(r => setTimeout(r, 20));
      await Promise.race([take(), new Promise(r => setTimeout(r, Math.max(0, until - Date.now())))]);
      fs.appendFileSync(outFile, JSON.stringify({ suite, loaded: [...loaded].sort(), ran: [...ran].sort(), api: [...api].sort(), fns: Object.fromEntries([...fns].map(([p, v]) => [p, [...v]])), rules: Object.fromEntries([...rules].map(([p, v]) => [p, [...v]])) }) + '\n');
      suite = null;
    },
    async close() { clearInterval(timer); try { await client.close(); } catch { /* already closed */ } },
  };
}
