/* The launch notice names the modes the payload will run, including native flags.
 * nameOf resolves saved custom modes; built-in Bypass is named here. */
const AUTO_TITLE = 'Agents launch in auto mode';
const BYPASS = 'bypassPermissions';
const BYPASS_NOTE = 'Bypass permissions turns off permission checks; these agents can run tools without asking.';
const isAgy = type => ['agy', 'antigravity', 'gemini'].includes(type);
function effectiveMode(agent, payload) {
    if (typeof agent.permission_mode === 'string' && agent.permission_mode) return agent.permission_mode;
    const flags = agent.flags ?? payload?.flags;
    const words = Array.isArray(flags) ? flags : String(flags || '').split(/\s+/);
    return isAgy(agent.agent_type || payload?.agent_type) && words.includes('--dangerously-skip-permissions') ? BYPASS : '';
}

/** { title, note } for a launch payload. Auto keeps the server's normal text. */
export function launchModeNotice(payload, nameOf) {
    const agents = Array.isArray(payload?.agents) ? payload.agents.filter(a => a && typeof a === 'object') : [];
    const modeName = mode => mode === BYPASS ? 'Bypass permissions' : nameOf(mode);
    if (!agents.length && effectiveMode(payload || {}, payload) === BYPASS) return { title: 'This agent launches with Bypass permissions', note: BYPASS_NOTE };
    const modes = agents.map(agent => ({ agent, mode: effectiveMode(agent, payload) }));
    const own = modes.filter(a => a.mode);
    if (!own.length && !(typeof payload?.permission_mode === 'string' && payload.permission_mode)) return { title: AUTO_TITLE, note: '' };
    if (!agents.length) return { title: 'This agent does not launch in auto mode', note: `It starts in ${nameOf(payload.permission_mode)}.` };
    const list = own.map(a => `${String(a.agent.name || 'An agent')} (${modeName(a.mode)})`).join(', ');
    if (own.some(a => a.mode === BYPASS)) return {
        title: own.length === agents.length && own.every(a => a.mode === BYPASS) ? 'Agents launch with Bypass permissions' : 'Agents launch in different modes',
        note: `Modes: ${modes.map(a => `${String(a.agent.name || 'An agent')} (${a.mode ? modeName(a.mode) : 'Auto'})`).join(', ')}. ${BYPASS_NOTE}`,
    };
    if (own.length === agents.length) return { title: 'Agents launch in the modes you chose', note: `Modes: ${list}.` };
    return { title: 'Most agents launch in auto mode', note: `Not in auto mode: ${list}.` };
}
