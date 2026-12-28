// The live feed can omit grants. Confirm its membership against the full Hub
// registry before replacing the Hub's Saved page with a computer-by-computer list.
import { state } from './state.js';
import { nativeSavedSourceAllowed, serverVersion, savedVersionAllowed } from './server_status.js';
import { onRegistryRead } from './shared_computers.js';
import { onAccountForgotten } from './local_store.js';

let registry = null, expires = 0, generation = 0, timer;
export function savedInventoryReady() {
    const rows = state.servers;
    if (state.serversKnown !== true || state.serversFresh !== true || !registry || Date.now() >= expires ||
        !rows?.length || rows.length !== registry.size) return false;
    return new Set(rows.map(s => s?.id)).size === rows.length &&
        rows.every(s => s && registry.has(s.id) && nativeSavedSourceAllowed(s.id));
}

function eligible(row) {
    if (row?.owner !== true || row.shared === true || !row.id || row.online === false ||
        (row.status ?? (row.online === true ? 'online' : '')) !== 'online') return false;
    // Older registries carry online only. The live row must always supply a version.
    return !serverVersion(row) || savedVersionAllowed(row);
}

const refreshMs = 60000;
function completeRegistry(data) {
    return Array.isArray(data?.servers) && !data.has_more && !data.truncated &&
        !data.stale && !data.failed && !data.partial && data.complete !== false &&
        (data.total == null || data.total === data.servers.length);
}

export function watchSavedInventory() {
    function accept(data) {
        ++generation;
        clearTimeout(timer);
        const rows = completeRegistry(data) ? data.servers : null;
        const ids = rows?.every(eligible) && new Set(rows.map(s => s.id));
        registry = ids && ids.size === rows.length ? ids : null;
        expires = Date.now() + refreshMs + 10000;
        // Shared computers already polls the registry. Only read again if
        // nothing else updated it, or the last attempt failed.
        if (!document.hidden) timer = setTimeout(refresh, rows ? refreshMs : 15000);
        document.dispatchEvent(new Event('coral:servers-updated'));
    }
    async function refresh() {
        clearTimeout(timer);
        const mine = ++generation;
        if (document.hidden) { accept(null); return; }
        let data;
        try {
            const r = await fetch('/api/servers', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
            if (r.ok) data = await r.json();
        } catch { /* retained live rows alone are not a complete inventory */ }
        if (mine === generation) accept(data);
    }
    onRegistryRead(accept);
    document.addEventListener('visibilitychange', refresh);
    onAccountForgotten(() => {
        onRegistryRead(null);
        document.removeEventListener('visibilitychange', refresh);
        clearTimeout(timer);
        ++generation;
        registry = null;
    });
    refresh();
}
