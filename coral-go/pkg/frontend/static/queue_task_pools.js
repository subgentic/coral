/* Task pools in the Queues tab (task #29055, goal #474's pools made visible): each team's pools with the agents in them and what those agents are doing, the ready tasks that wait in the pool for a free member,
 * and how many are parked. Read from GET /api/task-pools (task #29054, the Operator's alone); members are added and taken out with the pool routes (POST and DELETE /api/board/<team>/pools/<id>/members).
 * Everything is built with the DOM and textContent: team, pool, agent and task names are written by people and agents. Reads run only while the Queues tab is on screen (the tab pauses this view on leaving). */
import { markHidden } from './visible_marks.js';
import { importOnce } from './import_once.js';
import { isCloud, serverFetch } from './server_base.js';
import { pollEvery } from './overload.js';
import { whenText } from './when_text.js';
const { poolKey, idleCount, plural, liveCount, poolTitle, pickupSummary, pickupStatus, pickupDuration } = await importOnce('./task_pools_data.js');
const V = await importOnce('./analytics_viz.js');
const { agentLink } = await importOnce('./agent_link.js');
const { el } = V;

const words = v => markHidden(String(v ?? ''), { strict: true });
const POLL_MS = Number(globalThis.__queuePoolPollMs) || 15000; // a test sets a short beat
const STATE_WORD = { working: 'Working', idle: 'Idle', sleeping: 'Sleeping', offline: 'Offline' };
const PRIORITY_WORD = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

export function createTaskPoolsView() {
    let list = null, error = '', version = 0, timer = 0, changed = () => {}, isShown = () => false, asked = false;
    const candidates = new Map(); // team -> the names of its active agents, read when a pool of it is first shown
    let memberError = '', busy = '';
    const bump = () => { version++; changed(); };
    const find = key => (list || []).find(p => poolKey(p) === key);

    async function readList() {
        if (asked) return;
        if (isCloud()) { if (list === null) { list = []; bump(); } return; } // the pools are read at the computer itself
        asked = true;
        try {
            const r = await serverFetch('local', '/api/task-pools', { cache: 'no-store' });
            if (!r.ok) {
                const next = [], text = r.status === 403 ? 'Task pools are for the person at this computer.' : 'The task pools could not be read.';
                if (list === null || error !== text || list.length) { list = next; error = text; bump(); }
                return;
            }
            const next = (await r.json()).pools || [];
            if (list === null || error || JSON.stringify(next) !== JSON.stringify(list)) { list = next; error = ''; bump(); }
        } catch {
            if (list === null) { list = []; error = 'The task pools could not be read.'; bump(); }
        } finally { asked = false; }
    }
    async function readCandidates(team) {
        if (candidates.has(team)) return;
        candidates.set(team, null);
        try {
            const r = await serverFetch('local', `/api/board/${encodeURIComponent(team)}/subscribers`, { cache: 'no-store' });
            const subs = r.ok ? await r.json() : [];
            candidates.set(team, (Array.isArray(subs) ? subs : []).filter(s => s && s.is_active && s.subscriber_id).map(s => String(s.subscriber_id)).sort((a, b) => a.localeCompare(b)));
        } catch { candidates.delete(team); return; }
        bump();
    }
    async function changeMember(p, name, add) {
        busy = name; memberError = ''; bump();
        try {
            const base = `/api/board/${encodeURIComponent(p.board)}/pools/${p.id}/members`;
            const r = await serverFetch('local', add ? base : `${base}/${encodeURIComponent(name)}`, add ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ member: name }) } : { method: 'DELETE' });
            if (!r.ok) { let d = null; try { d = await r.json(); } catch { /* no body */ } memberError = (d && (d.message || d.error)) || `${add ? 'Adding' : 'Removing'} ${name} did not work.`; }
        } catch { memberError = `${add ? 'Adding' : 'Removing'} ${name} did not work.`; }
        busy = ''; asked = false; await readList(); bump();
    }
    const tick = () => { if (isShown()) readList(); }; // pollEvery skips a hidden window and waits out an overloaded server

    const note = (host, text, role = 'status') => { const p = el('p', 'queue-tab-note', text); p.setAttribute('role', role); host.append(p); return p; };
    const openTeam = (board, opts = {}) => importOnce('./team_page.js').then(m => m.openTeamPage(board, opts)).catch(() => {});
    function link(text, onClick, label) { const b = el('button', 'queue-pool-link', text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); b.addEventListener('click', onClick); return b; }
    const taskLink = (p, id, title) => { const b = link(`#${id}`, () => importOnce('./task_navigation.js').then(m => m.openTask(p.board, id, b)), `Task #${id}: ${words(title)}`); b.title = words(title); return b; };

    function tile(label, value) { const t = el('div', 'queue-pool-tile'); t.append(el('b', null, String(value)), el('span', null, label)); return t; }

    function header(host, p) {
        host.append(el('h2', 'queue-tab-title', words(poolTitle(p))));
        const desc = el('p', 'queue-tab-desc'); desc.append('Task pools · ', link(words(p.board), () => openTeam(p.board), `Open the team ${words(p.board)}`));
        if (p.builtin) desc.append(' · everyone on the team');
        if (p.auto_launch || p.launch_template) desc.append(' ', el('span', 'chip queue-pool-chip', p.auto_launch ? `Launches agents${p.launch_template ? ` from ${words(p.launch_template)}` : ''}` : `Template: ${words(p.launch_template)}`));
        host.append(desc);
        const tiles = el('div', 'queue-pool-tiles'); tiles.setAttribute('role', 'list'); tiles.setAttribute('aria-label', 'Summary');
        for (const [label, value] of [['Agents', liveCount(p)], ['Idle', idleCount(p)], ['Waiting', p.queued_count || 0], ['Parked', p.parked_count || 0]]) { const t = tile(label, value); t.setAttribute('role', 'listitem'); tiles.append(t); }
        host.append(tiles);
    }

    function members(host, p) {
        const sec = el('section', 'queue-pool-section'); sec.setAttribute('aria-labelledby', 'queue-pool-members-h');
        const h = el('h3', 'queue-pool-h', 'Members'); h.id = 'queue-pool-members-h'; sec.append(h);
        const ms = p.members || [];
        if (!ms.length) note(sec, p.builtin ? 'No agent is on this team yet.' : 'No agent is in this pool yet. Add one below: a task given to the pool goes to its members only.');
        else {
            const ul = el('ul', 'queue-pool-members'); ul.setAttribute('aria-label', 'Members');
            for (const m of ms) {
                const li = el('li', 'queue-pool-member'); li.dataset.member = m.name;
                const who = el('span', 'queue-pool-who'); who.append(agentLink(m.name, { board: p.board }));
                const pill = el('span', `queue-pool-state queue-pool-state-${STATE_WORD[m.state] ? m.state : 'offline'}`, STATE_WORD[m.state] || 'Offline');
                li.append(who, pill);
                if (m.task_id) { const t = el('span', 'queue-pool-doing'); t.append(taskLink(p, m.task_id, m.task_title), ` ${words(m.task_title || '')}`); li.append(t); }
                if (!p.builtin && p.id) { const rm = el('button', 'btn btn-small btn-quiet queue-pool-remove', 'Remove'); rm.type = 'button'; rm.setAttribute('aria-label', `Remove ${words(m.name)} from ${words(p.name)}`); rm.disabled = isCloud() || busy === m.name; rm.addEventListener('click', () => changeMember(p, m.name, false)); li.append(rm); }
                ul.append(li);
            }
            sec.append(ul);
        }
        if (p.builtin || !p.id) { note(sec, 'This pool is everyone on the team, so there is nobody to add or remove. A task in it goes to whoever claims it.'); host.append(sec); return; }
        readCandidates(p.board);
        const have = new Set(ms.map(m => m.name.toLowerCase())), names = (candidates.get(p.board) || []).filter(n => !have.has(n.toLowerCase()));
        const bar = el('div', 'queue-pool-add');
        const sel = el('select', 'field'); sel.id = 'queue-pool-add-select'; sel.setAttribute('aria-label', `Add an agent to ${words(p.name)}`);
        sel.append(new Option(candidates.get(p.board) === null || !candidates.has(p.board) ? 'Reading the team’s agents…' : names.length ? 'Add an agent…' : candidates.get(p.board).length ? 'Everyone on the team is in this pool' : 'No other agent on the team to add', ''));
        for (const n of names) sel.append(new Option(words(n), n));
        sel.disabled = !names.length || isCloud();
        const add = el('button', 'btn btn-small', 'Add'); add.type = 'button'; add.disabled = true;
        sel.addEventListener('change', () => { add.disabled = !sel.value; });
        add.addEventListener('click', () => { if (sel.value) changeMember(p, sel.value, true); });
        bar.append(sel, add); sec.append(bar);
        if (memberError) note(sec, memberError, 'alert');
        host.append(sec);
    }

    function pickups(host, p) {
        const sec = el('section', 'queue-pool-section');
        const h = el('h3', 'queue-pool-h', 'Recent pickups');
        h.id = 'queue-pool-pickups-h';
        sec.setAttribute('aria-labelledby', h.id);
        sec.append(h);
        host.append(sec);
        const summary = pickupSummary(p);
        if (summary) sec.append(el('p', 'queue-pool-summary', words(summary)));
        const items = Array.isArray(p.recent_pickups) ? p.recent_pickups : [];
        if (!items.length) {
            note(sec, summary ? 'Pickup details are unavailable.' : 'No tasks have been picked up from this pool yet.');
            return;
        }
        const list = el('ul', 'queue-pool-tasks');
        for (const item of items) {
            const li = el('li', 'queue-pool-pickup');
            const task = el('span', 'queue-pool-task');
            task.append(taskLink(p, item.id, item.title), ` ${words(item.title)}`);
            const who = el('span', 'queue-pool-cell');
            who.append(agentLink(item.agent, { board: p.board }));
            const status = pickupStatus(item);
            const pill = el('span', 'queue-pool-state', status);
            if (status === 'Done') pill.classList.add('queue-pool-state-idle');
            if (status === 'Failed') pill.classList.add('queue-pool-failed');
            const age = el('span', 'queue-pool-cell queue-pool-age');
            const when = el('time', null, whenText(item.picked_up_at));
            when.dateTime = when.title = words(item.picked_up_at);
            age.append(when);
            const duration = pickupDuration(item);
            if (duration) age.append(` · ${duration}`);
            li.append(task, who, pill, age);
            list.append(li);
        }
        sec.append(list);
        if (p.picked_up_count > items.length) note(sec, `Showing the ${items.length} most recent of ${words(p.picked_up_count)} picked-up tasks.`);
    }

    function queued(host, p) {
        const sec = el('section', 'queue-pool-section'); sec.setAttribute('aria-labelledby', 'queue-pool-queued-h');
        const h = el('h3', 'queue-pool-h', 'Waiting for a free member'); h.id = 'queue-pool-queued-h'; sec.append(h);
        const qs = p.queued_tasks || [];
        if (!qs.length) note(sec, 'No ready task is waiting in this pool.');
        else {
            const list = el('ul', 'queue-pool-tasks'); list.setAttribute('aria-label', 'Tasks waiting in the pool');
            for (const t of qs) {
                const li = el('li', 'queue-pool-waiting'); li.dataset.task = String(t.id);
                const c1 = el('span', 'queue-pool-task'); c1.append(taskLink(p, t.id, t.title), ` ${words(t.title)}`);
                const c2 = el('span', 'queue-pool-cell'); c2.append(el('span', `queue-pool-priority queue-pool-priority-${PRIORITY_WORD[t.priority] ? t.priority : 'medium'}`, PRIORITY_WORD[t.priority] || words(t.priority)));
                const c3 = el('span', 'queue-pool-cell');
                if (t.goal_id) { const g = link(`#${t.goal_id}`, () => importOnce('./task_goals.js').then(m => m.openGoalOnTeamPage(p.board, t.goal_id)), `Goal #${t.goal_id}: ${words(t.goal_title)}`); g.title = words(t.goal_title); c3.append(g, ` ${words(t.goal_title || '')}`); } else c3.append('No goal');
                const c4 = el('span', 'queue-pool-cell queue-pool-age'); const when = el('time', null, whenText(t.created_at)); when.dateTime = t.created_at; when.title = t.created_at; c4.append(when);
                li.append(c1, c2, c3, c4); list.append(li);
            }
            sec.append(list);
            if ((p.queued_count || 0) > qs.length) note(sec, `Showing the first ${qs.length} of ${p.queued_count} waiting tasks.`);
        }
        const parked = p.parked_count || 0;
        if (parked) { const line = el('p', 'queue-tab-note queue-pool-parked'); line.append(`${plural(parked, 'task')} in this pool ${parked === 1 ? 'is' : 'are'} parked or in a backlog goal: nobody is given ${parked === 1 ? 'it' : 'those'}. `, link('Open the team’s tasks', () => openTeam(p.board, { tab: 'tasks' }), `Open ${words(p.board)}’s tasks`)); sec.append(line); }
        host.append(sec);
    }

    return {
        start(onChange, shown) { changed = onChange; isShown = shown; readList(); if (!timer) timer = pollEvery(tick, POLL_MS); },
        /** Leaving Queues stops the reads; coming back reads at once and starts them again. */
        pause() { clearInterval(timer); timer = 0; },
        resume() { readList(); if (!timer) timer = pollEvery(tick, POLL_MS); },
        list: () => list || [],
        loaded: () => list !== null,
        version: () => version,
        first: () => (list && list[0] ? poolKey(list[0]) : ''),
        has: key => !!find(key),
        draw(host, key) {
            const p = find(key);
            if (!p) {
                host.append(el('h2', 'queue-tab-title', 'Task pools'));
                if (list === null) note(host, 'Reading the task pools…');
                else if (error) note(host, error);
                else if (!list.length) { note(host, 'No team has a task pool yet.'); note(host, 'Every team has a Team pool that anyone can take work from. An Orchestrator makes a named pool with coral-board pool.'); }
                else note(host, 'There is no such task pool.');
                return;
            }
            header(host, p); members(host, p); queued(host, p); pickups(host, p);
        },
    };
}
