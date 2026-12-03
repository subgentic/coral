/* Template provider selection uses the same server CLI check as first-team launch. */
export const TEAM_PROVIDER_TYPES = ['claude', 'codex', 'gemini', 'agy', 'opencode', 'hermes', 'pi'];
export const canonicalProvider = type => ['gemini', 'antigravity'].includes(type) ? 'agy' : type;

export function selectTeamProvider(checks, preferred = '') {
    const order = [...new Set([preferred, ...TEAM_PROVIDER_TYPES].filter(Boolean).map(canonicalProvider))];
    return order.find(type => Object.entries(checks).some(([key, check]) => canonicalProvider(key) === type && check?.found === true && check.supported !== false && !check.refused)) || '';
}

export async function checkTeamProviders(server, fetcher, preferred = '', recheck = false) {
    const checks = Object.fromEntries(await Promise.all(TEAM_PROVIDER_TYPES.map(async type => {
        try {
            const response = await fetcher(server, `/api/system/cli-check?type=${type}${recheck ? '&source=cli_recheck' : ''}`, { cache: 'no-store' });
            return [type, response.ok ? await response.json() : null];
        } catch { return [type, null]; }
    })));
    return { checks, type: selectTeamProvider(checks, preferred), unknown: Object.values(checks).some(check => !check || typeof check.found !== 'boolean') };
}

/** Explicit unavailable template providers fall back; their provider-specific settings must not cross CLIs. */
export function templateMemberProvider(member, result) {
    const requested = canonicalProvider(member.agent_type || '');
    const type = requested && selectTeamProvider(result.checks, requested) === requested ? requested : result.type;
    const fallback = !!requested && !!type && requested !== type;
    return { ...member, agent_type: type || requested, ...(fallback ? { model: '', thinking: '', flags: '', permission_mode: type === 'codex' ? 'acceptEdits' : 'default' } : {}), fallback };
}
