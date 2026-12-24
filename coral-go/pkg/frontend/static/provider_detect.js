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

/** What this computer can run: { kind: 'ready', type, found: [types], signedOut: [types], absent: [types], commands, urls, installNotes } (absent and its commands: the first-team card offers to add one that is not installed, task #28972) | { kind: 'signin', type } | { kind: 'none', commands, urls, notes, installNotes } | { kind: 'unknown' }. A check that could not be made never blocks the launch.
 *  The providers are asked side by side, each its sign-in check right after its own found answer (task #24509, beta walk #24473: one after another, a slow sign-in check held "Looking for…" 6.3 s).
 *  onReady, when given, hears { kind: 'ready', type, found } as soon as one provider is ready, and again as more are, before the slowest has answered. */
export async function detect(recheck = false, types = TYPES, preferred = '', onReady = null) {
    types = preferred && types.includes(preferred) ? [preferred, ...types.filter(t => t !== preferred)] : types; // the person's own default first (#23897), else the order given
    const states = new Array(types.length).fill(null), commands = {}, urls = {}, paths = {}, notes = {}, installNotes = {}; // paths: where each found provider is, as the check says (task #24693: the card shows it, so what it says is what a launch uses)
    const readyNow = () => types.filter((t, i) => states[i] === 'found');
    const one = async (type, i) => {
        const d = await check(type, false, recheck);
        if (!d) { states[i] = 'unknown'; return; }
        if (typeof d.install_command === 'string') commands[type] = d.install_command;
        if (typeof d.install_url === 'string' && /^https:\/\//.test(d.install_url)) urls[type] = d.install_url;
        if (d.install_command && typeof d.install_note === 'string' && d.install_note) installNotes[type] = d.install_note; // what to know about that command, e.g. "Run this in PowerShell" (task #25804)
        if (d.found === false && /^This is not /.test(String(d.message || ''))) notes[type] = String(d.message); // a path that runs and is not that CLI (task #24752): the card says so, with the fix
        if (d.found !== true || d.supported === false) { states[i] = 'absent'; return; }
        if (type !== 'agy') { const s = await check(type, true, false); if (s && s.signed_in === false) { states[i] = 'signedout'; return; } } // agy has no sign-in status command to ask; a sign-in check asked only of a CLI that is there
        states[i] = 'found'; if (typeof d.path === 'string' && d.path) paths[type] = d.path;
        if (onReady) { const found = readyNow(); onReady({ kind: 'ready', type: found[0], found, paths: { ...paths } }); }
    };
    await Promise.all(types.map(one));
    const found = readyNow(), signedOut = types.filter((t, i) => states[i] === 'signedout');
    if (found.length) return { kind: 'ready', type: found[0], found, paths, signedOut, absent: types.filter((t, i) => states[i] === 'absent'), commands, urls, installNotes }; // signedOut: installed and not signed in, so the card names them beside the ready ones (task #27973)
    if (signedOut.length) return { kind: 'signin', type: signedOut[0], signedOut };
    return states.every(x => x === 'unknown') ? { kind: 'unknown' } : { kind: 'none', commands, urls, notes, installNotes };
}
