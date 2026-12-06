// One Analytics load measurement (task #24599, goal #376) against a running isolated Coral.
// usage: node measure.mjs <label> <baseUrl> <coralBin> <dataDir> <width> <out.json>
// Signs in with a one-time link (coral open --print), settles on Home, then opens the Analytics tab and records, in page time from that click:
//   firstPaintMs  first frame where the Analytics view shows a section with content (more than 40 characters of text)
//   fullLoadMs    the last Analytics /api/ request start or end, or DOM change in the view, before the first 2 s with neither (none in flight), within 60 s; null if never quiet.
//                 The page-wide polls (/api/system/*, /api/live/*, /api/cloud/status, /api/board/projects) are left out.
//   fullLoadPageMs the same with every /api/ request, the whole page
//   heightMovePx  largest minus smallest height of the view from first paint to 60 s (the page jumping while you read)
//   cls           layout shift score after the click
//   idlePer30s    /api/ requests started between 60 s and 120 s after the click, per 30 s
//   topIdle       the busiest paths in that same window, as counts over the whole 60 s (not per 30 s: halve them to compare with idlePer30s)
// Needs headless Chrome and chrome-remote-interface (CRI=<path to the module>, default tests/frontend/node_modules).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const CDP = require(process.env.CRI || path.join(here, '../../frontend/node_modules/chrome-remote-interface'));
const [label, base, bin, dataDir, widthS, out] = process.argv.slice(2);
const width = Number(widthS);
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OBSERVE_MS = Number(process.env.OBSERVE_MS || 120000), LOAD_CAP_MS = 60000, QUIET_MS = 2000;
const pause = ms => new Promise(r => setTimeout(r, ms));

const RECORDER = `(() => {
  const R = window.__an = { start: null, fetches: [], muts: [], heights: [], firstPaint: null, cls: 0 };
  const of = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (R.start === null || !/\\/api\\//.test(url)) return of.apply(this, arguments);
    const rec = { url: url.replace(location.origin, '').replace(/\\?.*$/, ''), s: performance.now(), e: null };
    R.fetches.push(rec);
    const done = () => { rec.e = performance.now(); };
    const p = of.apply(this, arguments);
    p.then(r => { r.clone().arrayBuffer().then(done, done); }, done);
    return p;
  };
  try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (R.start !== null && e.startTime >= R.start && !e.hadRecentInput) R.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  const view = () => document.getElementById('cost-dashboard-view');
  new MutationObserver(list => {
    if (R.start === null) return;
    const v = view(); if (!v) return;
    if (list.some(m => v.contains(m.target))) { const t = performance.now(); if (!R.muts.length || t - R.muts[R.muts.length - 1] > 5) R.muts.push(t); }
  }).observe(document, { childList: true, subtree: true, characterData: true });
  const frame = () => {
    try { if (R.start !== null) {
      const v = view(), t = performance.now();
      if (v && v.getClientRects().length) {
        const h = v.scrollHeight, last = R.heights[R.heights.length - 1];
        if (!last || last[1] !== h) R.heights.push([t - R.start, h]);
        if (R.firstPaint === null && [...v.querySelectorAll('.cost-section')].some(s => s.getClientRects().length && s.textContent.trim().length > 40)) R.firstPaint = t - R.start;
      }
    } } catch (e) { window.__anErr = String(e); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})();`;

(async () => {
  const link = execFileSync(bin, ['open', '--print'], { env: { ...process.env, CORAL_URL: base, CORAL_DATA_DIR: dataDir }, encoding: 'utf8' }).match(/http\S+login_token=\w+/)[0];
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'an24599-prof-')), cport = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${cport}`, `--user-data-dir=${prof}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--mute-audio'], { stdio: 'ignore' });
  let client;
  try {
    for (let i = 0; i < 80 && !client; i++) { try { client = await CDP({ port: cport }); } catch { await pause(250); } }
    if (!client) throw new Error('Chrome did not open its debugging port');
    const { Page, Runtime, Network, Emulation } = client;
    await Page.enable(); await Network.enable(); await Runtime.enable();
    await Emulation.setDeviceMetricsOverride({ width, height: width > 500 ? 800 : 844, deviceScaleFactor: 1, mobile: width < 500 });
    if (width < 500) await Emulation.setTouchEmulationEnabled({ enabled: true });
    await Page.addScriptToEvaluateOnNewDocument({ source: RECORDER });
    const ev = async x => { const r = await Runtime.evaluate({ expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description)); return r.result.value; };
    await Page.navigate({ url: link }); await Page.loadEventFired();
    await ev(`new Promise(r => { const t = setInterval(() => { if (window.switchNavTab) { clearInterval(t); r(true); } }, 100); })`);
    await pause(4000); // Home settles (its own first reads) before Analytics opens
    // every /api/ request the page starts after the click, with bytes, from the network itself (fetch, XHR, anything)
    const reqs = []; let open = false; const byId = new Map();
    Network.requestWillBeSent(e => { if (open && e.request.url.includes('/api/')) { const r = { url: e.request.url.replace(base, '').replace(/\?.*$/, ''), wall: Date.now(), bytes: 0 }; reqs.push(r); byId.set(e.requestId, r); } });
    Network.loadingFinished(e => { const r = byId.get(e.requestId); if (r) r.bytes = e.encodedDataLength; });
    const t0 = Date.now(); open = true;
    await ev(`window.__an.start = performance.now(); window.switchNavTab('tokens'); true`);
    await pause(OBSERVE_MS);
    const R = await ev(`(() => { const R = window.__an; return { start: R.start, fetches: R.fetches.map(f => [f.s - R.start, f.e === null ? null : f.e - R.start, f.url]), muts: R.muts.map(t => t - R.start), heights: R.heights, firstPaint: R.firstPaint, cls: R.cls, updating: /Updating/i.test((document.getElementById('cost-dashboard-view') || {}).textContent || ''), nodes: document.getElementsByTagName('*').length }; })()`);
    if (process.env.AN_DEBUG) console.log(JSON.stringify({ start: R.start, fetches: R.fetches.length, muts: R.muts.length, heights: R.heights.length, dbg: await ev(`(() => { const v = document.getElementById('cost-dashboard-view'); return { v: !!v, rects: v ? v.getClientRects().length : -1, secs: v ? v.querySelectorAll('.cost-section').length : -1, active: document.querySelector('.view.active, [data-view].active')?.id, err: window.__anErr || null, vis: document.visibilityState }; })()`) }));
    // full load: walk the timeline of request starts/ends and changes in the view; the first gap of QUIET_MS with nothing in flight ends the load.
    // fullLoadMs counts only the Analytics reads (the page-wide polls below are left out); fullLoadPageMs counts every /api/ read, the whole page.
    const PAGE_POLLS = /^\/api\/(system\/|live\/|cloud\/status|board\/projects)/;
    const loadEnd = fetches => {
      const events = [...R.muts, ...fetches.map(f => f[0]), ...fetches.filter(f => f[1] !== null).map(f => f[1])].filter(t => t <= LOAD_CAP_MS).sort((a, b) => a - b);
      const inFlight = t => fetches.some(f => f[0] <= t && (f[1] === null || f[1] > t));
      if (R.firstPaint === null) return null;
      let last = R.firstPaint;
      for (const t of [...events.filter(t => t > R.firstPaint), Infinity]) {
        if (t - last >= QUIET_MS && !inFlight(last + 1)) return last;
        last = Math.max(last, t);
        if (last > LOAD_CAP_MS) return null;
      }
      return null;
    };
    const fullLoad = loadEnd(R.fetches.filter(f => !PAGE_POLLS.test(f[2]))), fullLoadPage = loadEnd(R.fetches);
    const hs = R.heights.filter(([t]) => R.firstPaint !== null && t <= LOAD_CAP_MS);
    const atFirst = R.heights.filter(([t]) => t <= (R.firstPaint ?? 0)).pop();
    const after = [...(atFirst ? [atFirst] : []), ...hs.filter(([t]) => t > R.firstPaint)].map(([, h]) => h);
    const heightMove = after.length ? Math.max(...after) - Math.min(...after) : null;
    const idle = reqs.filter(r => r.wall - t0 >= 60000 && r.wall - t0 < 120000);
    const first60 = reqs.filter(r => r.wall - t0 < 60000);
    const top = list => Object.entries(list.reduce((m, r) => ((m[r.url] = (m[r.url] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]).slice(0, 12);
    const res = {
      label, width, firstPaintMs: R.firstPaint === null ? null : Math.round(R.firstPaint), fullLoadMs: fullLoad === null ? null : Math.round(fullLoad), fullLoadPageMs: fullLoadPage === null ? null : Math.round(fullLoadPage),
      heightMovePx: heightMove, heightAtFirstPaint: atFirst ? atFirst[1] : null, heightFinal: R.heights.length ? R.heights[R.heights.length - 1][1] : null,
      cls: +R.cls.toFixed(3), idlePer30s: idle.length / 2, idleKBPer30s: Math.round(idle.reduce((s, r) => s + r.bytes, 0) / 2048),
      first60Reqs: first60.length, first60KB: Math.round(first60.reduce((s, r) => s + r.bytes, 0) / 1024), updatingAtEnd: R.updating, domNodes: R.nodes,
      topFirst60: top(first60), topIdle: top(idle), heights: R.heights.map(([t, h]) => [Math.round(t), h]),
    };
    fs.writeFileSync(out, JSON.stringify(res));
    console.log(`${label} ${width}: firstPaint ${res.firstPaintMs} ms, fullLoad ${res.fullLoadMs} ms (whole page ${res.fullLoadPageMs} ms), height move ${res.heightMovePx} px, idle ${res.idlePer30s}/30 s, first 60 s ${res.first60Reqs} reqs`);
  } finally {
    if (client) await client.close().catch(() => {});
    chrome.kill('SIGTERM');
    await pause(500);
    fs.rmSync(prof, { recursive: true, force: true });
  }
})().catch(e => { console.error('FAIL', e.stack || e.message); process.exit(1); });
