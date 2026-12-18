import { setText } from './dom_write.js';
import { onArtifactsRev } from './artifacts_feed.js';
import { readInboxArtifacts, artifactsOwnerOnlyEverywhere, inboxArtifactsUnchanged } from './inbox_servers.js';
import { teamLabel } from './server_status.js';
import { pollEvery } from './overload.js';
/* The Inbox's Artifacts folder (Goal #62): every file the agents of every team made, in one list, as the team page's Artifacts tab draws it (team_artifacts_page.js, its search, Filters and
 * table) with a Team filter and column, and the document in a pane on the page's right: a click on a row opens it there and the list stays. The server merges the teams (GET /api/team-artifacts);
 * this file is the folder: its count for the sidebar, its page, and the search the sidebar's box feeds. Lazy: inbox_sidebar.js imports it. */
import { importOnce } from './import_once.js';
import { el } from './dom_el.js';
import { refreshGroupTable } from './sidebar_groups.js';
let DT, IT, PH, inboxBarSpec, list = null, pageLoading = null, pageError = false;
function ensurePage() {
    if (list || pageLoading || pageError) return;
    pageLoading = Promise.all([importOnce('./data_table.js'), importOnce('./team_artifacts_page.js'), importOnce('./team_artifact_bar.js'), importOnce('./inbox_toolbar.js'), importOnce('./page_header.js'), importOnce('./inbox_artifacts_table.js')]).then(([dt, page, bar, it, ph, rows]) => {
        DT = dt; IT = it; PH = ph; inboxBarSpec = bar.inboxBarSpec; list = page.createArtifactsList({ inbox: true, inboxTable: rows.artifactsTable });
        refreshGroupTable('hub-inbox');
    }).catch(() => { pageLoading = null; pageError = true; refreshGroupTable('hub-inbox'); });
}

const KEY = '@inbox'; // the key the folder keeps its filters under, beside the teams' own (the team page's showArtifacts takes it as its project)
let count = null; // every artifact of every team (the unfiltered total), or null until the first answer
let countAt = 0;  // when it was read or last told by the list; a screen switch does not ask again within COUNT_FRESH_MS (#9251: every Inbox screen re-asked a count-sized read, 36 to 74 ms)
let counting = null; // the read in flight: a second ask waits for it
const COUNT_FRESH_MS = 30000;
let onCount = () => {};

/** The folder's count in the sidebar: what the teams hold before any filter. */
export const artifactCount = () => count;

/** Whether every online computer refused with owner_only (the Hub's answer to a grantee): the Hub-served Inbox then has no Artifacts folder, and no error is shown. One computer that allows it keeps the folder (#11071). */
export const artifactsOwnerOnly = () => artifactsOwnerOnlyEverywhere();

/** Read the count without drawing the page (the Inbox was opened): a request for one row, at most one in 30 seconds and one at a time. The Artifacts list tells the
 *  folder its own count whenever it reads (hooks below), which is the "refreshed on change". */
let countSnapshot = null;
onArtifactsRev(() => { countAt = 0; if (count !== null) refreshArtifactCount(); }); // a file arrived or changed: the sidebar's count is read again now, not at the next screen switch (#15176: 'Artifacts 0' with a README in review)
export function refreshArtifactCount(done) {
    if (done) onCount = done;
    if (count !== null && Date.now() - countAt < COUNT_FRESH_MS) return counting || Promise.resolve();
    if (counting) return counting;
    counting = (async () => {
        try {
            if (count !== null && await inboxArtifactsUnchanged(countSnapshot)) { countAt = Date.now(); return; }
            const hidden = artifactsOwnerOnly();
            const d = await readInboxArtifacts(new URLSearchParams({limit:'1', versions:'newest'}));
            if (d.waiting) return; // the list of computers has not loaded: nothing was read
            countSnapshot = d.artifact_revisions || null;
            countAt = Date.now();
            let changed = hidden !== artifactsOwnerOnly(); // the folder went (every computer refused)
            const lower = d.expected > d.answered && count !== null && d.all < count; // some computers did not answer: a sum of the others does not take the count down (#12672); the list says which are missing
            if (Number.isSafeInteger(d.all) && d.all !== count && !lower) { count = d.all; changed = true; }
            if (changed) onCount();
        } catch { /* the count stays as it was */ }
    })().finally(() => { counting = null; });
    return counting;
}

// A slow safety read of the count, while the page is shown: the revision feed does not always carry a file an agent just shared (#15176: 'Artifacts 0' with a README in review); one /status per computer when nothing moved.
// Every 60 s, was 20 s (task #24605, goal #376: an idle page asks little); the feed still brings a change as it happens.
pollEvery(() => { if (count === null) return; countAt = 0; refreshArtifactCount(); }, 60000);

/** How many files match a search, every team's (Needs you's empty result says where its words are, task #23300): one row read, the server's total; null when it could not be read. */
export async function artifactMatches(q) {
    const d = await readInboxArtifacts(new URLSearchParams({ limit: '1', versions: 'newest', q: String(q || '').trim() }));
    return d.waiting || !Number.isSafeInteger(d.total) ? null : d.total;
}

let pendingQuery = null; // a search given before the page was drawn (Needs you's "2 in Artifacts"): the page takes it when it is
/** The search of the sidebar's box: it is the folder's search too (the page's own search box shows the same text). */
export function setArtifactSearch(text) {
    if (!pageHost || !pageHost.isConnected || !list) { pendingQuery = String(text || '').trim(); return; }
    const f = list.filters(), q = String(text || '').trim();
    if (f.q !== q) list.setFilters({ ...f, q });
}

let pageHost = null;
let shownCount = null;
// The list's first rows on this page (task #27259): the Inbox holds the other folders' counts until then, so their reads do not take the main thread and the request lanes before Artifacts paints.
let listDrawn = false;
const drawnWaiters = [];
/** Resolves once the Artifacts list has drawn its first rows, or after ms. */
export const whenListDrawn = ms => listDrawn ? Promise.resolve() : new Promise(done => { drawnWaiters.push(done); setTimeout(done, ms); });
const hooks = () => ({ onShown: (shown, total, more) => { if (!listDrawn) { listDrawn = true; drawnWaiters.splice(0).forEach(done => done()); } shownCount = `${shown}${more ? '+' : ''} shown${Number.isFinite(total) && total !== shown ? ` of ${total}` : ''}`; const c = document.querySelector('#group-table-view .inbox-folder-head .session-group-count'); setText(c, shownCount); }, detailHost: pageHost && pageHost.querySelector('.inbox-detail-pane'), onCount: n => { count = n; countAt = Date.now(); onCount(); const head = document.querySelector('#group-table-view .inbox-folder-head'); if (head) { let c = head.querySelector('.session-group-count'); if (!c) { c = document.createElement('span'); c.className = 'session-group-count'; head.append(c); } setText(c, shownCount || String(n)); head.dataset.words = `Artifacts|${shownCount || n}`; } } }); // the head's count follows the list's answer, drawn the first time it comes

let folderBar = null;
/** The folder's toolbar (the shared one every Inbox folder has): the search, the Filters icon beside it (Team, Type, Origin, Uploaded by, Kept only, dates, Sort), the chips of what is on. The list uses this bar as its own. */
export function artifactsToolbar(redraw) {
    if (!list) { ensurePage(); return null; }
    if (!folderBar) {
        folderBar = IT.folderToolbar(inboxBarSpec(), next => list.setFilters(next));
        list.useBar(folderBar.bar, KEY);
    }
    // The bar is one node that is updated where it is: its pills, its team choices and its names follow the data by drawing into it again, so a count that arrives needs no more than that and the folder list
    // (the sidebar's `redraw`): the rows on screen are not built again (#11692: they were, because the counts were part of the signature that tells the page to rebuild, and a click between the empty list and the new one hit nothing).
    const paint = () => {
        const teams = list.teams(), pills = list.reviewPills();
        const node = folderBar.draw({ filters: list.filters(), counts: list.barCounts(), pills, options: { team: { values: teams.map(t => t.board_id), labels: Object.fromEntries(teams.map(t => [t.board_id, `${teamLabel(t.board_id, t.team)} (${t.all})`])) } } });
        folderBar.bar.names(list.names());
        const row = node.querySelector('.list-bar-search-row');
        if (!row.querySelector(':scope > .page-header-actions')) PH.pageHeader(row, { idp: 'inbox-artifacts' }); // no primary action to replace on refresh
        return node;
    };
    if (redraw) onCount = () => { paint(); redraw(); };
    queueMicrotask(() => list.syncCalendar()); // once the folder under the bar is drawn: the Calendar's month goes back beside it (task #25813) // the list tells the folder when it has read (its count, its teams, its names)
    // The signature does not name the filters: the list reads and draws its own rows when they change (setFilters). With them in it, the first Inbox redraw after a search (a count, a save) saw a
    // new signature and built the folder page again, which dropped its loaded second page, its scroll place and the focused Open button (task #25430).
    return { node: paint(), signature: 'artifacts-bar' };
}

/** The folder's page for the group table: the list and the detail pane; its title and count are the first thing of the toolbar's row (folderHead), like every folder's (#15834). */
export function artifactsSpec() {
    if (!list) {
        ensurePage();
        return { title: 'Artifacts', rows: [], signature: 'artifacts-loading-' + pageError, node: () => {
            const node = el('div', 'empty-state'), status = el('p', 'goals-note team-count-line', pageError ? 'Artifacts could not be loaded.' : 'Loading artifacts…'); status.setAttribute('role', pageError ? 'alert' : 'status'); node.append(status);
            if (pageError) { const retry = el('button', 'btn', 'Retry'); retry.type = 'button'; retry.addEventListener('click', () => { pageError = false; ensurePage(); refreshGroupTable('hub-inbox'); }); node.append(retry); }
            return node;
        } };
    }
    return { title: 'Artifacts', noun: ['artifact', 'artifacts'], get count() { return shownCount || count; }, rows: [], signature: 'artifacts', node: () => {
        const row = DT.el('div', 'inbox-artifacts-row');
        const main = DT.el('div', 'inbox-artifacts-main');
        const body = DT.el('div', 'inbox-artifacts-list team-panel'); // the team page's list rules (its bar, its table) apply by .team-panel
        const pane = DT.el('aside', 'pane pane-aside detail-pane inbox-detail-pane'); pane.setAttribute('aria-label', 'Details'); pane.hidden = true;
        main.append(body); row.append(main, pane);
        pageHost = row;
        // the pane is the folder's right sidebar: as tall as the view and reaching up to its top edge (sticky, so the page scrolls under it), and the search row ends where it begins. Its height, its offset and its
        // width are set on the row and the view, and kept when the window, the view or the pane's width changes (#8925)
        const fit = () => {
            const view = row.closest('.group-table-view'); if (!view) return;
            const open = !pane.hidden;
            row.style.setProperty('--pane-h', `${view.clientHeight}px`);
            row.style.setProperty('--pane-top', open ? `${Math.max(0, Math.round(row.getBoundingClientRect().top - view.getBoundingClientRect().top + view.scrollTop))}px` : '0px');
            view.style.setProperty('--pane-w', open ? `${pane.offsetWidth}px` : '0px');
        };
        requestAnimationFrame(() => { fit(); const view = row.closest('.group-table-view'); if (view && typeof ResizeObserver === 'function') { const ro = new ResizeObserver(fit); ro.observe(view); ro.observe(pane); const bar = view.querySelector(':scope > .inbox-folder-toolbar'); if (bar) ro.observe(bar); } }); // the search row narrows when the pane opens and its controls may wrap onto a second line: the row moves down, the pane's pull-up follows (task #24276)
        list.showArtifacts(body, KEY, hooks());
        if (pendingQuery !== null) { const q = pendingQuery; pendingQuery = null; const f = list.filters(); if (f.q !== q) list.setFilters({ ...f, q }); }
        return row;
    } };
}
