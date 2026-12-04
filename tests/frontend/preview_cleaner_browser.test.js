// #627 (#626): an HTML preview with scripts off makes no connection. A CSP does not cover <link rel=preconnect>, prerender,
// dns-prefetch or prefetch, and meta refresh, nested frames, <object> and <noscript> can load on their own, so preview_doc.js
// cleans the file first (cleanPreviewHTML: inert DOMParser, remove, repeat until it settles, else show the source).
// Real Chrome against an isolated Coral (see run_cdp_suites.mjs). A collector on 127.0.0.1 counts TCP CONNECTIONS as well as
// requests: a preconnect opens a socket and sends nothing. Three real paths are checked: sandboxedDoc() in preview_doc.js (the artifact preview,
// version compare, version history and custom views' source), preview_content.js (the Files tab), and the artifact viewer.
// A CONTROL frame gets the same files without the cleaner and must reach the collector, so a run that sees nothing proves something.
const assert = require('node:assert/strict');
const http = require('node:http');
const CDP = require('chrome-remote-interface');
const base = require('./test_base').BASE;
const { waitFor } = require('./helpers/wait');

(async () => {
    let conns = 0; const hits = [];
    const collector = http.createServer((req, res) => { hits.push(req.method + ' ' + req.url); res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>reached</h1>'); });
    const connLog = []; // what each connection was (its first bytes: an HTTP request, or 0001/0003 for a STUN/TURN message), so a failure says what reached the collector
    collector.on('connection', sock => { conns++; const e = { at: Date.now(), first: '' }; connLog.push(e); sock.once('data', b => { e.first = b.subarray(0, 4).toString('hex'); }); });
    await new Promise(r => collector.listen(0, '127.0.0.1', r));
    const P = collector.address().port, U = p => `http://127.0.0.1:${P}/${p}`;

    // Each file is static: no script needs to run for any of these to load (Security, #626 and #622 revision 4).
    const files = {
        'preconnect': `<link rel="preconnect" href="${U('')}">`,
        'prerender': `<link rel="prerender" href="${U('prerender')}">`,
        'prefetch': `<link rel="prefetch" href="${U('prefetch')}">`,
        'dns-prefetch': `<link rel="dns-prefetch" href="${U('')}">`,
        'meta refresh': `<meta http-equiv="refresh" content="0;url=${U('refresh')}">`,
        'iframe srcdoc': `<iframe srcdoc="<link rel=preconnect href=${U('')}><link rel=prerender href=${U('nested')}>"></iframe>`,
        'template shadowrootmode': `<div><template shadowrootmode="open"><link rel="preconnect" href="${U('')}"><link rel="prerender" href="${U('shadow')}"></template></div>`,
        'noscript': `<noscript><link rel="prerender" href="${U('noscript')}"></noscript>`,
        'noscript re-parse': `<noscript><p title="</noscript><link rel=prerender href=${U('reparse-noscript')}>"></p></noscript>`,
        'math/form re-parse': `<form><math><mtext></form><form><mglyph><style></math><link rel=prerender href=${U('reparse-math')}>`,
        'object/embed': `<object data="${U('object')}"></object><embed src="${U('embed')}">`,
        'svg and math template': `<svg><template></template></svg><math><template></template></math><link rel="prerender" href="${U('svg-template')}">`,
    };
    const names = Object.keys(files);
    const page = n => `<h1>${n}</h1>${files[n]}<p>after</p>`;

    const c = await CDP({ port: Number(process.env.CDP_PORT || 9222) });
    const ev = async expression => {
        const r = await c.Runtime.evaluate({ expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const settle = async () => { let last = -1; for (let i = 0; i < 20 && last !== conns + hits.length; i++) { last = conns + hits.length; await sleep(500); } await sleep(1500); }; // sleep-ok: the check is that NOTHING arrives, so there is no event to wait for: wait until the counts stop moving, then a little longer
    const reset = () => { conns = 0; hits.length = 0; connLog.length = 0; };
    try {
        await c.Page.enable();
        await c.Page.navigate({ url: base }); await c.Page.loadEventFired();
        await ev(`(async () => { const S = window.__coralStatic || '/static/'; window.sf = await import(S + 'sandbox_frame.js'); window.pd = await import(S + 'preview_doc.js'); window.pc = await import(S + 'preview_content.js'); return true; })()`);

        // CONTROL: the same files in the same locked frame and policy, without the cleaner. The collector must see them.
        reset();
        await ev(`(() => { const DOC = ${JSON.stringify(names.map(page))};
            for (const html of DOC) { const f = sf.lockFrame(document.createElement('iframe')); f.className = 'probe';
                f.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \\'none\\'; style-src \\'unsafe-inline\\'; img-src data:; font-src data:; base-uri \\'none\\'; form-action \\'none\\'">' + html; document.body.append(f); }
            return true; })()`);
        await settle();
        const control = { conns, hits: [...hits] };
        assert.ok(control.conns > 0, `CONTROL: the uncleaned files reach the collector in this Chrome, so the checks below can see a leak: ${JSON.stringify(control)}`);
        await ev(`document.querySelectorAll('iframe.probe').forEach(f => f.remove()); true`);
        await sleep(500); // sleep-ok: late connections from the removed control frames land before the counts are reset

        // 1. sandboxedDoc(): the artifact preview, version compare, version history, custom views' source.
        reset();
        await ev(`(() => { for (const html of ${JSON.stringify(names.map(page))}) { const f = sf.lockFrame(document.createElement('iframe')); f.className = 'probe'; f.srcdoc = pd.sandboxedDoc(html); document.body.append(f); } return true; })()`);
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'sandboxedDoc: no connection and no request from any static file');
        const kept = await ev(`[...document.querySelectorAll('iframe.probe')].map(f => f.srcdoc).filter(d => !/<h1>/.test(d)).length`);
        assert.equal(kept, 0, 'each cleaned file keeps its own text');
        await ev(`document.querySelectorAll('iframe.probe').forEach(f => f.remove()); true`);

        // 2. preview_content.js: the Files tab's HTML preview.
        reset();
        await ev(`(() => { for (const html of ${JSON.stringify(names.map(page))}) { const d = document.createElement('div'); d.className = 'probe'; document.body.append(d); pc._renderContentView(d, html, 'x.html', 0, true); } return true; })()`);
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'Files tab preview: no connection and no request');
        assert.equal(await ev(`document.querySelectorAll('div.probe iframe').length`), names.length, 'each file was drawn in a frame');
        await ev(`document.querySelectorAll('div.probe').forEach(f => f.remove()); true`);

        // 3. the artifact viewer, scripts off (the default): the real viewer with the file's bytes stubbed in the page.
        reset();
        const all = names.map(page).join('\n');
        await ev(`(() => { window.__body = ${JSON.stringify(all)}; const orig = window.fetch.bind(window);
            const json = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } }));
            window.fetch = (u, o) => { const url = String(u);
                if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/trust-preview/.test(url)) return json({ trusted: false });
                if (/\\/api\\/artifacts\\/[a-f0-9]{64}\\/(versions|comments)/.test(url)) return json(/comments/.test(url) ? { comments: [], locked: false, you: { kind: 'owner', can_comment: true, can_lock: true }, limits: {} } : []);
                if (/\\/api\\/artifacts\\/[a-f0-9]{64}/.test(url)) return Promise.resolve(new Response(window.__body, { status: 200, headers: { 'Content-Type': 'text/html' } }));
                return orig(u, o); };
            return true; })()`);
        await ev(`import((window.__coralStatic || '/static/') + 'artifact_viewer.js').then(v => v.openArtifactViewer('${'ab'.repeat(32)}', { filename: 'probe.html', mediaType: 'text/html', sourceNamed: false })).then(() => true)`);
        await waitFor(ev, `!!document.querySelector('#artifact-viewer .artifact-linked-preview iframe')`, 'the viewer drew the preview', { timeout: 10000 });
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'artifact viewer, scripts off: no connection and no request');

        await waitFor(ev, `[...document.querySelectorAll('#artifact-viewer iframe')].some(f => /artifact_marks_host\.html/.test(f.src))`, 'the viewer drew the marks host (#622)', { timeout: 10000 });
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'artifact viewer, the marks host: no connection and no request');
        await ev(`(() => { const c = document.querySelector('#artifact-viewer .artifact-viewer-close'); if (c) c.click(); return true; })()`);

        // 4. The marks host (#622, revision 4 section 7): Coral's nonce'd marking script runs there; the file's own script, on...= handler,
        // external script with integrity=, WebRTC (not covered by connect-src), a form submit and a clicked link must reach nothing.
        const RTC = `const pc = new RTCPeerConnection({ iceServers: [{ urls: 'turn:127.0.0.1:${P}?transport=tcp', username: 'u', credential: 'p' }] }); pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o));`;
        const active = {
            'script: fetch, image, WebRTC': `<script>fetch('${U('fetch')}'); new Image().src = '${U('img')}'; ${RTC}</script>`,
            'handler: WebRTC': `<img src="data:," onerror="${RTC.replace(/"/g, '&quot;')}">`,
            'external script with integrity': `<script src="${U('ext.js')}" integrity="sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="></script>`,
            'form submit': `<form action="${U('form')}" method="post"><input name="a" value="b"><button>go</button></form>`,
            'clicked remote link': `<a id="l" href="${U('link')}">go</a>`,
            'meta refresh': `<meta http-equiv="refresh" content="0;url=${U('refresh')}">`,
        };
        const activeNames = Object.keys(active), activePage = n => `<h1>${n}</h1>${active[n]}<p>after</p>`;
        // CONTROL: the same files in a frame where scripts run with no policy must reach the collector
        await sleep(500); reset(); // sleep-ok: late connections from the viewer land before the counts are reset
        await ev(`(() => { for (const html of ${JSON.stringify(activeNames.map(activePage))}) { const f = document.createElement('iframe'); f.className = 'probe'; f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = html; document.body.append(f); } return true; })()`);
        await settle();
        const activeControl = { conns, hits: [...hits] };
        assert.ok(activeControl.conns > 0 && activeControl.hits.length > 0, `CONTROL: the files' scripts reach the collector when they run: ${JSON.stringify(activeControl)}`);
        await ev(`document.querySelectorAll('iframe.probe').forEach(f => f.remove()); true`);
        await settle(); reset(); // the control's late connections (a TURN-over-TCP retry under a slow CPU) land before the counts are reset
        await ev(`(async () => { const hm = await import((window.__coralStatic || '/static/') + 'artifact_html_marks.js');
            for (const html of ${JSON.stringify([...activeNames.map(activePage), ...names.map(page)])}) { const w = document.createElement('div'); w.className = 'probe'; const f = document.createElement('iframe'); w.append(f); document.body.append(w); await hm.mountMarks(w, f, html, 'probe'); }
            return true; })()`);
        // the person clicks the link and the form's button in each file (the debugger reaches the opaque-origin frames, the page cannot)
        const hostsReady = async () => { const { targetInfos } = await c.Target.getTargets(); return targetInfos.filter(t => t.type === 'iframe' && /artifact_marks_host\.html/.test(t.url)); };
        let hosts = [];
        for (let i = 0; i < 50 && hosts.length < activeNames.length + names.length; i++) { hosts = await hostsReady(); await sleep(100); } // sleep-ok: polls the target list, which has no event here
        assert.equal(hosts.length, activeNames.length + names.length, 'every file is in a marks host');
        let clicked = 0, marking = 0;
        for (const h of hosts) {
            const { sessionId } = await c.Target.attachToTarget({ targetId: h.targetId, flatten: true });
            try {
                await c.send('Page.enable', {}, sessionId);
                const { frameTree } = await c.send('Page.getFrameTree', {}, sessionId);
                const child = (frameTree.childFrames || [])[0];
                if (!child) continue;
                const { executionContextId } = await c.send('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'probe' }, sessionId);
                const r = await c.send('Runtime.evaluate', { contextId: executionContextId, returnByValue: true, expression: `(() => { let n = 0; document.querySelectorAll('a#l').forEach(a => { a.click(); n++; }); document.querySelectorAll('form button').forEach(b => { b.click(); n++; }); return { n, marking: typeof CSS.highlights === 'object' && !!document.scripts[0] && /coral-marks-hello|marks/.test(document.scripts[0].textContent) }; })()` }, sessionId);
                clicked += r.result.value.n; if (r.result.value.marking) marking++;
            } finally { await c.Target.detachFromTarget({ sessionId }).catch(() => {}); }
        }
        assert.equal(clicked, 2, 'the link and the form were clicked');
        assert.equal(marking, hosts.length, "Coral's marking script is first in every file's frame");
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'the marks host: no connection and no request from any script, handler, WebRTC, form, link or static hint: ' + JSON.stringify(connLog));
        await ev(`document.querySelectorAll('div.probe').forEach(f => f.remove()); true`);

        // 5. A REAL pointer on links in the marks host (Security, #622 step 3a review 3: a press on a remote link opened a connection, a click two, and a #link blanked the preview).
        // The cleaner keeps a leaving link's address only as data, and the marking script scrolls a #link itself: hover, press and click reach nothing and the file stays.
        await sleep(500); reset(); // sleep-ok: as above
        const LINKS = `<h1 id="top">links</h1><p><a id="far" href="${U('pressed')}">a remote link</a></p><p><a id="toc" href="#end">to the end</a></p>` +
            // an SVG animation that sets a remote href back on a link, over a #href and with no href at all (Security, #622 step 3b review 3)
            `<svg id="sv" width="400" height="30"><a id="anim1" href="#t"><set attributeName="href" to="${U('animated-set')}"/><text x="5" y="20">svg one</text></a>` +
            `<a id="anim2"><animate attributeName="xlink:href" values="${U('animated-xlink')}" dur="1s" fill="freeze"/><text x="200" y="20">svg two</text></a></svg>` + '<p>filler</p>'.repeat(80) + '<h2 id="end">The end</h2>';
        await ev(`(async () => { const hm = await import((window.__coralStatic || '/static/') + 'artifact_html_marks.js'); const w = document.createElement('div'); w.className = 'probe';
            w.style.cssText = 'position:fixed;left:0;top:0;width:700px;height:400px;z-index:2147483647;background:#fff'; const f = document.createElement('iframe'); f.style.cssText = 'width:700px;height:400px;border:0';
            w.append(f); document.body.append(w); await hm.mountMarks(w, f, ${JSON.stringify(LINKS)}, 'links'); return true; })()`);
        let lh = []; for (let i = 0; i < 50 && lh.length < 1; i++) { lh = await hostsReady(); if (!lh.length) await sleep(100); } // sleep-ok: polls the target list, which has no event here
        assert.equal(lh.length, 1, 'the links file is in a marks host');
        const inLinks = async (expression) => { const { sessionId } = await c.Target.attachToTarget({ targetId: lh[0].targetId, flatten: true });
            try { await c.send('Page.enable', {}, sessionId); let child = null; for (let i = 0; i < 50 && !child; i++) { const { frameTree } = await c.send('Page.getFrameTree', {}, sessionId); child = (frameTree.childFrames || [])[0]; if (!child) await sleep(100); } // sleep-ok: the child is written when the host has the file
                if (!child) return null;
                const { executionContextId } = await c.send('Page.createIsolatedWorld', { frameId: child.frame.id, worldName: 'links' }, sessionId);
                const r = await c.send('Runtime.evaluate', { contextId: executionContextId, returnByValue: true, expression }, sessionId); return r.result.value; }
            finally { await c.Target.detachFromTarget({ sessionId }).catch(() => {}); } };
        for (let i = 0; i < 50 && !(await inLinks(`!!document.getElementById('far')`)); i++) await sleep(100); // sleep-ok: the file is written into the child after the host loads
        const far = await inLinks(`(() => { const a = document.getElementById('far'), r = a.getBoundingClientRect(); return { href: a.getAttribute('href'), kept: a.getAttribute('data-coral-href'), x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        assert.equal(far.href, null, 'a leaving link has no href in the plain preview');
        assert.equal(far.kept, U('pressed'), 'its address is kept as data');
        const mouse = async (x, y) => { await c.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y }); await sleep(300); // sleep-ok: a hover that would preconnect has its moment
            await c.Input.dispatchMouseEvent({ type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await sleep(300); // sleep-ok: as above, for a press
            await c.Input.dispatchMouseEvent({ type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); };
        await mouse(far.x, far.y);
        const sv = await inLinks(`(() => { const box = id => { const r = document.getElementById(id).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
            return { anims: document.querySelectorAll('set, animate').length, one: box('anim1'), two: box('anim2') }; })()`);
        await mouse(sv.one.x, sv.one.y); await mouse(sv.two.x, sv.two.y);
        const toc = await inLinks(`(() => { const r = document.getElementById('toc').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await mouse(toc.x, toc.y);
        await sleep(500); // sleep-ok: the scroll is the browser's, with no event the page can see
        const after = await inLinks(`(() => { const e = document.getElementById('end'); return { file: !!document.getElementById('far'), endTop: e ? Math.round(e.getBoundingClientRect().top) : null, vh: innerHeight }; })()`);
        assert.ok(after && after.file && after.endTop !== null && after.endTop >= 0 && after.endTop < after.vh, 'a #link scrolls to its target and the file stays: ' + JSON.stringify(after));
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'a real hover, press and click on a remote link reach nothing: ' + JSON.stringify(connLog));
        assert.equal(sv.anims, 0, 'an SVG set or animate of an href is removed');
        await ev(`document.querySelectorAll('div.probe').forEach(f => f.remove()); true`);

        // 6. A REAL click on an SVG link whose href an animation sets, in the sandbox="" preview (sandboxedDoc: no marking script cancels the click there). Security, #622 step 3b
        // review 3: <set>/<animate> of an href put a remote address back and the click sent a GET. The cleaner removes them.
        await sleep(500); reset(); // sleep-ok: as above
        const SVG = `<!doctype html><body style="margin:0"><svg width="400" height="40"><a href="#t"><set attributeName="href" to="${U('svg-set')}"/><text x="5" y="25">svg one</text></a>` +
            `<a><animate attributeName="xlink:href" values="${U('svg-animate')}" dur="1s" fill="freeze"/><text x="200" y="25">svg two</text></a></svg></body>`;
        await ev(`(() => { const f = sf.lockFrame(document.createElement('iframe')); f.className = 'probe'; f.style.cssText = 'position:fixed;left:0;top:0;width:500px;height:60px;border:0;z-index:2147483647;background:#fff';
            f.srcdoc = pd.sandboxedDoc(${JSON.stringify(SVG)}); document.body.append(f); return true; })()`);
        await sleep(800); // sleep-ok: the frame paints and the animations begin (fill freeze), with no event the page can see
        for (const x of [25, 220]) {
            await c.Input.dispatchMouseEvent({ type: 'mouseMoved', x, y: 20 });
            await c.Input.dispatchMouseEvent({ type: 'mousePressed', x, y: 20, button: 'left', clickCount: 1 });
            await c.Input.dispatchMouseEvent({ type: 'mouseReleased', x, y: 20, button: 'left', clickCount: 1 });
            await sleep(300); // sleep-ok: a navigation the click would start has its moment
        }
        await settle();
        assert.deepEqual({ conns, hits }, { conns: 0, hits: [] }, 'a real click on an SVG link an animation points away reaches nothing in the sandbox="" preview: ' + JSON.stringify(connLog));
        await ev(`document.querySelectorAll('iframe.probe').forEach(f => f.remove()); true`);

        console.log(`preview_cleaner_browser.test.js: ok (control reached the collector: ${control.conns} connections, ${control.hits.length} requests; scripts control: ${activeControl.conns} connections, ${activeControl.hits.length} requests; cleaned and the marks host: none)`);
    } finally {
        await c.close().catch(() => {});
        collector.close();
    }
})().catch(e => { console.error(e); process.exit(1); });
