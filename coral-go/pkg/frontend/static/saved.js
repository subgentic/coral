const { beginInboxAction } = await importOnce('./inbox_action_feedback.js');
import { responseUpdateError } from './server_base.js';
import { serverMatches } from './inbox_servers.js';
/* Save for Later (#4510), the list and the jump back: the Saved tab of the right sidebar (Open and Done, newest saved first), which stays open beside the main
 * view while you go back to a saved message. The buttons
 * on the messages and the Inbox's count are in saved_marks.js. An agent still running opens in its Chat view and pages up to the message; one that has ended
 * opens in Chats (History) at the message; a board opens and jumps to the message as the board's search does. A message that is gone (the transcript no longer has
 * it, the board message was deleted) is marked Gone on its item, which keeps its snippet and can only be removed. */
import { onAccountForgotten } from './local_store.js';
import { isPhoneLayout } from './phone_layout.js';
import { teamLabel, nativeSavedSourceAllowed } from './server_status.js';
import { whenText, agoText } from './when_text.js';
import { state } from './state.js';
import { showToast } from './utils.js';
import { sessionServer, normServer, serverFetch, apiFetch, identityKey, LOCAL_SERVER, isCloud, nativeSaved, personalInboxSources, personalInboxAllowed, personalInboxNotice } from './server_base.js';
import { savedChanged, setSavedCount, setScopedCount, wantAllScope, validSavedItem, savedShowing, savedViewShowing, currentScope } from './saved_marks.js';
import { withScope, scopeHeading, scopeEmpty, ALL } from './saved_scope.js';
import { effectiveLiveViewMode, setLiveViewMode, jumpToLiveMessage } from './live_chat.js';
import { buildListBar } from './list_bar.js';
import { importOnce } from './import_once.js';
import { selectInboxTab, rememberInboxGroup } from './inbox_tab.js';
import { revealTab } from './tab_customize.js';
const _mk0 = ", and Chats shows only this computer's, so the message cannot be opened from here. The saved text above is kept.";
// This module is loaded lazily, so its own parts are loaded the same way (a static import of a module not loaded at startup could not be retried: import_hygiene).
const { savedRouteOpen, loadSavedRoutes } = await importOnce('./saved_routes.js'); // the Hub's open bookmark routes (#20437)
await loadSavedRoutes(); // the Hub's open bookmark write routes, read once
const { KINDS, KIND_LABEL, SORTS, SORT_LABEL, makeModel: savedModel, clean: cleanSaved, isFiltered: savedFiltered, toQuery: savedQuery, keeps: savedKeeps, loadFilters: loadSavedFilters, saveFilters: saveSavedFilters, teamKeyOf, setTeamNames } = await importOnce('./saved_filters.js');

const $ = id => document.getElementById(id);
let tab = 'open';
let items = [];
let sourceItems = [], capped = false;
const sourceMeta = new Map(); // server id -> { label, open, done, capped: { open, done } } for Cloud native Saved (#29838, #29848)
let down = []; // the registered servers that did not answer the last read: {id, label}
let downByState = { open: [], done: [] }; // Cloud per-(source, state) failures (#29848)
let multi = false; // more than one server answered: each item names its server
const checks = new Map(); // item (uid) -> { state: 'live' | 'ended' | 'board' | 'gone' | 'noopen', why }
// The search and filters (#4778): the server matches (q, kind, conv, order), so a search covers every saved message, not just the ones shown.
// Native Hub Saved is account-owned state. Keep its filters only in memory so a shared browser
// never carries one account's team/search choices into the next account.
// Cloud's flag resolves before app modules normally load, but never read a
// shared browser filter key in Hub mode even during an early/failed boot.
const accountScopedSaved = () => isCloud();
let filters = accountScopedSaved() ? { ...cleanSaved({}) } : loadSavedFilters();
const setFilters = next => { filters = next; if (!accountScopedSaved()) saveSavedFilters(filters); };
let bar = null;
let totals = { open: 0, done: 0 };
let loadSeq = 0; // the read in flight that was asked for last: an answer that comes after a newer ask is dropped, so a slow read of an old filter never overwrites the list of the newer one (#7945)
let scope = ALL; // where the panel was opened from (#4792): the agent or the team on screen, or everything; the server matches it, and the counts are its own
onAccountForgotten(() => { ++loadSeq; items = []; sourceItems = []; sourceMeta.clear(); down = []; downByState = { open: [], done: [] }; capped = false; checks.clear(); convTitles.clear(); totals = { open: 0, done: 0 }; if (accountScopedSaved()) { filters = { ...cleanSaved({}) }; tab = 'open'; setScopedCount(0); } });
const convTitles = new Map(); // conversation reference -> its title, from every list read: the Conversation filter's options (they must outlast a filter that leaves one)
/** An item's identity across servers: ids are each server's own. */
const uid = it => `${it.server}:${it.id}`;


function when(iso) {
    return iso ? (whenText(iso) || String(iso)) : ''; // the one format of every list (when_text.js, #6961)
}

export function ago(iso) {
    return agoText(new Date(iso).getTime(), { whole: 'round', dateAfterDays: 14, date: () => when(iso) });
}

function browserItems() {
    items = sourceItems.filter(i => nativeSavedSourceAllowed(i.server) && savedKeeps(i, filters) && serverMatches(i, filters)
        && (!filters.kind || i.kind === filters.kind) && (!filters.conv || i.ref === filters.conv)
        && (!filters.q || [i.title, i.snippet].some(t => String(t || '').toLowerCase().includes(filters.q.toLowerCase()))))
        .sort((a, b) => (filters.sort === 'oldest' ? -1 : 1) * (b.saved_at || '').localeCompare(a.saved_at || ''));
}
const isCapped = d => d.items.length >= 200 || (Number.isInteger(d.total) && d.total > d.items.length) || !!d.has_more || !!d.truncated;
const countOf = (d, key, fallback) => Number.isInteger(d?.[key]) && d[key] >= 0 ? d[key] : (Number.isInteger(d?.total) && d.total >= 0 ? d.total : fallback);
const cappedSourcesFor = st => [...sourceMeta.entries()].filter(([, m]) => !!m.capped?.[st]).map(([id, m]) => ({ id, label: m.label || serverName(id), state: st }));
function recomputeCloudSummary() {
    capped = cappedSourcesFor(tab).length > 0;
    totals = [...sourceMeta.values()].reduce((acc, m) => ({ open: acc.open + m.open, done: acc.done + m.done }), { open: 0, done: 0 });
    setScopedCount(totals.open);
    browserItems();
}
async function readCloudState(s, st) {
    try {
        const r = await serverFetch(s.id, `/api/saved?state=${st}&limit=200`);
        if (!r.ok) return { update: (await responseUpdateError(r, s.id))?.message || '', server: s.id, label: s.label, ownerOnly: r.status === 403, failed: true };
        const d = await r.json();
        if (!Array.isArray(d.items)) throw new Error('not a saved list');
        return { server: s.id, state: st, d };
    } catch { return { server: s.id, label: s.label, failed: true }; }
}
async function loadCloud(mine) {
    if (!nativeSaved()) return;
    const sources = personalInboxSources().filter(s => nativeSavedSourceAllowed(s.id));
    const results = await Promise.all(sources.map(async s => ({ s, states: await Promise.all([readCloudState(s, 'open'), readCloudState(s, 'done')]) })));
    if (mine !== loadSeq) return;
    const nextDown = { open: [], done: [] }, nextItems = [];
    sourceMeta.clear();
    for (const { s, states: [openRes, doneRes] } of results) {
        if (openRes.failed) nextDown.open.push({ id: s.id, label: s.label, state: 'open', ownerOnly: !!openRes.ownerOnly, update: openRes.update || '', loading: false });
        if (doneRes.failed) nextDown.done.push({ id: s.id, label: s.label, state: 'done', ownerOnly: !!doneRes.ownerOnly, update: doneRes.update || '', loading: false });
        if (!nativeSavedSourceAllowed(s.id)) continue;
        const byId = new Map();
        const take = (res, wantDone) => {
            if (res.failed) return 0;
            let kept = 0;
            for (const raw of res.d.items.slice(0, 200)) {
                if (!validSavedItem(raw) || !!raw.done_at !== wantDone) continue;
                byId.set(raw.id, { ...raw, server: s.id });
                kept++;
            }
            return kept;
        };
        const openKept = take(openRes, false);
        const doneKept = take(doneRes, true);
        if (!openRes.failed || !doneRes.failed) {
            nextItems.push(...byId.values());
            sourceMeta.set(s.id, {
                label: s.label,
                open: openRes.failed ? 0 : countOf(openRes.d, 'open', openKept),
                done: doneRes.failed ? 0 : countOf(doneRes.d, 'done', doneKept),
                capped: {
                    open: !openRes.failed && isCapped(openRes.d),
                    done: !doneRes.failed && isCapped(doneRes.d),
                },
            });
        }
    }
    down = [];
    downByState = nextDown;
    sourceItems = nextItems;
    multi = personalInboxSources().length > 1;
    convTitles.clear();
    for (const i of sourceItems) if (i.ref && !convTitles.has(i.ref)) convTitles.set(i.ref, i.title || i.ref);
    recomputeCloudSummary();
}
export async function retrySavedSource(serverId, st) {
    if (!isCloud() || !nativeSaved()) return false;
    const stateKey = st === 'done' ? 'done' : 'open';
    const source = personalInboxSources().find(s => s.id === serverId && nativeSavedSourceAllowed(s.id));
    if (!source) return false;
    const mine = loadSeq;
    const existing = downByState[stateKey].find(d => d.id === serverId);
    if (existing?.loading) return false;
    if (existing) { existing.loading = true; render(); }
    const res = await readCloudState(source, stateKey);
    if (mine !== loadSeq) return false;
    if (!nativeSavedSourceAllowed(source.id)) {
        downByState[stateKey] = downByState[stateKey].filter(d => d.id !== serverId);
        render();
        return false;
    }
    if (res.failed) {
        const entry = { id: source.id, label: source.label, state: stateKey, ownerOnly: !!res.ownerOnly, update: res.update || '', loading: false };
        downByState[stateKey] = [...downByState[stateKey].filter(d => d.id !== serverId), entry];
        render();
        return false;
    }
    downByState[stateKey] = downByState[stateKey].filter(d => d.id !== serverId);
    const wantDone = stateKey === 'done';
    const incoming = [], incomingIds = new Set();
    for (const raw of res.d.items.slice(0, 200)) {
        if (!validSavedItem(raw) || !!raw.done_at !== wantDone || incomingIds.has(raw.id)) continue;
        incomingIds.add(raw.id);
        incoming.push({ ...raw, server: source.id });
    }
    sourceItems = sourceItems.filter(i => i.server !== source.id || (!!i.done_at !== wantDone && !incomingIds.has(i.id)));
    sourceItems.push(...incoming);
    const prev = sourceMeta.get(source.id) || { label: source.label, open: 0, done: 0, capped: { open: false, done: false } };
    sourceMeta.set(source.id, {
        label: source.label,
        open: wantDone ? prev.open : countOf(res.d, 'open', incoming.length),
        done: wantDone ? countOf(res.d, 'done', incoming.length) : prev.done,
        capped: {
            open: wantDone ? prev.capped.open : isCapped(res.d),
            done: wantDone ? isCapped(res.d) : prev.capped.done,
        },
    });
    for (const i of incoming) if (i.ref && !convTitles.has(i.ref)) convTitles.set(i.ref, i.title || i.ref);
    recomputeCloudSummary();
    render();
    return true;
}
function refilterOrRefresh() {
    if (!isCloud()) return refresh();
    browserItems(); render(); return Promise.resolve();
}

/** This server's saved messages, and in hub mode every online registered server's (#4551), newest saved first. This server failing is an error; a registered server
 *  that does not answer is a line saying so, and its items are left out. Each item is tagged with the server that has it. */
async function load() {
    const mine = ++loadSeq;
    if (isCloud()) return loadCloud(mine);
    const here = currentScope();
    if (here.key !== scope.key) { // another agent or team: its own conversations, and a conversation filter of the last one means nothing
        scope = here;
        convTitles.clear();
        if (filters.conv) filters = { ...filters, conv: '' };
    }
    $('saved-ui').setAttribute('aria-label', scopeHeading(scope)); // the panel's name for a screen reader: no visible title, the tab says it (#7926)
    // A scope belongs to one server: only that one is asked (this computer when it is the hub's own).
    const remotes = scope.kind !== 'all' ? (normServer(scope.server) === LOCAL_SERVER ? [] : [{ id: scope.server, label: serverName(scope.server) }])
        : state.hub ? (state.servers || []).filter(s => s && s.id && s.id !== LOCAL_SERVER && s.status === 'online') : [];
    const read = async (server) => ({ server, d: await apiFetch('/api/saved' + withScope(savedQuery(filters), scope), { server }) });
    const onlyRemote = scope.kind !== 'all' && normServer(scope.server) !== LOCAL_SERVER;
    const [local, ...others] = await Promise.all([onlyRemote ? Promise.resolve(null) : read(LOCAL_SERVER), ...remotes.map(s => read(s.id).catch(() => ({ server: s.id, failed: true, label: s.label || s.id })))]);
    if (mine !== loadSeq) return; // a newer read was asked for while this one was on its way: it draws the list
    const answered = [local, ...others.filter(o => !o.failed)].filter(Boolean);
    down = others.filter(o => o.failed).map(o => ({ id: o.server, label: o.label }));
    multi = scope.kind === 'all' && remotes.length > 0;
    // Only what a server sent in a usable shape is listed (an id goes into a URL: saved_marks.js validSavedItem).
    items = answered.flatMap(a => (Array.isArray(a.d.items) ? a.d.items : []).filter(validSavedItem).map(i => ({ ...i, server: a.server }))).filter(i => savedKeeps(i, filters) && serverMatches(i, filters))
        .sort((a, b) => (filters.sort === 'oldest' ? -1 : 1) * (b.saved_at || '').localeCompare(a.saved_at || ''));
    for (const i of items) if (i.ref && !convTitles.has(i.ref)) convTitles.set(i.ref, i.title || i.ref);
    const open = answered.reduce((n, a) => n + (a.d.open || 0), 0), done = answered.reduce((n, a) => n + (a.d.done || 0), 0);
    totals = { open, done };
    if (scope.kind === 'all') { setSavedCount(open); setScopedCount(open); } else setScopedCount(open); // the Inbox's number is everything's: an agent's or team's list moves only its own tab's
}

/** The name of a server for people: its label, else its id; "This computer" for the hub itself. */
function serverName(id) {
    if (normServer(id) === LOCAL_SERVER) return 'This computer';
    const s = (state.servers || []).find(x => x && x.id === id);
    return (s && s.label) || id;
}

// Is the agent one this server has running now? (a live agent opens in Chat; an ended one in Chats)
function liveAgent(it) {
    return (state.liveSessions || []).find(s => s.session_id === it.ref && normServer(sessionServer(s)) === normServer(it.server)) || null;
}

function srcLabel(it) { return it.title || it.ref; }
/** Which saved message a button is for: its source and the start of its text, so four items do not read as the same three buttons four times (#6541). */
const nameSuffix = new Map(), openSuffix = new Map(); // uid -> " (2 of 3)" for items shown together whose button names would otherwise match (same source and first words; same source for Open), so each reads apart
function rowSnippet(it) { return String(it.snippet || '').replace(/\s+/g, ' ').trim(); } // the row's CSS fits it to the available width (#17320)
function baseName(it) { const t = rowSnippet(it); return t ? `${srcLabel(it)}, ${t}` : srcLabel(it); }
const whichOne = it => baseName(it) + (nameSuffix.get(uid(it)) || '');
/** Work out the suffixes for the items about to be drawn together. */
function nameApart(items) {
    const number = (map, keyOf) => {
        map.clear();
        const seen = new Map(), total = new Map();
        for (const it of items) total.set(keyOf(it), (total.get(keyOf(it)) || 0) + 1);
        for (const it of items) { const k = keyOf(it); if (total.get(k) > 1) { const n = (seen.get(k) || 0) + 1; seen.set(k, n); map.set(uid(it), ` (${n} of ${total.get(k)})`); } }
    };
    number(nameSuffix, baseName);
    number(openSuffix, it => openLabel(it).name);
}

function chipFor(it) {
    const c = checks.get(uid(it));
    if (c && c.state === 'gone') return { text: 'Gone', cls: 'gone' };
    if (it.kind === 'board') return { text: 'Board', cls: '' };
    if (c ? (c.state === 'ended' || c.state === 'noopen') : !liveAgent(it)) return { text: '', cls: 'ended' }; // an ended agent is the usual item: only a live one is marked
    return { text: 'Agent', cls: '' };
}

function openLabel(it) {
    const c = chipFor(it);
    const where = isCloud() && multi ? ` (${serverName(it.server)})` : '';
    if (it.kind === 'board') return { text: 'Open board', name: `Open board: ${srcLabel(it)}${where}` };
    if (isCloud()) return { text: 'Open agent', name: `Open agent: ${srcLabel(it)}${where}` };
    if (c.cls === 'ended') return { text: 'Open in Chats', name: `Open in Chats: ${srcLabel(it)}` };
    return { text: 'Open chat', name: `Open chat: ${srcLabel(it)}` };
}

const convLabel = ref => convTitles.get(ref) || ref;
const savedSpec = () => ({
    idp: 'sv', noun: 'message', label: 'Search and filter saved messages', searchLabel: 'Search saved messages', placeholder: 'Search saved messages',
    sorts: { values: SORTS, labels: SORT_LABEL, aria: 'Sort saved messages' },
    collapsible: true, // the dock's one top row: Search and the Filters icon, Sort inside its panel (#7926); the Inbox's own bar has noSearch and is unchanged
    fields: [
        { type: 'select', key: 'kind', id: 'sv-kind', label: 'Type', values: KINDS, labels: KIND_LABEL, any: 'Any type' },
        { type: 'select', key: 'conv', id: 'sv-conv', label: 'From', values: [], labels: {}, any: 'Any conversation' },
    ],
    model: savedModel({ convLabel }),
});

/** The dock's Saved tab: the Search box alone (#22072). Type, From and Sort are only on the main Saved page, whose filters this list still follows. */
const dockSpec = () => ({ ...savedSpec(), label: 'Search saved messages', collapsible: false, sorts: null, fields: [] });

/** The bar above the list, told the filters, the conversations there are and how many of the tab's messages match (the tab's own total, which a search does not change). */
function syncBar(shownCount) {
    const host = $('saved-bar');
    if (host) {
        if (!bar) { bar = buildListBar(dockSpec(), next => { setFilters(cleanSaved(next)); refilterOrRefresh(); }); host.append(bar.node); importOnce('./team_picker.js').then(m => m.enhanceTeamSelects(bar.node)); }
        syncOneBar(bar, shownCount);
    }
    if (inboxBar) syncOneBar(inboxBar, shownCount);
}

function syncOneBar(bar, shownCount) {
    const refs = [...convTitles.keys()].sort((a, b) => convLabel(a).localeCompare(convLabel(b)));
    if (filters.conv && !refs.includes(filters.conv)) refs.push(filters.conv);
    bar.setOptions('conv', refs, Object.fromEntries(refs.map(r => [r, convLabel(r)])));
    bar.showField('conv', refs.length > 1 || !!filters.conv);
    const all = tab === 'done' ? totals.done : totals.open;
    const counts = { matched: shownCount, all: Math.max(all, shownCount) };
    // The Inbox's empty state says what to do; a second zero-message label adds nothing. Keep filtered counts.
    if (scope.kind === 'all' && counts.all === 0 && !savedFiltered(filters)) counts.text = '';
    bar.set(filters, counts);
}

function render() {
    const shown = items.filter(i => (tab === 'done') === !!i.done_at);
    syncBar(shown.length);
    verify(shown); // before the items are drawn: their chips and actions read the marks
    nameApart(shown);
    drawDock();
    for (const fn of renderListeners) fn(); // the Inbox's Saved table (inbox_sidebar.js) follows the same list
}

/** The dock's Saved tab is the Inbox's Saved table (inbox_sidebar.js drawDockSaved), for the page's scope: one list, drawn in both places. */
let _dockDrawn = Promise.resolve();
function drawDock() {
    const host = $('saved-table');
    if (host) _dockDrawn = importOnce('./inbox_sidebar.js').then(m => m.drawDockSaved(host)).catch(() => {});
}

// What each shown item points at, read from the list's own answer (#5802): the server marks a bookmark whose message is deleted or whose transcript is not on its computer, so the
// tab asks nothing per item. Only a click (Open) asks the source, in probe().
const GONE_WHY = {
    board: 'This message was deleted from the board, or the board was.',
    gone: 'The transcript no longer has this message, so there is nothing to jump to. The saved text above is all that is left.',
    not_reachable: 'The transcript is gone (the agent was removed), so there is nothing to jump to. The saved text above is all that is left.',
};
function verify(shown) {
    for (const it of shown) {
        if (it.reason === 'gone' || it.reason === 'not_reachable') {
            checks.set(uid(it), { state: 'gone', why: GONE_WHY[it.kind === 'board' ? 'board' : it.reason] });
        } else if (it.kind !== 'board' && !liveAgent(it) && !isCloud() && normServer(it.server) !== LOCAL_SERVER) {
            // An ended agent's transcript is in the History of the server that had it, which this hub cannot browse for another server: the item is kept, not opened.
            checks.set(uid(it), { state: 'noopen', why: `This agent has ended. Its history is on ${serverName(it.server)}${_mk0}` });
        } else {
            const prev = checks.get(uid(it));
            if (prev && prev.state === 'noopen') checks.delete(uid(it));
        }
    }
}

async function probe(it) {
    if (isCloud() && (!it || !nativeSavedSourceAllowed(it.server))) return null;
    if (it.kind === 'board') {
        const r = await serverFetch(it.server, `/api/board/${encodeURIComponent(it.ref)}/messages/all?id=${Number(it.key)}`);
        if (r.status === 404) return { state: 'gone', why: 'This message was deleted from the board, or the board was.' };
        return r.ok ? { state: 'board' } : null;
    }
    const live = liveAgent(it);
    // An ended agent's transcript is in the History of the server that had it, which this hub cannot browse for another server (Chats is this computer's): the item is kept, not opened.
    if (!live && !isCloud() && normServer(it.server) !== LOCAL_SERVER) return { state: 'noopen', why: `This agent has ended. Its history is on ${serverName(it.server)}${_mk0}` };
    const url = live ? `/api/sessions/live/${encodeURIComponent(live.name)}/chat?session_id=${encodeURIComponent(it.ref)}&agent_type=${encodeURIComponent(live.agent_type || it.agent_type || '')}&find_key=${encodeURIComponent(it.key)}`
        : `/api/sessions/history/${encodeURIComponent(it.ref)}?find_key=${encodeURIComponent(it.key)}`;
    const r = await serverFetch(live || isCloud() ? it.server : LOCAL_SERVER, url);
    if (r.status === 404) return { state: 'gone', why: 'The transcript is gone (the agent was removed), so there is nothing to jump to. The saved text above is all that is left.' };
    if (!r.ok) return null;
    const d = await r.json();
    if (!d.found) return { state: 'gone', why: 'The transcript no longer has this message, so there is nothing to jump to. The saved text above is all that is left.' };
    return { state: live ? 'live' : 'ended', index: d.index };
}

let _drawn = false; // the first answer has arrived: a later read keeps what is on screen until its answer comes
let _readError = ''; // why the last read failed, for the Inbox's Saved table (the dock says it in #saved-status)
async function refresh() {
    changedSince = false; // this read starts after every change so far
    if (!_drawn) { // the first read: the bar is already there and the table says it is loading, so nothing moves when the list arrives (#7431)
        syncBar(0);
        drawDock();
    }
    // The first completed answer must render as loaded, including an empty scope (#20876).
    try { await load(); _readError = ''; _drawn = true; render(); await _dockDrawn; } catch (e) { _readError = `Could not read the saved messages (${e.message}).`; drawDock(); $('saved-status').textContent = _readError; for (const fn of renderListeners) fn(); } // the loading line goes: the screen must not say it is loading and that it failed
}

/** On a phone the side panel is an overlay over the chat: it gives way so the jump is seen (the tab is where it was when it is opened again). */
function closeOverlay() { if (isPhoneLayout()) window.toggleAgenticPanel?.(false); }

function status(text) { $('saved-status').textContent = ''; requestAnimationFrame(() => { $('saved-status').textContent = text; }); }

let wired = false;
function wire() {
    if (wired) return;
    wired = true;
    // Another agent or team on screen while the list is open: the list is theirs.
    document.addEventListener('coral:route-changed', () => { if (savedShowing() && currentScope().key !== scope.key) { checks.clear(); refresh(); } });
}

/** The Saved tab was shown (by a click on it or a key): read the list again. */
let showing = null, showAgain = false;
let changedSince = false; // a message was saved or taken off after the read in flight began (coral:saved-changed): that read's answer is already out of date (#7955)
document.addEventListener('coral:saved-changed', () => { changedSince = true; });
export function showSaved() {
    if (showing) { if (changedSince) showAgain = true; return showing; } // the tab's switch and another opener can both ask at once: they share one read, unless the list changed since it began, then one more follows it
    placeUi(); // the right sidebar's Saved tab: the one list is there
    wire();
    checks.clear();
    status('');
    showing = (async () => { try { do { showAgain = false; await refresh(); } while (showAgain); } finally { showing = null; } })();
    return showing;
}

// ── Where the one list is shown (#4811, #7472) ───────────────────────
// The list (#saved-ui) is a single component and lives in the right sidebar's Saved tab (an agent's or a team's page keeps that, scoped). The dashboard's own Inbox no longer moves it: it draws the same
// list as a table of its own on the shared sidebar (inbox_sidebar.js), through the functions above, for the scope "all".
function placeUi() {
    const ui = $('saved-ui'), host = $('agentic-panel-saved');
    if (ui && host && ui.parentElement !== host) host.append(ui);
}
/** Whether the Inbox's Saved group (its table or a saved message's page) is what the centre shows. */
const inboxSavedShowing = () => { const t = $('group-table-view'); return !!t && t.style.display !== 'none' && t.dataset.group === 'hub-inbox:saved' || !!$('inbox-page')?.dataset.saved && !$('inbox-page').hidden; };

let _prevTab = 'agents'; // the nav tab the full-screen page was opened from: Escape returns there
const activeNavTab = () => document.querySelector('.top-nav-tab.active')?.dataset.arg || 'agents';

/** The dashboard's own Inbox was shown (switchNavTab('hub-inbox')): the Saved list is moved into it and read. */
let viewLoad = null, viewAgain = false;
function showSavedView() {
    if (viewLoad) { if (changedSince) viewAgain = true; return viewLoad; } // the nav tab's switch and another opener can both ask at once: one read, and one more after it when the list changed since it began (#7955)
    placeUi();
    wire();
    checks.clear();
    status('');
    viewLoad = (async () => { try { do { viewAgain = false; await refresh(); } while (viewAgain); } finally { viewLoad = null; } })();
    return viewLoad;
}

/** The Inbox at its Saved part, on any page where the scope is all. */
async function openSavedView() {
    if (savedViewShowing()) {
        const onSaved = inboxSavedShowing();
        if (!onSaved) await selectInboxTab('saved'); // the Inbox is open on another group: its Saved table is brought up
        $('group-table-view')?.querySelector('.dt-primary, .group-chip')?.focus();
        return;
    }
    dropJumpBar();
    _prevTab = activeNavTab() === 'hub-inbox' ? _prevTab : activeNavTab();
    wantAllScope(true); // the Inbox is everything's, whatever agent or team is behind it
    await rememberInboxGroup('saved'); // before the tab shows: the Inbox opens on Saved, not on the group it was last left on
    window.switchNavTab?.('hub-inbox');
    try { const read = showSavedView(); await selectInboxTab('saved'); await read; } finally { wantAllScope(false); } // the Inbox at its Saved group: the table is up at once and says it is loading (a phone waited for the read first and showed the list meanwhile)
    $('group-table-view')?.querySelector('.dt-primary, .group-chip')?.focus();
}

let _before = null; // {open, tab}: the dock as it was when Saved opened it
function dockOpen() {
    const dock = $('agentic-state');
    return !!dock && (isPhoneLayout() ? dock.classList.contains('mobile-panel-overlay') : !dock.classList.contains('collapsed'));
}
/** Close the sidebar Saved opened: the tab the agent's dock had is shown again if it was open, the sidebar is shut if it was not. The focus goes to the active top tab (the full-screen page) or the panel toggle (the sidebar). */
export function closeSaved({ focus = true } = {}) {
    if (savedViewShowing()) { // the full-screen page: back to the page it was opened from
        window.switchNavTab?.(_prevTab && _prevTab !== 'hub-inbox' ? _prevTab : 'agents');
        if (focus) document.querySelector('.top-nav-tab.active')?.focus();
        return true;
    }
    if (!savedShowing()) return false;
    const before = _before; _before = null;
    if (before && before.open && before.tab && before.tab !== 'saved') window.switchAgenticTab?.(before.tab, 'top');
    else window.toggleAgenticPanel?.(false);
    if (focus) $('panel-toggle-btn')?.focus();
    return true;
}

/** The right sidebar's Saved tab: the right sidebar of the page on screen open on its Saved tab (or the tab focused if it already is), the focus inside it. Every page has the
 *  sidebar and the tab (#4539), so nothing has to be selected first. */
export async function openSaved() {
    if (currentScope().kind === 'all' && !(isCloud() && nativeSaved())) return openSavedView(); // Hub native Saved is account-owned and lives in the shared dock
    dropJumpBar();
    // What the sidebar was before, so closing leaves an agent's own dock as it was: open on its tab, or shut.
    if (!savedShowing()) _before = { open: dockOpen(), tab: document.querySelector('#agentic-block-top .agentic-tab.active')?.dataset.tab || '' }; // opening it again (the toast's link) keeps what the dock was before the first open
    const btn = $('agentic-tab-saved');
    revealTab('saved'); // a hidden Saved tab is still what this button opens
    window.toggleAgenticPanel?.(true);
    window.switchAgenticTab?.('saved', 'top'); // refreshes through showSaved()
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the tab row scrolls sideways on a phone: the tab shown is in view
    tab = 'open';
    wire();
    await showSaved();
    ($('saved-table').querySelector('.group-chip, .dt-primary') || $('saved-bar').querySelector('input, button'))?.focus();
}

// ── The Inbox's Saved group (#7472) ──────────────────────────────────
// The dashboard's own Inbox draws this same list as a table on the shared sidebar (inbox_sidebar.js). It reads it through this small surface and changes it through the same functions the list's
// buttons use, so the Done a table row makes and the Done the right sidebar's list makes are one action, and the two lists never disagree.
const renderListeners = new Set();
let inboxBar = null; // the Filters and Sort bar in the Inbox's Display options: the search is the sidebar's own box, so this one has none (spec.noSearch)
/** fn() is called after every draw of the list. */
export function onSavedRender(fn) { renderListeners.add(fn); }
/** What the Inbox shows: the tab's items (Open or Done), both totals, the servers that did not answer, and whether a search or filter is on. */
export function savedView() {
    if (isCloud()) browserItems();
    const activeDown = isCloud() ? downByState[tab].map(d => ({ ...d })) : [...down];
    const cappedSources = isCloud() ? cappedSourcesFor(tab) : [];
    const personalNotice = personalInboxNotice('saved items');
    const versionBlocked = isCloud() ? personalInboxSources().filter(s => personalInboxAllowed(s.id) && !nativeSavedSourceAllowed(s.id)) : [];
    const openIncomplete = isCloud() && (downByState.open.length > 0 || cappedSourcesFor('open').length > 0 || !!personalNotice || versionBlocked.length > 0);
    return { notice: [personalNotice, ...activeDown.map(s => s.update && `${s.update}.`).filter(Boolean), ...versionBlocked.map(s => `Saved on ${s.label || s.id} requires Coral 2.0.62 or newer; its version is older or unknown.`)].filter(Boolean).join(' '), capped: isCloud() && cappedSources.length > 0, cappedSources, openIncomplete, browserOnly: isCloud(), readOnly: isCloud() && !savedRouteOpen('done') && !savedRouteOpen('remove'), loading: !_drawn && !_readError, error: _readError, scoped: scope.kind === 'all' ? '' : scopeEmpty(scope, tab), tab, totals: { ...totals }, shown: items.filter(i => (tab === 'done') === !!i.done_at), down: activeDown, filtered: savedFiltered(filters), query: filters.q || '' }; // readOnly: through the Hub, only while it opens no Saved write (task #26099)
}
/** One item's facts for a row or a page: its words, and what it can do. */
export function savedItemFacts(it) {
    const c = chipFor(it), chk = checks.get(uid(it));
    return { id: uid(it), server: it.server, title: srcLabel(it), snippet: it.snippet || '', snip: rowSnippet(it), saved: ago(it.saved_at), said: it.said_at ? when(it.said_at) : '', done: !!it.done_at,
        state: chk && chk.state === 'gone' ? 'Gone' : it.done_at ? 'Done' : 'Open', gone: !!(chk && chk.state === 'gone'), noopen: !!(chk && chk.state === 'noopen'), why: chk ? chk.why || '' : '',
        serverName: multi ? serverName(it.server) : '', team: String(it.team || ''), author: String(it.author || ''), which: whichOne(it), open: openLabel(it), chip: c.text, kind: it.kind };
}
export const findSavedItem = id => items.find(i => uid(i) === id) || null;
export function setSavedTab(t) { tab = t === 'done' ? 'done' : 'open'; render(); }
/** The sidebar's search: the server matches, so it covers every saved message, not only the ones shown. */
export function setSavedQuery(q) {
    const next = cleanSaved({ ...filters, q });
    if (JSON.stringify(next) === JSON.stringify(filters)) return Promise.resolve();
    setFilters(next);
    return refilterOrRefresh();
}
/** Read the list now (the Inbox's Saved group was opened), for the scope the Inbox is (everything). */
let pendingLoad = null;
export function loadSaved() {
    if (pendingLoad) return pendingLoad;
    checks.clear(); wire();
    const request = refresh();
    pendingLoad = request;
    request.finally(() => { if (pendingLoad === request) pendingLoad = null; });
    return request;
}
export function savedInventoryChanged() {
    if (!isCloud()) return;
    ++loadSeq; pendingLoad = null; sourceItems = sourceItems.filter(i => nativeSavedSourceAllowed(i.server));
    for (const id of [...sourceMeta.keys()]) if (!nativeSavedSourceAllowed(id)) sourceMeta.delete(id);
    downByState = {
        open: downByState.open.filter(d => nativeSavedSourceAllowed(d.id)),
        done: downByState.done.filter(d => nativeSavedSourceAllowed(d.id)),
    };
    recomputeCloudSummary();
    if (_drawn) render();
}
/** Done or Reopen, Remove, Open: the same actions as the list's buttons (their focus and announcements are the list's own, which the Inbox does not show). */
export async function savedSetDone(it, done, { undo = false } = {}) {
    if (!savedRouteOpen('done')) return false;
    const node = document.querySelector(`.sl-row[data-key="${CSS.escape(`msg:${uid(it)}`)}"]`);
    const name = String(it.title || it.snippet || 'saved message').slice(0, 80);
    const feedback = beginInboxAction(node, `${done ? 'Marking done' : 'Reopening'}: ${name}…`);
    try {
        await apiFetch(`/api/saved/${it.id}`, { server: it.server, method: 'PATCH', json: { done } });
        ++loadSeq; // an older read must not overwrite the accepted edit
        const wasDone = !!it.done_at, next = { ...it, done_at: done ? new Date().toISOString() : null };
        const update = rows => rows.map(row => row.id === it.id && normServer(row.server) === normServer(it.server) ? next : row);
        items = update(items); sourceItems = update(sourceItems);
        if (wasDone !== done) {
            totals.open = Math.max(0, totals.open + (done ? -1 : 1));
            totals.done = Math.max(0, totals.done + (done ? 1 : -1));
            const m = sourceMeta.get(it.server);
            if (m) { m.open = Math.max(0, m.open + (done ? -1 : 1)); m.done = Math.max(0, m.done + (done ? 1 : -1)); }
        }
        if (isCloud()) browserItems();
        if (scope.kind === 'all') setSavedCount(totals.open);
        setScopedCount(totals.open); render(); savedChanged(); feedback.done();
        if (!undo) (await importOnce('./needs_toast.js')).needsToast(`${done ? 'Marked done' : 'Reopened'}: ${name}`, false, undefined, { action: { label: 'Undo', onClick: () => savedSetDone(next, wasDone, { undo: true }) } });
        return true;
    } catch (error) { feedback.fail(error); showToast(error.message, true); return false; }
}

export async function savedRemove(it) {
    if (!savedRouteOpen('remove')) return false; // keep this guard even when a stale caller retains an item action
    const r = await serverFetch(it.server, `/api/saved/${it.id}`, { method: 'DELETE' });
    if (!r.ok && r.status !== 404) { showToast('Could not remove the saved message', true); return false; }
    await refresh();
    savedChanged();
    return true;
}
export function savedOpen(it) { if (isCloud() && (!it || !nativeSavedSourceAllowed(it.server))) return false; return openSavedLink(it); }
/** The Inbox's Saved page toolbar (#8602) works on the same filters as the sidebar's Display options: what they are now, a change (cleaned, and the list read again), the spec of the page's bar, and the options that follow the data. */
export const savedFiltersNow = () => ({ ...filters });
export function setSavedFilters(next) { setFilters(cleanSaved(next)); return refilterOrRefresh(); }
export const savedPageSpec = () => ({
    ...savedSpec(), idp: 'inbox-saved', placeholder: 'Search saved items', searchLabel: 'Search saved', // the page's list holds files and messages (the Saved mock): the phone's top bar says these words too
    fields: [
        { type: 'select', key: 'kind', id: 'inbox-saved-kind', label: 'Type', values: KINDS, labels: KIND_LABEL, any: 'Any type' },
        { type: 'select', key: 'team', id: 'inbox-saved-team', label: 'Team', values: [], labels: {}, any: 'Any team' },
        { type: 'select', key: 'conv', id: 'inbox-saved-conv', label: 'From', values: [], labels: {}, any: 'Any conversation' },
        { type: 'date', key: 'from', id: 'inbox-saved-from', label: 'Saved since' },
    ],
});
export function savedPageOptions() {
    const refs = [...convTitles.keys()].sort((a, b) => convLabel(a).localeCompare(convLabel(b)));
    if (filters.conv && !refs.includes(filters.conv)) refs.push(filters.conv);
    const teams = [...new Set(items.map(teamKeyOf).filter(Boolean))].sort((a, b) => teamLabel(a).localeCompare(teamLabel(b)));
    if (filters.team && !teams.includes(filters.team)) teams.push(filters.team);
    const teamWords = Object.fromEntries(teams.map(k => [k, teamLabel(k)])); // with the computer when a hub has more than one (#8839)
    setTeamNames(new Map(Object.entries(teamWords)));
    return { conv: { values: refs, labels: Object.fromEntries(refs.map(r => [r, convLabel(r)])) }, team: { values: teams, labels: teamWords } };
}
/** The bar for the Inbox's Display options (Filters and Sort; no search), built once into `host`. */
export function mountInboxSavedBar(host) {
    if (inboxBar || !host) return;
    inboxBar = buildListBar({ ...savedSpec(), idp: 'svi', noSearch: true }, next => { setFilters(cleanSaved({ ...next, q: filters.q })); refresh(); });
    host.append(inboxBar.node); importOnce('./team_picker.js').then(m => m.enhanceTeamSelects(inboxBar.node)); // the one team picker (task #26578)
    syncOneBar(inboxBar, savedView().shown.length);
}

// ── The jump ──────────────────────────────────────────────────────────

/** A slim bar above the conversation after a jump: where you are, and a way back to the list. */
let _jumpFrom = 'sidebar'; // where the last jump started: the full-screen page ('view') or the right sidebar's list
function dropJumpBar() { document.getElementById('saved-jumpbar')?.remove(); }
function showJumpBar(container) {
    dropJumpBar();
    if (!container || !container.parentElement) return;
    const bar = document.createElement('div');
    bar.id = 'saved-jumpbar';
    bar.className = 'jumpbar';
    bar.setAttribute('role', 'status');
    const t = document.createElement('span'); t.textContent = 'Jumped to a saved message.';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'btn btn-small'; back.textContent = 'Back to Saved';
    back.addEventListener('click', () => { dropJumpBar(); if (_jumpFrom === 'view') openSavedView(); else openSaved(); }); // back to the list the jump started from
    const x = document.createElement('button'); x.type = 'button'; x.className = 'btn btn-small'; x.setAttribute('aria-label', 'Dismiss'); x.textContent = '×';
    x.addEventListener('click', dropJumpBar);
    bar.append(t, back, x);
    container.parentElement.insertBefore(bar, container);
    setTimeout(() => { if (bar.isConnected) bar.remove(); }, 60000);
}

/** The message the jump landed on carries the "Saved" tag (and the search-target outline the other jumps use). */
function tagTarget(el) {
    for (const old of document.querySelectorAll('.saved-jump')) old.classList.remove('saved-jump');
    el.classList.add('saved-jump');
}

/** The jump a link makes (#4596, saved_link.js): the same as the Saved tab's Open. A message that is gone says so in a toast, and the Saved tab is the place to see what is left of it. */
export async function openSavedLink(it) {
    if (isCloud() && (!it || !nativeSavedSourceAllowed(it.server))) return false;
    let found = null;
    try {
        found = await probe(it);
        if (found && found.state === 'gone') { showToast(found.why, true); return false; }
        if (found && found.state === 'noopen') { showToast(found.why, true); return false; }
    } catch (e) {
        showToast(`Could not open the saved message: ${e.message}`, true);
        return false;
    }
    await openItem(it, found);
    return true;
}

async function openItem(it, probed) {
    if (isCloud() && (!it || !nativeSavedSourceAllowed(it.server))) return;
    _jumpFrom = savedViewShowing() ? 'view' : 'sidebar';
    try {
        const found = probed !== undefined ? probed : await probe(it);
        if (found && found.state === 'gone') { checks.set(uid(it), found); render(); return; }
        const leave = tab => { if (savedViewShowing()) window.switchNavTab?.(tab); }; // from the full-screen page: the tab of where the item is, so the page is left (and the list goes back to the sidebar)
        if (it.kind === 'board') {
            closeOverlay();
            leave('board');
            window.selectBoardProject(identityKey(it.server, it.ref), Number(it.key));
            // the board marks and focuses the message when it is drawn; the tag and the bar follow
            for (let i = 0; i < 100; i++) {
                const t = document.querySelector(`#mb-messages [data-message-id="${CSS.escape(it.key)}"].chat-search-target`);
                if (t) { tagTarget(t); showJumpBar($('mb-messages')); break; }
                await new Promise(r => setTimeout(r, 100));
            }
            return;
        }
        const live = liveAgent(it);
        const index = found ? found.index : 0;
        closeOverlay();
        if (live) {
            leave('agents');
            await window.selectLiveSession(live.name, live.agent_type, live.session_id, normServer(sessionServer(live)));
            if (effectiveLiveViewMode() !== 'chat') setLiveViewMode('chat');
            if (!(await jumpToLiveMessage(it.key, index))) { showToast('That message could not be found any more', true); return; }
            const t = document.querySelector(`#live-history-messages [data-msg-key="${CSS.escape(it.key)}"]`);
            if (t) tagTarget(t);
            showJumpBar($('live-history-messages'));
        } else {
            if (isCloud()) {
                const { setHistorySource } = await importOnce('./history_source.js');
                if (!setHistorySource(it.server)) { showToast('Could not open the saved message: computer is not available', true); return; }
                leave('history');
                setHistorySource(it.server);
                await window.selectHistorySession(it.ref, { message_index: index }, { session_id: it.ref, server: it.server, title: it.title || it.ref, agent_type: it.agent_type || '' });
            } else {
                leave('history');
                await window.selectHistorySession(it.ref, { message_index: index });
            }
            for (let i = 0; i < 100; i++) {
                const t = document.querySelector(`#history-messages [data-msg-key="${CSS.escape(it.key)}"]`);
                if (t && document.querySelector('#history-messages .chat-search-target')) { tagTarget(document.querySelector('#history-messages .chat-search-target')); showJumpBar($('history-messages')); break; }
                await new Promise(r => setTimeout(r, 100));
            }
        }
    } catch (e) {
        showToast(`Could not open the saved message: ${e.message}`, true);
    }
}
