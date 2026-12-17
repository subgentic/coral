// Task #27083: a 169 KB .md preview froze the page: the whole file was sanitized and laid out in one task. It is drawn in pieces: no task
// stalls the page, the first screen shows at once, and the finished preview is what one render of the file gives. The budgets are shares of one render
// of the whole file, timed first on the same machine under the same 4x CPU (about 1 s on the Mac, several on Linux): drawn in one task, the longest task is all of it.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const { launchStandIn } = require('./helpers/stand_in_agent');
const { guardSettings } = require('./helpers/settings_guard');
const { removeBoards } = require('./helpers/board_cleanup');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');

const bigWith = other => '# Large report\n\nSee [the last part][end].\n\n' + Array.from({ length: 1500 }, (_, i) => `${i === 1200 ? `[the other file](coral://artifacts/${other})\n\n` : ''}## Section ${i}\n\nThe **quick** brown fox number ${i} jumps over \`the lazy dog\`.\n\n| a | b |\n|---|---|\n| ${i} | ${i * 2} |\n`).join('\n') + '\n[end]: https://example.com/end\n';

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const http = async (method, p, body) => { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
    let author; const problems = [], B = 'bigmd-' + Date.now().toString(36);
    const guard = await guardSettings(); // the first comment on a computer makes its comment identity (artifact_comments_owner_id): put back at the end
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        author = await launchStandIn(http, { displayName: 'Writer' });
        // the Edit button asks the team the file is in whether the person may edit it
        const live = (await http('GET', '/api/sessions/live')).data, agent = (Array.isArray(live) ? live : live.sessions || []).find(x => x.session_id === author.sid);
        assert.ok((await http('POST', `/api/board/${B}/subscribe`, { subscriber_id: 'Writer', job_title: 'Writer', session_name: `${agent.agent_type}-${author.sid}` })).status < 300);
        const upload = async (name, text) => { const up = await fetch(BASE + `/api/agent/artifacts?session_id=${author.sid}`, { method: 'POST', headers: { 'X-Coral-Session-Token': author.token, 'Content-Type': 'application/octet-stream', 'X-Artifact-Name': name, 'X-Artifact-Media-Type': 'text/markdown' }, body: Buffer.from(text) }); return String((await up.json()).digest).replace(/^sha256:/, ''); };
        const other = await upload('other.md', '# Other\n\nThe linked file.\n');
        const QUOTE = 'brown fox number 1400 ';
        for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width, height, deviceScaleFactor: 1, mobile });
            const big = bigWith(other) + `\nRead at ${width}.\n`, hex = await upload(`large-report-${width}.md`, big); // a file for each width: the timing is of a file with no comment yet
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev, 'startup', 'liveList', 'liveListLoaded', 'settings');
            // the viewer and its renderer are loaded by a small file first: the budget is the large file's own
            await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(m => { window.__viewer = m; return true; })`);
            await ev(framesJs(5));
            await Emulation.setCPUThrottlingRate({ rate: 4 });
            const oneGo = await ev(`(async () => {
                const m = await import((window.__coralStatic || '/static/') + 'utils.js'); const t = performance.now();
                const box = document.createElement('div'); box.style.cssText = 'position:absolute;top:0;left:0;width:100%;visibility:hidden'; box.innerHTML = m.renderMarkdownStrict(${JSON.stringify(big)}, 'artifact'); document.body.appendChild(box); box.getBoundingClientRect();
                const ms = Math.round(performance.now() - t); box.remove(); return ms;
            })()`);
            await ev(framesJs(5));
            const got = await ev(`(async () => {
                const long = []; const watch = new PerformanceObserver(l => long.push(...l.getEntries().map(e => Math.round(e.duration)))); watch.observe({ entryTypes: ['longtask'] });
                const md = () => document.querySelector('#artifact-viewer .artifact-viewer-markdown'); const t0 = performance.now(); let first = 0;
                window.__viewer.openArtifactViewer('${hex}', { filename: 'large-report.md', mediaType: 'text/markdown' });
                await new Promise((done, fail) => { const f = () => { if (!first && md()?.childElementCount > 20) first = performance.now() - t0; if (md()?.querySelector('a[href="https://example.com/end"]') && md().getElementsByTagName('table').length === 1500) return done(); if (performance.now() - t0 > 30000) return fail(new Error('not drawn: blocks ' + md()?.childElementCount + ', tables ' + md()?.getElementsByTagName('table').length + ', links ' + [...(md()?.querySelectorAll('a') || [])].map(a => a.outerHTML).slice(0, 3).join(' '))); setTimeout(f, 50); }; f(); });
                await ${framesJs(3, 10000)}; await new Promise(r => requestIdleCallback(r, { timeout: 2000 })); watch.disconnect(); // the work after the draw is measured too: until the page is idle
                return { first: Math.round(first), worst: Math.max(0, ...long) };
            })()`);
            await Emulation.setCPUThrottlingRate({ rate: 1 });
            console.log(`${width}: longest task ${got.worst} ms, first screen ${got.first} ms (4x CPU; one render of the file ${oneGo} ms)`);
            if (got.worst > 0.6 * oneGo) problems.push(`${width}: a ${got.worst} ms task while the preview was drawn (one render of the file is ${oneGo} ms)`);
            if (got.first > 1.2 * oneGo) problems.push(`${width}: the first screen took ${got.first} ms (one render of the file is ${oneGo} ms)`);
            const same = await ev(`(async () => {
                const m = await import((window.__coralStatic || '/static/') + 'utils.js'); const whole = document.createElement('div'); whole.innerHTML = m.renderMarkdownStrict(${JSON.stringify(big)}, 'artifact');
                const shown = document.querySelector('#artifact-viewer .artifact-viewer-markdown'); const shape = el => [...el.querySelectorAll('h1,h2,h3,p,table,a[href^="https"]')].map(n => n.tagName + ':' + (n.getAttribute('aria-level') || '') + ':' + n.textContent).join('\\n');
                return { equal: shape(whole) === shape(shown), whole: shape(whole).length, shown: shape(shown).length };
            })()`);
            if (!same.equal) problems.push(`${width}: the preview differs from one render of the file (${same.shown} against ${same.whole} characters)`);
            // Back from a linked file returns to the place left, far down the file
            const DOC = `document.querySelector('#artifact-viewer .artifact-viewer-markdown')`, whole = `${DOC}?.getElementsByTagName('table').length === 1500`;
            const SCROLLER = `(() => { const d = document.querySelector('#artifact-viewer'); return ['.artifact-viewer-body', '.artifact-viewer-main', '.artifact-viewer-content'].map(q => d.querySelector(q)).find(e => e && e.scrollHeight > e.clientHeight + 50); })()`;
            const left = await ev(`(() => { ${DOC}.querySelector('a.mb-artifact-ref').scrollIntoView({ block: 'center' }); return ${SCROLLER}.scrollTop; })()`);
            await ev(`${DOC}.querySelector('a.mb-artifact-ref').click(); true`);
            await waitFor(`/The linked file/.test(${DOC}?.textContent || '')`, `${width}: the linked file`, 10000);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-back').click(); true`);
            await waitFor(whole, `${width}: back at the large file`, 20000);
            await ev(framesJs(5));
            const at = await ev(`${SCROLLER}.scrollTop`);
            if (Math.abs(at - left) > 2) problems.push(`${width}: Back left the reader at ${at}, not ${left}`);
            // comments stay on their words after the editor is opened and cancelled
            const posted = await ev(`fetch('/api/artifacts/${hex}/comments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ anchor: { quote: QUOTE }, body: 'here' }))} }).then(r => r.status)`);
            assert.ok(posted < 300 || posted === 409, `comment: ${posted}`);
            const marked = `(() => { const r = [...(CSS.highlights.get('ac-comment') || [])][0]; return !!r && r.startContainer.isConnected && r.toString().trim() === ${JSON.stringify(QUOTE.trim())}; })()`;
            await ev(`window.__viewer.closeArtifactViewer?.(); document.querySelector('#artifact-viewer .artifact-viewer-close')?.click(); true`);
            await ev(`window.__viewer.openArtifactViewer('${hex}', { filename: 'large-report.md', mediaType: 'text/markdown', server: 'local', board: '${B}' }); true`);
            await waitFor(`${whole} && ${marked}`, `${width}: the comment is marked`, 20000);
            await waitFor(`document.querySelector('#artifact-viewer .artifact-viewer-edit')?.hidden === false && !document.querySelector('#artifact-viewer .artifact-viewer-edit').disabled`, `${width}: Edit is offered`, 10000);
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-edit').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer .amd-cancel')`, `${width}: the editor`, 20000);
            await ev(`document.querySelector('#artifact-viewer .amd-cancel').click(); true`);
            await waitFor(whole, `${width}: the preview again`, 20000);
            await waitFor(marked, `${width}: the comment is marked after Cancel`, 5000).catch(() => problems.push(`${width}: after Cancel the comment is no longer marked`));
            await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
            if (width === 1280) {
                // 5,120 complete paragraphs of 2 KiB. Count the text added in each
                // mutation batch, including the first draw, without timing the machine.
                const huge = await upload('ten-mib.md', ('x'.repeat(2046) + '\n\n').repeat(5120));
                await ev(`(() => {
                    window.__batches = [];
                    const observer = new MutationObserver(records => {
                        let added = 0;
                        for (const record of records) for (const node of record.addedNodes) {
                            if (node.nodeType !== 1) continue;
                            if (node.matches('.artifact-viewer-markdown > p')) added += node.textContent.length;
                            else for (const p of node.querySelectorAll('.artifact-viewer-markdown > p')) added += p.textContent.length;
                        }
                        if (added) __batches.push(added);
                    });
                    observer.observe(document.querySelector('#artifact-viewer .artifact-viewer-body'), { childList: true, subtree: true });
                    window.__stopBatches = () => observer.disconnect();
                    window.__viewer.openArtifactViewer('${huge}', { filename: 'ten-mib.md', mediaType: 'text/markdown' });
                    return true;
                })()`);
                await waitFor(`${DOC}?.getElementsByTagName('p').length === 5120 && !${DOC}.hasAttribute('aria-busy')`, 'the complete 10 MiB preview', 60000);
                const batches = await ev('(__stopBatches(), __batches)');
                assert.equal(batches.reduce((a, b) => a + b, 0), 5120 * 2046, 'every paragraph drawn once');
                assert.ok(Math.max(...batches) <= 24000, '10 MiB preview drew up to ' + Math.max(...batches) + ' characters per piece');
                await ev(`document.querySelector('#artifact-viewer .artifact-viewer-close').click(); true`);
            }
            await ev(`window.__viewer = null; true`);
        }
        assert.deepEqual(problems, [], problems.join('\n'));
        console.log('PASS a 169 KB Markdown preview draws in pieces, no long freeze, same result, at 1280 and 390');
    } finally { if (author) await author.stop().catch(() => {}); await removeBoards(ev, [B]).catch(() => {}); await guard.restore(); await client.close(); }
    process.exit(0);
})().catch(e => { console.error(e.message || e); process.exit(1); });
