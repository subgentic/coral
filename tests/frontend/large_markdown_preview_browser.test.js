// Task #27083: a 169 KB .md preview froze the page: the whole file was sanitized and laid out in one task. It is drawn in pieces: no task
// stalls the page, the first screen shows at once, and the finished preview is what one render of the file gives. Under 4x CPU the budget is 500 ms
// (125 ms on the unthrottled machine); one render of the file is about 1 s there.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const big = '# Large report\n\nSee [the last part][end].\n\n' + Array.from({ length: 1500 }, (_, i) => `## Section ${i}\n\nThe **quick** brown fox number ${i} jumps over \`the lazy dog\`.\n\n| a | b |\n|---|---|\n| ${i} | ${i * 2} |\n`).join('\n') + '\n[end]: https://example.com/end\n';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const http = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    let author; const problems = [];
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        author = await launchStandIn(http, { displayName: 'Writer' });
        const up = await fetch(BASE + `/api/agent/artifacts?session_id=${author.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': 'large-report.md', 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(big) });
        const saved = await up.json(); const hex = String(saved.digest).replace(/^sha256:/, '');
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            // the viewer and its renderer are loaded by a small file first: the budget is the large file's own
            await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => { window.__viewer = m; return true; })`);
            await ev(framesJs(5));
            await Emulation.setCPUThrottlingRate({ rate: 4 });
            const got = await ev(`(async () => {
                const long = []; const watch = new PerformanceObserver(l => long.push(...l.getEntries().map(e => Math.round(e.duration)))); watch.observe({ entryTypes: ['longtask'] });
                const md = () => document.querySelector('#artifact-viewer .artifact-viewer-markdown'); const t0 = performance.now(); let first = 0;
                window.__viewer.openArtifactViewer('${hex}', { filename: 'large-report.md', mediaType: 'text/markdown' });
                await new Promise((done, fail) => { const f = () => { if (!first && md()?.childElementCount > 20) first = performance.now() - t0; if (md()?.querySelector('a[href="https://example.com/end"]') && md().getElementsByTagName('table').length === 1500) return done(); if (performance.now() - t0 > 30000) return fail(new Error('not drawn: blocks ' + md()?.childElementCount + ', tables ' + md()?.getElementsByTagName('table').length + ', links ' + [...(md()?.querySelectorAll('a') || [])].map(a => a.outerHTML).slice(0, 3).join(' '))); setTimeout(f, 50); }; f(); });
                await ${framesJs(3, 10000)}; await new Promise(r => requestIdleCallback(r, { timeout: 2000 })); watch.disconnect(); // the work after the draw is measured too: until the page is idle
                return { first: Math.round(first), worst: Math.max(0, ...long) };
            })()`);
            await Emulation.setCPUThrottlingRate({ rate: 1 });
            console.log(`${width}: longest task ${got.worst} ms, first screen ${got.first} ms (4x CPU)`);
            if (got.worst > 500) problems.push(`${width}: a ${got.worst} ms task while the preview was drawn (4x CPU)`);
            if (got.first > 2500) problems.push(`${width}: the first screen took ${got.first} ms (4x CPU)`);
            const same = await ev(`(async () => {
                const m = await import((window.__coralStatic || '/static/') + 'utils.js'); const whole = document.createElement('div'); whole.innerHTML = m.renderMarkdownStrict(${JSON.stringify(big)}, 'artifact');
                const shown = document.querySelector('#artifact-viewer .artifact-viewer-markdown'); const shape = el => [...el.querySelectorAll('h1,h2,h3,p,table,a[href^="https"]')].map(n => n.tagName + ':' + (n.getAttribute('aria-level') || '') + ':' + n.textContent).join('\\n');
                return { equal: shape(whole) === shape(shown), whole: shape(whole).length, shown: shape(shown).length };
            })()`);
            if (!same.equal) problems.push(`${width}: the preview differs from one render of the file (${same.shown} against ${same.whole} characters)`);
            await ev(`window.__viewer = null; true`);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS a 169 KB Markdown preview draws in pieces, no long freeze, same result, at 1280 and 390');
    } finally { if (author) await author.stop().catch(() => {}); await client.close(); }
    process.exit(0);
})().catch(e => { console.error(e.message || e); process.exit(1); });
