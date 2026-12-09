/* A task's history with a person per step (task #25366, the approved mock "who-sent-what" v2 part 3): "Task #812 opened: its history". One row per step, oldest first: the byline of the person who
 * took it (their mark, name, where they come from), then what they did, a grey note (the verdict's words, the commit), and the time. A step an agent took says the agent's name in the sentence, after a
 * plain dot mark. The steps come from GET .../tasks/{id}/steps (the server says what happened and an opaque key for a person, never a name); the names from people.js. Drawn only on a shared Coral, where
 * people other than this computer's Operator act; anywhere else the task page is as it was. Every text is escaped. Loaded by the task page, not at start. */
import { escapeHtml } from './html_escape.js';
import { boardFetch, pathId, splitKey } from './server_base.js';
import { importOnce } from './import_once.js';

const { loadPeople, personOf, bylineHtml } = await importOnce('./people.js'); // the one people module (task #25340): a static import would make a second copy

const FIELD = { title: 'the title', body: 'the description', priority: 'the priority', instructions: 'the instructions' };

function joinWords(words) {
    return words.length <= 1 ? (words[0] || '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** What a step did, as the mock says it: "assigned it to Lead Developer", "approved it". The note (a verdict's words) and a commit are returned apart, drawn grey after it. */
export function stepWords(st) {
    const d = String(st.detail || '');
    switch (st.kind) {
    case 'created': return { did: 'created the task' };
    case 'assigned': return { did: d ? `assigned it to ${d}` : 'took it off its assignee' };
    case 'claimed': return { did: 'started on it' };
    case 'edited': {
        if (d === 'priority' && st.note) return { did: `changed the priority to ${st.note}` };
        const fields = d.split(',').filter(Boolean).map(f => FIELD[f] || f);
        return { did: fields.length ? `changed ${joinWords(fields)}` : 'edited it' };
    }
    case 'submitted': return { did: 'sent it for review', commit: d };
    case 'approved': return { did: 'approved it', note: st.note };
    case 'rejected': return { did: 'rejected it', note: st.note };
    case 'sent_back': return { did: 'sent it back', note: st.note };
    case 'reopened': return { did: 'reopened it', note: st.note };
    case 'completed': return { did: 'completed it' };
    case 'cancelled': return { did: 'cancelled it', note: st.note };
    default: return { did: String(st.kind || 'changed it').replace(/_/g, ' ') };
    }
}

/** The step's time: the hour and minute on its day, the date before it on another day. */
function whenText(at) {
    const t = new Date(at);
    if (Number.isNaN(t.getTime())) return '';
    const hm = t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    return t.toDateString() === new Date().toDateString() ? hm : `${t.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
}

/** One row: [byline or an agent's dot] [what they did, the note grey] [time]. */
export function stepRowHtml(st, server) {
    const p = personOf(st.person, server);
    const w = stepWords(st);
    const extra = (w.commit ? ` <span class="mute">commit <code>${escapeHtml(w.commit)}</code></span>` : '') + (w.note ? ` <span class="mute">"${escapeHtml(w.note)}"</span>` : '');
    const when = `<span class="age"><time datetime="${escapeHtml(String(st.at || ''))}">${escapeHtml(whenText(st.at))}</time></span>`;
    if (p) return `<div class="hrow" role="listitem">${bylineHtml(p, { withMark: true })}<span class="hw">${escapeHtml(w.did)}${extra}</span>${when}</div>`;
    const who = String(st.actor || '').trim();
    const said = who ? `${who} ${w.did}` : w.did.charAt(0).toUpperCase() + w.did.slice(1);
    return `<div class="hrow" role="listitem"><span class="by agent"><span class="av" aria-hidden="true">·</span></span><span class="hw">${escapeHtml(said)}${extra}</span>${when}</div>`;
}

/** The history section of a task page, or null when it says nothing new: not a shared Coral, or no step read. `project` is the board key (server-qualified on the Hub). */
export async function taskStepsSection(project, task) {
    const server = splitKey(project).server;
    const ppl = await loadPeople(false, server);
    if (!ppl.shared) return null;
    let steps;
    try {
        const r = await boardFetch(project, `/tasks/${pathId(task.id)}/steps`);
        if (!r.ok) return null;
        steps = await r.json();
    } catch { return null; }
    if (!Array.isArray(steps) || !steps.length) return null;
    const section = document.createElement('section');
    section.className = 'task-steps';
    section.setAttribute('aria-labelledby', `task-steps-title-${Number(task.id)}`);
    section.innerHTML = `<h3 class="goals-sub" id="task-steps-title-${Number(task.id)}">History</h3><div class="hl task-steps-list" role="list">${steps.map(st => stepRowHtml(st, server)).join('')}</div>`;
    const made = steps.find(st => st.kind === 'created');
    const maker = made && made.person ? personOf(made.person, server) : null;
    if (maker) section.creatorHtml = bylineHtml(maker); // the facts' "Created by" says the same person as the history's first step
    return section;
}

