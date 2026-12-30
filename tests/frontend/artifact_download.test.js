// Unit test for hub artifact downloads and the HTML artifact frame (jsdom, no browser):
//   node artifact_download.test.js
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM } = require('jsdom');

(async () => {
    const dir = path.resolve(__dirname, '../../coral-go/pkg/frontend/static');
    const dom = new JSDOM('<!doctype html><body><script type="application/json" id="coral-boot">{"mode":"cloud"}</script></body>', { url: 'https://hub.example/' });
    for (const k of ['window', 'document', 'location', 'Blob', 'URL', 'HTMLElement', 'Event']) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const m = await import(pathToFileURL(path.join(dir, 'artifact_download.js')).href);
    const f = await import(pathToFileURL(path.join(dir, 'sandbox_frame.js')).href);

    // ── file names ──
    const s = m.sanitizeDownloadName;
    assert.strictEqual(s('report.html'), 'report.html');
    assert.strictEqual(s('../../etc/passwd'), 'passwd');
    assert.strictEqual(s('C:\\Users\\x\\evil.exe'), 'evil.exe');
    assert.strictEqual(s('.hidden'), 'hidden');
    assert.strictEqual(s('...'), 'artifact');
    assert.strictEqual(s(''), 'artifact');
    assert.strictEqual(s(null), 'artifact');
    assert.strictEqual(s('a\u0000b\r\nc\u202e.txt'), 'abc.txt');
    assert.strictEqual(s('x'.repeat(300)).length, 100);
    assert.strictEqual(s('dir/'), 'artifact');
    // trailing dots/spaces, reserved characters, Windows device names
    assert.strictEqual(s('report.txt.'), 'report.txt');
    assert.strictEqual(s('report.txt . . '), 'report.txt');
    assert.strictEqual(s('a:b*c?d"e<f>g|h.txt'), 'abcdefgh.txt');
    assert.strictEqual(s('::**'), 'artifact');
    for (const r of ['CON', 'con', 'NUL', 'prn', 'AUX', 'COM1', 'com9', 'LPT1', 'lpt9', 'CON.txt', 'nul.tar.gz']) assert.strictEqual(s(r), '_' + r, r);
    for (const ok of ['COM0', 'COM10', 'LPT0', 'console.txt', 'nullable', 'conx.txt', 'my.con']) assert.strictEqual(s(ok), ok, ok);
    assert.strictEqual(s('x'.repeat(99) + '. . '), 'x'.repeat(99));
    assert.strictEqual(s('a'.repeat(98) + ' .txt').length <= 100, true);

    // ── download: blob type, anchor, revoke, no navigation ──
    const body = new TextEncoder().encode('%PDF-fake').buffer;
    const mk = (over = {}) => ({ ok: true, status: 200, headers: { get: k => (over.len !== undefined && k === 'Content-Length' ? String(over.len) : null) }, arrayBuffer: async () => over.buf || body });
    let fetched = null, blobs = [], clicked = [], revoked = [], opened = 0;
    globalThis.fetch = async (u, init) => { fetched = { u, init }; return fetched.next || mk(); };
    dom.window.URL.createObjectURL = b => { blobs.push(b); return 'blob:https://hub.example/1'; };
    dom.window.URL.revokeObjectURL = u => revoked.push(u);
    dom.window.open = () => { opened++; };
    dom.window.HTMLAnchorElement.prototype.click = function () { clicked.push({ href: this.href, download: this.download, inDom: this.isConnected }); };

    await m.downloadArtifact('/api/remote/s/api/artifacts/' + 'a'.repeat(64), '../weird name.pdf');
    assert.strictEqual(fetched.init.method, 'GET');
    assert.strictEqual(fetched.init.cache, 'no-store');
    assert.strictEqual(blobs.length, 1);
    assert.strictEqual(blobs[0].type, 'application/octet-stream');
    assert.deepStrictEqual(clicked, [{ href: 'blob:https://hub.example/1', download: 'weird name.pdf', inDom: true }]);
    await new Promise(r => setTimeout(r, 10));
    assert.deepStrictEqual(revoked, ['blob:https://hub.example/1']);
    assert.strictEqual(opened, 0);
    assert.strictEqual(dom.window.document.querySelectorAll('a').length, 0, 'the temporary anchor is removed');

    // declared type never reaches the blob
    fetched = null; blobs.length = 0;
    globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: k => (k === 'Content-Type' ? 'text/html' : null) }, arrayBuffer: async () => body });
    await m.downloadArtifact('/api/artifacts/' + 'b'.repeat(64), 'page.html');
    assert.strictEqual(blobs[0].type, 'application/octet-stream');

    // cross-origin and failures
    await assert.rejects(m.downloadArtifact('https://evil.example/x', 'x'), /same-origin/);
    await assert.rejects(m.downloadArtifact('/static/app.js', 'x'), /same-origin API/);
    globalThis.fetch = async () => ({ ok: false, status: 403, headers: { get: () => null } });
    await assert.rejects(m.downloadArtifact('/api/artifacts/' + 'c'.repeat(64), 'x'), /403/);

    // size cap: by header, and by actual bytes when no Content-Length reaches the hub
    const big = m.MAX_DOWNLOAD_BYTES + 1;
    assert.strictEqual(m.MAX_DOWNLOAD_BYTES, 25 * 1024 * 1024);
    blobs.length = 0;
    globalThis.fetch = async () => mk({ len: big });
    await assert.rejects(m.downloadArtifact('/api/artifacts/' + 'd'.repeat(64), 'x'), /too large/);
    globalThis.fetch = async () => mk({ buf: new ArrayBuffer(big) });
    await assert.rejects(m.downloadArtifact('/api/artifacts/' + 'e'.repeat(64), 'x'), /too large/);
    globalThis.fetch = async () => mk({ buf: new ArrayBuffer(m.MAX_DOWNLOAD_BYTES) });
    await m.downloadArtifact('/api/artifacts/' + 'f'.repeat(64), 'x');
    assert.strictEqual(blobs.length, 1, 'exactly the cap is allowed');

    // ── bindDownload / wireDownloads on the hub: no href, click fetches ──
    globalThis.fetch = async (u) => { fetched = { u }; return mk(); };
    const a = dom.window.document.createElement('a');
    a.href = '/api/remote/s/api/artifacts/' + '1'.repeat(64); a.setAttribute('download', 'n'); a.target = '_blank';
    m.bindDownload(a, '/api/remote/s/api/artifacts/' + '1'.repeat(64), 'n.bin');
    assert.strictEqual(a.hasAttribute('href'), false);
    assert.strictEqual(a.hasAttribute('target'), false);
    assert.strictEqual(a.getAttribute('role'), 'button');
    clicked.length = 0;
    const ev = new dom.window.Event('click', { cancelable: true });
    a.dispatchEvent(ev);
    assert.strictEqual(ev.defaultPrevented, true);
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(clicked.length, 1);
    assert.strictEqual(clicked[0].download, 'n.bin');

    const root = dom.window.document.createElement('div');
    root.innerHTML = '<a href="/x" download data-artifact-download="/api/remote/s/api/artifacts/' + '2'.repeat(64) + '" data-artifact-name="z.txt">Download</a><a href="https://e/x">other</a>';
    m.wireDownloads(root);
    assert.strictEqual(root.querySelector('a[data-artifact-download]').hasAttribute('href'), false);
    assert.strictEqual(root.querySelectorAll('a')[1].getAttribute('href'), 'https://e/x');

    // ── Hub #30036: downloadMarkdownArtifact requires stored Content-Disposition filename ──
    const md = await import(pathToFileURL(path.resolve(__dirname, '../../coral-go/pkg/frontend/static/artifact_markdown_download.js')).href);
    const cdResp = (cd, extra = {}) => ({
        ok: extra.ok !== undefined ? extra.ok : true,
        status: extra.status || 200,
        headers: { get: k => {
            const lk = String(k).toLowerCase();
            if (lk === 'content-disposition') return cd;
            if (lk === 'content-type') return extra.type || 'application/vnd.android.package-archive';
            if (lk === 'content-length' && extra.len !== undefined) return String(extra.len);
            return null;
        } },
        arrayBuffer: async () => extra.buf || body,
    });
    blobs.length = 0; clicked.length = 0;
    globalThis.fetch = async (u) => { fetched = { u }; return cdResp('attachment; filename="demo.apk"'); };
    await md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '3'.repeat(64) + '?v=2');
    assert.strictEqual(blobs.length, 1);
    assert.strictEqual(blobs[0].type, 'application/octet-stream');
    assert.strictEqual(clicked.length, 1);
    assert.strictEqual(clicked[0].download, 'demo.apk');

    // RFC 5987 filename* takes precedence and path traversal is stripped
    blobs.length = 0; clicked.length = 0;
    globalThis.fetch = async () => cdResp("attachment; filename=\"fallback.bin\"; filename*=UTF-8''..%2F..%2Fdemo%20v2.patch");
    await md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '4'.repeat(64) + '?v=2');
    assert.strictEqual(clicked[0].download, 'demo v2.patch');

    // Missing or empty Content-Disposition rejects without saving
    blobs.length = 0; clicked.length = 0;
    globalThis.fetch = async () => cdResp(null);
    await assert.rejects(md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '5'.repeat(64) + '?v=2'), /file name is unavailable/);
    globalThis.fetch = async () => cdResp('inline');
    await assert.rejects(md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '5'.repeat(64) + '?v=2'), /file name is unavailable/);
    assert.strictEqual(blobs.length, 0);
    assert.strictEqual(clicked.length, 0);

    // 503, offline, and non-same-origin/non-API URLs reject without saving
    globalThis.fetch = async () => cdResp('attachment; filename="demo.apk"', { ok: false, status: 503 });
    await assert.rejects(md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '5'.repeat(64) + '?v=2'), /503/);
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(md.downloadMarkdownArtifact('/api/remote/srv-1/api/artifacts/' + '5'.repeat(64) + '?v=2'), /Failed to fetch/);
    await assert.rejects(md.downloadMarkdownArtifact('https://evil.example/api/artifacts/' + '5'.repeat(64)), /not a same-origin/);
    await assert.rejects(md.downloadMarkdownArtifact('/other/' + '5'.repeat(64)), /not a same-origin/);
    assert.strictEqual(blobs.length, 0);
    assert.strictEqual(clicked.length, 0);

    // ── Hub #30036: wireMarkdownDownloads strict matching & origin enforcement ──
    const dApk = 'a'.repeat(64), dPatch = 'b'.repeat(64), dUpper = 'C'.repeat(64), dWrong = 'd'.repeat(64), d65 = 'e'.repeat(65);
    const mdRoot = dom.window.document.createElement('div');
    mdRoot.innerHTML = [
        `<a data-file-ref-raw="/api/artifacts/${dApk}">Misleading Label.exe</a>`,
        `<a data-file-ref-raw="/api/artifacts/${dPatch}?v=2">Patch Label</a>`,
        `<a data-file-ref-raw="/api/artifacts/${dUpper}">Upper Label</a>`,
        `<a data-file-ref-raw="/api/remote/other-box/api/artifacts/${dWrong}">Wrong Computer</a>`,
        `<a data-file-ref-raw="/api/artifacts/${d65}">Too Long Digest</a>`,
        `<a data-file-ref-raw="/api/artifacts/${dApk}?v=2&extra=1">Extra Query</a>`,
        `<a data-file-ref-raw="sibling.md">Sibling</a>`,
    ].join('');
    md.wireMarkdownDownloads(mdRoot, 'srv-origin');
    const mdLinks = [...mdRoot.querySelectorAll('a')];
    for (let i = 0; i < 3; i++) {
        assert.strictEqual(mdLinks[i].hasAttribute('data-file-ref-raw'), false, `exact link ${i} consumes data-file-ref-raw`);
        assert.strictEqual(mdLinks[i].hasAttribute('href'), false, `exact link ${i} has no href`);
        assert.strictEqual(mdLinks[i].getAttribute('role'), 'button', `exact link ${i} is role=button`);
    }
    for (let i = 3; i < mdLinks.length; i++) {
        assert.strictEqual(mdLinks[i].hasAttribute('data-file-ref-raw'), true, `rejected link ${i} stays untouched`);
        assert.strictEqual(mdLinks[i].getAttribute('role'), null, `rejected link ${i} is not a download button`);
    }

    // Clicking wired Markdown links routes to originating server with ?v=2 and uses stored Content-Disposition name (not Markdown label)
    const calls = [];
    blobs.length = 0; clicked.length = 0;
    globalThis.fetch = async (u) => {
        calls.push(u);
        if (u.includes(dApk)) return cdResp('attachment; filename="demo.apk"');
        if (u.includes(dPatch)) return cdResp('attachment; filename="demo.patch"');
        return cdResp('attachment; filename="upper.bin"');
    };
    for (let i = 0; i < 3; i++) mdLinks[i].dispatchEvent(new dom.window.Event('click', { cancelable: true }));
    await new Promise(r => setTimeout(r, 30));
    assert.deepStrictEqual(calls, [
        `https://hub.example/api/remote/srv-origin/api/artifacts/${dApk}?v=2`,
        `https://hub.example/api/remote/srv-origin/api/artifacts/${dPatch}?v=2`,
        `https://hub.example/api/remote/srv-origin/api/artifacts/${dUpper.toLowerCase()}?v=2`,
    ]);
    assert.deepStrictEqual(clicked.map(c => c.download), ['demo.apk', 'demo.patch', 'upper.bin']);

    // Clicking rejected links produces zero extra fetches
    const beforeRejected = calls.length;
    for (let i = 3; i < mdLinks.length; i++) mdLinks[i].dispatchEvent(new dom.window.Event('click', { cancelable: true }));
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(calls.length, beforeRejected, 'rejected links produce no requests');

    // null, empty, and local origins produce no download buttons
    for (const badServer of [null, undefined, '', 'local']) {
        const box = dom.window.document.createElement('div');
        box.innerHTML = `<a data-file-ref-raw="/api/artifacts/${dApk}">Label</a>`;
        md.wireMarkdownDownloads(box, badServer);
        const link = box.querySelector('a');
        assert.strictEqual(link.getAttribute('role'), null, `server=${String(badServer)} must not bind button`);
        assert.strictEqual(link.hasAttribute('data-file-ref-raw'), true, `server=${String(badServer)} leaves data-file-ref-raw intact`);
    }

    // ── HTML artifact frame: nothing is granted ──
    const fr = dom.window.document.createElement('iframe');
    f.lockFrame(fr);
    assert.strictEqual(fr.getAttribute('sandbox'), '');
    for (const bad of ['allow-scripts', 'allow-same-origin', 'allow-top-navigation', 'allow-forms', 'allow-popups']) assert.ok(!fr.getAttribute('sandbox').includes(bad));
    assert.strictEqual(fr.getAttribute('csp'), "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:"); // #3593
    const doc = f.sandboxedDoc('<h1>x</h1><script>alert(1)</script>');
    assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\''));
    assert.ok(doc.includes("form-action 'none'") && doc.includes("base-uri 'none'"));

    console.log('artifact_download.test.js: ok');
})().catch(e => { console.error(e); process.exit(1); });
