// The team's Orchestrator access as fields of a settings_view (#11432): the Operator's switch that lets ONE session, the seat they pick, wake and sleep the agents on this team's board and launch onto it, within caps, with every
// action logged. The values are the keys of GET and PUT /api/board/{project}/orchestrator-grant; the log is GET /api/board/{project}/lifecycle-log. The server decides who may write (the verified Operator alone, the owner through
// Coral Hub); this page only draws what it is told and says what the server refused.
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { boardFetch } from './server_base.js';
const { refusalOf, answeredLocally } = await importOnce('./owner_refusal.js');
const { OG_KEYS, seatOfName, logLine, defaultSeat } = await importOnce('./orchestrator_grant_words.js');
export { OG_KEYS };

const LIMITS = { perHour: [1, 100], live: [1, 50], idle: [1, 120], teams: [1, 5], autoMax: [0, 1000], autoEvery: [0, 1440] }; // the server's bounds (board.MaxOrchMaxPerHour, MaxOrchMaxLive, MaxOrchIdleMin, MaxOrchMaxTeams)
/** Makes the group for one team. `team` is the team key; `members` resolves to the board's subscribers. */
export function createOrchestratorGrant(team, members) {
    let base = null; // what the server last had
    let log = [];
    let view = null;
    let logSlot = null;
    const seats = async () => {
        const subs = await members();
        const out = [{ value: '', label: 'No one' }];
        for (const m of subs) {
            const id = seatOfName(m.session_name);
            if (!id || /^terminal-/.test(m.session_name) || m.subscriber_id === 'Operator') continue;
            out.push({ value: id, label: m.job_title && m.job_title !== m.subscriber_id ? `${m.subscriber_id} (${m.job_title})` : m.subscriber_id });
        }
        return out;
    };
    const num = (key, label, unit, [lo, hi], help, off = v => !v.og_enabled) => ({ key, type: 'number', label, unit, min: lo, max: hi, integer: true, compact: true, help, disabledWhen: off });
    const autoOff = v => !v.og_enabled || !v.og_automations_enabled;
    const drawLog = () => {
        if (!logSlot) return;
        logSlot.replaceChildren();
        if (!log.length) { const p = document.createElement('p'); p.className = 'sv-help'; p.textContent = 'Nothing yet.'; logSlot.append(p); return; }
        const ul = document.createElement('ul'); ul.className = 'orch-log';
        for (const e of log.slice(0, 20)) { const li = document.createElement('li'); li.textContent = `${new Date(e.at).toLocaleString()}: ${logLine(e)}`; ul.append(li); }
        logSlot.append(ul);
    };
    return {
        fields: () => [
            { key: 'og_started_by', type: 'custom', label: 'Started by', visibleWhen: v => !!v.og_started_by, render: slot => { let by = ''; return { get: () => by, set: v => { by = v || ''; slot.textContent = by; } }; } },
            { key: 'og_enabled', type: 'toggle', label: 'Let the Orchestrator manage agents', help: 'Off for a team that already exists. A new team you launch starts with it On for its Orchestrator (a team an agent or a Hub user made starts Off). On: the seat below may wake, put to sleep and restart this team\'s agents and start new ones here, within the limits. It cannot send them text, and everything it does is logged and said on the board.' },
            { key: 'og_auto_wake_on_assign', type: 'toggle', label: 'Auto-wake sleeping assignees', help: 'On unless you turn it off. On: assigning or reassigning a task wakes a sleeping assignee automatically using the same limits and log. Requires the main switch above.', disabledWhen: v => !v.og_enabled },
            { key: 'og_stop_enabled', type: 'toggle', label: 'Orchestrator may archive agents (Stop)', help: 'Off for a team that already exists; a new team you launch starts with it On. On: the seat may Stop an agent: its session ends and it is archived, still on the team, and Start brings it back. To end only the current turn it uses interrupt. Requires the main switch above.', disabledWhen: v => !v.og_enabled },
            { key: 'og_teams_enabled', type: 'toggle', label: 'Orchestrator may start new teams', help: 'Off until you turn it on, and only the seat below can use it. On: the seat may start a new team in any folder on this computer except system, key and settings folders, and the two Orchestrators can message each other (messages only, no files). Its members get no more permissions than the seat has, and a new team cannot start teams or agents unless you allow it. Requires the main switch above. Turning it off leaves teams and links already made until you remove them.', disabledWhen: v => !v.og_enabled },
            { key: 'og_automations_enabled', type: 'toggle', label: 'Orchestrator may make automations', help: 'Off by default. On: the seat may make and manage this team\'s own scheduled jobs and agent-only workflows in the team\'s folder (at most 10, never more often than every 5 minutes). They show under Automations as made by the Orchestrator, and you can edit or delete them. It cannot touch yours, change settings or raise its own access, and a shell step still needs your approval. Requires the main switch above.', disabledWhen: v => !v.og_enabled },
            num('og_automations_max', 'Most automations it may hold', 'automations', LIMITS.autoMax, '0 means no limit. Jobs and workflows it made, together.', autoOff),
            num('og_automations_min_interval', 'Least time between runs', 'minutes', LIMITS.autoEvery, '0 means no limit. A schedule it makes may not fire more often than this.', autoOff),
            { key: 'og_automations_shell_needs_approval', type: 'toggle', label: 'Shell steps need my approval', help: 'On: a shell step it wants goes to you as a proposal and runs only as you approved it. Off: it may put shell steps in its own team\'s workflows itself, which run commands on this computer as you.', disabledWhen: autoOff },
            { key: 'og_resources_enabled', type: 'toggle', label: 'Orchestrator may set up resources', help: 'On unless you turn it off. On: the seat may mark a computer in the resource queue as one Coral sends runs to by itself (runner), set the line its runs start with (prelude) and approve its cleanup line. Each change is said on the board. Requires the main switch above.', disabledWhen: v => !v.og_enabled },
            { key: 'og_seat', type: 'select', label: 'Orchestrator seat', help: 'The one agent that gets this. Only this session counts, whatever another agent calls itself.', disabledWhen: v => !v.og_enabled, options: seats, validate: (value, values) => (values.og_enabled && !value ? 'Pick the agent that gets this.' : '') },
            num('og_max_per_hour', 'Starts and wakes an hour', 'per hour', LIMITS.perHour, 'Across the whole team.'),
            num('og_max_live', 'Most agents running', 'agents', LIMITS.live, 'It cannot start or wake more once the team has this many running.'),
            { ...num('og_max_teams', 'New teams at once', 'teams', LIMITS.teams, 'Teams this one started that are not archived. Archive one to free its place.'), disabledWhen: v => !v.og_enabled || !v.og_teams_enabled },
            num('og_idle_minutes', 'Put to sleep only if idle', 'minutes', LIMITS.idle, 'A working agent is left alone until it has been quiet this long. An agent waiting on you is never put to sleep.'),
            { key: 'og_log', type: 'custom', label: 'Recent actions', wide: true, render: slot => { logSlot = slot; drawLog(); return { get: () => undefined, set: () => {} }; } },
        ],
        /** Reads the grant and the log. Resolves to the values, or null when the server does not give them to this page (the group is then removed). */
        async load() {
            const r = await boardFetch(team, '/orchestrator-grant').catch(() => null);
            if (!r || !r.ok) return { refusal: r ? await refusalOf(r, answeredLocally(team)) : 'Unavailable', values: null };
            base = await r.json();
            const l = await boardFetch(team, '/lifecycle-log').catch(() => null);
            log = l && l.ok ? await l.json().catch(() => []) : [];
            drawLog();
            const seat = base.seat_session || defaultSeat(await members().catch(() => [])); // never chosen: the team's Orchestrator is the one offered (#14998); the switch stays the Operator's
            return { values: { og_started_by: base.started_by || '', og_enabled: !!base.enabled, og_auto_wake_on_assign: base.auto_wake_on_assign !== false, og_stop_enabled: !!base.stop_enabled, og_teams_enabled: !!base.teams_enabled, og_max_teams: base.max_teams, og_automations_enabled: !!base.automations_enabled, og_automations_max: base.automations_max, og_automations_min_interval: base.automations_min_interval, og_automations_shell_needs_approval: !!base.automations_shell_needs_approval, og_resources_enabled: base.resources_enabled !== false, og_seat: seat, og_max_per_hour: base.max_per_hour, og_max_live: base.max_live, og_idle_minutes: base.idle_minutes } };
        },
        bind(v) { view = v; },
        /** Saves the whole grant (the route takes it whole) and shows what the server kept. */
        async save(values) {
            const body = { enabled: !!values.og_enabled, auto_wake_on_assign: !!values.og_auto_wake_on_assign, stop_enabled: !!values.og_stop_enabled, teams_enabled: !!values.og_enabled && !!values.og_teams_enabled, max_teams: values.og_max_teams, automations_enabled: !!values.og_automations_enabled, automations_max: values.og_automations_max, automations_min_interval: values.og_automations_min_interval, automations_shell_needs_approval: !!values.og_automations_shell_needs_approval, resources_enabled: !!values.og_resources_enabled, seat_session: values.og_enabled ? values.og_seat : (values.og_seat || ''), max_per_hour: values.og_max_per_hour, max_live: values.og_max_live, idle_minutes: values.og_idle_minutes };
            const r = await boardFetch(team, '/orchestrator-grant', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!r.ok) {
                const j = await r.json().catch(() => ({}));
                throw new Error(await reasonOf(j, await refusalOf(r, answeredLocally(team)))); // a code in j.error is never shown as it is (#28946)
            }
            base = await r.json();
            if (view) for (const [k, val] of Object.entries({ og_enabled: !!base.enabled, og_auto_wake_on_assign: base.auto_wake_on_assign !== false, og_stop_enabled: !!base.stop_enabled, og_teams_enabled: !!base.teams_enabled, og_max_teams: base.max_teams, og_automations_enabled: !!base.automations_enabled, og_automations_max: base.automations_max, og_automations_min_interval: base.automations_min_interval, og_automations_shell_needs_approval: !!base.automations_shell_needs_approval, og_resources_enabled: base.resources_enabled !== false, og_seat: base.seat_session || '', og_max_per_hour: base.max_per_hour, og_max_live: base.max_live, og_idle_minutes: base.idle_minutes })) view.set(k, val);
            const l = await boardFetch(team, '/lifecycle-log').catch(() => null);
            if (l && l.ok) { log = await l.json().catch(() => log); drawLog(); }
        },
    };
}
