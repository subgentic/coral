// Use the same registry and remote URLs as every other computer. The owner feed excludes grants.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function read(path, get) {
    const response = await get(path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Object.assign(new Error('Computer unavailable'), { status: response.status });
    return response.json();
}

const revoked = error => error?.status === 401 || error?.status === 403;

// Saved needs the full registry, including grants the live feed omits. Share
// refresh outcomes even when the visible list of grants has not changed.
let registryListener;
export function onRegistryRead(listener) { registryListener = listener; }
export function reportRegistry(data) { registryListener?.(data); }

export async function loadShares(get = fetch, onRegistry = () => {}) {
    const data = await read('/api/servers', get).catch(error => { reportRegistry(null); throw error; });
    reportRegistry(data);
    const { servers } = data;
    if (!Array.isArray(servers)) throw new Error('Invalid computer list');
    const granted = new Map();
    for (const row of servers) {
        if (row?.shared === true && !row.owner && typeof row.id === 'string' && uuid.test(row.id)) granted.set(row.id, granted.has(row.id) ? null : row);
    }
    const pending = [...granted.values()].filter(Boolean);
    onRegistry(pending);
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
            } catch (error) {
                // Only a refusal removes this grant. A failed live read leaves it offline.
                if (revoked(error)) {
                    result.splice(result.indexOf(entry), 1);
                    granted.delete(grant.id);
                    onRegistry([...granted.values()].filter(Boolean));
                }
            }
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

let started = false, changed, pendingChecks;
function publish(next) {
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    current = next;
    changed();
}

// Both registry readers can confirm a removal or an offline transition. Only a
// successful live read can bring an agent back. Never promote a raw tunnel flag.
export function restrictShares(rows) {
    if (!started) return false;
    const grants = new Map(rows.filter(s => s.shared === true && !s.owner).map(s => [s.id, s]));
    // Apply the same limits to any older live reads still in flight, including
    // a first load where current has no rows to remove yet.
    pendingChecks?.push(grants);
    publish(restricted(current, grants));
    return true;
}

function restricted(entries, grants) {
    return entries.filter(e => grants.has(e.server.id)).map(e => {
        const row = grants.get(e.server.id);
        if (row.online || !e.server.online) return e;
        return { server: { ...e.server, online: false, status: 'offline', agents: 0 }, sessions: [] };
    });
}

export function watchShares(onChange) {
    if (started) return;
    started = true;
    changed = onChange;
    let busy = false, timer, retry = 1000;
    async function refresh() {
        if (busy || document.hidden) return;
        clearTimeout(timer);
        busy = true;
        pendingChecks = [];
        const next = await loadShares(fetch, restrictShares).catch(error => revoked(error) ? [] : null);
        const checks = pendingChecks;
        pendingChecks = null;
        busy = false;
        if (next === null) {
            timer = setTimeout(refresh, retry);
            retry = Math.min(15000, retry * 2);
            return;
        }
        retry = 1000;
        timer = setTimeout(refresh, next.length ? 15000 : 60000);
        publish(checks.reduce(restricted, next));
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    refresh();
}
