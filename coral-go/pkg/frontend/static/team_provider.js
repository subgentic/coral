/* Template provider selection uses the same server CLI check as first-team launch, sign-in included for the CLIs that can be asked. */
export const TEAM_PROVIDER_TYPES = ['claude', 'codex', 'gemini', 'agy', 'opencode', 'hermes', 'pi'];
export const canonicalProvider = type => ['gemini', 'antigravity'].includes(type) ? 'agy' : type;

/** The CLIs the check can ask whether they are signed in (provider_signin.js SIGNIN_TYPES). */
const SIGNIN_TYPES = ['claude', 'codex'];

/** The first usable provider in the person's order, a signed-in one before one the CLI says is signed out (task #26035, the Codex walk #25966: an installed, signed-out Claude
 *  beat a signed-in Codex, so New team's members started on Claude and Name & folder asked to sign in to it). A sign-in that was not answered is not "signed out". */
export function selectTeamProvider(checks, preferred = '') {
    const order = [...new Set([preferred, ...TEAM_PROVIDER_TYPES].filter(Boolean).map(canonicalProvider))];
    const usable = (type, ready) => Object.entries(checks).some(([key, check]) => canonicalProvider(key) === type && check?.found === true && check.supported !== false && !check.refused && (!ready || check.signed_in !== false));
    return order.find(type => usable(type, true)) || order.find(type => usable(type, false)) || '';
}

// One bound includes both the request and its body. A slow unused CLI must not
// keep New team's Setup check hidden; answered providers remain available.
const PROVIDER_CHECK_TIMEOUT_MS = 8000;
export async function checkTeamProviders(server, fetcher, preferred = '', recheck = false) {
    const checks = Object.fromEntries(TEAM_PROVIDER_TYPES.map(type => [type, null]));
    const controller = new AbortController();
    const all = Promise.all(TEAM_PROVIDER_TYPES.map(async type => {
        let check = null;
        try {
            const response = await fetcher(server, `/api/system/cli-check?type=${type}${SIGNIN_TYPES.includes(type) ? '&signin=1' : ''}${recheck ? '&source=cli_recheck' : ''}`, { cache: 'no-store', signal: controller.signal });
            check = response.ok ? await response.json() : null;
        } catch { /* A failed check stays unknown, not "not installed". */ }
        if (!controller.signal.aborted) checks[type] = check;
    }));
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(); }, PROVIDER_CHECK_TIMEOUT_MS); });
    try { await Promise.race([all, deadline]); } finally { clearTimeout(timer); }
    return { checks, type: selectTeamProvider(checks, preferred), unknown: Object.values(checks).some(check => !check || typeof check.found !== 'boolean') };
}

/** Explicit unavailable template providers fall back; their provider-specific settings must not cross CLIs. */
export function templateMemberProvider(member, result) {
    const requested = canonicalProvider(member.agent_type || '');
    const type = requested && selectTeamProvider(result.checks, requested) === requested ? requested : result.type;
    const fallback = !!requested && !!type && requested !== type;
    return { ...member, agent_type: type || requested, ...(fallback ? { model: '', thinking: '', flags: '', permission_mode: 'auto' } : {}), fallback };
}
