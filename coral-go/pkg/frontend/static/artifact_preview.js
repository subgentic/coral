import { formatBytes } from './format.js';
/* Coral artifact rendering for the preview pane (manifests, reports, media, sandboxed HTML) */

import { renderJSONPreview } from './preview_json.js';
import { state } from './state.js';
import { importOnce } from './import_once.js';
import { CORAL_ARTIFACT_URI_RE, resolveArtifactSource, manifestDownload } from './artifact_address.js'; // the two the preview pane needs at once live there (start); the renderer below loads on first use (#17351)
export { resolveArtifactSource, manifestDownload };
import { escapeHtml, escapeAttr, renderImagePanes } from './utils.js';
const { renderJSONReport } = await importOnce('./artifact_report.js'); // lazy, retried if it fails to load
import { serverUrl, isCloud, artifactPath, boardTeamKey, LOCAL_SERVER, normServer, splitKey, serverRow, artifactScriptsOn, artifactScriptsAllowed } from './server_base.js';
import { isSvg, svgDataUrl } from './image_source.js';
import { wireDownloads } from './artifact_download.js';
import { lockFrame, sandboxedDoc } from './sandbox_frame.js';
import { visibleName } from './artifact_names.js';
const { kindWord } = await importOnce('./artifact_kinds.js');
const { responseFilename: contentDispositionName } = await importOnce('./content_disposition.js'); // Content-Disposition describes the stored file; the artifact label may be extensionless or entirely different. Keep it independent of the UI title.

const { artifactPreviewBytes, artifactPreviewLimitText } = await importOnce('./artifact_preview_limit.js');
const MAX_ARTIFACT_MANIFEST_ENTRIES = 200;
 
function _sizeLabel(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size';
    if (bytes < 1024) return `${bytes} bytes`;
    return formatBytes(bytes);
}

// A file we do not preview says what it is in words (task #23280): the list's Type column uses the same table (artifact_kinds.js, task #23301).
const _kindLabel = (type, filename) => kindWord(type, filename) || (type && type !== 'application/octet-stream' ? type : 'File');
// Binary is never drawn as text (task #23280): a NUL byte or invalid UTF-8 in the first KB, whatever the type or the name says.
const BINARY_TEXT = 'This file is not previewed here. Download it to open it.';
function _looksBinary(bytes) {
    const head = bytes.subarray(0, 1024);
    if (head.includes(0)) return true;
    try { new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true }); return false; } catch { return true; }
}
const _binaryError = () => Object.assign(new Error(BINARY_TEXT), { binary: true });
// A Word document's words show above its card (task #23285), from a stored copy on this computer: the Hub never forwards that read.
const _isDocx = (types, names) => types.some(t => t === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || t === 'application/vnd.ms-word.document.macroenabled.12') || names.some(n => /\.doc[xm]$/i.test(n));
function _docxText(body, opened, types, names, source, ctx) {
    if (!opened || !_isDocx(types, names)) return;
    importOnce('./docx_text.js').then(m => m.showDocxText(body, { hex: opened[1], server: source.server, isStale: ctx.isStale, signal: ctx.signal })).catch(() => {});
}

function _renderFallback(container, { filename, type, size, url, reason }) {
    container.innerHTML = `<div class="inline-preview-artifact-fallback">
        <strong>${escapeHtml(filename || 'artifact')}</strong>
        <span>${escapeHtml(_kindLabel(type, filename))} · ${escapeHtml(_sizeLabel(size))}</span>
        <p>${escapeHtml(reason)}</p>
        <a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer" download data-artifact-download="${escapeAttr(url)}" data-artifact-name="${escapeAttr(filename || '')}">Download artifact</a>
    </div>`;
    wireDownloads(container);
}

async function _readText(response, maxBytes, signal) {
    if (!response.body || !response.body.getReader) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > maxBytes) throw new Error(artifactPreviewLimitText());
        if (_looksBinary(bytes)) throw _binaryError();
        return new TextDecoder().decode(bytes);
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            if (signal?.aborted) throw new DOMException('Preview cancelled', 'AbortError');
            const { value, done } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel();
                throw new Error(artifactPreviewLimitText());
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    if (_looksBinary(bytes)) throw _binaryError();
    return new TextDecoder().decode(bytes);
}

function _parseManifest(content) {
    let value;
    try { value = JSON.parse(content); } catch { return null; }
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ARTIFACT_MANIFEST_ENTRIES) return null;
    const entries = [];
    for (const item of value) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const name = typeof item.name === 'string' ? visibleName(item.name) : ''; // the uploader's text, made visible once here for every use (Security on #220)
        const uri = typeof item.uri === 'string' ? item.uri.trim() : '';
        const match = CORAL_ARTIFACT_URI_RE.exec(uri);
        const mediaType = typeof item.media_type === 'string' ? item.media_type.trim() : '';
        if (!name || name.length > 160 || !match || (mediaType && mediaType.length > 120)) return null;
        entries.push({ name, uri: `coral://artifacts/${match[1].toLowerCase()}`, media_type: mediaType });
    }
    return { entries, raw: content };
}


function _entryType(entry) {
    if (entry.media_type) return entry.media_type;
    const name = entry.name.toLowerCase();
    if (/\.md(?:own)?$/.test(name)) return 'Markdown';
    if (/\.json$/.test(name)) return 'JSON';
    if (/\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/.test(name)) return 'Image';
    if (/\.(?:txt|log|csv|ya?ml|toml|ini|conf|sh|js|ts|go|py|rs|css|html?)$/.test(name)) return 'Text';
    return 'Artifact';
}

function _renderManifest(body, manifest, filename, ctx, server) {
    const rows = manifest.entries.map((entry, index) => {
        const digest = CORAL_ARTIFACT_URI_RE.exec(entry.uri)[1];
        const name = visibleName(entry.name); // a manifest's entry names are the uploader's text (Security on #220)
        return `<li class="artifact-manifest-entry">
        <div class="artifact-manifest-main"><button type="button" class="artifact-manifest-open" data-manifest-index="${Number(index)}">
            <span class="artifact-manifest-name">${escapeHtml(name)}</span>
            <span class="artifact-manifest-type">${escapeHtml(_entryType(entry))}</span>
        </button><a class="artifact-manifest-download" href="${escapeAttr(serverUrl(artifactPath(digest), server))}" download="${escapeAttr(name)}" data-artifact-download="${escapeAttr(serverUrl(artifactPath(digest), server))}" data-artifact-name="${escapeAttr(name)}" aria-label="Download ${escapeAttr(name)}">Download</a></div>
        <span class="artifact-manifest-uri">${escapeHtml(entry.uri)}</span>
    </li>`;
    }).join('');
    body.innerHTML = `<div class="pane-head artifact-manifest-toolbar"><strong>${manifest.entries.length} file${manifest.entries.length === 1 ? '' : 's'}</strong><div class="artifact-manifest-actions"><button type="button" class="inline-preview-mode-btn artifact-manifest-raw">View raw JSON</button><button type="button" class="inline-preview-mode-btn artifact-manifest-download-raw">Download JSON</button></div></div><ul class="artifact-manifest-list">${rows}</ul>`;
    wireDownloads(body);
    // Entries open as their own tabs so the collection stays available.
    body.querySelectorAll('.artifact-manifest-open').forEach(button => button.addEventListener('click', () => {
        const entry = manifest.entries[Number(button.dataset.manifestIndex)];
        if (entry) ctx.openEntry(entry, server);
    }));
    body.querySelector('.artifact-manifest-raw')?.addEventListener('click', () => {
        ctx.renderContent(body, manifest.raw, filename, server);
        const back = document.createElement('button');
        back.type = 'button'; back.className = 'back-link artifact-manifest-back'; back.textContent = 'Back to file collection';
        back.addEventListener('click', () => _renderManifest(body, manifest, filename, ctx, server));
        body.prepend(back);
    });
    body.querySelector('.artifact-manifest-download-raw')?.addEventListener('click', () => {
        const blob = new Blob([manifest.raw], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename || 'manifest.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    });
}

/** Where an HTML preview's frame is put (task #26132). In the single-artifact viewer the frame goes into the zoom box (artifact_zoom.js) before it is connected: moving a connected frame there
 * dropped its document and loaded it again, so the plain preview's frame was made twice (a moment with none) and the scripts host frame loaded twice. Elsewhere (the detail pane) it is
 * appended as it was. Returns the element that now holds the frame in the wrapper. */
function placeFrame(wrapper, frame, host = wrapper) {
    if (!host.closest('#artifact-viewer .artifact-viewer-body')) { wrapper.append(frame); return frame; }
    const viewport = document.createElement('div'), stage = document.createElement('div');
    viewport.className = 'artifact-zoom-viewport'; stage.className = 'artifact-zoom-stage';
    stage.append(frame); viewport.append(stage); wrapper.append(viewport);
    return viewport;
}

function _renderSandboxed(body, { url, content, name, isStale }) {
    const wrapper = document.createElement('div');
    wrapper.className = 'artifact-linked-preview';
    const note = document.createElement('p');
    note.className = 'artifact-linked-notice notice notice-info notice-bar';
    note.textContent = url
        ? 'Linked preview: scripts and interactive features are disabled. Some sites block embedding; if the preview stays blank, use Open link.'
        : 'HTML preview: scripts, forms and external resources are disabled.'; // no 'Download the file for the original': a phone cannot act on it (the v2.1.31 phone walk M6, task #25096)
    if (!url) note.dataset.preview = 'file'; // a stored file: where scripts are offered, drawOffer says so in these words' place
    const frame = document.createElement('iframe');
    // A local frame normally settles on load, but a missing browser event must
    // not leave the viewer's prepared content hidden indefinitely.
    const ready = !url && new Promise(resolve => {
        const done = () => { clearTimeout(timer); frame.removeEventListener('load', done); frame.removeEventListener('error', done); resolve(); };
        const timer = setTimeout(done, 1000);
        frame.addEventListener('load', done, { once: true }); frame.addEventListener('error', done, { once: true });
    });
    frame.setAttribute('aria-label', `Preview of ${name || 'artifact'}`); // the frame's name for a screen reader; a title would show as a tooltip over the content (a ghost tooltip)
    lockFrame(frame); // empty sandbox + csp: no scripts, same-origin privilege, forms, popups, downloads or navigation
    wrapper.append(note);
    if (url) {
        const status = document.createElement('div');
        status.className = 'artifact-linked-status';
        status.setAttribute('role', 'status');
        status.textContent = 'Loading linked preview…';
        frame.addEventListener('load', () => { if (!isStale()) status.remove(); });
        frame.addEventListener('error', () => {
            if (!isStale()) status.textContent = 'The linked preview could not load. Use Open link to view it.';
        });
        wrapper.append(status);
        frame.src = url;
    } else {
        frame.srcdoc = sandboxedDoc(content);
    }
    if (url) wrapper.append(frame); else placeFrame(wrapper, frame, body); // a stored file's frame is zoomable: put in its zoom box before it loads, never moved after (task #26132)
    body.replaceChildren(wrapper);
    return ready;
}

function _scriptsNote(wrapper, text) {
    const note = document.createElement('p');
    note.className = 'artifact-scripts-line notice notice-info notice-bar';
    note.setAttribute('role', 'status');
    note.textContent = text;
    const first = wrapper.querySelector('.artifact-linked-notice, .artifact-scripts-bar');
    if (first) first.after(note); else wrapper.prepend(note);
    return note;
}

const _scriptsGen = new WeakMap();
const _bumpScriptsGen = (body) => { const n = (_scriptsGen.get(body) || 0) + 1; _scriptsGen.set(body, n); return n; };

function _cloudScriptsUnavailableLine(server) {
    if (!artifactScriptsOn()) return 'Scripts are not available through the Hub.';
    const row = serverRow(server);
    if (row?.owner !== true || row?.shared === true) return 'Only the owner can turn scripts on.';
    if (!artifactScriptsAllowed(server)) return 'Scripts are not available through the Hub.';
    return '';
}

/** The preview of an HTML file with the person's choice about scripts (#14730): trusted (this exact version) runs them in the host frame; otherwise the plain preview gets the "Run scripts…" offer.
 *  Never throws and fails closed: a trust that cannot be read, a hash that does not match or a file over the preview budget leaves the plain preview. In Cloud Hub mode (#29573, #29588), requires ALL FOUR:
 *  `bootConfig().artifact_scripts === true`, `owner === true`, `shared !== true`, and `trust_preview_signed === true` on a live row; otherwise stays plain preview with a neutral/owner status line and never reads trust or runs scripts. */
async function _scriptsFor(body, { hex, content, name, server, board, ctx, gen }) {
    try {
        const myGen = gen ?? _bumpScriptsGen(body);
        const wrapper = body.querySelector('.artifact-linked-preview');
        if (!wrapper) return;
        if (isCloud()) {
            const why = _cloudScriptsUnavailableLine(server);
            if (why) { _scriptsNote(wrapper, why); return; }
        }
        const isCurrent = () => !ctx.isStale() && _scriptsGen.get(body) === myGen && (!isCloud() || artifactScriptsAllowed(server)) && body.querySelector('.artifact-linked-preview') === wrapper;
        const scripts = await importOnce('./artifact_scripts.js');
        if (!isCurrent()) return;
        const plain = (line) => {
            _renderSandboxed(body, { content, name, isStale: ctx.isStale });
            const w = body.querySelector('.artifact-linked-preview');
            if (line) scripts.drawNote(w, line);
            return w;
        };
        if (new TextEncoder().encode(content).byteLength > artifactPreviewBytes()) { scripts.drawNote(wrapper, artifactPreviewLimitText()); return; }
        const offer = () => scripts.drawOffer(body.querySelector('.artifact-linked-preview') || wrapper, { hex, server, onTrusted: () => { if (isCurrent()) _scriptsFor(body, { hex, content, name, server, board, ctx }); } });
        if (!(await scripts.readTrust(hex, server))) { if (isCurrent()) offer(); return; }
        if (!isCurrent()) return;
        if ((await scripts.sha256Hex(content)) !== hex) { if (isCurrent()) scripts.drawNote(wrapper, 'Scripts are off: Coral could not check that this is the version you trusted.'); return; }
        if (!isCurrent()) return;
        const redrawn = () => body.dispatchEvent(new CustomEvent('coral-preview-redrawn', { bubbles: true })); // the viewer's "Sandboxed" chip follows the banner that is there now
        scripts.drawScripted(wrapper, {
            html: content, name, hex, place: placeFrame,
            turnOff: async () => {
                const offGen = _bumpScriptsGen(body);
                scripts.forgetStore(hex); // scripts off: what the file kept goes with them (task #23407)
                // Stop locally first (#381926) so the scripted frame is torn down immediately even if DELETE is slow or fails;
                // start writeTrustResult before redrawing so local sync fetch stubs observe DELETE immediately.
                const deleting = scripts.writeTrustResult(hex, server, false);
                wrapper.querySelector('iframe')?.coralDetach?.();
                const w = plain('');
                if (!isCloud() || artifactScriptsAllowed(server)) {
                    scripts.drawOffer(w, { hex, server, onTrusted: () => { if (!ctx.isStale() && _scriptsGen.get(body) === offGen && (!isCloud() || artifactScriptsAllowed(server))) _scriptsFor(body, { hex, content, name, server, board, ctx }); } });
                } else {
                    _scriptsNote(w, _cloudScriptsUnavailableLine(server));
                }
                redrawn();
                const res = await deleting;
                if (ctx.isStale() || res.trusted === false) return;
                const cur = body.querySelector('.artifact-linked-preview');
                if (cur) scripts.drawNote(cur, res.message || (isCloud()
                    ? 'Preview stopped. Could not turn off saved script permission.'
                    : 'Scripts are off here, but Coral could not save that. They may run again next time.'));
            },
        });
        redrawn();
        if (await ctx.standalone || !isCurrent()) return;
        scripts.forgetOlderVersions(hex, server, board);
        scripts.newerVersionExists(hex, server, board).then(newer => { if (newer && isCurrent() && body.querySelector('.artifact-scripts-bar')) scripts.drawNote(body.querySelector('.artifact-linked-preview'), 'A newer version of this file exists. Scripts are off for it until you turn them on there.'); });
    } catch { /* the plain preview stays */ }
}


function _watchCloudScriptsOwner(body, { content, filename, artifactPath, source, ctx, options, opened }) {
    if (!isCloud() || !artifactScriptsOn() || !options.scripts || !opened) return;
    let stateKey = _cloudScriptsUnavailableLine(source.server);
    const stop = () => { document.removeEventListener('coral:servers-updated', onServers); };
    const onServers = async () => {
        if (ctx.isStale() || !body.isConnected || ctx.signal?.aborted) { stop(); return; }
        const nextKey = _cloudScriptsUnavailableLine(source.server);
        if (nextKey === stateKey) return;
        stateKey = nextKey;
        const myGen = _bumpScriptsGen(body);
        const wrap = body.querySelector('.artifact-linked-preview');
        if (!wrap) return; // View source is currently open; returning to HTML preview will re-evaluate _scriptsFor
        wrap.querySelector('iframe')?.coralDetach?.();
        _renderSandboxed(body, { content, name: filename, isStale: ctx.isStale });
        if (ctx.isStale() || !body.isConnected || _scriptsGen.get(body) !== myGen) return;
        await _scriptsFor(body, { hex: opened[1], content, name: filename, server: source.server, board: options.board || '', ctx, gen: myGen });
        if (ctx.isStale() || !body.isConnected || _scriptsGen.get(body) !== myGen) return;
        body.dispatchEvent(new CustomEvent('coral-preview-redrawn', { bubbles: true }));
        if (ctx.renderContent && !body.querySelector('.artifact-html-source-btn')) {
            importOnce('./artifact_html_source.js').then(m => {
                if (!ctx.isStale() && body.isConnected && _scriptsGen.get(body) === myGen && !body.querySelector('.artifact-html-source-btn')) {
                    m.addToggle(body, { content, filename, path: artifactPath, source, ctx, options, opened, render: _renderSandboxed, scripts: _scriptsFor });
                }
            }).catch(() => {});
        }
    };
    document.addEventListener('coral:servers-updated', onServers);
    ctx.signal?.addEventListener('abort', stop, { once: true });
}

/** A .diff or .patch file (#26349), by its name or type, that holds a file diff. The test is cheap; the module that draws diffs loads only when it passes. */
function _isPatch(names, types, content) {
    return (names.some(n => /\.(?:diff|patch)$/i.test(n || '')) || types.some(t => /^text\/x-(?:diff|patch)$/i.test(t || ''))) && /^(?:diff --(?:git|cc|combined) |@@ )/m.test(content);
}
/** Draw a patch as diffs in the diff viewer's merge view, with View text to the text (ctx.renderContent, where comments can point into it) and \u2190 Diff view back. False when nothing was drawn: the caller shows the text. */
async function _renderPatch(body, content, path, server, ctx) {
    let m;
    try { m = await importOnce('./artifact_patch.js'); } catch { return false; }
    if (ctx.isStale()) return true;
    const draw = () => m.renderPatch(body, content, { isStale: ctx.isStale, showText: () => {
        m.dropPatch();
        ctx.renderContent(body, content, path, server);
        const back = document.createElement('button');
        back.type = 'button'; back.className = 'back-link artifact-patch-back'; back.textContent = '\u2190 Diff view';
        back.addEventListener('click', async () => { if (await draw().catch(() => false) && !ctx.isStale()) ctx.resetContent?.(); });
        body.insertBefore(back, body.firstChild);
    } });
    try { return await draw(); } catch { return false; }
}

/**
 * Render an artifact into `body`.
 * ctx: { signal, isStale(), renderContent(body, content, path, server), textKnown?(get) (a text file: get() is its whole raw text, a string or a promise of one, task #27554), resetContent?(), openEntry({name, uri, media_type}, server),
 *        setMeta({ title, filename }), typeResolved?({ mediaType, filename }), typeKnown?(entries|null), comments? }  (typeKnown: once, when the kind is known: the files of a manifest, so a Download can name the file and not the manifest (#9925), or null for any other artifact; a host with a Download offers none before it, #9941)
 * comments: the host's comments (attachComments), as the single-artifact viewer wires its own (the chat preview, task #27320): text the host draws is what they point into (#5311);
 * a file drawn any other way (a frame, a picture, a video, a download), and an HTML file back from View source, takes whole-document comments.
 */
/** The body's artifact's whole raw text, as ctx.textKnown is told it: a host that draws its toolbar apart from the body (the preview pane's artifact tab) asks here (task #27554). */
export const rawTextOf = new WeakMap();

export async function renderArtifact(body, uri, options, ctx) {
    rawTextOf.delete(body);
    { const told = ctx.textKnown; ctx = { ...ctx, textKnown: get => { if (ctx.isStale()) return; rawTextOf.set(body, get); told?.(get); } }; }
    const source = resolveArtifactSource(uri, options);
    if (!source) { body.innerHTML = '<div class="inline-preview-error">Artifact unavailable</div>'; ctx.typeKnown?.(null); return; }
    // The host's Download waits until the artifact's kind is known (#9941): a manifest's own link would save its .json, and until it is fetched and parsed nobody knows it is one. Told once: the manifest's files, or null for any other artifact (also when it fails to load).
    let kindKnown = false;
    const kind = (entries) => { if (!kindKnown) { kindKnown = true; ctx.typeKnown?.(entries || null); } };
    let text = false;
    const whole = () => ctx.comments.docWhole();
    if (ctx.comments) {
        const draw = ctx.renderContent;
        ctx = { ...ctx, resetContent: ctx.resetContent || whole, renderContent: (el, content, ...rest) => { text = true; const drawn = draw(el, content, ...rest); if (!ctx.isStale()) ctx.comments.docRendered(content, true); return drawn; } };
    }
    try {
        const result = await _renderArtifactInto(body, uri, options, ctx, source, kind);
        if (ctx.comments && !text && !ctx.isStale()) Promise.resolve(whole()).catch(() => {}); // as the text's docRendered: the comments load on their own, the draw does not wait
        const managed = CORAL_ARTIFACT_URI_RE.exec(uri);
        if (managed && source.url.split('?')[0] === `/api/artifacts/${managed[1]}` && ctx.signal && !ctx.isStale?.()) { // inline task content and external embeds do not live in the managed store
            const { watchArtifact } = await importOnce('./artifact_preview_availability.js');
            watchArtifact(body, managed[1], source.server, ctx);
        }
        return result;
    } finally { kind(null); }
}

async function _renderArtifactInto(body, uri, options, ctx, source, kind) {
    const { url, externalURL } = source;
    const opened = CORAL_ARTIFACT_URI_RE.exec(uri);
    if (opened && options?.sourceNamed !== false) importOnce('./inbox_reviews.js').then(m => m.markOpenedReadVisibly(opened[1], undefined, options && options.board ? boardTeamKey(options.server, options.board) : '', ctx.opening)).catch(() => {}); // inferred-source viewers never write review state
    if (!options?.quietLoading) body.innerHTML = '<div class="inline-preview-loading">Loading...</div>';
    if (externalURL) {
        if (ctx.isStale()) return;
        ctx.typeResolved?.({ mediaType: 'text/html', filename: options.filename || '' });
        _renderSandboxed(body, { url: externalURL, name: options.filename, isStale: ctx.isStale });
        return;
    }
    let rendered = false;
    try {
        // Managed/inline artifact paths live on the viewed server; external URLs are absolute.
        const requestURL = externalURL ? url : serverUrl(url, source.server);
        const resp = await fetch(requestURL, { signal: ctx.signal });
        if (!resp.ok) throw new Error(`Artifact unavailable (${resp.status})`);
        // The URL the bytes came from; a response built in the page (a test, a cache) has none of its own.
        const bytesURL = resp.url || requestURL;
        const type = (resp.headers.get('Content-Type') || 'application/octet-stream').split(';')[0].toLowerCase();
        // Scoped inline content is deliberately served as text/plain. Its
        // declared artifact media type still selects HTML or Markdown rendering.
        const declaredType = (options.mediaType || '').split(';')[0].trim().toLowerCase();
        const isHTML = type === 'text/html' || type === 'application/xhtml+xml' || declaredType === 'text/html' || declaredType === 'application/xhtml+xml'
            // The hub always answers octet-stream for HTML, so there the declared type (above) or the name decides.
            || (isCloud() && [options.filename || '', contentDispositionName(resp.headers.get('Content-Disposition') || '')].some(n => /\.x?html?$/i.test(n)));
        const responseFilename = contentDispositionName(resp.headers.get('Content-Disposition') || '');
        const filename = options.filename || responseFilename;
        const filenameHints = [options.filename || '', responseFilename];
        const isMarkdown = [type, declaredType].some(value => value === 'text/markdown' || value === 'text/x-markdown') || filenameHints.some(name => /\.(?:md|markdown|mdown)$/i.test(name));
        const isJSON = [type, declaredType].some(value => value === 'application/json' || value.endsWith('+json')) || filenameHints.some(name => /\.json$/i.test(name));
        const artifactPath = responseFilename || filename || uri;
        const sizeHeader = Number(resp.headers.get('Content-Length'));
        const size = Number.isFinite(sizeHeader) && sizeHeader >= 0 ? sizeHeader : -1;
        if (ctx.isStale()) return;
        // Tell the host before rendering starts comments or any per-kind UI.
        // This uses the existing response, including a bare link's metadata.
        ctx.typeResolved?.({ mediaType: isHTML ? 'text/html' : isMarkdown ? 'text/markdown' : type, filename: responseFilename || filename });
        // The hub's response filter rewrites SVG to an octet-stream download, so there SVG is recognised by its declared
        // type or name, read as text and shown through an <img> data: URL (never inline markup; see image_source.js).
        const isSvgArtifact = isCloud() && (isSvg(type) || isSvg(declaredType) || filenameHints.some(isSvg));
        if (isSvgArtifact) {
            if (size > artifactPreviewBytes()) {
                _renderFallback(body, { filename, type, size, url: bytesURL, reason: artifactPreviewLimitText() });
            } else {
                const svgText = await _readText(resp, artifactPreviewBytes(), ctx.signal);
                if (ctx.isStale()) return;
                renderImagePanes(body, [{ url: svgDataUrl(svgText), missing: 'Artifact unavailable' }]);
            }
        } else if (type.startsWith('audio/') || type.startsWith('video/')) {
            const media = document.createElement(type.startsWith('video/') ? 'video' : 'audio');
            media.controls = true; media.autoplay = false; media.preload = 'metadata';
            media.src = bytesURL; media.className = 'artifact-preview-media';
            body.replaceChildren(media);
        } else if (type.startsWith('image/')) {
            renderImagePanes(body, [{ url: bytesURL, missing: 'Artifact unavailable' }]);
        } else if (!isHTML && !isMarkdown && !isJSON && !type.startsWith('text/') && !type.includes('json') && type !== 'application/xml' && !type.endsWith('+xml') && !filenameHints.some(name => /\.(?:md|markdown|txt|log|json|xml|csv|ya?ml|toml|ini|conf|sh|js|ts|go|py|rs|css|html?|diff|patch)$/i.test(name))) {
            _renderFallback(body, { filename, type, size, url: bytesURL, reason: BINARY_TEXT });
            _docxText(body, opened, [type, declaredType], filenameHints, source, ctx);
        } else if (size > artifactPreviewBytes()) {
            _renderFallback(body, { filename, type, size, url: bytesURL, reason: artifactPreviewLimitText() });
            ctx.textKnown(() => fetch(bytesURL).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.text(); })); // too large to show, not to copy: Copy text reads the whole file (task #27554)
        } else {
            let content;
            try { content = await _readText(resp, artifactPreviewBytes(), ctx.signal); } catch (e) { if (!e.binary) throw e; if (!ctx.isStale()) { _renderFallback(body, { filename, type: declaredType || type, size, url: bytesURL, reason: BINARY_TEXT }); _docxText(body, opened, [type, declaredType], filenameHints, source, ctx); } return; }
            if (ctx.isStale()) return;
            ctx.textKnown(() => content); // the file's own text (Markdown source, HTML source, the CSV), whatever it is drawn as (task #27554)
            if (isHTML) {
                await _renderSandboxed(body, { content, name: filename, isStale: ctx.isStale });
                rendered = true;
                // Watch cloud server capability changes BEFORE awaiting _scriptsFor so live disconnects/updates invalidate in-flight readTrust/PUT replies (#29588).
                if (!ctx.isStale()) _watchCloudScriptsOwner(body, { content, filename, artifactPath, source, ctx, options, opened });
                const initGen = _bumpScriptsGen(body);
                // Scripts: where the host passes options.scripts (the single-artifact viewer, the goal page's file pane, the preview pane: task #25096), for a stored file; in Cloud Hub gated by boot capability, owner, and trust_preview_signed (#29573, #29588).
                if (options.scripts && opened && !ctx.isStale()) await _scriptsFor(body, { hex: opened[1], content, name: filename, server: source.server, board: options.board || '', ctx, gen: initGen });
                if (!ctx.isStale() && _scriptsGen.get(body) === initGen && ctx.renderContent && !body.querySelector('.artifact-html-source-btn')) {
                    importOnce('./artifact_html_source.js').then(m => {
                        if (!ctx.isStale() && _scriptsGen.get(body) === initGen && !body.querySelector('.artifact-html-source-btn')) {
                            m.addToggle(body, { content, filename, path: artifactPath, source, ctx, options, opened, render: _renderSandboxed, scripts: _scriptsFor });
                        }
                    }).catch(() => {});
                }
                return;
            }
            const delimited = [type, declaredType].some(v => v === 'text/tab-separated-values') || filenameHints.some(n => /\.tsv$/i.test(n)) ? 'tsv'
                : [type, declaredType].some(v => v === 'text/csv' || v === 'application/csv' || v === 'text/x-csv') || filenameHints.some(n => /\.csv$/i.test(n)) ? 'csv' : '';
            if (delimited && !isMarkdown && !isJSON) { // a table, with a Raw view that is the original text (#11382); the module loads only for such a file
                const { renderCsvTable } = await importOnce('./csv_table.js');
                if (ctx.isStale()) return;
                renderCsvTable(body, content, { name: filename, tsv: delimited === 'tsv', raw: host => ctx.renderContent(host, content, artifactPath, source.server) });
                rendered = true; return;
            }
            const manifest = isJSON ? _parseManifest(content) : null;
            if (manifest) {
                ctx.setMeta({ title: 'Artifact manifest', filename: filename || 'manifest.json' });
                kind(manifest.entries);
                _renderManifest(body, manifest, filename || 'manifest.json', ctx, source.server);
            } else if (!isMarkdown && isJSON && renderJSONReport(body, content, filename)) {
                // Recognized reports keep their original bytes in the raw view.
            } else if (_isPatch([...filenameHints, artifactPath], [type, declaredType], content) && await _renderPatch(body, content, artifactPath, source.server, ctx)) {
                // a .diff or .patch file: its diffs, with View text (#26349)
            } else {
                // The shared renderer chooses a language from the extension;
                // artifact display names such as acceptance_report have none.
                ctx.renderContent(body, content, isMarkdown ? 'artifact.md' : artifactPath, source.server); // the file's server: a reference in it names a file on that computer (#12373)
                if (!isMarkdown && isJSON) renderJSONPreview(body, content);
                if (isMarkdown) importOnce('./preview_find.js').catch(() => {});
            }
        }
    rendered = true;
    } catch (error) {
        rendered = false;
        if (error?.name === 'AbortError' || ctx.isStale()) return;
        body.innerHTML = `<div class="inline-preview-error">${escapeHtml(error.message)}</div>`;
    } finally { if (rendered && !ctx.isStale()) { if (ctx.opened) ctx.opened(); else if (opened && options?.sourceNamed !== false && (!isCloud() || (options?.server != null && String(options.server).trim() !== '' && normServer(options.server) !== LOCAL_SERVER && (state.servers || []).some(s => s && s.id === normServer(options.server))))) importOnce('./inbox_reviews.js').then(m => m.recordOpenedVersion(opened[1], { server: isCloud() ? normServer(options.server) : (options?.server || source.server), board: options?.board ? splitKey(options.board).name : '' })).catch(() => {}); } } // the viewer dialog says its own; any other surface (the file's page, the preview pane) records the version it showed, as it marks the file read (#20190, #26768: on the Hub only when the computer is explicitly named and known, never widening inferred sources)
}
