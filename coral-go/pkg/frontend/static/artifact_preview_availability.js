/* A displayed managed file keeps its preview when deleted, and says why it is gone.
 * Revision hints trigger a scoped metadata check; a failed/offline read is not deletion. */
import { onArtifactsRev } from './artifacts_feed.js';
import { serverFetch, artifactPath } from './server_base.js';

/** Metadata may be absent on an older computer; verify the uncached bytes route. */
export async function artifactMissing(hex, server, { signal } = {}) {
    const meta = await serverFetch(server, `/api/artifacts/${hex}/meta`, { signal });
    if (meta.status !== 404) return false;
    const bytes = await serverFetch(server, artifactPath(hex), { signal, cache: 'no-store', headers: { Range: 'bytes=0-0' } });
    bytes.body?.cancel().catch(() => {});
    return bytes.status === 404;
}

export function watchArtifact(body, hex, server, { signal, isStale, unavailable, opening } = {}) {
    if (!signal || signal.aborted || isStale?.()) return;
    let checking = false, changed = false, stopped = false;
    // A viewer opening marks the file read and its version opened. Coalesce
    // the resulting burst of revision hints into the initial availability read.
    let initial;
    const stop = () => { stopped = true; clearTimeout(initial); off(); signal.removeEventListener('abort', stop); };
    const gone = () => {
        stop();
        if (signal.aborted || isStale?.() || !body.isConnected) return;
        if (unavailable) { unavailable(); return; }
        const notice = document.createElement('p'); notice.className = 'notice'; notice.setAttribute('role', 'status');
        notice.textContent = 'This file is no longer available. This is the previously loaded copy.';
        body.prepend(notice); // keep cached content and any unsaved editor draft intact
    };
    const check = async () => {
        if (stopped || signal.aborted || isStale?.() || !body.isConnected) { stop(); return; }
        if (checking) { changed = true; return; }
        checking = true; changed = false;
        try { if (await artifactMissing(hex, server, { signal })) gone(); }
        catch { /* An unreadable computer keeps the already loaded document. */ }
        finally { checking = false; if (changed && !stopped && !signal.aborted && !isStale?.()) queueMicrotask(check); }
    };
    const off = onArtifactsRev(() => { if (!initial) check(); });
    signal.addEventListener('abort', stop, { once: true });
    if (opening) initial = setTimeout(() => { initial = null; check(); }, 500);
    else check(); // cover a deletion between the bytes being drawn and this watcher being attached
}
