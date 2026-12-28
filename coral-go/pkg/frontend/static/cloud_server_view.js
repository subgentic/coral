import { reportRegistry, restrictShares } from './shared_computers.js';
const { liveServer: liveOf, buildServersTable } = await importOnce('./server_table.js');
const { heldByPerson, drawnMarkup, pollMark } = await importOnce('./poll_hold.js'); // a poll keeps the list the person is using (task #27091)
/* Servers dialog for the Cloud Hub: the servers enrolled to this account.
 * List (name, online/offline, last seen), rename, "allow launching from the
 * web" switch, revoke (confirmed in the dialog, never window.confirm), and the
 * enrollment instructions. All text from the server goes through textContent.
 *
 * API (docs/enrollment-tunnel.md in coral-hub):
 *   GET    /api/servers                -> {servers: [{id, label, created_at, last_seen, access_mode, local_mode, effective_mode, limited_by, online}]}
 *   PATCH  /api/servers/{id} {label?, access_mode?: follow|interact|view}
 *   DELETE /api/servers/{id}           (revoke; closes the live tunnel)
 *
 * Access modes (see docs/access-modes): the connector reports the most it will allow
 * locally as `local_mode` (chosen on that computer when it connected: "What may Coral Hub do
 * on this computer?"). The owner's access to a server FOLLOWS it (`access_mode` "follow", the
 * default; the old "launch" means follow) or is limited to "interact" or "view": a control that
 * only lowers, never raises. The effective mode is the machine's announced max when following,
 * else the LOWER of the owner's cap and the announced max; a machine that has not announced yet
 * counts as View. The hub's own effective_mode / limited_by win when the row carries them. */

import { rememberFocus } from './dom_morph.js';
import { importOnce } from './import_once.js';
import { h } from './cloud.js';
import { formatLastSeen, updateNotice, RELEASES_URL, DOWNLOAD_URL, serverVersion, serverAgentCount, belowMinimumText, sharedCollabUpdateAllowed } from './server_status.js';
import { accessChanged } from './hub_access.js';
import { state } from './state.js';
const { joinGuidance } = await importOnce('./hub_join_words.js');
const { SHARED_UPDATE_LIMITS_NOTE } = await importOnce('./update_words.js');
import { note } from './nav.js';
import { serverFetch, sessionServer } from './server_base.js';
import { needsYou } from './asked_before_restart.js';
import { refreshPending, pendingRows, pendingCard } from './hub_pending.js';
const { MODES, MODE_INFO, MODE_SHORT, accessChoice, effectiveMode, launchNote, effectiveNote, invalidateServerAccess, serverAccess } = await importOnce('./server_access.js');
const rank = m => MODES.indexOf(m);
import { announceNotice } from './notifications.js';
import { OWNER_LABEL_STEP } from './owner_label.js';
import { healthDot, healthCard, healthStatusText } from './machine_health.js';
// This module is loaded lazily, so its search box is loaded the same way (a static import of a module not loaded at startup could not be retried: import_hygiene).
const { syncRelaunchReads, resetRelaunchReads, relaunchBadge } = await importOnce('./relaunch_badge.js'); // the "Updating" badge of a hub relaunch (#5355, behind the update flag)
const { syncServersBar, serverVisible, serversFiltered } = await importOnce('./server_search.js');
const { computerStart } = await importOnce('./computer_start.js'); // New agent, New team, New terminal on a computer's page (#20388; not in the list rows, #20747)
const DT = await importOnce('./data_table.js'); // the one table (#7903)
const { agentCopyBeside } = await importOnce('./agent_copy_button.js'); // the robot beside the Computers page's title (#15152)
const { signedDevicesEl, forgetSignedDevices, signedSortValue, SIGNED_LABEL } = await importOnce('./signed_devices.js'); // the computer's trusted-device switch, on the row and the page (task #25487)

// The Servers tab (#3070) hosts this list; there is no separate dialog.
let host = null;
let servers = [];
let loadError = '';
let confirming = null;   // id awaiting revoke confirmation
let renaming = null;     // id being renamed
let busy = new Set();
let loaded = false;
let enrollOpen = null; // null follows the account: first machine open, existing machines closed
let enrollCode = '';
const accessDetails = new Set();
const relinkOpen = new Set(); // ids whose "Owner not confirmed" explanation is open (#6110)
/** The words for a machine the hub says cannot confirm its owner yet (GET /api/servers needs_relink, #6110). The step is owner_label.js's, the same one the message on that computer says (#6108); the Servers row names the machine,
 *  because it is not the computer in the person's hand. */
const RELINK_BUTTON = 'Owner not confirmed';
const relinkHelp = label => `${label || 'This computer'} can't confirm its owner yet. On that computer, ${OWNER_LABEL_STEP}.`;
const relinkId = s => `${rowId(s.id)}-relink`;

const disclosureReads = new Map();

const isShared = s => s?.shared === true && !s.owner;
let registered = [], sharedRows = [];
function syncComputers() {
    const ids = new Set(registered.map(s => s.id));
    servers = registered.concat(sharedRows.filter(s => !ids.has(s.id)));
}
function sharesChanged() { sharedRows = (state.servers || []).filter(isShared); syncComputers(); render(); }

let load;
export const serverView = {
    mount(el, refresh) {
        registered = []; sharedRows = [];
        document.addEventListener('coral:shared-computers', sharesChanged);
        load = refresh; wireMoreClose(); disclosureReads.clear();
        if (host !== el) enrollOpen = null;
        host = el; confirming = null; renaming = null; openId = null; focusNext = null; backTo = null; loadError = ''; loaded = false;
        resetRelaunchReads();
    },
    leave() { document.removeEventListener('coral:shared-computers', sharesChanged); host = null; },
    canRefresh: () => { const ok = !renaming && !busy.size; if (ok) polled.asked(); return ok; }, // asked only before a poll (server_controller.js)
    accept(rows, data) {
        reportRegistry(data);
        polled.arrived();
        const before = loaded ? new Map(servers.map(s => [s.id, s.online === true])) : null;
        registered = rows.filter(s => !isShared(s));
        const watching = restrictShares(rows);
        const enriched = new Map((state.servers || []).filter(isShared).map(s => [s.id, s]));
        sharedRows = rows.filter(row => isShared(row) && (!watching || enriched.has(row.id))).map(row => {
            const live = enriched.get(row.id);
            if (!row.online || !live) return row;
            return { ...row, online: live.online, status: live.status, agents: live.agents };
        });
        syncComputers();
        if (before) for (const s of servers) { const was = before.get(s.id); if (was !== undefined && was !== (s.online === true)) announceNotice(`${s.label || 'A computer'} is ${s.online === true ? 'online' : 'offline'}`); }
        loaded = true; loadError = '';
        syncRelaunchReads(registered.concat(sharedRows.filter(s => sharedCollabUpdateAllowed(s, liveOf(s), { effective: effectiveOf(s) }))), render);
        refreshPending().then(changed => { if (changed) render(); }).catch(() => {}); // approved computers that have not connected yet (#11463 F2)
    },
    fail(error, status) {
        reportRegistry(null);
        polled.arrived();
        if (status === 401 || status === 403) {
            restrictShares([]);
            sharedRows = [];
            syncComputers();
        }
        loadError = error;
    },
    expand: id => { openPage(id, true); },
    collapse: () => { if (openId !== null) closePage(true); },
    render,
};

async function call(id, method, body) {
    busy.add(id); render();
    const accessChange = method === 'PATCH' && !!body && 'access_mode' in body;
    let changed = false;
    try {
        const r = await fetch(`/api/servers/${encodeURIComponent(id)}`, {
            method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
        });
        if (!r.ok) loadError = r.status === 404 ? 'That computer no longer exists.' : 'The change was not saved.';
        else { loadError = ''; invalidateServerAccess(); changed = accessChange; }
    } catch { loadError = 'Could not reach the hub.'; }
    busy.delete(id);
    await load();
    // An agent already open on this server re-decides its read-only state from a
    // fresh lookup: the effective mode, not the hub setting alone (#3138).
    if (changed) accessChanged(id, await serverAccess(id));
}

/** A computer's Update button was pressed (#13258): its own status says what can be done. An update that is staged and verified opens the confirmation (what restarts); a computer that has not checked is asked to (it fetches and verifies by itself) and
 *  looked at again; anything missing is said in words. Nothing the computer sent is shown, and nothing is installed without the confirmation. */
async function startUpdate(id, button, { shared = false } = {}) {
    if (updating.has(id)) return;
    updating.add(id);
    button.disabled = true;
    try {
        const A = await importOnce('./update_api.js'), { showToast } = await importOnce('./utils.js');
        let res = await A.fetchUpdateStatusChecked(id);
        if (!res.status && res.code) { showToast(A.reasonText(res.code)); return; }
        let s = res.status, act = A.hubUpdateAction(s);
        if (act.kind === 'check') {
            const r = await A.requestHubCheck(id);
            if (!r.ok && r.code !== 'busy' && r.code !== 'too_soon') { showToast(A.reasonText(r.code)); return; }
            for (let i = 0; i < 18; i++) { // the check runs on that computer: looked at again every 5 s, for 90 s
                await new Promise(res => setTimeout(res, 5000)); // sleep-ok: the computer's own check takes as long as it takes
                res = await A.fetchUpdateStatusChecked(id);
                if (!res.status && res.code) { showToast(A.reasonText(res.code)); return; }
                s = res.status; act = A.hubUpdateAction(s);
                if (act.kind !== 'wait' && !(act.kind === 'check' && i < 17 && s && s.hubState === 'not_checked')) break;
            }
            if (act.kind === 'check') act = { kind: 'hint', text: 'That computer found no update to install.' };
        }
        if (act.kind === 'dialog') { const D = await importOnce('./update_dialog.js'); D.openUpdateDialog(s, { server: id, shared }); } else showToast(act.text);
    } finally { updating.delete(id); button.disabled = false; }
}

/** The row's update badge: a button that updates that computer from here (id given, #13258), else a link to the releases page, or null. */
function updateBadge(e, id, { shared = false } = {}) {
    const n = updateNotice(e);
    if (!n) return null;
    if (id) {
        const b = h('button', { type: 'button', className: `chip server-update-badge server-update-${n.level}`, title: `${n.text}. Update this computer from here.`, 'aria-label': `${n.text}. Update this computer`, text: n.label });
        b.addEventListener('click', event => {
            event.stopPropagation();
            startUpdate(id, b, { shared }).catch(() => importOnce('./utils.js').then(m => m.showToast('Could not start the update. Try again.')).catch(() => {}));
        });
        return b;
    }
    return h('a', { className: `chip server-update-badge server-update-${n.level}`, href: RELEASES_URL, target: '_blank', rel: 'noopener noreferrer',
        title: n.text, 'aria-label': n.text, text: n.label });
}

const updating = new Set();
function listUpdate(s, live) {
    const eff = effectiveOf(s);
    const allowed = isShared(s)
        ? sharedCollabUpdateAllowed(s, live, { effective: eff })
        : (s.owner !== false && live?.owner !== false && s.online === true && eff === 'launch');
    if (!allowed) return updateMark(live);
    const button = updateBadge(live, s.id, { shared: isShared(s) });
    if (button && s.label) button.setAttribute('aria-label', button.getAttribute('aria-label') + ' (' + s.label + ')');
    return button;
}

function updateMark(e) {
    const n = updateNotice(e);
    return n ? h('span', { className: `chip server-update-badge server-update-${n.level}`, title: n.text, text: n.level === 'available' ? 'Update available' : n.label }) : null;
}

/** Change a server's hub access (view | interact | launch; launch is "up to what the computer allows"). Immediate, no dialog. Focus stays on the select. */
async function setAccess(s, value) {
    await call(s.id, 'PATCH', { access_mode: value });
    const sel = document.getElementById(rowId(s.id))?.querySelector('.cs-launch select');
    if (sel && document.activeElement === document.body) sel.focus();
}

// The list is the shared table (Name, Status, Coral, Agents, Hub access, and the row actions Rename and Revoke) with sortable heads; a row expands for the rest (health, what applies, the update notice) in the table's detail row.
const dtState = DT.tableState();
dtState.sort = { key: 'name', dir: 'asc' };
let openId = null;       // the id whose page is open (a machine's page: its facts, details and actions in a foot bar), null for the list (Goal #79, #9722)
let focusNext = null;    // 'page' or 'row': where the keyboard goes after the next draw

/** Compare two dotted versions numerically ("1.4.10" after "1.4.9"); anything unreadable sorts as 0. */
function versionParts(v) { return String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0); }
function cmpVersion(a, b) {
    const x = versionParts(a), y = versionParts(b);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
}

/** Agents of a machine waiting for their person: the Inbox's own test (needsInputAttention) over the live list, per server (UI/UX's Needs you column, #9680): no new route. */
const needsCount = s => (state.liveSessions || []).filter(x => x && needsYou(x) && sessionServer(x) === s.id).length;
/** Last seen: "now" while the machine is online, else when the hub last heard from it. */
const seenWords = s => (s.online === true ? 'now' : formatLastSeen(s.last_seen));
const seenValue = s => (s.online === true ? Number.MAX_SAFE_INTEGER : (Date.parse(s.last_seen) || 0));

function effectiveOf(s) { return rank(s.effective_mode) >= 0 ? s.effective_mode : effectiveMode(s); }

/** The value a column sorts by. */
function sortValue(s, key) {
    const live = liveOf(s);
    if (key === 'status') return s.online === true ? 1 : 0;
    if (key === 'version') return serverVersion(live);
    if (key === 'agents') return serverAgentCount(live);
    if (key === 'access') return rank(effectiveOf(s));
    return String(s.label || 'Unnamed computer').toLowerCase();
}


/** A machine's page opens in place of the list; Back (or the machine going away) returns to the list with the keyboard on that machine's row. */
function openPage(id, inAddress) { disclosureReads.delete(id); forgetSignedDevices(id); openId = id; moreOpen = null; focusNext = 'page'; if (!inAddress) note({ view: 'servers', id }); render(); } // a click puts the machine in the address; a deep link or Back already has it
function closePage(inAddress) { const was = openId; if (!inAddress) note({ view: 'servers' }); openId = null; renaming = null; confirming = null; moreOpen = null; focusNext = 'row'; backTo = was; render(); }
let backTo = null;

/** The rename form (a name field, Save and Cancel), in the page's heading. */
function cancelRename(s) { renaming = null; render(); focusRow(s.id, '.cs-rename-btn'); } // Escape and Cancel close the field and the keyboard goes back to Rename (#9783)
function renameForm(s) {
    return h('form', { className: 'cs-actions cs-rename', onkeydown: e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelRename(s); } }, onsubmit: e => { e.preventDefault(); const v = e.target.elements.label.value.trim(); renaming = null; if (v && v !== s.label) call(s.id, 'PATCH', { label: v }); else render(); } },
        h('input', { name: 'label', type: 'text', value: s.label || '', maxLength: 100, 'aria-label': 'Computer name', autocomplete: 'off' }),
        h('button', { type: 'submit', className: 'btn btn-small btn-primary', text: 'Save' }),
        h('button', { type: 'button', className: 'btn btn-small', text: 'Cancel', onclick: () => cancelRename(s) }));
}

/** The name cell of a row: the row's one button, which opens the machine's page (no chevron: nothing expands in place), the health dot and the relaunch badge. */
function nameCell(s, live, online) {
    const un = updateNotice(live), warning = un && un.level === 'required' ? un.label : s.needs_relink === true ? 'owner not confirmed' : ''; // the button's name says the state once, and a warning (the #9683 rule: Open <name>, <state word>[, warning: <sentence>])
    return h('div', { className: 'cs-title' },
        h('button', { type: 'button', className: 'cs-toggle cs-open', 'aria-label': `Open ${s.label || 'this computer'}, ${online ? 'online' : 'offline'}${warning ? `, warning: ${warning}` : ''}`, onclick: () => openPage(s.id) },
            // ONE status dot (#11463 F10: the phone row had two, the online/offline one and the health one): the machine's health (#3446) while it is connected; without it (offline, held, reconnecting) the dot says unknown, never a stale ok. The button's name still says online or offline.
            healthDot(online ? live.machine_health : null, s.label || 'Computer'),
            h('span', { className: 'cs-name', text: s.label || 'Unnamed computer' })),
        relaunchBadge(h, s.id));
}

function accessPicker(s, isBusy, helpId) {
    if (s.shared) return h('span', { text: 'Shared · ' + MODE_INFO[effectiveOf(s)].label });
    // The owner's choice, View / Interact / Launch; an option above what the computer announced is disabled (Launch means "up to what the computer allows"). The text under it says why (in the open row).
    const choice = accessChoice(s);
    const local = rank(s.local_mode) >= 0 ? s.local_mode : 'view'; // not announced yet: View
    const eff = effectiveOf(s);
    const lineId = `${helpId}-line`;
    const pick = h('label', { className: 'cs-launch' }, h('span', { className: 'sr-only', text: `Hub access for ${s.label || 'this computer'} ` }),
        h('select', { disabled: isBusy, value: choice, 'aria-describedby': `${helpId} ${lineId}`, onchange: e => setAccess(s, e.target.value) },
            ['view', 'interact', 'launch'].map(v => h('option', { value: v, selected: v === choice, disabled: rank(v) > rank(local) && v !== choice, title: MODE_SHORT[v], text: MODE_INFO[v].label }))));
    const line = h('span', { className: 'cs-access-line', id: lineId, text: MODE_SHORT[choice] || '' }); // what the chosen access allows, in words, under the select (#12878)
    // The select shows the hub's grant, which for a new computer defaults to Launch while the computer itself allows only View: what applies is the lower of the two, so it is said right here, in the table (#11463 F3).
    if (rank(eff) >= 0 && rank(eff) < rank(choice)) return h('div', { className: 'cs-access-wrap' }, pick, line, h('span', { className: 'cs-effective', text: `${MODE_INFO[eff].label}: this computer allows ${MODE_INFO[local].label}` }));
    return h('div', { className: 'cs-access-wrap' }, pick, line);
}

// A click anywhere else closes an open More.
let moreClickWired = false;
function wireMoreClose() { if (moreClickWired) return; moreClickWired = true; document.addEventListener('click', e => { if (moreOpen !== null && !e.target.closest?.('.cs-more')) { moreOpen = null; render(); } }); }

/** Put the keyboard back on a control of a machine's row after the redraw. */
function focusRow(id, selector) { const el = document.getElementById(rowId(id))?.querySelector(selector); if (el) el.focus(); }

/** Revoke asks first, in the row: the keyboard goes to Cancel (the safe answer), and Cancel or Escape leave the machine connected and put the keyboard back on that row's Revoke. */
let moreOpen = null; // the row whose More menu is open: a redraw (the list refreshes on its own) keeps it open
function askRevoke(s) { moreOpen = null; confirming = s.id; render(); focusRow(s.id, '.cs-actions .cs-revoke-cancel'); }
function cancelRevoke(s) { confirming = null; render(); focusRow(s.id, '.cs-more-btn'); }
const revokeNoteId = s => `${rowId(s.id)}-revoke-note`;

/** Rename and Revoke, in the row's last column; Revoke asks in place (Confirm revoke / Cancel). */
function rowActions(s, isBusy) {
    return confirming === s.id
        ? [h('button', { type: 'button', className: 'btn btn-small btn-danger', text: 'Confirm revoke', 'aria-describedby': revokeNoteId(s), onclick: () => { confirming = null; call(s.id, 'DELETE'); } }),
           h('button', { type: 'button', className: 'btn btn-small cs-revoke-cancel', text: 'Cancel', 'aria-describedby': revokeNoteId(s), onclick: () => cancelRevoke(s) })]
        : [s.needs_relink === true ? h('button', { type: 'button', className: 'btn btn-small btn-primary cs-relink', text: RELINK_BUTTON, 'aria-label': `${RELINK_BUTTON} for ${s.label || 'this computer'}: how to confirm it`, 'aria-expanded': String(relinkOpen.has(s.id)), 'aria-controls': relinkId(s),
               onclick: () => { if (relinkOpen.has(s.id)) relinkOpen.delete(s.id); else relinkOpen.add(s.id); render(); focusRow(s.id, '.cs-relink'); } }) : null,
           h('button', { type: 'button', className: 'btn btn-small cs-rename-btn', text: 'Rename', 'aria-label': `Rename ${s.label || 'this computer'}`, disabled: isBusy, onclick: () => { renaming = s.id; render(); } }),
           // Revoke is a More away: the row shows Rename, and the rare, destructive step is in a small menu of its own (Escape and a click elsewhere close it).
           h('div', { className: 'cs-more', onkeydown: e => { if (e.key === 'Escape' && moreOpen === s.id) { e.preventDefault(); e.stopPropagation(); moreOpen = null; render(); focusRow(s.id, '.cs-more-btn'); } } },
               h('button', { type: 'button', className: 'btn btn-small cs-more-btn', text: 'More', 'aria-label': `More for ${s.label || 'this computer'}`, 'aria-expanded': String(moreOpen === s.id), 'aria-controls': `${rowId(s.id)}-more`,
                   onclick: () => { moreOpen = moreOpen === s.id ? null : s.id; render(); focusRow(s.id, '.cs-more-btn'); } }),
               h('div', { className: 'menu cs-more-menu', id: `${rowId(s.id)}-more`, hidden: moreOpen !== s.id },
                   h('button', { type: 'button', className: 'menu-item menu-item-danger cs-revoke', text: 'Revoke', 'aria-label': `Revoke ${s.label || 'this computer'}`, disabled: isBusy, onclick: () => askRevoke(s) })))];
}

function detailCell(s, live, online, isBusy, helpId) {
    const local = rank(s.local_mode) >= 0 ? s.local_mode : null;
    const effective = effectiveOf(s);
    // What the computer allows, and (only when lower than the choice) what applies; the select is described by this line.
    const help = local ? launchNote(s) : 'View until this computer connects.';
    // Keep the consequence and the local limit beside the control. The full capability matrix is optional.
    const consequence = effective === 'view' ? (help ? '' : 'Read-only access.') : (local ? 'Can run commands on this computer.' : '');
    const helpEl = h('div', { className: 'cs-meta cs-access-help', id: helpId, text: [help, consequence].filter(Boolean).join(' ') });
    const infoId = `${rowId(s.id)}-access-details`;
    const infoOpen = accessDetails.has(s.id);
    const info = h('div', { className: 'cs-access-details' },
        h('button', { type: 'button', className: 'btn btn-small btn-quiet cs-access-info', 'aria-label': `Access details for ${s.label || 'this computer'}`, 'aria-expanded': String(infoOpen), 'aria-controls': infoId,
            onclick: () => { if (accessDetails.has(s.id)) accessDetails.delete(s.id); else accessDetails.add(s.id); render(); } },
            h('span', { className: 'material-icons', 'aria-hidden': 'true', text: 'info' }), 'Access details'),
        h('div', { id: infoId, className: 'cs-access-matrix', hidden: !infoOpen },
            h('p', { text: 'What Coral Hub may do on a computer is what you allowed when you connected it; you can limit it further here.' }),
            ...MODES.map(mode => h('p', {}, h('strong', { text: `${MODE_INFO[mode].label}: ` }), MODE_INFO[mode].text))));
    const eff = effectiveNote(s);
    const effEl = eff ? h('div', { className: 'cs-meta cs-access-effective', text: eff }) : null;
    const update = updateNotice(live);
    const updateNote = update
        ? h('div', { className: `cs-note cs-update cs-update-${update.level}` },
            h('span', { text: update.text + ' ' }),
            h('a', { href: RELEASES_URL, target: '_blank', rel: 'noopener noreferrer', text: 'Download the latest Coral' }))
        : null;
    return h('div', { className: 'cs-detail-cell' },
        s.needs_relink === true ? h('div', { className: 'cs-note cs-relink-note', id: relinkId(s), hidden: !relinkOpen.has(s.id), text: relinkHelp(s.label) }) : null,
        h('div', { className: 'cs-main' }, belowMinimumText(live) ? h('div', { className: 'cs-meta server-below-minimum', text: belowMinimumText(live) }) : null,
            online ? healthCard(live.machine_health, { title: 'Health', online: true, waitingText: 'No health reading yet.' }) : null, effEl, helpEl, info),
        confirming === s.id ? h('div', { className: 'cs-note', id: revokeNoteId(s), text: `Revoke ${s.label || 'this computer'}? It disconnects this computer from Coral Hub. Its token stops working; to connect it again you must enroll it again.` }) : null,
        updateNote);
}

/** Information only: the connected computer authorizes the owner read and owns the words.
 * No read, redraw or visit acknowledges the notice. A rejected/old-server response has no line. */
function launchDisclosureLine(s) {
    const line = h('div', { className: 'cs-launch-disclosure cs-meta' });
    if (s.online !== true) return line;
    if (!disclosureReads.has(s.id)) {
        const read = serverFetch(s.id, '/api/launch-disclosure', { cache: 'no-store' })
            .then(async r => r.ok ? r.json() : null)
            .then(d => d && typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 128 && typeof d.text === 'string' && d.text.length > 0 && d.text.length <= 12000 ? d : null)
            .catch(() => null);
        disclosureReads.set(s.id, read);
    }
    disclosureReads.get(s.id).then(d => {
        if (!d || !line.isConnected) return;
        line.replaceChildren(
            h('p', { text: d.text }),
            h('p', { text: 'Shown here for information. Acknowledge this notice in Coral on this computer. To lower its default, open Settings › Agents › Default permission mode on this computer.' }));
    });
    return line;
}

/** The phone's card leaves Agents, Last seen and Hub access to the computer's page (the Operator's choice on #20468): their cells are empty there, so the table drops the columns. */
const onPhone = () => matchMedia('(max-width: 600px)').matches;

/** The three starts of one linked computer: on the list row and on the computer's page (mock #20111). */
const startFor = s => computerStart(s, (tag, cls, text) => h(tag, { className: cls || '', ...(text != null ? { text } : {}) }), { view: effectiveOf(s) === 'view', since: s.last_seen ? formatLastSeen(s.last_seen) : '', interact: s.shared ? null : () => setAccess(s, 'interact') });

/** A machine's page (Goal #79, #9722): the machine's name (the rename form while renaming), its facts, the details the row used to expand to (health, what applies, the update notice, the relink help, the revoke question), and its actions in a foot bar: the relink help, Rename, and Revoke behind More. */
function machinePage(s) {
    const live = liveOf(s), online = s.online === true, isBusy = busy.has(s.id);
    const helpId = `${rowId(s.id)}-access-help`;
    const collabUpdate = isShared(s) && sharedCollabUpdateAllowed(s, live, { effective: effectiveOf(s) });
    const upd = collabUpdate ? updateBadge(live, s.id, { shared: true }) : (s.shared || s.owner === false || live?.owner === false) ? updateMark(live) : updateBadge(live, s.id), version = serverVersion(live);
    const n = needsCount(s);
    const fact = (label, ...value) => [h('dt', { text: label }), h('dd', {}, ...value)];
    const page = h('section', { className: 'servers-page cs-page', id: rowId(s.id), tabindex: '-1', 'data-id': s.id, 'aria-labelledby': 'cs-page-name' },
        h('button', { type: 'button', className: 'back-link', id: 'servers-back', text: '← Computers', onclick: () => closePage() }),
        renaming === s.id ? renameForm(s)
            : h('h3', { className: 'servers-page-name cs-page-name', id: 'cs-page-name' }, h('span', { className: 'cs-dot ' + (online ? 'online' : 'offline'), 'aria-hidden': 'true' }), s.label || 'Unnamed computer', relaunchBadge(h, s.id)), // the dot and the Status row say it once: no hollow health circle after the name (the Health card below has the reading, #9798)
        h('dl', { className: 'facts servers-facts cs-facts' },
            ...fact('Status', online ? 'Online' : 'Offline'),
            ...fact('Coral', h('span', { text: version || '—' }), upd ? ' ' : null, upd),
            ...fact('Agents', String(serverAgentCount(live))),
            ...(n ? fact('Needs you', h('span', { className: 'cs-needs', text: String(n) })) : []),
            ...(s.shared ? [] : fact(SIGNED_LABEL, signedDevicesEl(s.id, online))), // On, Off or Unavailable, never a guess (task #25487)
            ...fact('Last seen', seenWords(s)), // the list column's word, online or not: one word for one fact (#9798, UI/UX)
            ...fact('Hub access', accessPicker(s, isBusy, helpId))),
        collabUpdate ? h('p', { className: 'item-meta cs-shared-update-limits', text: SHARED_UPDATE_LIMITS_NOTE }) : null,
        s.shared ? null : detailCell(s, live, online, isBusy, helpId),
        s.shared ? null : h('p', { className: 'item-meta', 'data-hub-join-guidance': '', text: joinGuidance(state.hub) }),
        s.shared ? null : launchDisclosureLine(s),
        h('div', { className: 'servers-page-start' }, startFor(s)), // the three starts, by Rename and More (the list rows have none, #20747) (mock #20111)
        s.shared ? null : h('div', { className: 'item-bar servers-page-bar cs-actions' }, rowActions(s, isBusy)));
    page.addEventListener('keydown', e => { if (e.key === 'Escape' && confirming === s.id) { e.preventDefault(); e.stopPropagation(); cancelRevoke(s); } });
    return page;
}


/** The machines as one dataTable: the columns and the detail row are the table's; a cell holds the controls it always did (the toggle, the access select, Rename and More). Every row has the id deep links and the redraw's focus keep use. */
function serversTable(shown) {
    const live = s => liveOf(s);
    const cellOf = {
        name: s => nameCell(s, live(s), s.online === true),
        // The dot beside the name is the computer's health (#3446): when it is not fine the words say so here, beside Online, not only in the dot's tooltip (#12878: an amber dot was unexplained).
        status: s => { if (s.online !== true) return 'Offline'; const hl = live(s).machine_health; return hl && (hl.status === 'busy' || hl.status === 'stalled') ? `Online, ${healthStatusText(hl)}` : 'Online'; },
        version: s => { const v = serverVersion(live(s)), upd = listUpdate(s, live(s)), f = document.createDocumentFragment(); f.append(h('span', { text: v ? v : '—' })); if (upd) f.append(' ', upd); return f; },
        agents: s => String(serverAgentCount(live(s))),
        needs: s => { const n = needsCount(s); if (!n) return ''; const e = h('span', { className: 'cs-needs', text: String(n) }); e.title = `${n} agent${n === 1 ? '' : 's'} waiting for you`; return e; },
        seen: s => seenWords(s),
        access: s => accessPicker(s, busy.has(s.id), `${rowId(s.id)}-access-help`),
    };
    return buildServersTable(DT, {
        label: 'Your computers', state: dtState, rows: shown, rowKey: s => s.id, rowName: s => s.label || 'Unnamed computer',
        columns: [
            { key: 'name', label: 'Name', primary: true, width: 'grow', line: 1, sort: true, sortValue: s => sortValue(s, 'name'), cell: cellOf.name },
            { key: 'status', foldLabel: true, label: 'Status', line: 2, sort: true, sortValue: s => sortValue(s, 'status'), cell: cellOf.status },
            { key: 'agents', foldLabel: true, label: 'Agents', line: 2, width: '4.5rem', align: 'end', sort: 'number', firstDir: 'desc', sortValue: s => sortValue(s, 'agents'), cell: s => (onPhone() ? '' : cellOf.agents(s)) },
            { key: 'needs', foldLabel: true, label: 'Waiting', line: 2, width: '5.5rem', align: 'end', sort: 'number', firstDir: 'desc', sortValue: needsCount, cell: cellOf.needs },
            { key: 'seen', foldLabel: true, label: 'Last seen', line: 2, width: '6rem', tone: 'tertiary', sort: 'number', firstDir: 'desc', sortValue: seenValue, cell: s => (onPhone() ? '' : cellOf.seen(s)) },
            { key: 'version', foldLabel: true, label: 'Coral', line: 2, sort: (a, b) => cmpVersion(sortValue(a, 'version'), sortValue(b, 'version')), cell: cellOf.version },
            { key: 'signed', foldLabel: true, label: SIGNED_LABEL, line: 2, width: '7.5rem', sort: 'number', firstDir: 'desc', sortValue: s => signedSortValue(s.id), cell: s => s.shared ? '—' : signedDevicesEl(s.id, s.online === true) }, // the same cell as this computer's and a remote's row (task #25487)
            { key: 'access', foldLabel: true, label: 'Hub access', line: 2, sort: 'number', firstDir: 'desc', sortValue: s => sortValue(s, 'access'), cell: s => (onPhone() ? '' : cellOf.access(s)) },
        ],
        // The names the deep links, the focus keep and the suites read: the table keeps its own classes, these are hooks only (no rule in any stylesheet); they are put back whenever a sort draws the rows again.
        decorateHead: (th, c) => { th.classList.add('cs-th', `cs-col-${c.key}`); th.querySelector('.dt-sort')?.classList.add('cs-sort'); },
        decorate: (s, tr) => {
            tr.dataset.id = s.id; tr.classList.add('cs-row');
            for (const td of tr.querySelectorAll('td.dt-td')) td.classList.add(`cs-col-${td.dataset.key}`);
        },
    }, { rowId: s => rowId(s.id), tableClass: 'cs-table' });
}


/** The steps to add a machine, with the download link and what the person will see on that computer. */
/** Computers approved on the hub that have not connected: what is going on, three things to check, how to start again (hub_pending.js; the labels are text the owner typed). */
function pendingBlock() {
    return pendingRows().length ? h('section', { className: 'cs-pending', id: 'cs-pending', 'aria-label': 'Computers waiting to connect' }, pendingCard()) : null;
}

function enrollBlock() {
    const open = enrollOpen ?? (loaded && servers.length === 0);
    const input = h('input', { type: 'text', className: 'cloud-code', placeholder: 'XXXX-XXXX', value: enrollCode, maxLength: 9, autocomplete: 'off', spellcheck: false, 'aria-label': 'Enrollment code', id: 'cs-enroll-code', oninput: e => { enrollCode = e.target.value; } });
    const go = () => {
        const v = input.value.trim().toUpperCase();
        location.href = '/enroll' + (v ? '?code=' + encodeURIComponent(v) : '');
    };
    const shot = theme => h('img', { className: `cs-shot cs-shot-${theme}`, src: new URL(theme === 'dark' ? './hub-img/connect-question-dark.png' : './hub-img/connect-question-light.png', import.meta.url).pathname, width: 520, height: 636, loading: 'lazy',
        alt: theme === 'dark' ? 'Coral\'s Connect to Coral Hub screen asking "What may Coral Hub do on this computer?" with View, Interact and Launch, Launch selected, and a Connect button.' : '' });
    // The light picture carries the alt text through its sibling: one description, one picture shown per theme (css).
    const lightShot = shot('light'); lightShot.alt = shot('dark').alt;
    return h('section', { className: 'cs-enroll' + (open ? '' : ' cs-enroll-closed'), id: 'cs-add-machine', 'aria-labelledby': 'cs-enroll-title' },
        h('h3', { className: 'cs-enroll-title', id: 'cs-enroll-title' },
            h('button', { type: 'button', id: 'cs-enroll-toggle', className: open ? 'btn btn-small' : 'btn btn-primary btn-small', 'aria-expanded': String(open), 'aria-controls': 'cs-enroll-body', onclick: () => { enrollOpen = !open; render(); } }, 'Add a computer')),
        h('div', { className: 'cs-enroll-body', id: 'cs-enroll-body', hidden: !open },
            h('div', { className: 'cs-enroll-steps' },
                h('p', { className: 'cs-meta', text: 'Each computer connects out to this hub; no inbound port is needed.' }),
                h('ol', {},
                    h('li', {}, h('strong', { text: 'Install Coral' }), ' on the computer you want to add: ', h('a', { href: DOWNLOAD_URL, target: '_blank', rel: 'noopener noreferrer', text: 'coralhub.dev/coral.html#download' })),
                    h('li', {}, 'Open Coral on that computer and press ', h('strong', { text: 'Connect to Coral Hub' }), ' (Settings › Coral Hub and remote access, or the Coral Hub card on the home screen).'),
                    h('li', {}, 'Choose what Coral Hub may do on that computer, then press ', h('strong', { text: 'Connect' }), '. Coral shows a short code.'),
                    h('li', {}, 'Enter the code here, check the computer\'s details on the next page and approve.')),
                h('form', { className: 'cs-enroll-form', onsubmit: e => { e.preventDefault(); go(); } }, input,
                    h('button', { type: 'submit', className: 'btn btn-primary', text: 'Continue' }))),
            h('div', { className: 'cs-shots' }, shot('dark'), lightShot)));
}

/** True when a poll built the same markup as is on screen: the new nodes are dropped. Any other draw is kept as the one on screen. */
function same(kids, poll) { return drawnSame(kids.map(n => n.outerHTML).join(''), poll, host); }

/** The DOM id of a server's row, for deep links. */
 function rowId(id) { return 'server-row-' + String(id).replace(/[^A-Za-z0-9_-]/g, '_'); }

const drawnSame = drawnMarkup(), polled = pollMark(); // a poll with nothing new leaves the list's nodes alone (task #27091)
function render(opts) {
    if (!host) return;
    const poll = opts?.poll === true || polled.take();
    if (poll && heldByPerson(host, render)) return;
    // Re-rendering replaces everything: keep focus on the same control where we can.
    const active = document.activeElement && host.contains(document.activeElement) ? document.activeElement : null;
    const keepRow = active && active.closest('.dt-row, .cs-page');
    const keep = keepRow ? { row: keepRow.id, text: active.textContent, cls: active.className, tag: active.tagName } : null;
    syncServersBar(servers, 'machine', render); // the search box, from six machines up
    agentCopyBeside(document.getElementById('servers-tab-title'), 'hub', 'Coral Hub, Computers: the computers this account reaches.');
    const page = openId ? servers.find(x => x.id === openId) : null;
    if (openId && !page && loaded) { openId = null; renaming = null; confirming = null; focusNext = 'row'; } // the machine is gone (revoked here or elsewhere): back to the list
    const title = document.getElementById('servers-tab-title'); if (title) title.hidden = !!(openId && page); // a machine's page has its back link, "← Servers", for the title
    const view = document.getElementById('servers-view'); if (view) view.classList.toggle('servers-view-page', !!(openId && page));
    const restoreFocus = rememberFocus(host); // a control the redraw replaced gets focus back (#4882)
    if (openId && page) {
        const kids = [loadError ? h('div', { className: 'servers-form-error', role: 'alert', text: loadError }) : null, machinePage(page)].filter(Boolean);
        if (same(kids, poll)) return;
        host.replaceChildren(...kids);
        restoreFocus();
        if (renaming === page.id) { const f = host.querySelector('.cs-rename input[name=label]'); if (f && document.activeElement !== f) { f.focus(); f.select(); } return; } // Rename: the name field, selected
        if (focusNext === 'page') { focusNext = null; document.getElementById(rowId(page.id))?.focus({ preventScroll: true }); return; }
        if (keep) { const r = document.getElementById(keep.row); const again = r && [...r.querySelectorAll('button, select, input')].find(el => el.textContent === keep.text && el.className === keep.cls); if (again) again.focus(); }
        return;
    }
    // the order the table's sort keeps for equal values: the name, then the id
    const shown = servers.filter(serverVisible).sort((a, b) => String(a.label || '').toLowerCase().localeCompare(String(b.label || '').toLowerCase()) || String(a.id).localeCompare(String(b.id)));
    const table = shown.length
        ? serversTable(state.computerOrder?.sort(shown) ?? shown) // the person's own order of the computers (#27126)
        : h('p', { className: 'empty-state empty-state-tight', text: loadError ? '' : serversFiltered() ? 'No computers match this search.' : 'No computers connected yet.' });
    // replaceChildren() would render a null as the text "null": leave it out.
    const kids = [
        pendingBlock(),
        enrollBlock(),
        loadError ? h('div', { className: 'servers-form-error', role: 'alert', text: loadError }) : null,
        table].filter(Boolean);
    if (same(kids, poll)) return;
    host.replaceChildren(...kids);
    restoreFocus();
    if (focusNext === 'row') { focusNext = null; const id = backTo; backTo = null; const r = id && document.getElementById(rowId(id)); if (r) (r.querySelector('.cs-toggle') || r).focus(); return; }
    if (keep) {
        const r = document.getElementById(keep.row);
        const again = r && [...r.querySelectorAll('button, select, input')].find(el => el.textContent === keep.text && el.className === keep.cls);
        if (again) again.focus(); else if (r) (r.querySelector('.cs-toggle') || r).focus();
    }
}
