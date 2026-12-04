/* Which provider this computer can run (moved out of first_team.js as it was, task #24070): the first-team card asks with detect, and the Agents page's install panel (agents_install.js) with check. Lazy, with them. */
import { serverFetch, LOCAL_SERVER } from './server_base.js';

const TYPES = ['claude', 'codex', 'agy']; // the order one is picked in when more than one is ready

export async function check(type, signin, recheck) {
    try {
        const r = await serverFetch(LOCAL_SERVER, `/api/system/cli-check?type=${type}${signin ? '&signin=1' : ''}${recheck ? '&source=cli_recheck' : ''}`, { cache: 'no-store' });
        if (!r.ok) return null;
        return await r.json();
    } catch { return null; }
}

/** What this computer can run: { kind: 'ready', type, found: [types] } | { kind: 'signin', type } | { kind: 'none', commands } | { kind: 'unknown' }. A check that could not be made never blocks the launch. */
export async function detect(recheck = false, types = TYPES, preferred = '') {
    types = preferred && types.includes(preferred) ? [preferred, ...types.filter(t => t !== preferred)] : types; // the person's own default first (#23897), else the order given
    const answers = await Promise.all(types.map(type => check(type, false, recheck)));
    const found = [], signedOut = [], commands = {};
    let unknown = 0;
    for (let i = 0; i < types.length; i++) {
        const type = types[i], d = answers[i];
        if (!d) { unknown++; continue; }
        if (typeof d.install_command === 'string') commands[type] = d.install_command;
        if (d.found !== true || d.supported === false) continue;
        if (type === 'agy') { found.push(type); continue; } // it has no sign-in status command to ask
        const s = await check(type, true, false); // asked only of a CLI that is there
        (s && s.signed_in === false ? signedOut : found).push(type);
    }
    if (found.length) return { kind: 'ready', type: found[0], found };
    if (signedOut.length) return { kind: 'signin', type: signedOut[0], signedOut };
    return unknown === types.length ? { kind: 'unknown' } : { kind: 'none', commands };
}
