// The first chat's identity outlives a reload; only its suggestions are consumed.
import { browserLocal } from './safe_storage.js';
import { state } from './state.js';
import { isLocalServer, sessionServer } from './server_base.js';
const KEY = 'coral-first-team-chat';
export function firstTeamChat() {
    try { const value = JSON.parse(browserLocal.get(KEY)); return typeof value?.sessionId === 'string' ? value : null; } catch { return null; }
}
export function rememberFirstTeamChat(sessionId) {
    browserLocal.set(KEY, JSON.stringify({ sessionId, pending: true, opened: false }));
}
export function updateFirstTeamChat(changes) {
    const value = firstTeamChat();
    if (value) browserLocal.set(KEY, JSON.stringify({ ...value, ...changes }));
}
export function isFirstTeamChat() {
    const session = state.currentSession;
    return session?.type === 'live' && isLocalServer(sessionServer(session)) && firstTeamChat()?.sessionId === session.session_id;
}
