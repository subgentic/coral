/* Hub removal is on since coral-hub's batch-128 was DEPLOYED (owner:true on the live HTTP/WS server rows and /api/servers, and the Hub half of remove:true on dismiss-wait) and Security read it (#14634).
 * Owner or shared-computer metadata must come from the Hub's live HTTP/WS server rows (or shared_computers.js), never inferred from access alone; the computer still decides what may be removed (#29396). */
import { compareVersions, serverVersion, shortVersion } from './server_status.js';
import { sharedComputersOn } from './server_base.js';

export const HUB_REMOVE_WAIT_DEPLOYED = true;
export function remoteRemoveWaitAllowed(serverId, servers, { cloud, deployed = HUB_REMOVE_WAIT_DEPLOYED, sharedOn = sharedComputersOn() } = {}) {
    if (cloud !== true || deployed !== true || !serverId || serverId === 'local' || !Array.isArray(servers)) return false;
    const server = servers.find(row => row?.id === serverId);
    if (!server || server.status !== 'online') return false;
    if (server.owner === true) {
        const order = compareVersions(shortVersion(serverVersion(server)), '2.0.60');
        return order === 0 || order === 1;
    }
    if (sharedOn !== true || server.shared !== true || server.owner || !['interact', 'launch'].includes(server.effective_mode)) return false;
    const version = serverVersion(server);
    if (!version) return true; // shared registry rows may omit coral_version; the computer remains authoritative
    const order = compareVersions(shortVersion(version), '2.2.0');
    return order === 0 || order === 1;
}

/** Exact wire contract shared by local and (after deployment) remote removal. */
export function removeWaitRequest(session, server) {
    return { server, path: `/api/sessions/live/${encodeURIComponent(session.name)}/dismiss-wait`, options: {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: session.session_id, agent_type: session.agent_type, remove: true }),
    } };
}
