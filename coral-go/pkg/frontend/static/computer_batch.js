import { loadStyles } from './lazy_styles.js';
import { compareVersions, shortVersion } from './server_status.js';
import { isSignedOut } from './overload.js';
await loadStyles('computer_batch.css');

const words = {
    reconnect: ['Reconnect', 'Reconnecting', 'online', 'Online'],
    upgrade: ['Upgrade', 'Upgrading', 'upgraded', 'Upgraded'],
    start: ['Start Coral', 'Starting Coral', 'started', 'Started Coral'],
};
const PARALLEL = 4; // the hub allows four provisioning actions under way at once (provisionMaxActing)
const count = n => n + (n === 1 ? ' computer' : ' computers');
function skip(s, action) {
    if (action === 'reconnect') return '';
    if (action === 'start' && !s.down) return s.status === 'Online' ? 'Already running' : 'Cannot start over SSH';
    if (action === 'upgrade' && s.target && s.version === s.target) return 'Already on ' + s.target;
    if (!s.managed) return 'This hub did not install Coral there';
    if (s.down?.cause === 'ssh') return "Offline: can't reach it over SSH";
    if (action === 'start') return '';
    const order = compareVersions(shortVersion(s.version), shortVersion(s.target));
    if (order === 0) return 'Already on ' + s.target;
    if (order === 1) return 'Already running a newer version';
    return order === -1 ? '' : 'Version unknown';
}

function el(tag, cls, text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
}
function button(cls, label, run) {
    const b = el('button', cls === 'link' ? 'btn batch-link' : 'btn batch-' + cls, label);
    b.type = 'button';
    b.onclick = run;
    return b;
}

function confirmBatch(action, items, skipped, run) {
    const upgrade = action === 'upgrade', target = items[0].target;
    const d = el('dialog', 'batch-dialog dlg-form');
    d.setAttribute('aria-labelledby', 'batch-title');
    const title = el('h3', '', (upgrade ? 'Upgrade Coral' : 'Start Coral') + ' on ' + count(items.length) + '?');
    title.id = 'batch-title';
    d.append(title, el('p', '', upgrade
        ? 'Each one downloads and checks the release this hub runs (' + target + '), stops its Coral and starts the new one. Data, key and id are kept.'
        : 'Starts the Coral already installed there, with its own data folder and port. Nothing is downloaded or installed.'));
    function list(rows, explain) {
        const ul = el('ul', '');
        for (const s of rows) {
            const li = el('li', '');
            li.append(el('strong', '', s.name), el('span', '', explain(s)));
            ul.append(li);
        }
        d.append(ul);
    }
    list(items, s => s.version + (upgrade ? ' → ' + target + (s.down ? ' · Coral is not running; it will be started' : '') : ''));
    if (skipped.length) {
        d.append(el('h4', '', 'Left as they are (' + skipped.length + ')'));
        const groups = new Map();
        for (const s of skipped) groups.set(s.note, [...(groups.get(s.note) || []), s.name]);
        list([...groups].map(([note, names]) => ({ name: names.join(', '), note })), s => s.note);
    }
    const foot = el('footer', '');
    foot.append(button('cancel', 'Cancel', () => d.close()), button('confirm btn-primary', upgrade ? 'Upgrade ' + count(items.length) : 'Start Coral', () => {
        d.close();
        run();
    }));
    d.append(foot);
    d.onclose = () => d.remove();
    document.body.append(d);
    d.showModal();
}

// The job belongs to the view module, not its table nodes. A sort, a poll or
// a trip to an individual computer rebuilds the rows without restarting it.
export function computerBatch(execute) {
    let rows = new Map(), table, bar, live, job;
    function announce(message) {
        if (live?.isConnected && live.textContent !== message) live.textContent = message;
    }
    const selected = new Set();
    const picked = () => [...rows.values()].filter(s => selected.has(s.id));
    function check(s) {
        const label = el('label', 'batch-check');
        const input = el('input', s ? 'batch-item' : 'batch-all');
        input.type = 'checkbox';
        input.setAttribute('aria-label', s ? 'Select ' + s.name : 'Select all computers');
        label.onclick = e => e.stopPropagation();
        input.onchange = () => {
            for (const id of s ? [s.id] : rows.keys()) {
                if (input.checked) selected.add(id);
                else selected.delete(id);
            }
            paint();
        };
        label.append(input);
        if (!s) label.append(el('span', 'batch-mobile', 'Select all'));
        sync(input, s);
        return label;
    }
    function sync(input, s) {
        input.parentNode.hidden = !!job;
        input.checked = s ? selected.has(s.id) : !!rows.size && selected.size === rows.size;
        input.indeterminate = !s && !!selected.size && !input.checked;
    }
    function result(tr) {
        const id = tr.dataset.key;
        tr.classList.toggle('batch-picked', selected.has(id));
        const box = tr.querySelector('.batch-item');
        if (!box) return;
        sync(box, rows.get(id));
        const r = job?.results.get(id);
        const note = tr.querySelector('.batch-result');
        if (r?.state === 'failed' && note.classList.contains('failed') && note.dataset.message === r.note) return;
        note.className = 'batch-result ' + (r?.state || '');
        note.textContent = r ? ({ done: '✓ ', failed: '✕ Failed: ', skipped: 'Skipped: ' }[r.state] || '') + r.note : '';
        if (r?.state === 'failed') {
            note.dataset.message = r.note;
            const details = button('link', 'Details', () => tr.querySelector('[data-action=open]').click());
            details.setAttribute('aria-label', 'Details for ' + r.name);
            note.append(' ', details);
        }
    }
    function row(s, tr) {
        const item = rows.get(s.id);
        if (!item) { tr.classList.add('batch-local'); return; }
        const cell = tr.querySelector('td[data-key=server]');
        const info = el('span', 'batch-info');
        const status = item.down ? (item.down.cause === 'ssh' ? "Can't reach over SSH" : "Coral isn't running") : item.status;
        const detail = item.seen === 'now' ? item.agents + (item.agents === 1 ? ' agent' : ' agents') : item.seen;
        info.append(...cell.childNodes, el('span', 'batch-mobile', status + '   ' + [item.version, detail].filter(Boolean).join(' · ')), el('span', 'batch-result'));
        const line = el('div', 'batch-line');
        line.append(check(item), info, el('span', 'batch-mobile', '›'));
        cell.append(line);
        result(tr);
    }
    function paint() {
        if (!table?.isConnected || !bar?.isConnected) return;
        const restore = bar.contains(document.activeElement) || (job && table.querySelector('.batch-item:focus, .batch-all:focus'));
        for (const input of table.querySelectorAll('.batch-all')) sync(input);
        for (const tr of table.querySelectorAll('.dt-row')) result(tr);
        const group = picked();
        bar.replaceChildren();
        bar.className = 'batch-bar';
        table.classList.toggle('batch-job', !!job);
        table.classList.toggle('batch-working', !!job || !!selected.size);
        if (job) {
            const { action, results, finished } = job;
            const [name, verb, past] = words[action];
            const states = state => [...results.values()].filter(r => r.state === state);
            const failed = states('failed');
            const summary = ['done', 'running', 'waiting', 'failed', 'skipped'].flatMap(key => {
                const n = states(key).length;
                const label = key === 'done' && finished ? past : key === 'failed' && action === 'reconnect' ? 'still offline' : key;
                return n ? [n + ' ' + label] : [];
            });
            bar.append(el('strong', '', finished ? name + ' finished' : verb + ' ' + count(job.total)), el('span', '', summary.join(' · ')));
            if (!finished) {
                const stop = button('stop', job.stop ? 'Stopping…' : states('running').length > 1 ? 'Stop after these' : 'Stop after this one', () => { job.stop = true; paint(); });
                stop.disabled = !!job.stop;
                bar.append(stop, el('span', '', 'Reloading clears this list and stops waiting computers from starting. Work already running on the hub continues.'));
                const active = states('running')[0];
                if (active) announce(job.stop ? 'Stopping after ' + active.name : active.name + ' · ' + active.note);
            } else {
                announce(name + ' finished. ' + summary.join(' · '));
                const retry = failed.map(r => rows.get(r.id)).filter(Boolean);
                if (retry.some(s => !skip(s, action))) bar.append(button('retry', 'Retry failed (' + retry.length + ')', () => begin(action, retry)));
                bar.append(button('dismiss', 'Dismiss', clear));
            }
        } else if (group.length) {
            announce(group.length + ' selected');
            bar.classList.add('batch-active');
            const actions = el('div', 'batch-actions');
            for (const [action, [name]] of Object.entries(words)) {
                const n = group.filter(s => !skip(s, action)).length;
                const b = button(action, action === 'start' ? 'Start' : name, () => begin(action, group));
                if (action === 'start') b.append(el('span', 'batch-desktop', ' Coral'));
                b.append(' ');
                b.append(el('b', '', n));
                if (!n) { b.disabled = true; b.title = [...new Set(group.map(s => skip(s, action)))].join('. '); }
                actions.append(b);
            }
            bar.append(el('strong', '', group.length + ' selected'), actions, button('link', 'Clear', clear));
        } else {
            announce('');
            bar.classList.add('batch-idle');
            bar.textContent = 'Select computers to reconnect, upgrade or start several at once.';
        }
        if (restore) (bar.querySelector('button:enabled') || bar).focus({ preventScroll: true });
    }
    function clear() {
        job = null;
        selected.clear();
        paint();
        [...table.querySelectorAll('.batch-all')].find(box => box.getClientRects().length)?.focus();
    }
    function begin(action, group) {
        const results = group.map(s => {
            const why = skip(s, action);
            return { ...s, note: why || 'Waiting', state: why ? 'skipped' : 'waiting' };
        });
        const items = results.filter(s => s.state === 'waiting');
        const run = () => runJob(action, results, items);
        if (action === 'reconnect') run();
        else confirmBatch(action, items, results.filter(s => s.state === 'skipped'), run);
    }
    async function runJob(action, results, items) {
        selected.clear();
        job = { action, results: new Map(results.map(r => [r.id, r])), total: items.length };
        // Up to PARALLEL computers at once (task #28908): each one's plan is its own on the hub, which itself allows four actions under way. Each worker takes the next waiting computer; Stop and a sign-out keep the ones still waiting from starting.
        const queue = [...items];
        const work = async () => {
            for (let r = queue.shift(); r; r = queue.shift()) {
                if (job.stop || isSignedOut()) {
                    r.state = 'skipped';
                    r.note = job.stop ? 'Stopped' : 'Signed out';
                    continue;
                }
                r.state = 'running';
                r.note = 'Connecting…';
                paint();
                const progress = note => {
                    if (r.note === note) return;
                    r.note = note;
                    // A step changes one row. Keep the focused Stop button in place.
                    if (!table?.isConnected) return;
                    const tr = [...table.querySelectorAll('.dt-row')].find(row => row.dataset.key === r.id);
                    if (tr) result(tr);
                    announce(r.name + ' · ' + note);
                };
                try {
                    await execute(action, r, progress);
                    r.state = 'done';
                    r.note = words[action][3] + (action === 'upgrade' ? ' to ' + r.target + (r.down ? ' and started' : '') : '');
                } catch (e) {
                    r.state = 'failed';
                    r.note = e.message || 'Could not reach the hub.';
                }
                paint();
            }
        };
        await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, work));
        job.finished = true;
        paint();
    }
    return {
        prepare(list) {
            rows = new Map(list.map(s => [s.id, s]));
            for (const id of selected) if (!rows.has(id)) selected.delete(id);
        },
        header(th, col) { if (col.key === 'server' && rows.size) th.prepend(check()); },
        row,
        mount(node) {
            table = node;
            if (!rows.size && !job) return;
            bar = el('div', 'batch-bar');
            bar.tabIndex = -1;
            live = el('div', 'batch-live sr-only');
            live.setAttribute('role', 'status');
            live.setAttribute('aria-live', 'polite');
            table.before(live, bar);
            table.classList.add('batch-table');
            table.prepend(check());
            paint();
        },
    };
}
