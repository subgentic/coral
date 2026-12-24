// Shared by Node and CDP. Keep the pre-#29010 linear lookup as the differential oracle.
module.exports = function feedMergeCase(state, ws, teamActivity, size) {
    const types = ['claude', 'agy', 'antigravity', 'gemini', 'codex', 'pi', 'hermes', 'opencode', 'terminal'];
    const states = [{ working: true }, {}, { waiting_for_input: true, waiting_kind: 'permission' },
        { sleeping: true }, { archived: true }, { sleeping: false }, { tmux_session: 'replacement' }, { sleeping: true, start_failure: 'cli_missing', start_failure_text: 'CLI missing' }];
    const rows = Array.from({ length: size }, (_, i) => ({
        server: i % 2 ? 'remote' : 'local', session_id: 'id-' + (i >> 1), name: 'agent-' + i,
        agent_type: types[Math.floor(i / 8) % types.length], terminal_backend: Math.floor(i / 72) % 2 ? 'pty' : 'tmux',
        board_project: 'team-' + Math.floor(i / 20), list_at: String(i * 2).padStart(5, '0'),
        working: false, sleeping: i % 8 === 5, summary: 'old', branch: 'main', display_activity_hint: 'working',
    }));
    const changed = rows.map(({ server, session_id }, i) => ({
        server, session_id, _partial: true, ...states[i % 8], summary: i % 3 ? 'message ' + i : null,
        board_task: i % 8 === 0 ? { id: i + 1, title: 'task ' + i } : null,
    })).reverse();
    const expected = rows.slice();
    for (const { _partial, ...patch } of changed) {
        const i = expected.findIndex(s => s.server === patch.server && s.session_id === patch.session_id);
        expected[i] = { ...expected[i], ...patch, display_activity_hint: null, display_activity_hint_at: null };
    }
    const teams = list => {
        const groups = new Map();
        for (const s of list) {
            if (!groups.has(s.board_project)) groups.set(s.board_project, []);
            groups.get(s.board_project).push(s);
        }
        return [...groups].map(([name, members]) => [name, teamActivity(members)]);
    };
    // Count identity reads, not milliseconds. Each old row is copied on its first update.
    let reads = 0;
    const before = state.liveSessions, notify = state.settings.notify_needs_input;
    state.settings.notify_needs_input = false;
    state.liveSessions = rows.map(row => ({ ...row, get session_id() { reads++; return row.session_id; } }));
    try {
        ws.handleCoralMessage({ type: 'coral_diff', changed });
        return { reads, actual: state.liveSessions, expected, actualTeams: teams(state.liveSessions), expectedTeams: teams(expected) };
    } finally {
        state.liveSessions = before;
        state.settings.notify_needs_input = notify;
    }
};
