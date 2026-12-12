/* The words for a computer that refused a Needs-you read (#21241), loaded only when one did: its name, the code it gave and, for operator_only (a person-only read this hub could not sign for it, #15749),
 * the setup that fixes it. A refusal never means an older Coral: only a version answer (409) says to update. */

import { state } from './state.js';
import { el } from './dom_el.js';
import { readGaps } from './needs_incomplete.js';

const codes = new WeakMap(); // a refused Response -> its code ('' when it has none or it is not a code), once read
const known = new Map(); // a computer -> the last code it gave: kept while the next refusal's body is read, so a read that runs again does not take its row away for a moment (task #26018)
const note = (source, res) => { if (res && !codes.has(res)) { codes.set(res, ''); codeOf(res).then(c => { const was = known.get(source); codes.set(res, c); known.set(source, c); if (c || was) redraw(); }); } return (res && codes.get(res)) || known.get(source) || ''; };

/** The code a refused body gives (operator_only, owner_only, ...), or '' when it has none or it is not a code. */
export async function codeOf(response) {
    const body = await response.clone().json().catch(() => null);
    const code = body && typeof body.code === 'string' ? body.code : '';
    return /^[a-z0-9_]{1,40}$/.test(code) ? code : '';
}

/** Why a computer gave no Activity record, from the code its 403 gave (task #25987), or '' when the code says nothing (the page then keeps its general words). operator_only: this hub has no owner stamp there yet; owner_only: the account is not the one the computer is linked to. */
export function activityWhy(code) {
    if (code === 'operator_only') return 'its record is hidden until this hub is approved there: in Settings > Computers, open it and press Approve through this hub';
    if (code === 'owner_only') return 'its record is for the account it is linked to only';
    return '';
}

/** A computer's name as Settings > Computers shows it on a hub (#21260): its label, or its id when the hub does not list it. */
export const labelOf = id => (state.servers || []).find(s => s.id === id)?.label || id;

/** The plain words for a refusal's code, in the brackets after the computer's name (task #25986: a code is never shown). '' for no code or one that says nothing to a person. */
const plainCode = code => code === 'operator_only' ? 'this hub is not approved there yet' : code === 'owner_only' ? 'only the account it is linked to can see these' : code === 'hub_owner_stamp_refused' ? "this hub's approval there is out of date" : '';

/** The button that sets up Approve through this hub, by how the computer was added: a computer set up over SSH has "Set up approvals", one added by address and key has "Approve through this hub". */
const setupButton = id => (state.servers || []).find(s => s.id === id)?.transport === 'ssh' ? 'Set up approvals' : 'Approve through this hub';

/** The sentence for the refused gaps ({source, res}); clean makes a source safe to show; redraw is called when a code that was still being read arrives. */
export function refusedNote(gaps, clean, redraw) {
    const named = gaps.map(g => {
        const res = g.res && typeof g.res.clone === 'function' ? g.res : null;
        return { id: g.source, source: clean(labelOf(g.source)), code: note(g.source, res) };
    });
    const names = [...new Set(named.map(g => g.source + (plainCode(g.code) ? ` (${plainCode(g.code)})` : '')))];
    const unsigned = new Map(named.filter(g => g.code === 'operator_only' || g.code === 'hub_owner_stamp_refused').map(g => [g.source, g.id]));
    const setup = [...unsigned].map(([name, id]) => ` Set up Approve through the hub for ${name}: in Settings > Computers, open it and press ${setupButton(id)}.`).join('');
    return ` Refused by ${names.join(', ')}.${setup}`;
}

const clean = t => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
const redraw = () => document.dispatchEvent(new CustomEvent('coral:reviews-changed', { detail: { countsUnchanged: true } }));

/** The computers whose items this hub could not read because it is not approved there: a read refused with operator_only (the hub could not sign for the person). A grantee's owner_only is not one. */
function unapprovedComputers(gaps) {
    const named = new Map();
    for (const g of gaps) {
        if (!g.refused || g.source === 'local') continue;
        const res = g.res && typeof g.res.clone === 'function' ? g.res : null;
        if (note(g.source, res) === 'operator_only') named.set(g.source, clean(labelOf(g.source)));
    }
    return [...named].map(([source, label]) => ({ source, label }));
}

/** One plain row per such computer (task #25971): never a silent gap. */
export function approvalRows() {
    return unapprovedComputers(readGaps()).map(({ source, label }) => {
        const row = el('div', 'goals-note needs-approval-row');
        row.dataset.server = source;
        row.setAttribute('role', 'status');
        const text = el('span', null, `${label}: its items are hidden until this hub is approved there. Approve this hub on ${label} to see them. In Settings > Computers, open ${label} and press Approve through this hub (Set up approvals for a computer added over SSH). `);
        const open = el('button', 'btn btn-quiet btn-small', 'Open Settings');
        open.type = 'button';
        open.addEventListener('click', () => window.showSettingsModal?.());
        row.append(text, open);
        return row;
    });
}

/** Keeps the rows in the Needs you list that is drawn now. This module loads only once a computer refused a read, so the Inbox's own start code carries none of this. The Inbox redraws its list by replacing it, and at phone width
 *  the holder around it goes too, so a watch on one holder is lost with it (task #26006): the page is watched for added or removed nodes, but each batch costs one microtask and a look at the list now drawn, and the rows are
 *  rebuilt only when that list is a new one or has lost its rows. */
let drawn = null, shown = 0;
const watch = typeof MutationObserver === 'function' ? new MutationObserver(() => look()) : null;
let looking = false;
function look() {
    if (looking) return;
    looking = true;
    queueMicrotask(() => {
        looking = false;
        const host = document.querySelector('.inbox-needs-results');
        if (host && (host !== drawn || (shown && !host.querySelector(':scope > .needs-approval-row')))) sync();
    });
}
/** The rows go into a list as it is drawn, so no look at the page comes between a new list and its rows (task #26018). */
function paintRows(host) {
    const rows = approvalRows();
    drawn = host; shown = rows.length;
    if (rows.length) host.prepend(...rows);
}
function sync() {
    const host = document.querySelector('.inbox-needs-results');
    if (!host) return;
    const rows = approvalRows(), have = [...host.querySelectorAll(':scope > .needs-approval-row')];
    drawn = host; shown = rows.length;
    if (rows.length === have.length && rows.every((r, i) => r.dataset.server === have[i].dataset.server && r.textContent === have[i].textContent)) return;
    for (const n of have) n.remove();
    host.prepend(...rows);
}
if (typeof document !== 'undefined' && document.body) {
    window.needsRows = { paint: paintRows, hidden: () => unapprovedComputers(readGaps()).length > 0 };
    document.addEventListener('coral:reviews-changed', sync);
    if (watch) watch.observe(document.body, { childList: true, subtree: true });
    sync();
}
