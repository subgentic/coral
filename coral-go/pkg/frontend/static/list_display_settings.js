/* The agent list's display switches: server names, grouping, sleeping groups (moved out of render.js, #4996; no behaviour change). */
import { state } from './state.js';
import { redrawLiveList } from './list_hooks.js';
import { isServerShownOnRows, isRowLineShown, setRowLineShown } from './session_rows.js';
import { browserLocal } from './safe_storage.js';
import { apiFetch } from './server_base.js';

export async function toggleShowServer() {
    const previous = state.settings?.show_session_server;
    const next = !isServerShownOnRows();
    state.settings = { ...state.settings, show_session_server: next ? 'True' : 'False' };
    redrawLiveList();
    try {
        await apiFetch('/api/settings', { method: 'PUT', json: { show_session_server: next } });
    } catch (e) {
        console.error('Failed to save computer display setting:', e);
        state.settings = { ...state.settings, show_session_server: previous };
        redrawLiveList();
    }
}

export function toggleRowLine(part) {
    setRowLineShown(part, !isRowLineShown(part));
    redrawLiveList();
}

export function toggleGroupByTeam() {
    const current = browserLocal.get('coral-group-by-team') !== 'false';
    browserLocal.set('coral-group-by-team', String(!current));
    redrawLiveList();
}

export function expandSleepingGroup(groupName) {
    const key = `coral-sleeping-expanded:${groupName}`;
    const current = browserLocal.get(key) === 'true';
    browserLocal.set(key, String(!current));
    redrawLiveList();
}
