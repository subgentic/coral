// A .diff or .patch artifact opens in the diff viewer (#26349): a plain 'diff --git' patch, 'git format-patch' mail and a combined diff of a merge ('diff --cc'), at 1280 and 390.
// Each file is a section with its name, its +/- count and the read-only merge view the Files panel uses (added and removed lines in their colours); a combined file is shown as its text with no error;
// View text shows the whole file as text and ← Diff view returns; a long line scrolls inside its file, never the page. The artifact routes are stubbed; nothing is stored.
const assert = require('node:assert/strict');
const { connect } = require('./agent_view_harness');
const BASE = require('./test_base').BASE;
const { coralReady, framesJs } = require('./helpers/wait');
const { TOUCH_AREA } = require('./helpers/touch_area');

const LONG = 'const message = "' + 'a long line that an agent wrote without a break '.repeat(8) + '";';
const PLAIN = ['diff --git a/app/main.go b/app/main.go', 'index 1111111..2222222 100644', '--- a/app/main.go', '+++ b/app/main.go', '@@ -1,4 +1,5 @@', ' package main', ' ', '-func main() {}', '+func main() {', '+\tprintln("hi")', '+}', ' // end',
    'diff --git a/web/app.js b/web/app.js', 'new file mode 100644', 'index 0000000..3333333', '--- /dev/null', '+++ b/web/app.js', '@@ -0,0 +1,2 @@', '+' + LONG, '+export default message;', ''].join('\n');
const MAIL = ['From 0123456789abcdef0123456789abcdef01234567 Mon Sep 17 00:00:00 2001', 'From: Frontend Dev <dev@example.invalid>', 'Date: Sun, 13 Dec 2026 10:00:00 +0000', 'Subject: [PATCH] Say hello on start', '', 'The app now says hello.', '---', ' app/main.go | 3 ++-', ' 1 file changed, 2 insertions(+), 1 deletion(-)', '',
    'diff --git a/app/main.go b/app/main.go', 'index 1111111..2222222 100644', '--- a/app/main.go', '+++ b/app/main.go', '@@ -1,3 +1,4 @@', ' package main', '-func main() {}', '+func main() {', '+\tprintln("hello")', ' // end', '-- ', '2.43.0', ''].join('\n');
const CC = ['diff --cc app/main.go', 'index 1111111,2222222..0000000', '--- a/app/main.go', '+++ b/app/main.go', '@@@ -1,4 -1,4 +1,8 @@@', '  package main', '', '++<<<<<<< HEAD', ' +func main() { println("ours") }', '++=======', '+ func main() { println("theirs") }', '++>>>>>>> topic', '  // end',
    'diff --git a/README.md b/README.md', '--- a/README.md', '+++ b/README.md', '@@ -1 +1 @@', '-Old', '+New', ''].join('\n');
const MANY = Array.from({ length: 203 }, (_, k) => [`diff --git a/f${k}.txt b/f${k}.txt`, '--- a/f' + k + '.txt', '+++ b/f' + k + '.txt', '@@ -1 +1 @@', '-old ' + k, '+new ' + k].join('\n')).join('\n') + '\n';
const FILES = [['a'.repeat(64), 'v2146-fix.diff', PLAIN, 'text/x-diff'], ['b'.repeat(64), '0001-say-hello.patch', MAIL, 'application/octet-stream'], ['c'.repeat(64), 'v2146-26313-conflict.diff', CC, 'text/plain'], ['d'.repeat(64), 'many-files.diff', MANY, 'text/x-diff']];

const STUB = `(() => {
    const real = window.fetch, F = ${JSON.stringify(FILES)};
    const json = o => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    window.fetch = (u, o) => {
        const url = String(u);
        if (/\\/api\\/artifacts\\/[0-9a-f]{64}\\/versions/.test(url)) return json([]);
        if (/\\/api\\/artifacts\\/[0-9a-f]{64}\\/comments/.test(url)) return json({ comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} });
        const m = /\\/api\\/artifacts\\/([0-9a-f]{64})(\\?.*)?$/.exec(url), f = m && F.find(x => x[0] === m[1]);
        if (f) return Promise.resolve(new Response(f[2], { status: 200, headers: { 'Content-Type': f[3] } }));
        return real(u, o);
    };
    return true; })()`;

(async () => {
    const { client, Page, Emulation, ev, waitFor, PRELOAD, install } = await connect();
    const S = `(window.__coralStatic || '/static/')`;
    const shot = require('./helpers/browser_shot')(Page);
    try {
        await Page.enable(); await Page.addScriptToEvaluateOnNewDocument({ source: PRELOAD });
        for (const [w, h, mobile] of [[1280, 900, false], [390, 844, true]]) {
            await Emulation.setDeviceMetricsOverride({ width: w, height: h, deviceScaleFactor: 1, mobile }); await Emulation.setTouchEmulationEnabled({ enabled: mobile });
            await Page.navigate({ url: BASE + '/' }); await Page.loadEventFired(); await install(); await coralReady(ev);
            await ev(`window.__errors = []; window.addEventListener('error', e => window.__errors.push(String(e.message))); window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason && e.reason.message || e.reason))); true`);
            await ev(STUB);
            const open = async (hex, name) => {
                await ev(`import(${S} + 'artifact_viewer.js').then(v => v.openArtifactViewer('${hex}', { filename: '${name}' })).then(() => true)`);
                await waitFor(`(() => { const t = document.querySelector('#artifact-viewer .artifact-viewer-title'); return !!document.querySelector('#artifact-viewer .artifact-patch') && !!t && t.textContent.includes('${name}'); })()`, `${w} ${name}: drawn as diffs`, 15000);
            };
            const close = async () => { await ev(`document.querySelector('.artifact-viewer-close').click(); true`); await waitFor(`!document.querySelector('#artifact-viewer') || document.querySelector('#artifact-viewer').hidden`, `${w}: the viewer closed`, 4000); };
            const pageFits = () => ev(`(() => ({ doc: document.documentElement.scrollWidth, vw: innerWidth, body: (() => { const b = document.querySelector('.artifact-viewer-body'); return [b.scrollWidth, b.clientWidth]; })() }))()`);

            // 1. a plain patch: two files, their counts, the merge view with added and removed lines
            await open(FILES[0][0], FILES[0][1]);
            await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-patch-file .cm-editor').length === 2`, `${w}: an editor per file`, 15000);
            const p = await ev(`(() => { const v = document.querySelector('#artifact-viewer'), files = [...v.querySelectorAll('.artifact-patch-file')];
                return { count: v.querySelector('.artifact-patch-count').textContent, names: files.map(f => f.querySelector('.artifact-patch-name').textContent), stats: files.map(f => f.querySelector('.artifact-patch-stat').textContent),
                    added: v.querySelectorAll('.cm-changedLine').length, removed: v.querySelectorAll('.cm-deletedChunk').length, meta: files[1].querySelector('.artifact-patch-meta')?.textContent || '', text: !!v.querySelector('pre.artifact-viewer-text'),
                    long: (() => { const s = files[1].querySelector('.cm-scroller'); return [s.scrollWidth, s.clientWidth]; })() }; })()`);
            console.log('   ' + w + ' plain ' + JSON.stringify(p));
            assert.equal(p.count, '2 files');
            assert.deepEqual(p.names, ['app/main.go', 'web/app.js']);
            assert.deepEqual(p.stats, ['+3 −1', '+2 −0']);
            assert.ok(p.added >= 5 && p.removed >= 1, 'added and removed lines carry the diff colours: ' + JSON.stringify(p));
            assert.match(p.meta, /new file mode/);
            assert.ok(!p.text, 'not the text view');
            assert.ok(p.long[0] > p.long[1], 'the long line scrolls inside its file: ' + JSON.stringify(p.long));
            let fit = await pageFits();
            assert.ok(fit.doc <= fit.vw && fit.body[0] <= fit.body[1] + 1, `${w}: no sideways scroll of the page or the viewer: ` + JSON.stringify(fit));
            await shot(`patch-plain-${w}`);
            // View text shows the whole file as text; ← Diff view returns
            const tall = sel => ev(`(() => { const e = document.querySelector('${sel}'); return e ? Math.round((${TOUCH_AREA})(e).h) : -1; })()`);
            if (mobile) assert.ok(await tall('#artifact-viewer .artifact-patch-text-btn') >= 44, `${w}: View text is a touch target (44 px): ` + await tall('#artifact-viewer .artifact-patch-text-btn'));
            await ev(`document.querySelector('.artifact-patch-text-btn').click(); true`);
            await waitFor(`!!document.querySelector('#artifact-viewer pre.artifact-viewer-text') && !document.querySelector('#artifact-viewer .artifact-patch')`, `${w}: View text shows the text`, 4000);
            if (mobile) assert.ok(await tall('#artifact-viewer .artifact-patch-back') >= 44, `${w}: \u2190 Diff view is a touch target (44 px): ` + await tall('#artifact-viewer .artifact-patch-back'));
            assert.ok((await ev(`document.querySelector('#artifact-viewer pre.artifact-viewer-text').textContent.includes('diff --git a/web/app.js b/web/app.js')`)), 'the text is the whole file');
            // comments keep working: the text view takes a comment on a selection, as any text file does
            await ev(`(() => { const code = document.querySelector('#artifact-viewer pre.artifact-viewer-text code'), r = document.createRange(), n = code.firstChild; r.setStart(n, 0); r.setEnd(n, 20); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); return true; })()`);
            await waitFor(`!document.querySelector('.ac-selbtn').hidden`, `${w}: Add comment shows for a selection in the text`, 4000);
            await ev(`getSelection().removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); true`);
            await ev(`document.querySelector('.artifact-patch-back').click(); true`);
            await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-patch-file .cm-editor').length === 2`, `${w}: ← Diff view returns`, 8000);
            await close();

            // 2. format-patch mail: its headers and message above the file; the signature is not in the hunk
            await open(FILES[1][0], FILES[1][1]);
            await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-patch-file .cm-editor').length === 1`, `${w}: the mail's file has its editor`, 15000);
            const m = await ev(`(() => { const v = document.querySelector('#artifact-viewer'), notes = [...v.querySelectorAll('.artifact-patch-note')].map(n => n.textContent);
                return { notes, stat: v.querySelector('.artifact-patch-stat').textContent, editor: v.querySelector('.artifact-patch-file .cm-content').textContent }; })()`);
            console.log('   ' + w + ' mail ' + JSON.stringify({ notes: m.notes.map(n => n.slice(0, 40)), stat: m.stat }));
            assert.ok(m.notes[0].includes('Subject: [PATCH] Say hello on start') && m.notes[0].includes('The app now says hello.'), 'the mail headers and message are shown');
            assert.equal(m.stat, '+2 −1');
            assert.ok(!m.editor.includes('2.43.0'), 'the signature is not part of the diff');
            assert.ok(m.notes.some(n => n.includes('2.43.0')), 'the signature is shown after the file');
            await ev(framesJs(10));
            assert.ok(await ev(`!document.querySelector('#artifact-viewer').hidden`), `${w}: the viewer is still open`);
            await shot(`patch-mail-${w}`);
            await close();

            // 3. a combined diff: no error; the merge file is its text, the two-sided file after it is a diff
            await open(FILES[2][0], FILES[2][1]);
            await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-patch-file .cm-editor').length === 1`, `${w}: the README file has its editor`, 15000);
            const c = await ev(`(() => { const v = document.querySelector('#artifact-viewer'), files = [...v.querySelectorAll('.artifact-patch-file')];
                return { names: files.map(f => f.querySelector('.artifact-patch-name').textContent), stats: files.map(f => f.querySelector('.artifact-patch-stat').textContent), raw: files[0].querySelector('.artifact-patch-raw')?.textContent || '', meta: files[0].querySelector('.artifact-patch-meta')?.textContent || '' }; })()`);
            console.log('   ' + w + ' cc ' + JSON.stringify({ names: c.names, stats: c.stats, meta: c.meta }));
            assert.deepEqual(c.names, ['app/main.go', 'README.md']);
            assert.deepEqual(c.stats, ['Merge', '+1 −1']);
            assert.ok(c.raw.startsWith('@@@ -1,4 -1,4 +1,8 @@@') && c.raw.includes('++<<<<<<< HEAD') && c.raw.includes('+ func main() { println("theirs") }'), 'the combined file is its text, both prefix columns kept: ' + c.raw);
            assert.match(c.meta, /combined diff/);
            // a blank line in a combined hunk (its prefix spaces stripped) does not end the hunk (#26366): the lines after it stay in the file, none spill into a text note
            assert.ok(c.raw.includes('package main\n  \n++<<<<<<< HEAD'), 'the stripped blank line is a context line in the hunk: ' + JSON.stringify(c.raw.slice(0, 80)));
            assert.equal(await ev(`document.querySelectorAll('#artifact-viewer .artifact-patch-note').length`), 0, 'nothing of the hunk became a text note');
            fit = await pageFits();
            assert.ok(fit.doc <= fit.vw && fit.body[0] <= fit.body[1] + 1, `${w}: no sideways scroll with the combined diff: ` + JSON.stringify(fit));
            await shot(`patch-cc-${w}`);
            await close();

            // 4. a patch of 203 files (#26366): the first 200 are diffs (an editor each), a note, and the other 3 are their text: no unbounded editor count
            if (!mobile) {
                await open(FILES[3][0], FILES[3][1]);
                await waitFor(`document.querySelectorAll('#artifact-viewer .artifact-patch-file .cm-editor').length === 200`, `${w}: 200 editors`, 30000);
                const k = await ev(`(() => { const v = document.querySelector('#artifact-viewer'); return { files: v.querySelectorAll('.artifact-patch-file').length, editors: v.querySelectorAll('.cm-editor').length, raw: [...v.querySelectorAll('.artifact-patch-raw')].map(p => p.textContent), cap: v.querySelector('.artifact-patch-cap')?.textContent || '', capBefore: v.querySelector('.artifact-patch-cap')?.nextElementSibling?.querySelector('.artifact-patch-name')?.textContent }; })()`);
                console.log('   ' + w + ' many ' + JSON.stringify({ ...k, raw: k.raw.length }));
                assert.equal(k.files, 203); assert.equal(k.editors, 200);
                assert.equal(k.cap, 'The first 200 files are shown as diffs. The other 3 are shown as text.');
                assert.equal(k.capBefore, 'f200.txt', 'the note sits before the first file shown as text');
                assert.deepEqual(k.raw, ['@@ -1 +1 @@\n-old 200\n+new 200', '@@ -1 +1 @@\n-old 201\n+new 201', '@@ -1 +1 @@\n-old 202\n+new 202']);
                await close();
            }

            // 5. the Team Artifacts pane (the Operator's screenshot: the file beside the list) draws through the same renderArtifact with the list's renderText: diffs there too, and View text
            await ev(`(async () => { const host = document.createElement('div'); host.id = 'patch-pane'; host.style.cssText = 'position:fixed;top:0;right:0;width:${Math.min(420, w)}px;height:600px;overflow:auto;background:var(--bg-primary);z-index:99999'; document.body.append(host);
                const [{ renderArtifact }, { renderText }] = await Promise.all([import(${S} + 'artifact_preview.js'), import(${S} + 'artifact_item.js')]);
                await renderArtifact(host, 'coral://artifacts/${FILES[0][0]}', { filename: '${FILES[0][1]}', mediaType: 'text/x-diff' }, { signal: new AbortController().signal, isStale: () => false, renderContent: renderText, openEntry: () => {}, setMeta: () => {} }); return true; })()`);
            await waitFor(`document.querySelectorAll('#patch-pane .artifact-patch-file .cm-editor').length === 2`, `${w}: the Team Artifacts pane draws the patch as diffs`, 15000);
            await ev(`document.querySelector('#patch-pane .artifact-patch-text-btn').click(); true`);
            await waitFor(`!!document.querySelector('#patch-pane pre.artifact-viewer-text') && !!document.querySelector('#patch-pane .artifact-patch-back')`, `${w}: the pane's View text`, 4000);
            await ev(`document.querySelector('#patch-pane .artifact-patch-back').click(); true`);
            await waitFor(`document.querySelectorAll('#patch-pane .artifact-patch-file .cm-editor').length === 2 && !document.querySelector('#patch-pane .artifact-patch-back')`, `${w}: the pane's ← Diff view`, 8000);
            await ev(`document.getElementById('patch-pane').remove(); true`);

            const errors = await ev(`window.__errors`);
            assert.deepEqual(errors, [], `${w}: no page errors`);
        }
        console.log('# pass 1');
    } finally { await client.close(); }
})().catch(e => { console.error(e); process.exit(1); });
