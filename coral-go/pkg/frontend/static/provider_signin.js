/* Ready means installed AND signed in (task #24057, the Codex getting-started walk): the first-team card (first_team.js) asked the CLI whether it is signed in, while New agent called a signed-out Codex
 * "ready (detected)" and Settings > Providers said only "Installed". The three now ask the same question (GET /api/system/cli-check?type=<t>&signin=1, for the CLIs that can be asked: Claude and Codex) and,
 * when the CLI says it is signed out, say the same words with the same action: Sign in to <name> opens a Coral terminal on this computer that runs the CLI's own sign-in (POST /api/system/cli-signin?terminal=1),
 * then Check again asks once more. An answer that does not come is not "signed out": nothing is said and nothing is blocked. Lazy: the provider cards and Settings > Providers import it. */
import { serverFetch, LOCAL_SERVER, normServer, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
import { loadStyles } from './lazy_styles.js';

await loadStyles('provider_signin.css');

export const SIGNIN_TYPES = ['claude', 'codex'];
const NAMES = { claude: 'Claude Code', codex: 'Codex' }; // the first-team card's names

/** true signed in, false signed out (the CLI said so), undefined when it could not be asked or did not answer. Signed in, the sign-in terminal this page opened for it is closed. */
export async function askSignedIn(server, type, recheck = false) {
    if (!SIGNIN_TYPES.includes(type)) return undefined;
    try {
        const r = await serverFetch(server, `/api/system/cli-check?type=${encodeURIComponent(type)}&signin=1${recheck ? '&source=cli_recheck' : ''}`, { cache: 'no-store' });
        const d = r.ok ? await r.json() : null;
        const v = d && d.found === true && typeof d.signed_in === 'boolean' ? d.signed_in : undefined;
        if (v === true) closeSigninTerminal(type);
        return v;
    } catch { return undefined; }
}

// The sign-in terminal this page opened, per CLI: { server, name, id }.
const opened = {};
/** Keeps the terminal a sign-in reply (POST /api/system/cli-signin?terminal=1) says it opened, so it can be closed once the CLI is signed in. */
export function rememberSigninTerminal(server, type, reply) {
    if (reply && reply.started && reply.session_name && reply.session_id) opened[type] = { server, name: reply.session_name, id: reply.session_id };
}
/** The CLI is signed in: its sign-in terminal has done its job and leaves the Agents list (task #25804, the Windows walk #24731: "Claude Code sign-in" stayed there after a successful sign-in). Once. */
export function closeSigninTerminal(type) {
    const t = opened[type];
    if (!t) return;
    delete opened[type];
    serverFetch(t.server, `/api/sessions/live/${encodeURIComponent(t.name)}/kill`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agent_type: 'terminal', session_id: t.id }) }).catch(() => {});
}

/** The signed-out notice: the first-team card's words, Sign in to <name> (this computer's own Coral only) and Check again. onAnswer(signedIn) runs after each Check again. */
export function signinNotice({ server, type, onAnswer }) {
    const name = NAMES[type] || type, here = normServer(server) === LOCAL_SERVER && !isCloud();
    const box = el('div', 'notice notice-warn notice-compact provider-signout'); box.dataset.type = type; box.setAttribute('role', 'status');
    const icon = el('span', 'material-icons', 'info'); icon.setAttribute('aria-hidden', 'true');
    const body = el('div', 'provider-signout-body');
    const lead = el('p', 'provider-signout-lead', `${name} is installed but not signed in.${type === 'claude' ? ' It has its own sign-in, apart from the Claude desktop app.' : ''}`);
    const how = el('p', 'provider-signout-how', here ? 'A terminal opens here with the sign-in link. When you finish, press Check again.' : 'Sign in on the computer that runs this Coral, then press Check again.');
    const status = el('p', 'provider-signout-status'); status.setAttribute('role', 'status');
    const row = el('div', 'provider-signout-actions');
    if (here) {
        const go = el('button', 'btn btn-primary provider-signout-go', `Sign in to ${name}`); go.type = 'button';
        go.addEventListener('click', async () => {
            go.disabled = true; status.textContent = 'Opening a terminal…';
            try {
                const r = await serverFetch(server, `/api/system/cli-signin?type=${encodeURIComponent(type)}&terminal=1`, { method: 'POST', cache: 'no-store' });
                const j = await r.json().catch(() => ({}));
                status.textContent = j.started || j.reason === 'too_soon' ? 'Finish signing in in the terminal, then press Check again.' : (j.message || 'Could not open the sign-in.');
                rememberSigninTerminal(server, type, j);
                if (j.started && j.session_name) importOnce('./sessions.js').then(m => m.selectLiveSession(j.session_name, 'terminal', j.session_id, server)).catch(() => {});
            } catch { status.textContent = 'Could not open the sign-in.'; }
            go.disabled = false;
        });
        row.append(go);
    }
    const again = el('button', 'btn provider-signout-again', 'Check again'); again.type = 'button';
    again.addEventListener('click', async () => {
        again.disabled = true; again.textContent = 'Checking…';
        const v = await askSignedIn(server, type, true);
        again.disabled = false; again.textContent = 'Check again';
        status.textContent = v === true ? `${name} is signed in.` : v === false ? `${name} is still not signed in.` : `Could not tell whether ${name} is signed in.`;
        onAnswer?.(v);
    });
    row.append(again);
    body.append(lead, how, row, status); box.append(icon, body);
    return box;
}
