const { computerBatch } = await importOnce('./computer_batch.js');
const { liveServer: liveOf, buildServersTable } = await importOnce('./server_table.js');
const { signedDevicesEl, forgetSignedDevices, signedSortValue, SIGNED_LABEL } = await importOnce('./signed_devices.js'); // the computer's trusted-device switch, on the row and the page (task #25487)
const { startCell } = await importOnce('./computer_start.js'); // New agent, New team, New terminal on a computer's page (#20388; not in the list rows, #20747)
const { heldByPerson, drawnMarkup, pollMark } = await importOnce('./poll_hold.js'); // a poll keeps the list the person is using (task #27091)
/* Servers settings view (multi-server hub).
 *
 * A self-contained dialog, built on demand, to list / add / edit / test /
 * remove the remote Coral servers the hub talks to. Everything here is
 * hub-local (/api/servers*, never proxied) and gated on isHub(). The remote
 * API key is write-only: it is sent on add/edit and never rendered, echoed,
 * logged or kept after the request completes. */

import { rememberFocus } from './dom_morph.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
const { joinGuidance } = await importOnce('./hub_join_words.js');
import { sessionServer } from './server_base.js';
import { needsYou } from './asked_before_restart.js';
import { showToast } from './utils.js';
import { escapeHtml, escapeAttr } from './html_escape.js';
import { HUB_FEATURES_OFF } from './server_status.js';
import { mountSettingsView } from './settings_view.js'; // the add and edit form (a startup module)
import {
    statusMeta, describeServerError, formatLastSeen, isValidServerId,
    serverVersion, serverAgentCount, updateBadgeHtml, belowMinimumText, compareVersions,
} from './server_status.js';
import { syncServersBar, serverVisible, serversFiltered } from './server_search.js'; // this module is in the startup graph (app.js imports it), so its search box is imported directly

let DT = null;            // the shared table (data_table.js): loaded when the tab opens, this module is in the startup graph
let _dt = null;           // its sort, kept across redraws
let _servers = [];
let _editing = null;      // id being edited, '' for "add", null when the form is closed
let _confirmDelete = null;
let _open = null;         // the id whose page is open (a server's page: facts, and Test, Edit and Remove in its pinned bar), null for the table
let _focusNext = null;    // 'back' | 'row': where the focus goes after the next draw (opening a page, coming back)
let _busy = new Set();    // ids (or '*') with a request in flight
let _plans = new Map();   // server id -> the stop, upgrade or uninstall the hub is running or has just finished for it ({ plan, kind, phase }); read from the hub, so a refresh or another tab finds it too (#12372)
let _busyVerb = '';       // which of Test and Reconnect is in flight, so only that button says so
let _loadError = '';
let _formError = '';
let _draft = null;        // non-secret field values kept across a failed submit
let _host = null;         // the Servers tab body (#3070); there is no separate dialog
let _ssh = null;          // the set-up-over-SSH flow (#11370) while it is open: { mode: 'setup' } or { mode: 'manage', server, action, deleteData }; its own module draws into #servers-ssh-host. Add computer's choice is
                          // { mode: 'choose' } and Connect to a running Coral over SSH is { mode: 'connect' } (task #25318, server_ssh_connect.js), in the same slot
let _sshView = null;      // what that module returned ({ unmount })

const PLAN_WORDS = { start: ['Starting Coral', 'Start finished', 'Start did not finish'], stop: ['Stopping Coral', 'Stop finished', 'Stop did not finish'], upgrade: ['Upgrading Coral', 'Upgrade finished', 'Upgrade did not finish'], remove: ['Uninstalling Coral', 'Uninstall finished', 'Uninstall did not finish'] };
/** What the hub is doing to this computer, in words: "Stopping Coral", or how the last one ended; '' when it has no setup running or finished. */
const planWord = s => { const p = _plans.get(s.id); const w = p && PLAN_WORDS[p.kind]; return w ? w[p.phase === 'done' ? 1 : p.phase === 'failed' ? 2 : 0] : ''; };
/** Read the hub's running and just-finished setups for its computers: one request, and a redraw only when something changed. A hub with no such route (a Coral that is not a hub, an older one) has none. */
async function readPlans() {
    let rows = [];
    try { const r = await fetch('/api/servers/provision'); if (r.ok) rows = (await r.json()).plans || []; } catch { /* none */ }
    const next = new Map(rows.map(p => [p.server_id, p]));
    const sig = m => JSON.stringify([...m.values()].map(p => [p.plan, p.phase]));
    if (sig(next) === sig(_plans)) return;
    _plans = next;
    if (!_ssh) render();
}

let load;
export const serverView = {
    async mount(el, refresh) {
        load = refresh;
        if (_host !== el) el.addEventListener('click', onClick);
        _host = el;
        DT ||= await importOnce('./data_table.js'); _dt ||= DT.tableState();
        _editing = null; _draft = null; _confirmDelete = null; _formError = ''; _loadError = ''; _open = null; closeSsh();
    },
    leave() {
        _editing = null; _open = null; closeSsh();
        const title = document.getElementById('servers-tab-title'); if (title) title.hidden = false;
        const v = document.getElementById('servers-view'); if (v) v.classList.remove('servers-view-page');
    },
    canRefresh: () => { const ok = _editing === null && !_ssh && !_busy.size; if (ok) polled.asked(); return ok; }, // asked only before a poll (server_controller.js)
    accept: rows => { polled.arrived(); _servers = rows; _loadError = ''; readPlans(); },
    fail: error => { polled.arrived(); _loadError = error === HUB_FEATURES_OFF ? '' : error; }, // a Coral that is not a hub has no list of remote computers (404): that is not an error to show a new person, the page says "No remote computers yet" (#11400)
    render,
};

// A refused URL (the server's 400 for an http URL at an address that is not private) is shown next to the URL field.
let _urlError = '';

async function readBody(resp) {
    try { return await resp.json(); } catch { return {}; }
}

function statusPill(status) {
    const m = statusMeta(status);
    return `<span class="server-status server-${m.cls}" title="${escapeHtml(m.hint)}"><span class="server-dot" aria-hidden="true"></span>${escapeHtml(m.label)}</span>`;
}

/** The server's warning for a registered server (a plain-http URL at an address that is not this computer: the API key crosses the network
 *  unencrypted), as an icon and words, not only a colour: "Warning: The key crosses the network unencrypted; use https or a tunnel." */
function warningHtml(s, cls = '') {
    if (!s || !String(s.warning || '').trim()) return '';
    // only a place for the words, by the server's id: fillWarnings writes them as text once the markup is in the page
    return `<div class="servers-row-warn ${cls}" data-warning-for="${escapeHtml(s.id)}"><span class="material-icons" aria-hidden="true">warning</span><span><b>Warning:</b> <span class="servers-warn-text"></span></span></div>`;
}
/** The server's warning words, as text (textContent), into each place warningHtml left: never parsed as markup. */
function fillWarnings(root) {
    for (const w of root.querySelectorAll('[data-warning-for]')) {
        const s = _servers.find(x => x.id === w.dataset.warningFor);
        const t = String((s && s.warning) || '').trim();
        const out = w.querySelector('.servers-warn-text');
        if (out) out.textContent = t ? `${t.charAt(0).toUpperCase() + t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
    }
}

/** What the registry and the live list know about a remote server, as one object. */

function agentsText(n) { return `${n} agent${n === 1 ? '' : 's'}`; }

/** The status in the table: a dot and one word, no pill (UI/UX #9679): the dot is the only colour, Offline and the rest are secondary text; the hint is its tooltip. */
function statusDotWord(status) {
    const m = statusMeta(status);
    const wrap = DT.el('span', `servers-status servers-status-${m.cls || 'offline'}`);
    const dot = DT.el('i', 'servers-status-dot'); dot.setAttribute('aria-hidden', 'true');
    wrap.append(dot, DT.el('span', 'servers-status-word', m.label));
    if (m.hint) wrap.title = m.hint;
    return wrap;
}

const isLocal = s => !!(s.local || s.id === 'local');
/** A server's name cell: this hub is plain text (it has no page), a remote server is the row's one button (it opens the server's page). One line (Goal #79): its id, the private-network mark and the warning are the Tags column's, its version the Version column's. */
/** The status as a dot by the name, shown only where the Status column has left (a phone at 200% text, under 16 rem): the state word is its accessible name and tooltip (UI/UX #9683). */
function nameDot(status) {
    const m = statusMeta(status);
    const d = DT.el('i', `servers-name-dot servers-dot-${m.cls || 'offline'}`);
    d.setAttribute('role', 'img'); d.setAttribute('aria-label', m.label); d.title = m.hint ? `${m.label}: ${m.hint}` : m.label;
    return d;
}
function serverCell(s, live) {
    if (isLocal(s)) { const w = DT.el('span', 'servers-name'); w.append(nameDot('online'), DT.el('span', 'dt-name-text servers-name-text', s.label || 'This computer'), DT.tag('this computer')); return w; } // the row of this computer says so (mock #20111)
    const b = DT.primaryButton(s.label || s.id, `Open ${s.label || s.id}`);
    const wrap = DT.el('span', 'servers-name'); wrap.append(nameDot((live && live.status) || s.status), DT.el('span', 'dt-name-text servers-name-text', s.label || s.id)); b.replaceChildren(wrap);
    if (!isLocal(s) && s.warning) { const t = DT.tag('warning'); t.classList.add('servers-warn'); t.title = String(s.warning); const g = DT.el('span', 'material-icons servers-warn-icon', 'warning'); g.setAttribute('aria-hidden', 'true'); t.textContent = ''; t.append(g, DT.el('span', 'servers-warn-word', 'warning')); wrap.append(t); } // the unencrypted-key warning stays on the row at every width (#9679), by the name, not in a column a narrow list drops; a narrow list keeps its glyph and drops the word (the name wins the width), the sentence is the tag's tooltip and the button's name
    // the button's name carries the state word too (a name given by aria-label hides the dot inside it from a screen reader): Open <name>, <state word>[, warning: <sentence>] (QA Reviewer 2, #9683)
    b.setAttribute('aria-label', `Open ${s.label || s.id}, ${statusMeta((live && live.status) || s.status).label}${!isLocal(s) && s.warning ? `, warning: ${s.warning}` : ''}`);
    b.title = s.label || s.id;
    b.dataset.action = 'open'; b.dataset.id = s.id; // the tab's click handler opens the server's page
    return b;
}
/** The tags of a server in one cell: this hub's "local" or a remote server's id and the private-network mark (the warning flag is in the name's cell: it never drops). */
function tagsCell(s) {
    const cell = DT.el('span', 'dt-title-cell');
    cell.append(DT.tag(isLocal(s) ? 'local' : s.id));
    if (!isLocal(s) && s.allow_private) { const t = DT.tag('private network'); t.title = 'Private network addresses are allowed for this computer'; cell.append(t); }
    return cell;
}
/** The version a server runs: this hub's own, or what the registered server reported (its version row on the page says more). */
const versionWords = (s, live) => (isLocal(s) ? (state.localVersion ? `Coral ${state.localVersion}` : '') : (serverVersion(live) ? `Coral ${serverVersion(live)}` : ''));

/** Agents of a server waiting for their person (the Inbox's Needs you, counted from the live list per server: no new route). */
const needsCount = s => (state.liveSessions || []).filter(x => x && needsYou(x) && sessionServer(x) === (isLocal(s) ? 'local' : s.id)).length; // the Inbox's own test (inbox_sidebar.js waitingSessions): a session the screen says is working is not waiting for the person
const isOnline = (s, live) => (live.status || s.status) === 'online';
/** Last seen: "now" while the server is online, else when it last answered (the words the server's page uses). */
const seenWords = (s, live) => (isLocal(s) || isOnline(s, live) ? 'now' : formatLastSeen(s.last_seen));
const seenValue = (s, live) => (isLocal(s) || isOnline(s, live) ? Number.MAX_SAFE_INTEGER : (Date.parse(s.last_seen) || 0));

/** This hub and the registered servers as one data_table (Server, Status, Agents): the sort is kept across redraws and every row has the id the tab's focus handling looks for. */
const batch = computerBatch(async (action, item, progress) => {
    if (action !== 'reconnect') {
        const { runBatchPlan } = await importOnce('./server_ssh_setup.js');
        return runBatchPlan(action, item, progress);
    }
    const resp = await reconnect(item.id);
    const body = await readBody(resp);
    if (!resp.ok) throw Error(describeServerError(resp.status, body));
    if (body.status !== 'online') {
        const down = sshDown({ transport: item.managed ? 'ssh' : '', ...body }, body.status);
        if (down?.managed) throw Error(down.cause === 'ssh' ? "Can't reach over SSH. Check it is on and on the network." : "Coral isn't running there. Use Start Coral.");
        throw Error(body.last_error || statusMeta(body.status).label);
    }
});

function serversTable(local, remotes) {
    batch.prepare(remotes.map(s => {
        const live = liveOf(s);
        return { id: s.id, name: s.label || s.id, version: serverVersion(live), target: state.localVersion,
            managed: s.transport === 'ssh' && !s.ssh_connected, down: sshDown(s, live.status || s.status),
            status: statusMeta(live.status || s.status).label, agents: serverAgentCount(live), seen: seenWords(s, live) };
    }));

    const rows = [local, ...remotes];
    const live = s => (isLocal(s) ? { id: 'local', status: 'online' } : liveOf(s));
    return buildServersTable(DT, {
        decorateHead: batch.header, decorate: batch.row, label: 'Registered computers', state: _dt, rows, oneLine: true, resize: true, rowKey: s => (isLocal(s) ? 'local' : s.id), rowName: s => s.label || s.id,
        columns: [ // one line a row (Goal #79, UI/UX's order #9679): Server, Tags, Status, Agents, Needs you, Last seen, Version; a narrow list drops Version, then Tags and Last seen, then Agents (dropAt, #8931); Needs you and the name's warning never go; under 16 rem (a phone at 200% text) Status leaves and its dot moves before the name
            { key: 'server', label: 'Computer', primary: true, width: 'grow', sort: true, sortValue: s => (s.label || s.id || '').toLowerCase(), cell: s => serverCell(s, live(s)), title: s => s.label || s.id },
            { key: 'tags', label: 'Tags', width: '11rem', dropAt: 62, cell: tagsCell },
            { key: 'how', label: 'How', width: '10rem', dropAt: 36, tone: 'tertiary', sort: true, sortValue: howWords, cell: howWords }, // how the hub reaches it (task #25318's mock): set up or connected over SSH, or by its address
            { key: 'status', label: 'Status', width: '8rem', dropAt: 16, sort: true, sortValue: s => statusMeta(live(s).status || s.status).label, cell: s => { const w = statusDotWord(live(s).status || s.status), note = planWord(s); if (note) w.append(DT.el('span', 'servers-setup-note', ` \u00b7 ${note}`)); return w; } },
            { key: 'agents', label: 'Agents', width: '5rem', dropAt: 28, tone: 'tertiary', align: 'end', sort: 'number', sortValue: s => serverAgentCount(live(s)), cell: s => { const n = serverAgentCount(live(s)); return n ? String(n) : ''; } }, // the count alone under its header, nothing at zero (UI/UX #9679)
            { key: 'needs', label: 'Waiting', width: '6rem', align: 'end', sort: 'number', firstDir: 'desc', sortValue: needsCount, cell: s => { const n = needsCount(s); if (!n) return ''; const e = DT.el('span', 'servers-needs', String(n)); e.title = `${n} agent${n === 1 ? '' : 's'} waiting for you`; return e; } },
            { key: 'seen', label: 'Last seen', width: '6rem', dropAt: 62, tone: 'tertiary', sort: 'date', firstDir: 'desc', sortValue: s => seenValue(s, live(s)), cell: s => seenWords(s, live(s)) },
            { key: 'signed', label: SIGNED_LABEL, width: '7.5rem', sort: 'number', firstDir: 'desc', sortValue: s => signedSortValue(isLocal(s) ? 'local' : s.id), cell: s => signedDevicesEl(isLocal(s) ? 'local' : s.id, isLocal(s) || isOnline(s, live(s))) }, // this computer's row and a remote's, the same cell as a Hub-linked one (task #25487): never dropped, the one place this computer's state shows here
            { key: 'version', label: 'Version', width: '7.5rem', dropAt: 62, tone: 'tertiary', sort: true, sortValue: s => versionWords(s, live(s)), cell: s => versionWords(s, live(s)) || '\u2014' },
        ],
        open: s => { if (!isLocal(s)) { _open = s.id; forgetSignedDevices(s.id); _confirmDelete = null; _focusNext = 'back'; render(); } },
    }, { rowId: s => `server-row-${isLocal(s) ? 'local' : s.id}` });
}

/** How the hub reaches a computer, in the mock's words (task #25318): "Set up over SSH" (this hub installed Coral there), "Connected over SSH" (it already ran there), "By address", or "here" for this computer. */
export function howWords(s) {
    if (!s || s.local || s.id === 'local') return 'here';
    if (s.transport === 'ssh') return s.ssh_connected ? 'Connected over SSH' : 'Set up over SSH';
    return 'By address';
}

/** What keeps Coral up on a computer set up over SSH, by the kind the hub read after its last good Start, setup or upgrade (task #26611): whether Coral comes back by itself after a crash, and the whole
 *  sentence. The page says the first in three words and folds the sentence under Details (the Operator: the least text that works, every detail behind an expander). */
const RESTART = {
    systemd: [true, 'Coral restarts after a crash and starts when the computer boots (a systemd user service).'],
    launchd: [true, 'Coral restarts after a crash and starts when you log in to this Mac.'],
    'task-restart': [true, 'Coral restarts after a crash, up to 3 times, and starts when you log in to this PC.'],
    nohup: [false, 'This computer has no systemd user service for Coral, so start Coral again from here after a crash or a reboot.'],
    task: [false, 'Coral starts when you log in to this PC. After a crash, start it again from here.'],
    'nohup-linger': [false, 'Coral starts when the computer boots (user linger is on) but is not restarted after a crash. Start it again from here after a crash.'],
    'nohup-noboot': [false, 'You chose not to start Coral when this computer starts. After a reboot or a crash, start it again from here.'],
    'launchd-boot': [true, 'Coral restarts after a crash and starts when this Mac starts, as that user (a LaunchDaemon). On a Mac with FileVault the disk stays locked until someone logs in once after a restart, so Coral starts then; agents that need the login keychain wait for that login.'],
    'launchd-sudo': [true, 'Coral restarts after a crash and starts when you log in to this Mac. To start it when the Mac starts, run this once on that Mac (it needs your administrator password): launchctl bootout gui/$(id -u)/dev.coral.server; launchctl disable gui/$(id -u)/dev.coral.server; sudo sh -c \'install -m 644 -o root -g wheel "$1" /Library/LaunchDaemons/dev.coral.server.boot.plist && launchctl bootstrap system /Library/LaunchDaemons/dev.coral.server.boot.plist\' sh ~/.coral-server/boot.plist On a Mac with FileVault the disk stays locked until someone logs in once after a restart, so Coral starts then; agents that need the login keychain wait for that login.'],
    'task-boot': [true, 'Coral restarts after a crash, up to 3 times, and starts when this PC starts (a scheduled task that runs whether or not that user is logged on).'],
    'task-admin': [true, 'Coral restarts after a crash and starts when you log in to this PC. Starting it when the PC starts needs an administrator account on that PC.'],
};
/** The "After a crash" fact of a computer set up over SSH; '' for a row with no kind (one from before), a kind this page does not know, or a computer reached by its address. */
function restartFact(s) {
    const r = s.transport === 'ssh' && typeof s.supervisor === 'string' && Object.hasOwn(RESTART, s.supervisor) ? RESTART[s.supervisor] : null;
    if (!r) return '';
    return factHtml('After a crash', `<span class="servers-restart-say">${escapeHtml(r[0] ? 'Restarts by itself' : "Won't restart by itself")}</span> <details class="servers-row-detail servers-restart"><summary>Details</summary><span class="servers-restart-more">${escapeHtml(r[1])}</span></details>`);
}

/** A fact of the server's page: a label (13/500) and its value (13/400). */
function factHtml(label, value) {
    return value ? `<div class="servers-fact"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>` : '';
}

/** The Upgrade control of a computer set up over SSH (#12233): "Upgrade to v<this hub's>" when it runs an older Coral, "Downgrade to v..." when it runs a newer one (the page then asks to allow it), "Up to date" when
 *  it runs this hub's release, and plain "Upgrade" when either version is not known. */
function upgradeControl(s, remoteVersion, busy) {
    const hub = state.localVersion, order = compareVersions(remoteVersion, hub);
    if (order === 0) return '<span class="servers-uptodate" role="note">Up to date</span>';
    const label = order === null ? 'Upgrade' : `${order > 0 ? 'Downgrade' : 'Upgrade'} to v${escapeHtml(hub)}`;
    return `<button type="button" class="btn${order < 0 ? ' btn-primary' : ''}" data-action="ssh-upgrade" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}>${label}</button>`;
}
const RECONNECT_HINT = "Checks the computer now and restarts the hub's connection to it.";

/** Whether a computer reached over SSH is down, and why (task #26560): null while it answers or for one reached by its address, else { cause, managed }. cause is the hub's offline_cause, "ssh" (SSH itself did not
 *  connect) or "coral" (SSH did and Coral did not answer); managed is whether this hub set it up, so it can start Coral there. */
function sshDown(s, status) {
    if (s.transport !== 'ssh' || (status !== 'unreachable' && status !== 'offline')) return null;
    return { cause: s.offline_cause === 'ssh' ? 'ssh' : 'coral', managed: !s.ssh_connected };
}
/** What an SSH computer that is down leads with (task #26560): which part failed, in the fewest words, and the one thing to do as the primary button: Start Coral on this computer when SSH works and this hub set it up
 *  (#15998: it starts the release installed there, with its kept data folder, backend and port), else Retry connection. What to check, and the raw error for support, are folded under Details (the Operator,
 *  21:17Z: the least text that works, every detail behind an expander). Never "Check the URL": the person never typed one. */
function sshDownLead(s, down, busy, running) {
    const name = s.label || s.id;
    const say = down.cause === 'ssh' ? `Can't reach ${name} over SSH.` : `Coral isn't running on ${name}.`;
    const help = down.cause === 'ssh' ? 'Check that the computer is switched on and on the network, then retry.'
        : down.managed ? 'SSH works. Start Coral there to use this computer again.' : 'SSH works. This hub did not install Coral there, so start it on that computer, then retry.';
    const retrying = busy && _busyVerb === 'reconnect';
    const btn = running ? '' : down.cause === 'coral' && down.managed
        ? `<button type="button" class="btn btn-primary servers-down-go" data-action="ssh-start" data-id="${escapeAttr(s.id)}"${busy ? ' disabled' : ''}>Start Coral on this computer</button>`
        : `<button type="button" class="btn btn-primary servers-down-go" data-action="reconnect" data-id="${escapeAttr(s.id)}"${busy ? ' disabled' : ''}${retrying ? ' aria-busy="true"' : ''}>${retrying ? 'Retrying...' : 'Retry connection'}</button>`;
    const detail = `<details class="servers-row-detail servers-down-detail"><summary>Details</summary><p class="servers-down-help">${escapeHtml(help)}</p>${s.last_error ? `<code>${escapeHtml(s.last_error)}</code>` : ''}</details>`;
    return `<div class="servers-down" role="status" data-down-cause="${escapeAttr(down.cause)}"><p class="servers-down-say">${escapeHtml(say)}</p>${btn}${detail}</div>`;
}
/** Why New agent, New team and New terminal are off on an SSH computer that is down: said under them (task #26560). */
function sshDownStartReason(down) {
    return down.cause === 'ssh' ? 'Available once Coral can reach this computer again.' : down.managed ? 'Start Coral on this computer first.' : 'Available once Coral runs there again.';
}

/** Upgrade, Set up approvals and Stop Coral of a computer this hub set up over SSH. While Coral there is down they need it running (or are rarely wanted: Stop also turns off its start at login), so they wait
 *  under a closed Options, never removed (task #26560; the Operator, 21:17Z: every option stays reachable behind an expander). */
function sshManage(s, version, busy, down) {
    const items = `${upgradeControl(s, version, busy)}
           ${s.owner_stamp ? '' : `<button type="button" class="btn" data-action="ssh-approvals" data-id="${escapeAttr(s.id)}"${busy ? ' disabled' : ''}>Set up approvals</button>`}
           <button type="button" class="btn" data-action="ssh-stop" data-id="${escapeAttr(s.id)}"${busy ? ' disabled' : ''}>Stop Coral</button>`;
    return down ? `<details class="servers-bar-more"><summary class="btn">Options</summary><div class="servers-bar-more-items">${items}</div></details>` : items;
}

/** A server's page: its facts, what to do about a problem, and Test, Edit and Remove in a bar pinned at its foot (Remove the danger button, the primary last). */
function pageHtml(s) {
    const live = liveOf(s);
    const busy = _busy.has(s.id);
    const confirming = _confirmDelete === s.id;
    const status = live.status || s.status;
    const version = serverVersion(live);
    const agents = serverAgentCount(live);
    const badge = updateBadgeHtml(live);
    const below = belowMinimumText(live); // the Hub's "Update Coral to <min>" hint (#3915), plain text
    const down = sshDown(s, status);
    // One line says what to do; the raw error is behind Details, for support (#3981). An SSH computer that is down says it in its lead instead (task #26560).
    const act = down ? '' : (s.status === 'key_unreadable' || s.status === 'unauthorized')
        ? statusMeta(s.status).hint
        : s.status === 'unreachable' ? (/^remote /.test(s.last_error || '') ? s.last_error : 'Is Coral running on that computer? Check the URL.') : ''; // the hub's own reason when Test named one (the sentences start with "remote ": refused, no such host, private address, TLS, timed out) reads better than a guess; a raw error stays behind Details
    const raw = !down && s.last_error && s.last_error !== act ? s.last_error : '';
    const attention = act
        ? `<div class="servers-row-error" role="status"><span class="servers-row-hint">${escapeHtml(act)}</span>${raw ? ` <details class="servers-row-detail"><summary>Details</summary>${escapeHtml(raw)}</details>` : ''}</div>`
        : raw ? `<div class="servers-row-error" role="status">${escapeHtml(raw)}</div>` : '';
    // An online server's status is live from the feed; 'last contact' (refreshed about once a minute) is shown only once it is not online (#3152).
    const contact = status !== 'online' ? formatLastSeen(s.last_seen) : '';
    const away = !!down; // what only an answering computer can say (its agents, its trusted-device switch, a version not yet read) is one line until an SSH computer is back (task #26560)
    const plan = _plans.get(s.id), running = !!plan && plan.phase === 'running';
    const setup = plan && planWord(s) ? `<div class="servers-row-hint servers-setup-state" role="status"><span>${escapeHtml(planWord(s))}.</span> <button type="button" class="btn" data-action="ssh-resume" data-id="${escapeHtml(s.id)}">${running ? 'Show progress' : 'Show result'}</button>${running ? '' : ` <button type="button" class="btn" data-action="ssh-dismiss" data-id="${escapeHtml(s.id)}">Dismiss</button>`}</div>` : '';
    const bar = confirming
        ? `<button type="button" class="btn" data-action="delete-cancel">Cancel</button>
           <button type="button" class="btn btn-danger" data-action="delete-confirm" data-id="${escapeHtml(s.id)}">Confirm remove</button>`
        : `<button type="button" class="btn" data-action="test" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}${busy && _busyVerb === 'test' ? ' aria-busy="true"' : ''}>${busy && _busyVerb === 'test' ? 'Testing...' : 'Test'}</button>
           <button type="button" class="btn" data-action="reconnect" data-id="${escapeHtml(s.id)}" aria-describedby="reconnect-hint-${escapeHtml(s.id)}" title="${escapeHtml(RECONNECT_HINT)}"${busy ? ' disabled' : ''}${busy && _busyVerb === 'reconnect' ? ' aria-busy="true"' : ''}>${busy && _busyVerb === 'reconnect' ? 'Reconnecting...' : 'Reconnect'}</button>
           <span class="sr-only" id="reconnect-hint-${escapeHtml(s.id)}">${escapeHtml(RECONNECT_HINT)}</span>
           <button type="button" class="btn" data-action="edit" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}>Edit</button>
           ${s.transport === 'ssh' && !s.ssh_connected && !running ? `${sshManage(s, version, busy, !!down)}
           <button type="button" class="btn btn-danger" data-action="ssh-remove" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}>Uninstall</button>` : ''}
           ${s.transport !== 'ssh' ? `<button type="button" class="btn" data-action="owner-secret" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}>${s.owner_stamp ? 'Change the Approve secret' : 'Approve through this hub'}</button>` : ''}
           <button type="button" class="btn btn-danger servers-remove" data-action="delete" data-id="${escapeHtml(s.id)}"${busy ? ' disabled' : ''}>${s.ssh_connected ? 'Remove from this list' : 'Remove'}</button>`;
    // A computer this hub connected to where Coral already ran (task #25318): nothing here runs Coral's own install there, and removing it leaves Coral running.
    const connectedNote = s.ssh_connected ? `<p class="item-meta servers-connected-note">${escapeHtml(`This hub did not install Coral there, so it does not offer Upgrade, Start or Stop. Remove from this list leaves Coral running on ${s.label || s.id}.`)}</p>` : '';
    return `<section class="servers-page" id="server-row-${escapeHtml(s.id)}" tabindex="-1" data-id="${escapeHtml(s.id)}" aria-labelledby="servers-page-name">
        <div class="phone-title-row"><button type="button" class="back-link" id="servers-back" data-action="back"><span>&larr; Computers</span></button>
        <h3 class="servers-page-name" id="servers-page-name">${escapeHtml(s.label || s.id)} <span class="servers-id">${escapeHtml(s.id)}</span>${s.allow_private ? ' <span class="chip chip-tag servers-tag" title="Private network addresses are allowed for this computer">private network</span>' : ''}</h3></div>
        <p class="item-meta">${statusPill(status)}</p>
        ${down ? sshDownLead(s, down, busy, running) : ''}
        <div class="servers-page-start" data-start-host="${escapeHtml(s.id)}"></div>
        <dl class="facts servers-facts">
            ${s.transport === 'ssh' ? factHtml('How', escapeHtml(howWords(s))) : ''}
            ${restartFact(s)}
            ${factHtml('URL', escapeHtml(s.url || ''))}
            ${!away || version ? factHtml('Coral', `${escapeHtml(version ? `Coral ${version}` : 'Not known yet')}${s.transport === 'ssh' && version && state.localVersion && compareVersions(version, state.localVersion) !== 0 ? escapeHtml(` (this hub runs ${state.localVersion})`) : ''}${badge ? ' ' + badge : ''}`) : ''}
            ${away ? factHtml(version ? 'Agents and trusted devices' : 'Version, agents and trusted devices', 'Shown when the computer is back') : `${factHtml('Agents', escapeHtml(agentsText(agents)))}
            ${factHtml(SIGNED_LABEL, '<span data-signed-host></span>')}`}
            ${factHtml('Last seen', escapeHtml(contact))}
        </dl>
        <p class="item-meta" data-hub-join-guidance>${escapeHtml(joinGuidance(state.hub))}</p>
        ${warningHtml(s)}
        ${below ? `<div class="servers-row-hint server-below-minimum">${escapeHtml(below)}</div>` : ''}
        ${attention}
        ${setup}
        ${connectedNote}
        ${confirming ? `<p class="servers-remove-help" role="status">Removing this computer from the list does not stop Coral or delete its files there. ${s.transport === 'ssh' && !s.ssh_connected ? 'Cancel, then use Stop Coral to stop it, or Uninstall to remove its installation and choose whether to delete its data.' : 'To stop it, quit Coral on that computer and disable its startup entry there. Remove its installation and data on that computer if you no longer need them.'}</p>` : ''}
        <div class="item-bar servers-page-bar">${bar}</div>
    </section>`;
}

function formHtml() {
    const adding = _editing === '';
    const cur = { ...(adding ? {} : (_servers.find(s => s.id === _editing) || {})), ...(_draft || {}) };
    const title = adding ? 'Add computer' : `Edit ${escapeHtml(cur.label || cur.id || '')}`;
    return `<div class="servers-form" id="servers-form">
        <h4>${title}</h4>
        ${adding ? '' : warningHtml(_servers.find(x => x.id === _editing))}
        <div id="servers-form-host"></div>
    </div>`;
}

let _join = null;         // the second-Hub join (second_hub_join.js), mounted with Add computer and loaded then
let _byForm = false;      // Add computer by address shows one form (task #25982): the join dialog, or the page's URL and key form once its "Advanced" link is chosen
let _formView = null;     // the add and edit form (settings_view in form mode), drawn into the page after each render of it

/** The form of the page being drawn (settings_view in form mode): the id, the name, the URL, the write-only key and the private-address switch. */
function mountServerForm(host) {
    const adding = _editing === '';
    const cur = { ...(adding ? {} : (_servers.find(s => s.id === _editing) || {})), ...(_draft || {}) };
    const fields = [
        { key: 'id', type: 'text', id: 'servers-id', label: 'Computer id', required: adding, requiredMessage: 'Enter the computer id.', readOnly: !adding, placeholder: 'workstation', help: 'Lowercase letters, digits and dashes. Cannot be changed later.',
            validate: v => (adding && !isValidServerId(String(v || '').trim()) ? 'Computer id must be 1 to 32 lowercase letters, digits or dashes, and cannot be "local".' : ''), messageAsIs: true, attrs: { maxlength: '32' } },
        { key: 'label', type: 'text', id: 'servers-label', label: 'Display name', placeholder: 'Workstation' },
        { key: 'url', type: 'text', id: 'servers-url', label: 'URL', required: adding, requiredMessage: 'Enter the computer URL.', placeholder: 'https://coral.example.com:8420', help: 'Scheme, host and port only.', setup: e => e.setAttribute('type', 'url') },
        { key: 'api_key', type: 'secret', id: 'servers-key', label: 'API key', required: adding, requiredMessage: "Enter the remote computer's API key.", messageAsIs: true,
            placeholder: adding ? "Paste the remote computer's API key" : 'Leave blank to keep the current key', help: 'Write-only. The key is stored encrypted and is never shown again.', setup: e => e.setAttribute('autocomplete', 'new-password') },
        { key: 'allow_private', type: 'toggle', id: 'servers-private', label: 'Allow private network address', default: false,
            help: { text: 'Only for a computer on your LAN, tailnet or localhost that you trust.', more: 'It lets this hub connect to private and reserved addresses, which is normally refused. Leave it off for a computer on the public internet.' } },
    ];
    _formView = mountSettingsView(host, { mode: 'form', fields, words: { busy: 'Checking connection...', failed: '' },
        form: { submit: adding ? 'Add computer' : 'Save', cancel: 'Cancel', onSubmit: submitServerForm, onCancel: () => { _editing = null; _formError = ''; _urlError = ''; _draft = null; render(); } } });
    for (const k of ['id', 'label', 'url']) if (cur[k] !== undefined) _formView.set(k, cur[k]);
    _formView.set('allow_private', !!cur.allow_private);
    if (_urlError) _formView.error('url', _urlError);
    if (_formError) _formView.say(_formError, true);
    _formView.focus(_urlError ? 'url' : adding ? 'id' : 'label');
}

/** The second-Hub join, a dialog opened by Add computer's "Enter address" (#21221, the approved mock), alone: the page's URL and key form is drawn only once its "Advanced: add by URL and key" is chosen,
 *  and Cancel goes back to Add computer's choice, where the person was (task #25982). Its module keeps its own state. */
async function mountJoin() {
    const opener = document.activeElement;
    _join = {}; // taken at once: a redraw while the module loads must not open it twice
    const { mountSecondHubJoin } = await importOnce('./second_hub_join.js', 'the second-Hub join');
    if (_editing !== '' || !_join) { _join = null; return; }
    _join = mountSecondHubJoin({ taken: _servers.map(x => x.id), opener, onClose: how => {
        _join = null;
        if (how === 'advanced') { _byForm = true; render(); return; } // the URL and key form, in its place on the page (it takes the focus)
        _editing = null; _draft = null; _formError = ''; _urlError = '';
        if (how === false) _ssh = { mode: 'choose', way: 'address' }; // Cancel or Escape: back to the choice, on Enter address
        render(); if (how === true) load && load();
    } });
}

function closeSsh() {
    if (_sshView) { try { _sshView.unmount(); } catch { /* already gone */ } }
    _sshView = null; _ssh = null;
    const slot = _host && _host.querySelector('#servers-ssh-host'); if (slot) slot.remove(); // so the next render draws what comes next (render keeps an open flow's slot as it is)
}

/** Draw the SSH flow into its slot. Its module keeps its own state, so a redraw of the list while it is open does nothing (render() returns early). */
async function mountSsh() {
    const slot = _host && _host.querySelector('#servers-ssh-host');
    if (!slot || !_ssh) return;
    if (_ssh.mode === 'owner-secret') { // Approve through this hub for a computer added by URL (#11378): its own small panel
        const { mountOwnerSecret } = await importOnce('./server_owner_secret.js', 'the owner secret panel');
        if (!_ssh || !slot.isConnected) return;
        const s = _ssh.server;
        _sshView = mountOwnerSecret(slot, { id: s.id, label: s.label || s.id, onClose: () => { closeSsh(); _focusNext = 'row'; render(); load && load(); }, onChanged: () => { load && load(); } });
        return;
    }
    if (_ssh.mode === 'choose' || _ssh.mode === 'connect') { // Add computer's choice and Connect to a running Coral over SSH (task #25318)
        const mod = await importOnce('./server_ssh_connect.js', 'Add computer');
        if (!_ssh || !slot.isConnected) return;
        const done = () => { closeSsh(); _focusNext = 'row'; render(); load && load(); };
        const pick = (way) => { closeSsh(); if (way === 'address') { _editing = ''; _byForm = false; _formError = ''; _urlError = ''; _draft = null; } else _ssh = { mode: way }; render(); };
        _sshView = _ssh.mode === 'choose'
            ? mod.mountAddChooser(slot, { onPick: pick, focus: _ssh.way })
            : mod.mountSshConnect(slot, { onClose: done, onChanged: () => { load && load(); }, onPick: pick, onOpen: label => { const hit = _servers.find(x => (x.label || x.id) === label); closeSsh(); if (hit) { _open = hit.id; _focusNext = 'back'; } else _focusNext = 'row'; render(); load && load(); } });
        return;
    }
    const { mountSshSetup } = await importOnce('./server_ssh_setup.js', 'the SSH setup');
    if (!_ssh || !slot.isConnected) return;
    const flow = _ssh;
    _sshView = mountSshSetup(slot, { ...flow, onClose: () => { closeSsh(); _focusNext = 'row'; render(); load && load(); }, onChanged: () => { load && load(); } });
}

const drawnSame = drawnMarkup(), polled = pollMark(); // a poll with nothing new leaves the list's nodes alone (task #27091)
function render(opts) {
    const m = _host;
    if (!m) return;
    if (_ssh && m.querySelector('#servers-ssh-host')) return; // the flow is open and owns its slot
    const poll = opts?.poll === true || polled.take();
    if (poll && heldByPerson(m, render)) return;
    if (_join && _editing !== '') { if (_join.unmount) _join.unmount(); _join = null; } // the form closed another way (the URL and key form added the computer)
    const allRemotes = _servers.filter(s => !(s.local || s.id === 'local'));
    syncServersBar(allRemotes, 'server', render); // the search box, from six servers up
    const remotes = allRemotes.filter(serverVisible);
    const local = _servers.find(s => s.local || s.id === 'local') || { local: true, id: 'local', label: 'This computer' };
    // The periodic refresh must not pull focus out of a row the user is on.
    const activeRow = document.activeElement && m.contains(document.activeElement) ? document.activeElement.closest('.dt-row, .servers-page') : null;
    const keep = activeRow && _editing === null ? { row: activeRow.id, action: document.activeElement.dataset.action } : null;
    const page = _open ? _servers.find(x => x.id === _open && !(x.local || x.id === 'local')) : null;
    if (_open && !page && _servers.length) _open = null; // the server is gone (removed here or elsewhere): back to the table
    // A long list pushes "Add server" screens below the fold: with many machines it sits above the list, beside how many answer.
    const many = allRemotes.length > 5;
    const online = allRemotes.filter(s => s.status === 'online').length;
    const topBar = `<div class="servers-top"><span class="servers-summary">${allRemotes.length} computers, ${online} online${online < allRemotes.length ? `, ${allRemotes.length - online} not` : ''}</span><button type="button" class="btn btn-primary" data-action="add">Add computer</button></div>`;
    if (_ssh) {
        const toChoice = _ssh.mode === 'connect'; // Connect goes back to Add computer's choice, as the mock shows (task #25318)
        m.innerHTML = `<button type="button" class="back-link" data-action="${toChoice ? 'ssh-back-choose' : 'ssh-back'}">&larr; ${toChoice ? 'Add a computer' : 'Computers'}</button><div id="servers-ssh-host"></div>`;
        const t = document.getElementById('servers-tab-title'); if (t) t.hidden = true;
        mountSsh();
        return;
    }
    const restoreFocus = rememberFocus(m); // a control the redraw replaced (Add server, Test, Edit) gets focus back (#4882)
    const table = '<div id="servers-table-slot"></div>'; // the data_table goes in once the markup is set
    const back = '<div class="phone-title-row"><button type="button" class="back-link" id="servers-back" data-action="back"><span>&larr; Computers</span></button></div>';
    const body = _open && page
        ? (_editing === _open ? `<section class="servers-page" id="server-row-${escapeHtml(_open)}" tabindex="-1" data-id="${escapeHtml(_open)}">${back}${formHtml()}</section>` : pageHtml(page))
        : `${many && _editing === null ? topBar : ''}
            ${table}
            ${!remotes.length && !_loadError ? `<p class="empty-state empty-state-tight">${serversFiltered() ? 'No computers match this search.' : 'No other computers connected yet. Add one to see its agents here.'}</p>` : ''}
            ${_editing !== null ? (_editing === '' && !_byForm ? '' : formHtml()) : many ? '' : '<div class="servers-form-actions"><button type="button" class="btn btn-primary" data-action="add">Add computer</button></div>'}`;
    const markup = `${_open && page ? '' : '<div class="servers-intro"><p class="servers-intro-line">Computers whose agents and teams appear in this hub.</p><details class="servers-intro-more"><summary>About API keys</summary><p>The hub stores each computer\'s API key (encrypted); a key grants full control of that computer.</p></details></div>'}
            ${_loadError ? `<div class="servers-form-error" role="alert">${escapeHtml(_loadError)}</div>` : ''}
            ${body}`;
    const tableNode = markup.includes('servers-table-slot') ? serversTable(local, remotes) : null;
    // a computer's page asks for its trusted-device switch on every draw, as a row does (once a minute, signed_devices.js), and what it says is part of what is compared: with nothing
    // else new, the page's own On or Off changing still draws it (QA Engineer on 1e42b21a75, task #27169: asked after the comparison, it was never asked again)
    const signedNode = page && markup.includes('data-signed-host') ? signedDevicesEl(page.id, isOnline(page, liveOf(page))) : null;
    if (drawnSame(markup + (tableNode ? tableNode.outerHTML : '') + (signedNode ? signedNode.outerHTML : ''), poll, m)) return; // the same list: its nodes, and the control the person is on, stay
    m.innerHTML = markup;
    fillWarnings(m);
    const signedHost = m.querySelector('[data-signed-host]'); if (signedHost && signedNode) signedHost.replaceWith(signedNode); // On, Off or Unavailable (task #25487)
    const startHost = m.querySelector('[data-start-host]'); if (startHost && page) { const down = sshDown(page, liveOf(page).status || page.status); startHost.append(startCell(page.id, page.label || page.id, DT.el, down ? { reason: sshDownStartReason(down) } : {})); } // the page's own starts, as the row's (mock #20111); an SSH computer that is down says why they are off (task #26560)
    const slot = m.querySelector('#servers-table-slot');
    if (slot && tableNode) { slot.replaceWith(tableNode); batch.mount(tableNode); }
    const title = document.getElementById('servers-tab-title');
    if (title) title.hidden = !!(_open && page); // a server's page has its back link, "← Servers", for the title
    const view = document.getElementById('servers-view'); if (view) view.classList.toggle('servers-view-page', !!(_open && page)); if (view) view.toggleAttribute('data-phone-item', !!(_open && page)); /* a computer's page is a drill-down on a phone: its own bar, no nav (#11239 slice D) */ // a class, not a :has() rule: the view fills its height when a page is open
    restoreFocus();
    if (keep && !m.contains(document.activeElement)) {
        const r = document.getElementById(keep.row);
        const again = r && (keep.action ? r.querySelector(`[data-action="${keep.action}"]`) : null);
        if (again) again.focus(); else if (r) r.focus();
    }
    if (_focusNext) {
        const where = _focusNext; _focusNext = null;
        const el = where === 'back' ? document.getElementById('servers-back') : (m.querySelector(`.dt-row[data-key="${CSS.escape(where)}"] [data-action="open"]`) || m.querySelector('.dt-table'));
        if (el) el.focus();
    }
    if (_editing !== null) { const host = m.querySelector('#servers-form-host'); if (host) mountServerForm(host); }
    if (_editing === '' && !_byForm && !_join) mountJoin();
}

function setBusy(id, on) { if (on) _busy.add(id); else _busy.delete(id); }

async function onClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const id = btn.dataset.id;
    if (action === 'owner-secret') {
        const s = _servers.find(x => x.id === id);
        if (!s) return;
        _ssh = { mode: 'owner-secret', server: { id: s.id, label: s.label } };
        return render();
    }
    if (action === 'ssh-setup') { _ssh = { mode: 'setup' }; return render(); }
    if (action === 'ssh-back-choose') { closeSsh(); _ssh = { mode: 'choose' }; return render(); }
    if (action === 'ssh-resume') { // the flow, opened again on the plan the hub has for this computer
        const s = _servers.find(x => x.id === id), p = _plans.get(id);
        if (!s || !p) return;
        _ssh = { mode: 'manage', server: { id: s.id, label: s.label }, action: p.kind, resume: p.plan };
        return render();
    }
    if (action === 'ssh-dismiss') {
        const p = _plans.get(id);
        if (!p) return;
        _plans.delete(id);
        fetch(`/api/servers/provision/${encodeURIComponent(p.plan)}`, { method: 'DELETE' }).catch(() => {});
        return render();
    }
    if (action === 'ssh-back') { closeSsh(); _focusNext = 'row'; return render(); }
    if (action === 'ssh-upgrade' || action === 'ssh-start' || action === 'ssh-stop' || action === 'ssh-remove' || action === 'ssh-approvals') {
        const s = _servers.find(x => x.id === id);
        if (!s) return;
        _ssh = { mode: 'manage', server: { id: s.id, label: s.label }, action: action.slice(4) };
        return render();
    }
    if (action === 'open') { _open = id; forgetSignedDevices(id); _confirmDelete = null; _focusNext = 'back'; return render(); }
    if (action === 'back') { const was = _open; _open = null; _editing = null; _confirmDelete = null; _formError = ''; _urlError = ''; _draft = null; _focusNext = was || 'row'; return render(); }
    if (action === 'add') { closeSsh(); _ssh = { mode: 'choose' }; return render(); } // Add computer asks how the computer is reached first (task #25318); "Connect by address and key" opens the form below
    if (action === 'add-address') { closeSsh(); _editing = ''; _byForm = false; _formError = ''; _urlError = ''; _draft = null; return render(); }
    if (action === 'edit') { _editing = id; _formError = ''; _urlError = ''; _draft = null; _confirmDelete = null; return render(); }
    if (action === 'cancel-form') { _editing = null; _formError = ''; _urlError = ''; _draft = null; return render(); }
    if (action === 'delete') { _confirmDelete = id; return render(); }
    if (action === 'delete-cancel') { _confirmDelete = null; return render(); }
    if (action === 'delete-confirm') return doDelete(id);
    if (action === 'test') return doTest(id);
    if (action === 'reconnect') return doTest(id, 'reconnect');
}

/** Test, or Reconnect (a Test that also restarts the hub's connection to the server): the toast says the status and, when it is not online, the hub's reason. */
const reconnect = id => fetch(`/api/servers/${encodeURIComponent(id)}/reconnect`, { method: 'POST' });
async function doTest(id, verb = 'test') {
    const failed = verb === 'reconnect' ? 'Reconnect failed: could not reach the hub.' : 'Test failed: could not reach the hub.';
    _busyVerb = verb; setBusy(id, true); render();
    try {
        const resp = await (verb === 'reconnect' ? reconnect(id) : fetch(`/api/servers/${encodeURIComponent(id)}/test`, { method: 'POST' })); // both routes written out: the Hub shell census reads them
        const body = await readBody(resp);
        if (!resp.ok) {
            _loadError = describeServerError(resp.status, body);
        } else {
            _loadError = '';
            const m = statusMeta(body.status);
            showToast(`${body.label || id}: ${m.label}${body.status !== 'online' && body.last_error ? `. ${body.last_error}` : ''}`, body.status !== 'online');
        }
    } catch {
        _loadError = failed;
    }
    setBusy(id, false); _busyVerb = '';
    await load();
}

async function doDelete(id) {
    setBusy(id, true); _confirmDelete = null; render();
    try {
        const resp = await fetch(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (!resp.ok) _loadError = describeServerError(resp.status, await readBody(resp));
        else { _loadError = ''; _open = null; _focusNext = 'row'; showToast('Computer removed'); }
    } catch {
        _loadError = 'Remove failed: could not reach the hub.';
    }
    setBusy(id, false);
    await load();
}

async function submitServerForm(values) {
    const adding = _editing === '';
    const body = {};
    const id = String(values.id || '').trim();
    const url = String(values.url || '').trim();
    const label = String(values.label || '').trim();
    const key = String(values.api_key || '');
    const allowPrivate = !!values.allow_private;
    if (adding) {
        body.id = id; body.url = url; body.api_key = key;
        if (label) body.label = label;
        body.allow_private = allowPrivate;
    } else {
        const cur = _servers.find(s => s.id === _editing) || {};
        if (label && label !== cur.label) body.label = label;
        if (url && url !== cur.url) body.url = url;
        if (key.trim()) body.api_key = key;       // blank = keep the stored key
        if (allowPrivate !== !!cur.allow_private) body.allow_private = allowPrivate;
        if (!Object.keys(body).length) { _editing = null; render(); return; }
    }
    _draft = { id, label, url, allow_private: allowPrivate };
    _formView.set('api_key', ''); // drop the key from the DOM at once; it only lives in `body` for this request
    setBusy('*', true); _formError = ''; _urlError = '';
    let failure = '';
    try {
        const resp = await fetch(adding ? '/api/servers' : `/api/servers/${encodeURIComponent(_editing)}`, {
            method: adding ? 'POST' : 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await readBody(resp);
        if (!resp.ok) {
            const message = describeServerError(resp.status, data);
            if (resp.status === 400 && /\burl\b/i.test(data && data.error || '')) { _urlError = message; _formView.error('url', message); _formView.focus('url'); }
            failure = message;
        } else {
            _editing = null; _draft = null;
            showToast(adding ? 'Computer added' : 'Computer updated');
        }
    } catch {
        failure = 'Could not reach the hub. Try again.';
    }
    body.api_key = undefined;
    setBusy('*', false);
    if (failure) { _formError = failure; throw new Error(failure); } // said on the line beside the buttons
    await load();
}

