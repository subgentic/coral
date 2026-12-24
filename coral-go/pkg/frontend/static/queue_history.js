/* The Queues tab's History view (task #29058): the runs that ended on this computer, newest first, from GET /api/resources/history (task #29057). Loaded when the History tab is first
 * picked, read when it is shown and by its Refresh button, never on a timer. Names, times and counts only; everything is built with the DOM and textContent. */
import { importOnce } from './import_once.js';
const V = await importOnce('./analytics_viz.js');
const { durWords } = await importOnce('./analytics_queue.js');
const { whenText } = await importOnce('./when_text.js');
const { el } = V;

export const HISTORY_LIMIT = 100;
export const historyUrl = resource => `/api/resources/history?limit=${HISTORY_LIMIT}${resource ? `&resource=${encodeURIComponent(resource)}` : ''}`;

/** How a run ended, in the words of the list: [word, tone]. kind is released, expired, gone, kicked or cancelled; why is the queue's own reason. */
export function outcome(run) {
    const why = String(run.why || '').toLowerCase();
    if (/unhealthy/.test(why)) return ['Unhealthy', 'bad'];
    if (run.kind === 'kicked') return ['Kicked', 'bad'];
    if (run.kind === 'expired') return ['Lease expired', 'bad'];
    if (run.kind === 'gone' || /run ended|call ended/.test(why)) return ['Call ended', 'warn'];
    if (run.kind === 'cancelled') return ['Left the line', 'warn'];
    return ['Released', 'ok'];
}
const ago = at => whenText(at) || '';
const seconds = ms => durWords(Math.round((Number(ms) || 0) / 1000));
function pill(run) {
    const [word, tone] = outcome(run), p = el('span', `queue-hist-why queue-hist-${tone}`, word);
    if (run.why) p.title = run.why; // the queue's reason, as recorded
    return p;
}
/** The rows of the table; a Member column only when a run went to one of a pool's computers (the Resource column then names the pool). */
export function historyRows(runs) {
    const members = runs.some(r => r.member);
    const head = ['Time', 'Agent', 'Resource', ...(members ? ['Member'] : []), 'Task', 'Waited', 'Held', 'Outcome'];
    const rows = runs.map(r => {
        const when = el('time', null, ago(r.ended_at)); when.dateTime = r.ended_at; when.title = new Date(r.ended_at).toLocaleString();
        return [when, r.agent || '—', r.resource, ...(members ? [r.member || '—'] : []), r.task_id ? `#${r.task_id}` : '—', seconds(r.wait_ms), seconds(r.hold_ms), pill(r)];
    });
    return { head, rows, right: members ? [5, 6] : [4, 5] };
}
/** The panel: a heading with Refresh, then the table or the one line that says why there is none. `onRefresh` reads again. */
export function historyPanel({ resource, runs, loading, error, other, onRefresh }) {
    const box = el('section', 'queue-history');
    const head = el('div', 'queue-hist-head'); head.append(el('h3', 'queue-spread-title', resource ? `Recent runs on ${resource}` : 'Recent runs'));
    const b = el('button', 'btn btn-small', loading ? 'Refreshing…' : 'Refresh'); b.type = 'button'; b.id = 'queue-history-refresh'; b.disabled = !!loading;
    b.addEventListener('click', onRefresh); head.append(b); box.append(head);
    const say = (line, hint) => { const e = el('div', 'empty-state'); e.setAttribute('role', 'status'); e.append(el('p', 'empty-state-line', line)); if (hint) e.append(el('p', 'empty-state-hint', hint)); box.append(e); };
    if (other) say(`${other}’s runs are kept on that computer.`, 'Open its Coral to see them.');
    else if (error) say('The history could not be read.', 'Press Refresh to try again.');
    else if (!runs) say('Loading history…');
    else if (!runs.length) say(resource ? `No run on ${resource} has ended yet.` : 'No run has ended yet.', 'A run shows here when it releases, ends, expires or is kicked.');
    else { const t = historyRows(runs); box.append(V.plainTable(t.head, t.rows, { right: t.right, label: resource ? `Recent runs on ${resource}` : 'Recent runs' })); }
    return box;
}
/** The tab's state: the runs of the resource shown ('' is every resource), read when the tab is shown (once, until it is picked again) and by Refresh, never on a timer; `redraw` asks the page to draw again. */
export function createHistory(redraw) {
    let key = null, runs = null, loading = false, error = false, fresh = false;
    function read(name, id, force = false) {
        if (id !== 'local' || loading || (!force && key === name && fresh)) return;
        loading = true; key = name;
        queueMicrotask(redraw); // the button says Refreshing… (not inside the draw that asked)
        fetch(historyUrl(name), { cache: 'no-store' }).then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then(b => { runs = Array.isArray(b.runs) ? b.runs : []; error = false; fresh = true; }, () => { error = true; fresh = true; }).finally(() => { loading = false; redraw(); });
    }
    return {
        read, stale() { fresh = false; }, sig: () => [key, runs, loading, error],
        panel: (name, other) => historyPanel({ resource: name, runs: key === name ? runs : null, loading, error, other, onRefresh: () => read(name, 'local', true) }),
    };
}
