/* Inert downloads for strict artifact Markdown relative /api/artifacts/<64-hex>[?v=2] links on Coral Hub.
 * Kept lazy (loaded by artifact_viewer.js) so app.js stays net-zero in start bytes and content_disposition.js stays lazy. */
import { importOnce } from './import_once.js';
import { isCloud, isLocalServer, artifactPath, serverUrl } from './server_base.js';
import { MAX_DOWNLOAD_BYTES, sanitizeDownloadName } from './artifact_download.js';

/** Fetch `url` (same-origin /api/ GET) and save it as inert application/octet-stream using the stored
 *  Content-Disposition filename. Never accepts a filename from Markdown; rejects when Content-Disposition
 *  has no filename, the response is not ok, the network fails, or the payload exceeds MAX_DOWNLOAD_BYTES. */
export async function downloadMarkdownArtifact(url) {
    const target = new URL(url, window.location.href);
    if (target.origin !== window.location.origin || !target.pathname.startsWith('/api/')) throw new Error('Download refused: not a same-origin API link');
    const resp = await fetch(target.href, { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
    if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
    // A Markdown label is not a filename. Require the stored name for these links.
    const { responseFilename } = await importOnce('./content_disposition.js');
    const name = responseFilename(resp.headers.get('Content-Disposition') || '');
    if (!name) throw new Error('Download failed: the file name is unavailable.');
    const declared = Number(resp.headers.get('Content-Length'));
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) throw new Error('Artifact is too large to download here (limit 25 MiB)');
    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_DOWNLOAD_BYTES) throw new Error('Artifact is too large to download here (limit 25 MiB)');
    const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'application/octet-stream' }));
    try {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = sanitizeDownloadName(name);
        a.rel = 'noopener';
        a.hidden = true;
        document.body.appendChild(a);
        a.click();
        a.remove();
    } finally {
        setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    }
}

async function _run(url) {
    try {
        await downloadMarkdownArtifact(url);
    } catch (e) {
        const { showToast } = await importOnce('./utils.js');
        showToast(e && e.message ? e.message : 'Download failed', true);
    }
}

// Strict artifact Markdown removes relative hrefs. Consume only exact digest
// paths before sibling resolution. Never take a computer or name from the file.
export function wireMarkdownDownloads(root, server) {
    if (!root || !isCloud()) return;
    for (const a of root.querySelectorAll('a[data-file-ref-raw]')) {
        const match = /^\/api\/artifacts\/([a-f0-9]{64})(?:\?v=2)?$/i.exec(a.getAttribute('data-file-ref-raw'));
        if (!match || isLocalServer(server)) continue;
        a.removeAttribute('data-file-ref-raw');
        const url = serverUrl(artifactPath(match[1].toLowerCase()), server);
        a.removeAttribute('href');
        a.removeAttribute('download');
        a.removeAttribute('target');
        a.setAttribute('role', 'button');
        a.tabIndex = 0;
        const go = e => { e.preventDefault(); _run(url); };
        a.addEventListener('click', go);
        a.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') go(e); });
    }
}
