// The team feed includes chat sends. Inbox Activity has its own visibility rules and cursor.
import { state } from './state.js';
import { inTeam, isCloud, serverFetch, splitKey } from './server_base.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
import { markHidden } from './visible_marks.js';
const { el } = await importOnce('./dom_el.js');
const { agentOf } = await importOnce('./operator_activity_filters.js');
const { partsOf } = await importOnce('./inbox_activity.js');
const { inlinePerson, loadPeople, personOf } = await importOnce('./people.js');
const { activityPerson, describeOperator } = await importOnce('./activity_person.js');
await loadStyles('team_activity.css');

const messages = new Set(['chat_send', 'message', 'task_reply']);
const target = r => r.action === 'chat_send' ? r.item_id : agentOf(r);
// Older rows have only an opaque actor. Group them privately, never put that value in the DOM.
const sender = row => row.person ? 'person:' + row.person : 'actor:' + (row.actor || '');
const visible = value => markHidden(value || '', { strict: true });

function button(label, click) {
    const b = el('button', 'btn btn-quiet', label);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
}

function entry(row, who, team) {
    const li = el('li'), meta = el('div', 'ta-meta');
    const operator = el('strong', '', visible(who.label));
    describeOperator(operator, who, row);
    meta.append(operator);
    const agent = target(row);
    if (agent) {
        const live = () => state.liveSessions.find(s => inTeam(s, team) && s.name === agent);
        const jump = button(visible(agent), () => {
            const s = live();
            if (s) window.selectLiveSession(s.name, s.agent_type, s.session_id || '', s.server);
        });
        jump.disabled = !live();
        meta.append('→', jump);
    }
    if (row.action === 'message') meta.append('Board');
    if (row.action === 'task_reply') meta.append('Task reply', visible(row.title));
    const date = new Date(row.at);
    const time = el('time', '', date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    time.dateTime = row.at;
    meta.append(time);
    const { did, on, detail } = partsOf(row);
    const words = messages.has(row.action) && row.note ? visible(row.note)
        : [did, on, detail].filter(Boolean).join(' ');
    li.append(meta, el('div', 'ta-body', words));
    return li;
}

export function showTeamActivity(host, team) {
    const { server, name } = splitKey(team);
    const controller = new AbortController();
    const { signal } = controller;
    const feed = el('div', 'ta-feed'), filters = el('div', 'ta-controls');
    const list = el('ol'), status = el('div', 'ta-status');
    status.setAttribute('role', 'status');
    const rows = [], people = new Map();
    let all = false, cursor;
    const recent = button('User messages', () => { all = false; draw(); });
    const everything = button('All operator activity', () => { all = true; draw(); });
    function picker(label) {
        const select = el('select');
        select.setAttribute('aria-label', label);
        select.addEventListener('change', draw);
        return select;
    }
    const person = picker('Person'), agent = picker('Agent');
    filters.append(recent, everything, person, agent);
    filters.hidden = true;
    feed.append(el('h2', '', 'Operator Activity'), filters, list, status);
    host.replaceChildren(feed);

    function draw() {
        recent.setAttribute('aria-pressed', String(!all));
        everything.setAttribute('aria-pressed', String(all));
        const selected = Number(person.value);
        const matches = rows.filter(r => (all || messages.has(r.action)) &&
            (!selected || people.get(sender(r)).id === selected) && (!agent.value || target(r) === agent.value));
        list.replaceChildren(...matches.map(r => entry(r, people.get(sender(r)), team)));
        if (!matches.length) list.append(el('li', 'ta-empty', all ? 'No matching activity.' : 'No matching user messages.'));
    }

    // One label per person, never two alike (task #30579). A person with a display name shows it; two who share a name are told apart as "Name (2)". A person without one is "Operator N": the number Coral
    // gave them when it is known, else the next free one, counted among the unnamed alone, so the list never skips a number or says "Operator 1" twice.
    function labels() {
        const used = new Set(), all = [...people.values()];
        const take = base => {
            let label = base, k = 1;
            while (used.has(label.toLowerCase())) label = base + ' (' + (++k) + ')';
            used.add(label.toLowerCase());
            return label;
        };
        for (const p of all) if (!p.anon) { p.label = take(p.name); }
        for (const p of all) if (p.anon && p.n) { p.label = 'Operator ' + p.n; used.add(p.label.toLowerCase()); }
        let next = 0;
        for (const p of all) if (p.anon && !p.n) {
            do { next++; } while (used.has(('Operator ' + next).toLowerCase()));
            p.label = 'Operator ' + next;
            used.add(p.label.toLowerCase());
        }
    }

    function options() {
        const previous = person.value, selected = agent.value;
        labels();
        person.replaceChildren(new Option('All people', ''));
        for (const p of people.values()) person.add(new Option(visible(p.anon && p.origin ? p.label + ' · ' + p.origin : p.label), String(p.id)));
        person.value = previous;
        person.hidden = people.size < 2;
        agent.replaceChildren(new Option('All agents', ''));
        for (const a of [...new Set(rows.map(target).filter(Boolean))].sort()) agent.add(new Option(visible(a), a));
        agent.value = selected;
        filters.hidden = false;
    }

    async function read() {
        status.textContent = 'Loading activity…';
        const q = new URLSearchParams({ team: name, limit: '100' });
        if (cursor) {
            q.set('before', cursor.id);
            if (cursor.at) q.set('before_at', cursor.at);
        }
        try {
            const response = await serverFetch(server, '/api/activity?' + q, { signal });
            if (signal.aborted) return;
            if ([401, 403].includes(response.status)) {
                list.replaceChildren();
                filters.hidden = true;
                status.textContent = 'You don’t have access to this team’s activity.';
                return;
            }
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (!isCloud()) await loadPeople(false, server);
            if (signal.aborted) return;
            const actions = data.actions || [];
            for (const row of actions) {
                if (row.team !== name) continue;
                rows.push(row);
                const key = sender(row);
                if (people.has(key)) continue;
                const known = !isCloud() && personOf(row.person, server);
                const inline = inlinePerson(row, server);
                // Cloud peers supply their own person_from. Use the source code there.
                const who = activityPerson(isCloud() ? { ...row, person_from: '' } : row, known, inline);
                const n = known?.numbered ? Number((/\d+$/.exec(known.name) || [])[0]) : inline?.numbered ? Number((/\d+$/.exec(inline.name) || [])[0]) : 0;
                people.set(key, { id: people.size + 1, ...who, n: who.name ? 0 : n || 0 });
            }
            options();
            draw();
            status.replaceChildren();
            if (data.more && actions.length) {
                cursor = { id: data.next_before || Math.min(...actions.map(r => r.id)), at: data.next_before_at };
                status.append(button('Load more', read));
            }
        } catch {
            if (!signal.aborted) status.replaceChildren('Couldn’t load activity. ', button('Retry', read));
        }
    }
    read();
    return () => controller.abort();
}
