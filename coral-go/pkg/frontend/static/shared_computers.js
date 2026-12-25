// Use the same registry and remote URLs as every other computer. The owner feed excludes grants.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function read(path, get) {
    const response = await get(path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Computer unavailable');
    return response.json();
}

export async function loadShares(get = fetch) {
    const { servers } = await read('/api/servers', get);
    if (!Array.isArray(servers)) throw new Error('Invalid computer list');
    const granted = new Map();
    for (const row of servers) {
        if (row?.shared === true && !row.owner && typeof row.id === 'string' && uuid.test(row.id)) granted.set(row.id, granted.has(row.id) ? null : row);
    }
    const pending = [...granted.values()].filter(Boolean);
    const result = [];
    // Bound fan-out. One offline computer must leave all the others usable.
    async function worker() {
        while (pending.length) {
            const grant = pending.shift();
            const mode = ['launch', 'interact'].includes(grant.effective_mode) ? grant.effective_mode : 'view';
            const server = { ...grant, owner: false, shared: true,
                effective_mode: mode,
                status: 'offline', online: false, agents: 0 };
            const entry = { server, sessions: [] };
            result.push(entry);
            if (!grant.online) continue;
            try {
                const data = await read('/api/remote/' + grant.id + '/api/sessions/live', get);
                const rows = Array.isArray(data) ? data : data?.sessions;
                if (!Array.isArray(rows)) continue;
                // A machine may be a hub itself. Its own remotes are separate grants.
                entry.sessions = rows.filter(s => s && typeof s.name === 'string' && s.name &&
                    (s.server == null || s.server === '' || s.server === 'local'))
                    .map(s => ({ ...s, server: grant.id }));
                Object.assign(server, { online: true, status: 'online', agents: entry.sessions.length });
            } catch { /* keep the offline row until the next grants read */ }
        }
    }
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, worker));
    return result;
}

export function mergeInventory(servers, sessions, shares) {
    const owned = servers.filter(s => !s.shared);
    const ids = new Set(owned.map(s => s.id));
    const old = new Set(servers.filter(s => s.shared).map(s => s.id));
    const visible = shares.filter(x => !ids.has(x.server.id));
    const sharedIds = new Set(visible.map(x => x.server.id));
    return {
        servers: owned.concat(visible.map(x => x.server)),
        sessions: (sessions || []).filter(s => s && !old.has(s.server) && !sharedIds.has(s.server)).concat(visible.flatMap(x => x.sessions)),
    };
}

let current = [];
export function withShares(servers, sessions) {
    if (!current.length && !servers.some(s => s.shared)) return { servers, sessions };
    return mergeInventory(servers, sessions, current);
}

let started = false;
export function watchShares(onChange) {
    if (started) return;
    started = true;
    let busy = false, timer;
    async function refresh() {
        if (busy || document.hidden) return;
        clearTimeout(timer);
        busy = true;
        const next = await loadShares().catch(() => []);
        busy = false;
        timer = setTimeout(refresh, next.length ? 15000 : 60000);
        if (JSON.stringify(current) === JSON.stringify(next)) return;
        current = next;
        onChange();
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    refresh();
}
