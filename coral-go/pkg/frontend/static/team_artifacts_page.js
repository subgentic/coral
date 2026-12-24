const { artifactFooterShare } = await importOnce('./artifact_sharing.js');
const { artifactThumbnail, thumbnailPath } = await importOnce('./artifact_thumbnail.js');
const { keepPlace, letGo } = await importOnce('./keep_place.js'); // the reader's place across a redraw (task #26990)
import { reasonOf } from './request_json.js';
import { artifactRevision, artifactsUnchanged, onArtifactsRev } from './artifacts_feed.js';
import { serverColumns, serverOf, serverLabel, multipleServers, readInboxArtifacts, inboxArtifactsUnchanged, inboxSources, ownerOnlyAt } from './inbox_servers.js';
import { fetchSkewed } from './query_skew.js';
import { teamLabel } from './server_status.js';
import { state } from './state.js';
import { isPhoneLayout } from './phone_layout.js';
/* The team page's Artifacts tab (#7453): the team's artifacts as a table (Name, Type, Size, Task, Created) under the search, Filters and Sort bar the old tab had, and the document in the detail pane. The name opens the pane: the preview, every detail the old
 * row's (i) showed, and the actions pinned under it (Open, Download, Copy link, Keep, Delete). The server does the matching: a search covers every artifact, not the loaded page (team_artifact_filters.js is the query). Everything drawn is built with the DOM and
 * textContent: names, task titles and the words about where a file came from are written by agents and other computers. Lazy: team_page.js imports it. */
import { boardFetch, serverFetch, serverUrl, isCloud, splitKey, keyLabel, hasBoardLabel, isBoardAnswer, isBoardAnswerPending, onBoardLabelsChanged, LOCAL_SERVER } from './server_base.js';
import { whenText } from './when_text.js';
import { pollEvery } from './overload.js';
import { importOnce, loadedModule } from './import_once.js';
const { numbered } = await importOnce('./goal_task_words.js');
const { fileContext } = await importOnce('./artifact_file_context.js');
import { nameSpan } from './agent_live.js';
import { markHidden } from './visible_marks.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_artifact_badge.css'); // the badges' rules load with the page, not at start (#17746)
await loadStyles('phone_lists.css');
await loadStyles('team_artifact_layout.css'); // the phone form of a team list (#12230); not at start (page_weight)
import { browserLocal } from './safe_storage.js';
const { renderArtifact } = await importOnce('./artifact_preview.js');
import { copyText, showToast, fileIdOf, versionLineOf } from './utils.js';
/** An agent's file with no team says whose it is where the Team column would say "No team" (#10797): the name comes from the live list, and "No team" stays when the agent is not in it. */
const soloName = item => { if (item.team !== 'No team' && item.team !== 'Not on a team') return ''; const a = item.session_id && (state.liveSessions || []).find(s => s.session_id === item.session_id); return markHidden(String(a ? (a.display_name || a.name) : item.produced_by || ''), { strict: true }).trim(); }; // a single agent's file names the agent (its live name, else who sent it), not 'Not on a team' (#18157); an agent-chosen name has what hides or reorders it written out (markHidden strict), as the Producer fact's does
// A row can carry an old board id as its team; prefer the resolved display name.
const teamNameOf = item => soloName(item) || (hasBoardLabel(item.board_id) ? keyLabel(item.board_id) : item.team || keyLabel(item.board_id));
const placeOf = item => soloName(item) || teamLabel(item.board_id, teamNameOf(item));
const DT = await importOnce('./data_table.js');
const { artifactTable, serverArtifactSort, tableSortOf } = await importOnce('./artifact_table.js');
const { heldChecker } = await importOnce('./artifact_held.js');
const { starControl } = await importOnce('./artifact_star.js');
const SORT_PARAM = 'so' + 'rt'; // the query word, spelled in two parts: the icon-name lint reads that quoted word as an icon name
const Toolbar = await importOnce('./team_toolbar.js');
const { el } = DT; // lazy modules load the others they need through importOnce, so a failed load is retried
const { openDetailPane, closeDetailPane, detailKey, detailUnavailable } = await importOnce('./detail_pane.js');
const { buildBar } = await importOnce('./team_artifact_bar.js');
const CB = await importOnce('./calendar_button.js'); // the Calendar beside Filters (task #25813)

/** The Calendar's dots for the Inbox's Artifacts (task #25813): each computer's files per day of a month (the same query with calendar and tz, without the page), summed as { days }. A computer that does not answer adds none. */
async function readInboxArtifactDays(params, filters = {}) {
    const team = filters.team ? splitKey(filters.team) : null, days = {};
    const sources = inboxSources().filter(id => (!multipleServers() || !filters.server || filters.server === id) && (!team || team.server === id) && !ownerOnlyAt(id));
    await Promise.allSettled(sources.map(async server => {
        const query = new URLSearchParams(params); if (team) query.set('team', team.name);
        const { response } = await fetchSkewed(server, '/api/team-artifacts', query);
        if (!response.ok) return;
        const d = await response.json();
        for (const [k, n] of Object.entries((d && d.days) || {})) days[k] = (days[k] || 0) + (Number(n) || 0);
    }));
    return { days };
}
const { loadFilters, saveFilters, toParams, isFiltered, noteChoices, forgetChoices, TAG_KEY, EMPTY, INBOX } = await importOnce('./team_artifact_filters.js');
const { loadPanelOpen, savePanelOpen, buildMoreMenu } = await importOnce('./list_bar.js');
const { isOwnerLabelRefusal, OWNER_LABEL_TEXT } = await importOnce('./owner_label.js');
const { readersAllowed, readersBlock } = await importOnce('./artifact_readers.js');
const { privateBlock } = await importOnce('./artifact_private.js'); // the owner's Private switch, beside it (#11457)
const { HEX_RE, managedHex, itemKey: artifactKey, isUnverified, readableName, sizeText, typeText, createdText, taskText, linkOfItem, renderText, orderByGroup, groupHead, uploaderText, isOperatorUpload } = await importOnce('./artifact_item.js');

const Tags = await importOnce('./artifact_tags.js');
const { REVIEW, STARTER } = await importOnce('./artifact_tag_rules.js');
const SAVED = 'saved';
const IGNORED = 'ignored'; // the tag Dismiss on a review row puts on a file (the review route's own word)
// Paste into an agent's chat when it does not know how to publish an artifact.
const AGENT_ARTIFACT_PROMPT = `To publish an artifact in Coral (so it shows in the Artifacts tab): run coral-agent artifact upload <file> (prints JSON whose "uri" is the coral://artifacts/<digest> reference).
It appears in the Artifacts tab right away. A team agent's upload also appears in Team Artifacts.
Local paths like /tmp/<file> are not reachable by the user, so always upload. Full docs: artifacts.md in the Coral agent docs.`;

/** One artifacts list with its own state: the team page's Artifacts tab and an agent's (createArtifactsList()), or the Inbox's Artifacts folder across every team (createArtifactsList({ inbox: true })). */
const { artifactsTable: rowsAdapter } = await importOnce('./inbox_artifacts_table.js');
export function createArtifactsList({ inbox = false, inboxTable = null, goalId = 0 } = {}) { // goalId: a goal's own page (task #23709): this team list pinned to that goal's files, with no Goal filter or column, grouped by task
    const rowsFor = () => inboxTable || (!inbox && !model.scope ? rowsAdapter : null); // a team's list, like the Inbox's, is the shared row table (team page part E); an agent's tab keeps its own table
    const mountSelection = (row, node) => { Toolbar.mountSelection(row, node); if (rowsFor()) row?.classList.remove('tb-low'); }; // this adapter replaces controls instead of adding a second action row
    let artifactState = DT.tableState();
    const itemKey = item => inbox && serverOf(item) !== LOCAL_SERVER ? `${serverOf(item)}:${artifactKey(item)}` : artifactKey(item);
    // the filters: the team page's (and an agent's), or the Inbox's, which add the team
    const F = inbox ? { EMPTY: INBOX.EMPTY, load: k => INBOX.load(k, browserLocal), save: (k, v) => INBOX.save(k, v, browserLocal), isFiltered: INBOX.isFiltered }
        : { EMPTY, load: k => loadFilters(k, browserLocal), save: (k, v) => saveFilters(k, v, browserLocal), isFiltered };
    const linkOf = (item) => linkOfItem(item, { server: inbox ? serverOf(item) : server(), project: inbox ? item.board_id : model.project }); // where the bytes are, for the list this page shows

    const PAGE = 50; // a computer answers at most 50 a request (#13161)
    const model = { project: '', scope: null, key: '', loaded: false, items: [], hasMore: false, cursor: '', counts: null, truncated: false, loading: false, error: '', loadingMore: false, filters: { ...F.EMPTY }, kept: new Set(), tagCounts: {}, gen: 0, controller: null, teams: [] };
    let loadedToken = null, loadedKey = '', loadedSnapshot = null, refreshNeeded = false, localRefresh = false, latestSavedEdit = null;
    const stopRev = onArtifactsRev((team, rev, reconnect, mutation) => {
        if (team !== null && !inbox && team !== model.project) return;
        localRefresh ||= !!mutation;
        if (mutation && typeof mutation === 'object' && HEX_RE.test(mutation.previous) && HEX_RE.test(mutation.digest)) latestSavedEdit = mutation;
        if (reconnect) { loadedToken = null; loadedSnapshot = null; }
        refreshNeeded = true;
        refreshQuiet();
    });
    let root = null, hooks = {}, bar = null, barKey = '';
    let pendingBoard = null, labelTimer = null, retryLabels = false;
    function clearPendingBoard() { clearTimeout(labelTimer); labelTimer = null; pendingBoard = null; }
    onBoardLabelsChanged(() => {
        if (!pendingBoard || isBoardAnswerPending(model.project, pendingBoard.answered)) return;
        const options = pendingBoard.options;
        clearPendingBoard();
        loadArtifacts(options); // a cold /team/<name>/artifacts answer can be checked now; keep the scope check on the new read
    });
    const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
    const say = (t) => { const s = root && root.querySelector('.team-artifacts-status-live'); if (s) { s.textContent = ''; s.textContent = t; } };


    /** The computer the list is about: an agent's own (its session's), else the team's. */
    const server = () => (inbox ? LOCAL_SERVER : model.scope ? model.scope.server : splitKey(model.project).server); // the Inbox's list is this computer's teams


    // What a row says about where it came from, and whether Coral checked the link (#4396); the words are the server's display text, never markup.
    function originBadge(item) {
        if (isUnverified(item)) return 'Link not verified';
        if (item.provenance === 'received' && item.source !== 'received') return 'Received file';
        if (item.source === 'shared') return `Sent to ${item.shared_to || 'another team'}`;
        if (item.source === 'received') return `From ${item.received_from || 'another computer'}`;
        return '';
    }



    // ── what is kept and what is deleted ─────────────────────────────────────

    // Keep and Delete act on this computer's store: only for a team of this computer (a linked computer's artifact is its own, and the same route here would reach our copy of the same bytes, or none), and not through the Hub or in the pop-out (Security, #7520).
    const local = () => !isCloud() && !document.body.classList.contains('popout-mode') && server() === LOCAL_SERVER && (!inbox || model.items.every(item => serverOf(item) === LOCAL_SERVER));
    async function loadKept() {
        if (!local()) return new Set();
        try { const r = await fetch('/api/system/artifact-store/kept'); return new Set(r.ok ? (await r.json()).kept || [] : []); } catch { return new Set(); }
    }
    const deletions = typeof BroadcastChannel === 'function' ? new BroadcastChannel('coral-artifact-deletions') : null; // other tabs of this dashboard drop a row deleted here
    deletions?.addEventListener('message', (e) => { // the message names the server it was about (the old tab's names none: this computer)
        const d = e.data, hex = typeof d === 'string' ? d : d && d.hex, origin = typeof d === 'string' ? LOCAL_SERVER : d && d.server;
        if (HEX_RE.test(String(hex)) && origin === server()) forget(hex);
    });
    function forget(hex) {
        model.items = model.items.filter(it => managedHex(it) !== hex || (inbox && serverOf(it) !== LOCAL_SERVER));
        detailUnavailable(hex);
        draw();
    }

    const isOn = b => (b.getAttribute('role') === 'menuitemcheckbox' ? b.getAttribute('aria-checked') : b.getAttribute('aria-pressed')) === 'true'; // a toggle is a pressed button, or a checked item in the More menu
    const setOn = (b, on, label) => { if (b.getAttribute('role') === 'menuitemcheckbox') { b.setAttribute('aria-checked', String(on)); return; } b.setAttribute('aria-pressed', String(on)); b.textContent = label; }; // a menu item keeps its name (Star, Keep) and says its state with aria-checked; a button's name follows its state (#14972)
    async function toggleKeep(hex, name, button) {
        const on = !isOn(button);
        const r = await serverFetch(server(), `/api/artifacts/${hex}/keep`, { method: on ? 'PUT' : 'DELETE' }).catch(() => null); // on this list's own computer (the page's bare /api is the Hub's through the Hub, #12617)
        if (!r || !r.ok) { showToast(`Couldn't ${on ? 'keep' : 'release'} ${name}.`, true); return; }
        if (on) model.kept.add(hex); else model.kept.delete(hex);
        setOn(button, on, on ? 'Kept' : 'Keep');
        if (button.getAttribute('role') !== 'menuitemcheckbox') button.title = on ? 'Kept: Coral\u2019s cleanup never deletes this file (click to release)' : 'Keep: Coral\u2019s cleanup never deletes this file';
        say(`${on ? 'Kept' : 'Released'} ${name}`);
    }

    // The star is a bookmark on an artifact (#9819): on this computer's store through the dashboard, and the owner's through Coral Hub, so it is offered for any artifact with a stored object.
    async function toggleStar(hex, name, button, item) {
        const on = !isOn(button);
        const r = await serverFetch(inbox ? serverOf(item) : server(), `/api/artifacts/${hex}/star`, { method: on ? 'PUT' : 'DELETE' }).catch(() => null); // the computer the file is on, not the page's own (#12617)
        if (!r || !r.ok) { showToast(`Couldn't ${on ? 'star' : 'unstar'} ${name}.`, true); return; }
        item.starred = on;
        document.dispatchEvent(new CustomEvent('artifact-star-changed')); // the Inbox's Starred folder reads its artifacts again (#10258)
        setOn(button, on, on ? 'Starred' : 'Star');
        if (button.getAttribute('role') !== 'menuitemcheckbox') button.title = on ? 'Starred (click to remove the star)' : 'Star: add it to your Starred list (it can still be cleaned up)';
        say(`${on ? 'Starred' : 'Unstarred'} ${name}`);
    }

    /** How many teams hold the file's bytes, from the owner's metadata (held_by_teams, 2 or more, #13949); 0 when the read fails or says nothing: the confirmation then stays as it was. */
    async function heldByTeams(hex) {
        try { const r = await serverFetch(server(), `/api/artifacts/${hex}/meta`); if (!r.ok) return 0; const n = Number((await r.json()).held_by_teams); return Number.isInteger(n) && n >= 2 ? n : 0; } catch { return 0; }
    }

    // A bulk delete says how many of the selected files other teams hold too (#13949): artifact_held.js keeps the answers for one confirmation and drops a late one; the confirmation's words are updated in place when an answer arrives.
    let heldRows = [];
    let selectionBar = null; // the table's own selection bar: on the team page it sits inside the page, in the Inbox it is mounted on the folder toolbar, outside it, so it is found through its own node
    const heldFiles = heldChecker({ read: heldByTeams, changed: () => { const el = selectionBar?.querySelector('.dt-bar-confirm'); if (el && /^Delete \d+ artifacts\?/.test(el.textContent)) el.textContent = bulkDeleteWords(heldRows.length, heldRows); } });
    const heldWords = rows => { heldRows = rows; return heldFiles.words(rows.map(managedHex).filter(Boolean)); };
    const wireHeld = node => { if (node && !node.dataset.heldWired) { node.dataset.heldWired = '1'; node.addEventListener('click', e => { if (e.target.closest?.('button')) heldFiles.end(); }, true); } }; // any press in the selection bar ends the confirmation that was drawn (Keep, Delete, Cancel, a new action)
    const bulkDeleteWords = (n, rows) => `Delete ${n} artifacts?${heldWords(rows)} Their links will become unavailable. This cannot be undone.`;

    async function deleteArtifact(hex, name, size) {
        const held = await heldByTeams(hex), also = held >= 2 ? ` This file is also in ${held - 1} other team${held - 1 === 1 ? '' : 's'}; deleting it removes it there too.` : '';
        window.showConfirmModal?.('Delete artifact',
            `Delete ${name}${size ? ` (${size})` : ''}? It is removed from Coral, and links to it in board posts and task results will show "unavailable".${also} A copy a browser already cached may remain. This can't be undone.`,
            async () => {
                try {
                    const r = await serverFetch(server(), `/api/artifacts/${hex}`, { method: 'DELETE' });
                    if (r.ok || r.status === 404) {
                        const at = [...(root?.querySelectorAll('tbody tr, .ir-row[data-key]') || [])].findIndex(tr => tr.dataset.key === hex);
                        forget(hex); deletions?.postMessage({ hex, server: server() });
                        say(r.ok ? `Deleted ${name}.` : `${name} was already gone.`);
                        // the row the focus was on is gone: the same place in the list (the next row, else the one before), never the page (#4469)
                        const after = [...(root?.querySelectorAll('tbody tr, .ir-row[data-key]') || [])]; ((after[at] || after[at - 1])?.querySelector('.dt-primary, .ir-name') || root?.querySelector('.list-bar-search') || root?.querySelector('.list-bar-more-btn'))?.focus(); // and the search box when none is left
                    } else { const d = await r.json().catch(() => ({})); showToast(`Couldn't delete ${name}: ${await reasonOf(d, `HTTP ${r.status}`)}`, true); }
                } catch { showToast(`Couldn't delete ${name}: Coral didn't answer.`, true); }
            }, null, { label: 'Delete', danger: true });
    }

    // ── reading the list ─────────────────────────────────────────────────────

    async function loadArtifacts({ append = false, keep = false, retain = 0, refresh = keep && !append } = {}) {
        const { project, key } = model; if (!key || (append && (model.controller || !model.hasMore))) return;
        const scope = model.scope;
        const savedEdit = latestSavedEdit;
        const selectedBefore = keep ? model.items.find(it => itemKey(it) === detailKey()) : null;
        const previousDetail = retain > 0 ? model.items.find(it => itemKey(it) === detailKey()) : null;
        clearPendingBoard(); retryLabels = false;
        model.controller?.abort();
        const gen = ++model.gen, ctrl = model.controller = new AbortController();
        // A quiet refresh keeps the last count even when the list is empty (#26785).
        if (!append) { if (!keep || !model.items.length) { model.items = []; model.hasMore = false; model.truncated = false; if (!keep) model.counts = null; } model.cursor = ''; model.loading = !model.items.length; }
        model.loadingMore = append; model.error = ''; model.notFound = false; model.waiting = false;
        draw();
        try {
            model.filters.sort = serverArtifactSort(artifactState.sort || undefined);
            const params = new URLSearchParams({ limit: String(PAGE) });
            if (!(scope && scope.standalone)) for (const [k, v] of Object.entries(toParams(model.filters))) params.set(k, v); // the search, the filters and the sort are the server's to apply
            else if (model.filters.sort) params.set(SORT_PARAM, model.filters.sort); // an agent without a team has no filters, but its list is sorted by the server too (#8945)
            if (!append) params.set('offset', '0'); else if (model.cursor) params.set('cursor', model.cursor); else params.set('offset', String(model.items.length));
            if (!(scope && scope.standalone)) params.set('versions', 'newest'); // one row per file: the newest version, its earlier ones counted (#11700)
            if (goalId) params.set('goal', String(goalId)); // pinned: the page is one goal's files whatever the filters say
            if (scope) params.set('session_id', scope.session); // one agent's list: the same query, scoped to the agent (its totals are the agent's)
            const fetchList = async () => (inbox ? { ok: true, json: async () => readInboxArtifacts(params, model.filters, ctrl.signal) } : scope && scope.standalone ? fetch(serverUrl(`/api/session-artifacts?${params}`, scope.server), { signal: ctrl.signal }) : boardFetch(project, `/artifacts?${params}`, { signal: ctrl.signal }));
            let r = await fetchList();
            if (r.status === 400 && !inbox && params.has('versions')) { params.delete('versions'); r = await fetchList(); } // a computer on an older Coral does not know versions: its list is whole;
            if (!r.ok && r.status === 404 && !inbox && !scope && ((await r.clone().json().catch(() => null)) || {}).code === 'board_not_found') { model.notFound = true; throw new Error(`No team named ${splitKey(project).name}`); } // a mistyped team name is not an empty team (#8821)
            if (!r.ok && goalId && ((r.status === 403 && await r.clone().json().then(b => b && (b.code === 'owner_only' || b.error === 'owner_only'), () => false)) || (r.status === 404 && isCloud() && await r.clone().json().then(b => !(b && b.code === 'board_not_found'), () => true)))) throw new Error('Artifacts are for the account this computer is linked to.'); // a View grantee or guest through the Hub: the owner's list, one quiet line (as the goal page said before, task #23709)
            if (!r.ok) { if (await isOwnerLabelRefusal(r)) throw new Error(OWNER_LABEL_TEXT); throw new Error(`Unable to load ${inbox ? '' : scope ? 'agent ' : 'team '}artifacts (${r.status}).`); }
            let data = await r.json();
            if (gen !== model.gen || key !== model.key) return;
            if (!Array.isArray(data.artifacts) || (scope && data.session_id !== scope.session)) throw new Error('Unable to load artifacts: unexpected response scope.');
            if (!inbox && !(scope && scope.standalone) && !isBoardAnswer(project, data.project)) {
                if (isBoardAnswerPending(project, data.project)) {
                    const pending = pendingBoard = { answered: data.project, options: { append, keep, refresh } };
                    labelTimer = setTimeout(() => {
                        if (pendingBoard !== pending || gen !== model.gen || key !== model.key) return;
                        clearPendingBoard(); retryLabels = true;
                        model.error = "Couldn't check which team this is. Try again.";
                        draw();
                    }, 10000); // an offline/failed board list must not leave a cold name link Loading forever (#8825)
                    return;
                }
                throw new Error('Unable to load artifacts: unexpected response scope.');
            }
            // A save must not shrink a paginated list even for one frame: doing so clamps
            // its scroll before Load more can restore the rows. Read the loaded extent first.
            while (data.has_more && data.artifacts.length < retain) {
                if (data.next_cursor) { params.set('cursor', data.next_cursor); params.delete('offset'); }
                else { params.delete('cursor'); params.set('offset', String(data.artifacts.length)); }
                const page = await fetchList();
                if (!page.ok) throw new Error(`Unable to refresh artifacts (${page.status}).`);
                const next = await page.json();
                if (gen !== model.gen || key !== model.key) return;
                if (!Array.isArray(next.artifacts) || (scope && next.session_id !== scope.session) ||
                    (!inbox && !(scope && scope.standalone) && !isBoardAnswer(project, next.project))) throw new Error('Unable to refresh artifacts: unexpected response scope.');
                if (!next.artifacts.length && next.has_more) throw new Error('Unable to refresh artifacts: the next page made no progress.');
                data = { ...next, artifacts: data.artifacts.concat(next.artifacts) };
            }
            if (inbox && data.waiting) { model.waiting = true; return; } // the list of computers has not loaded: the read is not finished, so nothing is said of the artifacts (the page keeps saying it is loading, and the next read asks again)
            model.partial = inbox && data.expected > data.answered ? { updates: data.updates || [], failed: data.failed || [], answered: data.answered, expected: data.expected, all: data.all } : null; // some computers did not answer: the count is of the others, and the page says so (#12672)
            model.versionless = inbox && Array.isArray(data.versionless) ? data.versionless : []; // computers on an older Coral count every version of a file, not files
            const rows = data.artifacts.filter(a => a && (a.uri || a.id || a.name));
            model.items = append ? model.items.concat(rows) : rows;
            if (!append) model.tagCounts = data.tag_counts && typeof data.tag_counts === 'object' ? data.tag_counts : {}; // the team's tags with how many files carry each (the whole list, not the page)
            if (inbox) model.teams = Array.isArray(data.teams) ? data.teams.filter(t => t && t.board_id) : [];
            model.hasMore = !!data.has_more; model.truncated = !!data.truncated; model.cursor = typeof data.next_cursor === 'string' ? data.next_cursor : '';
            const matched = Number.isSafeInteger(data.total) ? data.total : model.items.length;
            model.counts = { matched, all: Number.isSafeInteger(data.all) ? Math.max(data.all, matched) : matched, truncated: !!data.truncated };
            if (!append) model.kept = await loadKept();
            loadedKey = model.key; loadedToken = artifactRevision(data.artifacts_rev); loadedSnapshot = data.artifact_revisions || null;
            model.loaded = true;
            // Absence from a filtered/paged/partial answer does not prove deletion.
            // Only the file's own computer returning 404 can retire its preview.
            if (selectedBefore && detailKey() === itemKey(selectedBefore) && !model.items.some(it => itemKey(it) === itemKey(selectedBefore))) {
                const hex = managedHex(selectedBefore);
                if (hex) {
                    const { artifactMissing } = await importOnce('./artifact_preview_availability.js');
                    const missing = await artifactMissing(hex, inbox ? serverOf(selectedBefore) : server(), { signal: ctrl.signal }).catch(() => false);
                    if (gen !== model.gen || key !== model.key) return;
                    if (missing) detailUnavailable(itemKey(selectedBefore));
                }
            }
            hooks.onCount?.(model.counts.all, false);
        } catch (e) {
            if (gen !== model.gen || e.name === 'AbortError') return;
            model.error = e.message || 'Unable to load artifacts.';
        } finally {
            if (gen === model.gen) { model.controller = null; model.loading = false; model.loadingMore = false; draw(refresh);
                if (wanted) openWanted();
                // Follow this same series only; a late refresh cannot replace another file's pane.
                if (previousDetail && detailKey() === itemKey(previousDetail) && !model.error) {
                    const latest = model.items.find(it => serverOf(it) === serverOf(previousDetail) && it.board_id === previousDetail.board_id &&
                        ((savedEdit?.previous === managedHex(previousDetail) && managedHex(it) === savedEdit.digest) || (previousDetail.series_id && it.series_id === previousDetail.series_id)));
                    if (latest && itemKey(latest) !== itemKey(previousDetail)) openArtifactSheet(latest, (root?.querySelector(`[data-artifact-id="${CSS.escape(itemKey(latest))}"] .dt-primary`) || root?.querySelector(`[data-artifact-id="${CSS.escape(itemKey(latest))}"]`)), { focus: false });
                }
                if (refreshNeeded && !reading) queueMicrotask(refreshQuiet); }
        }
    }

    /** What the filters are remembered under: the board, or for an agent the board and the agent (the key the old agent tab used). */
    const filterKey = () => (model.scope ? `${model.project}::agent::${model.scope.session}` : goalId ? `${model.project}::goal::${goalId}` : model.project);
    // ── the Calendar (task #25813): the team's Artifacts tab and the Inbox's Artifacts folder; not an agent's list or a goal's page ──
    let cal = null, calBar = null;
    const notDates = f => { const p = { ...toParams(f) }; delete p.since; delete p.until; delete p[SORT_PARAM]; return JSON.stringify(p); }; // what the dots follow: the search and the filters, not the date or the order
    function readDays(month, tz) {
        const p = { ...toParams(model.filters) }; delete p.since; delete p.until; delete p[SORT_PARAM];
        const q = new URLSearchParams({ ...p, versions: 'newest', calendar: month, tz }); // one count per file, as the list has one row per file
        if (inbox) { q.delete('team'); return readInboxArtifactDays(q, model.filters); }
        return boardFetch(model.project, `/artifacts?${q}`).then(r => (r.ok ? r.json() : { days: {} }));
    }
    function attachCalendar() {
        if (calBar === bar) return;
        cal?.dispose(); cal = null; calBar = bar;
        if (!bar || model.scope || goalId || typeof bar.set !== 'function' || !bar.node) return;
        const host = () => { const v = document.getElementById('group-table-view'); return v?.querySelector(':scope > .vl-panel') || v; };
        cal = CB.attachCalendar(bar, { key: inbox ? 'inbox-artifacts' : 'team-artifacts', noun: 'file',
            range: () => CB.rangeOf(model.filters),
            pick: r => { const next = { ...model.filters, from: r?.from || '', to: r?.to || '' }; bar.set(next); setFilters(next); },
            read: readDays,
            container: () => (inbox ? host() : root?.querySelector('.team-artifacts-body')), after: () => bar.node,
            toggled: () => draw(), // open, the rows are the mock's day list (task #25870)
            focusList: () => { const b = root?.querySelector('.cal-row, [data-artifact-id] .dt-primary, .ir-row[data-key], tr[data-key] button, [data-artifact-id]'); if (b) { b.focus(); return true; } return false; } });
    }
    function setFilters(next) {
        wanted = null;
        if (cal && notDates(next) !== notDates(model.filters)) queueMicrotask(() => cal?.refresh());
        if (next.sort !== model.filters.sort) artifactState.sort = tableSortOf(next.sort);
        model.filters = next;
        F.save(filterKey(), next);
        // A sort or filter starts at the top even with a preview open (#27207).
        unhold?.(); letGo();
        const box = root && scrollBox(root);
        if (box) box.scrollTop = 0;
        loadArtifacts({ keep: !!rowsFor(), refresh: false });
    }

    // ── drawing ──────────────────────────────────────────────────────────────

    function ensureBar() {
        if (external || (bar && barKey === model.key)) return;
        barKey = model.key;
        const panel = inbox ? 'inbox-artifacts' : model.scope ? 'artifacts' : 'team-artifacts';
        const plain = !!(model.scope && model.scope.standalone); // an agent with no team: its list has no search or filters, only the More icon
        // The list's other action behind the More icon (#7686); Refresh is gone: the tab reads itself again (watch below).
        const baseMore = [{ label: 'Copy publishing instructions', run: async () => { try { if (!(await copyText(AGENT_ARTIFACT_PROMPT))) throw new Error('Copy failed'); showToast('Publishing instructions copied'); } catch { showToast('The instructions could not be copied', true); } } }];
        let folder = null; if (!inbox && !model.scope) importOnce('./artifact_team_files.js').then(m => { folder = m; }).catch(() => {}); // the folder actions load once; the menu is drawn again when it opens
        const stripFiles = () => model.items.map(it => ({ it, link: linkOf(it) })).filter(x => x.link?.preview).map(x => ({ url: x.link.url, name: readableName(x.it) }));
        const more = !inbox && !model.scope ? () => [...(isPhoneLayout() ? [{ label: 'Search and filters', run: () => { const row = bar?.node.querySelector('.list-bar-search-row'); row?.classList.add('ta-search-open'); bar?.setOpen(true); row?.querySelector('input[type=search]')?.focus(); } }] : []), ...baseMore, ...(folder ? folder.folderActions(model.project, { hasMore: () => model.hasMore, files: stripFiles }) : [])] : baseMore; // Copy path and Download all moved here from the strip above the table (mock v4)
        if (model.scope && !plain && !external) baseMore.push({ label: 'Upload a file', run: () => root?._share?.choose() }); // the same action as the + beside the search (#13584)
        if (!plain) { bar = buildBar(setFilters, { pinGoal: !!goalId, page: true, personal: !!model.scope, calendar: !model.scope && !goalId, more, moreNoun: 'artifact', hooks: { onPanel: open => savePanelOpen(panel, filterKey(), open) } }); bar.setOpen(loadPanelOpen(panel, filterKey())); }
        const title = el('span', 'sr-only', inbox ? 'Artifacts of every team' : model.scope ? `Artifacts of ${model.scope.name}` : `Artifacts of ${keyLabel(model.project)}`); // the tab names the list: no label beside the search (UI/UX, #7622);
        if (plain) { const node = el('div', 'team-artifacts-plain-head'); node.append(title, buildMoreMenu('ta-plain', more, 'artifact')); bar = { node, names() {}, set() {}, setOpen() {} }; }
        else bar.setHeader(title, []);
        attachCalendar();
    }

    // Background reads leave a paged list steady. An explicit save/send refreshes the first page so its newly saved version is current.
    let watching = false, reading = false;
    async function refreshQuiet() {
        if (!root || !root.isConnected || !root.getClientRects().length || document.hidden || reading || retryLabels || !model.key || model.loading || model.loadingMore || (model.items.length > PAGE && !localRefresh)) return;
        reading = true;
        const key = model.key;
        try {
            const dirty = refreshNeeded, userRefresh = localRefresh; refreshNeeded = false; localRefresh = false;
            const unchanged = !dirty && loadedKey === key && (inbox ? await inboxArtifactsUnchanged(loadedSnapshot) : !(model.scope && model.scope.standalone) && await artifactsUnchanged(model.project, loadedToken));
            if (key !== model.key) return;
            if (!unchanged || refreshNeeded) { refreshNeeded = false; await loadArtifacts({ keep: true, retain: userRefresh ? model.items.length : 0 }); if (model.error) localRefresh ||= userRefresh; }
        } finally { reading = false; if (refreshNeeded) refreshQuiet(); }
    }
    let watchTimer = null;
    const onVisible = () => { if (!document.hidden) refreshQuiet(); };
    /** A goal's page makes one list per visit (task #23709): ends its watching, so none outlives the page. */
    function destroy() { stopRev?.(); clearInterval(watchTimer); window.removeEventListener('focus', refreshQuiet); document.removeEventListener('visibilitychange', onVisible); deletions?.close(); model.controller?.abort(); clearPendingBoard(); }
    function watch() {
        if (watching) return;
        watching = true;
        watchTimer = pollEvery(refreshQuiet, 15000);
        window.addEventListener('focus', refreshQuiet);
        document.addEventListener('visibilitychange', onVisible);
    }

    // Some computers did not answer, or count versions: one quiet line (not an alert) says which, so the count does not swing unexplained between reads (#12672); Retry reads the folder again.
    function partialLine() {
        const line = el('p', 'goals-note team-partial-line');
        const names = ids => ids.map(serverLabel).join(', ');
        const parts = [];
        if (model.partial?.updates?.length) parts.push(model.partial.updates.join('. '));
        if (model.partial) parts.push(`${model.partial.all} artifact${model.partial.all === 1 ? '' : 's'} from ${model.partial.answered} of ${model.partial.expected} computers. ${names(model.partial.failed)} could not be read.`);
        if (model.versionless && model.versionless.length) parts.push(`${names(model.versionless)} counts every version of a file, not files.`);
        line.append(document.createTextNode(parts.join(' ')));
        if (model.partial) line.append(' ', btn('btn btn-small team-artifacts-retry team-partial-retry', 'Retry', () => loadArtifacts({ keep: true })));
        return line;
    }

    function statusLine() {
        if (model.error) return model.error;
        if (model.loading || pendingBoard || model.waiting || (inbox && !model.loaded)) return inbox ? 'Loading artifacts…' : model.scope ? 'Loading agent artifacts…' : 'Loading team artifacts…';
        if (!model.items.length) return F.isFiltered(model.filters) ? 'No artifacts match this search.' : model.scope ? 'Nothing shared yet. Files this agent shares appear here.' : hooks.emptyText?.() || 'No artifacts yet. Files your agents share show up here.';
        const c = model.counts;
        return c && c.matched > model.items.length ? `Showing ${model.items.length} of ${c.matched}${model.truncated ? '+' : ''}` : `${model.items.length} artifact${model.items.length === 1 ? '' : 's'}`;
    }

    /** The box the list scrolls in (the tab's panel, or the team page), found from the list up: a redraw that empties it for a moment would let the browser clamp its scroll to the top (#6509). */
    function scrollBox(node) {
        for (let e = node; e; e = e.parentElement) if (e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) return e;
        return null;
    }
    // Task #27070: the file open in the pane stays where it was on screen. Beside the pane the table narrows (its rows turn into tall cards), uploads draw it again while the preview
    // is open, and it widens on close: its row is put back at the y it had, at once and as the layout settles, until the person scrolls or presses a key, or 1.5 s pass
    const rowOfKey = key => [...(root?.querySelectorAll('tr[data-key], .ir-row[data-key]') || [])].find(r => r.dataset.key === key && r.getClientRects().length);
    const topOfKey = key => rowOfKey(key)?.getBoundingClientRect().top ?? null;
    const putRow = (box, key, y) => { const r = rowOfKey(key), d = r ? r.getBoundingClientRect().top - y : 0; if (Math.abs(d) >= 1) box.scrollTop += d; };
    let unhold = null;
    function holdRow(key, y) {
        unhold?.();
        const box = root && scrollBox(root); if (!box || y == null) return;
        const put = () => putRow(box, key, y), ro = new ResizeObserver(put), mo = new MutationObserver(put), t = setTimeout(stop, 1500), ends = ['wheel', 'touchstart', 'pointerdown', 'keydown']; // interval-ok: one bounded wait for the layout to settle, not a poll
        function stop() { ro.disconnect(); mo.disconnect(); clearTimeout(t); for (const k of ends) box.removeEventListener(k, stop); if (unhold === stop) unhold = null; }
        ro.observe(box); ro.observe(root); mo.observe(root, { childList: true, subtree: true });
        for (const k of ends) box.addEventListener(k, stop, { passive: true });
        unhold = stop; put();
    }
    let drawnRows = 0; // the rows of the last drawing: the first new row is the one after them
    const bulkWaiters = []; // bulk actions waiting for the running one (task #23510, task #23523)
    const bulkIdle = () => new Promise(resolve => bulkWaiters.push(resolve));
    function bulkDone() { model.bulkBusy = false; for (const resolve of bulkWaiters.splice(0)) resolve(); }
    /** A bulk action's turn: a press made while another one runs waits for it, never dropped (task #23510 for review, task #23523 for Download, Tag and Delete). End it with bulkDone() in a finally. */
    async function bulkTurn() { while (model.bulkBusy) await bulkIdle(); model.bulkBusy = true; }
    /** Send for review / Remove from review (#13152) on files [{ project, hex, key }]: the optional question first (sending only), then each file through the review route; the rows say so at once.
     *  Resolves to { ok: [keys], failed, why }, or null when the question was cancelled. */
    async function changeReview(files, remove, name = '') {
        if (!files.length) return null;
        const m = await importOnce('./artifact_send_review.js');
        let question = '';
        if (!remove) { question = await m.askReviewQuestion({ count: files.length, name }); if (question === null) return null; }
        // a press made while another change is finishing waits for it: the rows can show the server's tags before the page has the last answer, and the press was dropped (task #23510)
        const key = model.key;
        await bulkTurn();
        try {
            const r = await m.changeMany(files, { question, remove });
            // a file's outcome belongs to its own team's row: the same bytes in another team (the Inbox lists both) are another artifact, so rows are matched by project and hash, never by hash alone
            if (key === model.key) { for (const [k, tags] of r.ok) { const [project, hex] = JSON.parse(k); for (const it of model.items) if (managedHex(it) === hex && (inbox ? it.board_id : model.project) === project) it.tags = tags.length ? tags : undefined; } loadArtifacts({ keep: true }); }
            const keyOf = new Map(files.map(f => [m.reviewKey(f.project, f.hex), f.key]));
            return { ok: [...r.ok.keys()].map(k => keyOf.get(k)), failed: r.failed, why: r.why };
        } finally { bulkDone(); }
    }
    const reviewFiles = items => items.filter(it => managedHex(it)).map(it => ({ project: inbox ? it.board_id : model.project, hex: managedHex(it), key: artifactKey(it) }));
    /** A phone's selection bar is one line: Cancel, the count and the three dots (#13396, found by #13387: five text actions made a strip with Send for review off the screen's edge). Every action is in the menu, the review ones first. */
    const phoneBarActions = acts => [...acts.filter(a => /review/i.test(a.label)), ...acts.filter(a => !/review/i.test(a.label))].map(a => ({ ...a, more: true }));

    async function readArtifactGoal(item) {
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 8000);
        try {
            const r = await boardFetch(item.board_id, `/goals/${Number(item.goal_id)}`, { signal: controller.signal });
            if (!r.ok) return null;
            const j = await r.json(); return j.goal || j;
        } finally { clearTimeout(timer); }
    }
    async function copyArtifactLink(item) {
        const link = linkOf(item), ok = link && await copyText(new URL(link.url, location.origin).href);
        showToast(ok ? 'Artifact link copied' : 'Could not copy artifact link', !ok);
    }
    async function downloadOneArtifact(item) {
        const link = linkOf(item);
        if (!link?.preview) { showToast('The artifact is unavailable for download', true); return; }
        try { const dl = await importOnce('./artifact_download.js'); await dl.downloadArtifact(link.url, readableName(item)); }
        catch { showToast('The artifact could not be downloaded', true); }
    }

    function artifactBulkActions() {
        const finish = (key, ok, failed, verb) => {
            if (key === model.key) { for (const k of ok) artifactState.selected.delete(k); draw(); root?.querySelector('.list-bar-search')?.focus({ preventScroll: true }); }
            showToast(`${verb} ${ok.length} artifact${ok.length === 1 ? '' : 's'}${failed ? `; ${failed} failed and remain selected` : ''}`, !!failed);
        };
        return [
            { label: 'Download', run: async rows => {
                const key = model.key, items = rows.map(item => ({ item, link: linkOf(item) })), ok = []; let failed = 0;
                await bulkTurn();
                try { const dl = await importOnce('./artifact_download.js');
                    for (const { item, link } of items) { try {
                        if (!link?.preview) throw new Error('Unavailable');
                        if (isCloud()) await dl.downloadArtifact(link.url, readableName(item));
                        else { const a = document.createElement('a'); a.href = link.url; a.download = dl.sanitizeDownloadName(readableName(item)); document.body.append(a); a.click(); a.remove(); }
                        ok.push(itemKey(item));
                    } catch { failed++; } }
                } catch { failed = items.length; } finally { bulkDone(); finish(key, ok, failed, 'Downloaded'); }
            } },
            ...(local() ? ['Tag', 'Untag'].map(label => ({ label, disabled: rows => rows.every(item => !managedHex(item)),
                choose: { label: `${label} with`, options: () => [...new Set([...(label === 'Tag' ? STARTER : []), ...teamTags().map(([t]) => t)])].map(t => ({ value: t, label: t })) },
                run: async (rows, _keys, tag) => {
                    if (!tag) return;
                    const key = model.key;
                    const byTeam = new Map(); // the Inbox's rows belong to several teams: each team's tags are its own, so each team is asked for its own rows
                    for (const it of rows.filter(r => managedHex(r))) { const p = inbox ? it.board_id : model.project; if (!byTeam.has(p)) byTeam.set(p, []); byTeam.get(p).push({ hex: managedHex(it), tags: it.tags }); }
                    const ok = new Map(), all = [...byTeam.values()].reduce((n, list) => n + list.length, 0); let failed = 0;
                    await bulkTurn();
                    try { for (const [p, list] of byTeam) { const r = await Tags.bulkTag(p, list, tag, label === 'Tag'); for (const [h, t] of r.ok) ok.set(h, t); failed += r.failed; } }
                    catch { failed = all - ok.size; } // a throw ends the turn too: a busy flag left on would hold every later press (Security on task #23510)
                    finally { bulkDone(); }
                    if (key !== model.key) return;
                    for (const [hex, tags] of ok) for (const it of model.items) if (managedHex(it) === hex) it.tags = tags.length ? tags : undefined;
                    loadArtifacts({ keep: true });
                    showToast(`${label === 'Tag' ? 'Tagged' : 'Untagged'} ${ok.size} artifact${ok.size === 1 ? '' : 's'} ${tag}${failed ? `; ${failed} could not be changed` : ''}`, !!failed);
                } })) : []),
            ...[['Send for review', false, 'Put the selected files in Needs you to approve or ask for changes'], ['Remove from review', true, 'Take the selected files out of Needs you']].map(([label, remove, title]) => ({ label, title,
                disabled: rows => rows.every(item => !managedHex(item) || (item.tags || []).includes(REVIEW) === !remove),
                run: async rows => { const key = model.key, r = await changeReview(reviewFiles(rows.filter(item => (item.tags || []).includes(REVIEW) === !!remove)), remove); if (r) finish(key, r.ok, r.failed, remove ? 'Removed from review:' : 'Sent for review:'); } })),
            ...(local() ? [{ label: 'Delete', danger: true, disabled: rows => rows.some(item => !managedHex(item) || !linkOf(item)?.preview),
                confirm: (n, rows = []) => bulkDeleteWords(n, rows), run: async rows => {
                    if (!local() || rows.some(item => !managedHex(item) || !linkOf(item)?.preview)) return;
                    const key = model.key, origin = server(), ok = []; let failed = 0;
                    await bulkTurn();
                    try { for (const item of rows) { const hex = managedHex(item); try {
                        const r = await serverFetch(origin, `/api/artifacts/${hex}`, { method: 'DELETE' });
                        if (!r.ok && r.status !== 404) throw new Error('Delete failed');
                        ok.push(itemKey(item)); deletions?.postMessage({ hex, server: origin });
                        if (key === model.key) { model.items = model.items.filter(it => managedHex(it) !== hex || (inbox && serverOf(it) !== LOCAL_SERVER)); detailUnavailable(hex); }
                    } catch { failed++; } }
                    } finally { bulkDone(); }
                    finish(key, ok, failed, 'Deleted');
                    if (key === model.key) loadArtifacts({ keep: true });
                } }] : []),
        ];
    }

    function currentArtifact() {
        if (!model.scope) return detailKey();
        const preview = loadedModule('./preview_pane.js');
        const item = model.items.find(it => { const link = linkOf(it); return link && preview?.isArtifactPreview(link.hex ? `coral://artifacts/${link.hex}` : it.uri || '', link.server); });
        return item ? itemKey(item) : null;
    }
    // The Inbox and the list share one bar. Both draws must agree on its count.
    const barCounts = () => model.counts ? model.counts : model.items.length || !model.loading ? { matched: model.items.length, all: model.items.length } : null;
    function draw(refresh = false) { if (root) keepPlace(root, () => drawNow(refresh)); } // files that arrive above the reader leave the row being read where it was, and wait for a held finger (task #26990)
    function drawNow(refresh) {
        const body = root && root.querySelector('.team-artifacts-body'); if (!body) return;
        hooks.onShown?.(model.items.length, model.counts?.all, model.hasMore);
        const rowsBefore = drawnRows;
        const box = scrollBox(body), at = box ? box.scrollTop : 0, open = currentArtifact(), openAt = refresh && open != null && box ? topOfKey(open) : null; // the open file's row, held where it is (task #27070)
        const tableBox = body.querySelector('.dt-box'), tableAt = tableBox ? tableBox.scrollTop : 0; // the table's own box is built again with the table
        ensureBar();
        const a = document.activeElement;
        const held = a && body.contains(a) && !bar.node.contains(a) ? (a.dataset.artifactId || (a.classList.contains('dt-more') ? '#load-more' : a.classList.contains('team-artifacts-retry') ? '#retry' : '')) : '';
        // Calendar mode (the Calendar open, or a date on): the mock's day list, a heading per day and rows of the file, who uploaded it, its version and the time (task #25870); the table until its module is in
        const calMode = !!(cal && (cal.isOpen() || CB.rangeOf(model.filters))), CR = calMode ? loadedModule('./cal_rows.js') : null;
        if (calMode && !CR) importOnce('./cal_rows.js').then(() => draw(), () => {});
        for (const c of [...body.children]) if (c !== bar.node && !c.classList.contains('cal-panel') && !(!CR && rowsFor() && (model.items.length || artifactState.selected.size) && c.classList.contains('inbox-artifacts-table'))) c.remove(); // the day list replaces the kept table
        if (!external && bar.node.parentElement !== body) body.prepend(bar.node);
        const counting = !model.error && !model.loading && model.items.length > 0; // the count is not a line above the table: a screen reader hears it (sr-only), and "Showing 100 of 163" is under the table with Load more (#7729)
        const status = el('p', counting ? 'sr-only team-count-line' : `goals-note team-count-line${model.error ? ' team-artifacts-error' : !model.loading && !model.items.length ? ' empty-state-line' : ''}`, statusLine());
        status.setAttribute('role', model.error ? 'alert' : 'status');
        body.append(status);
        if (cal && CB.rangeOf(model.filters) && !model.error && !model.loading && model.loaded && !model.items.length) { status.className = 'sr-only team-count-line'; body.append(cal.emptyNote()); } // the Calendar's empty day: one quiet line with Clear the date
        cal?.sync(); // the month stays right under the bar, beside the list
        if (inbox && !model.error && (model.partial || (model.versionless && model.versionless.length))) body.append(partialLine());
        const emptyTeam = !model.error && !model.loading && !model.items.length && !F.isFiltered(model.filters) && !model.scope;
        if (emptyTeam) status.append(el('span', 'empty-state-hint', 'An agent shares a file when it finishes a task with one; you can ask an agent to share a file as an artifact.')); // inside the line's own element: one block, the family's gap
        if (emptyTeam) hooks.emptyExtra?.(status); // a goal's empty list says where the team's other files are (#15244)
        if (model.error && !model.notFound) body.append(btn('btn btn-small team-artifacts-retry', 'Retry', () => {
            // A label timeout needs another board-list read, not only the same artifact answer. Do not await a possibly offline list: the fresh artifact read has its own bounded label wait.
            if (retryLabels) importOnce('./board_fetch.js').then(m => m.fetchProjects()).catch(() => {});
            loadArtifacts({ append: model.items.length > 0 && !!model.cursor, keep: true });
        }));
        const toolbarRow = bar.node.querySelector('.list-bar-search-row');
        toolbarRow?.querySelector(':scope > .dt-select-toggle')?.remove();
        mountSelection(toolbarRow, null);
        if (!model.scope && toolbarRow && !external) { // All | For review N (#8594): the one tag people look for, one press away; nothing while the team has none
            const pills = reviewPills();
            Toolbar.adopt(toolbarRow, pills ? { pills } : {});
        }
        toolbarRow?.querySelector(':scope > .cal-sort')?.remove();
        toolbarRow?.classList.toggle('ta-empty', emptyTeam && !inbox && !goalId && !CR);
        toolbarRow?.classList.toggle('ta-cal-mode', !!CR); // the phone row hides the search as it does beside the table's controls (calendar_filter.css), unless words are in it (Fable on 07f6aae004)
        toolbarRow?.classList.toggle('ta-cal-q', !!CR && !!toolbarRow.querySelector('.list-bar-search-wrap input')?.value);
        if (CR) { // the day list has no column heads to sort by: the mock's "Sort: Newest" pill in the bar, and not the table's own controls (task #25870)
            toolbarRow?.querySelector(':scope > .artifact-table-controls')?.remove();
            const oldest = model.filters.sort === 'oldest';
            const sortPill = btn('btn btn-small toolbar-toggle cal-sort', `Sort: ${oldest ? 'Oldest' : 'Newest'}`, () => { const next = { ...model.filters, sort: oldest ? 'newest' : 'oldest' }; bar.set(next); setFilters(next); });
            sortPill.setAttribute('aria-label', `Sort: ${oldest ? 'oldest' : 'newest'} first. Press for ${oldest ? 'newest' : 'oldest'} first`);
            if (cal?.button.parentNode === toolbarRow) cal.button.after(sortPill); else toolbarRow?.append(sortPill); // beside the Calendar, as the mock draws it
        }
        if (CR && model.items.length) {
            body.append(CR.dayList(model.items, { noun: 'file', label: `Artifacts, ${model.items.length}, by day`, key: itemKey, when: item => item.created_at || item.updated_at, title: readableName,
                who: item => item.produced_by || item.sent_by || '', fact: item => `version ${item.version || 1}`,
                open: (item, b) => (hooks.openFile ? hooks.openFile(item, b, model.items) : openArtifact(item, b)) }));
            if (model.hasMore) body.append(btn('btn btn-small dt-more', 'Load more', () => { if (!model.loadingMore) loadArtifacts({ append: true }); }));
        } else if (model.items.length || artifactState.selected.size) {
            const by = !model.scope && !rowsFor() ? model.filters.group : ''; // the team's list read by task or goal: a head per group, its files together (an agent's list is not grouped)
            const shown = by ? orderByGroup(model.items, by) : model.items;
            const phoneTeam = !inbox && !model.scope && matchMedia('(max-width: 760px)').matches; // a team's own list on a phone: the shared phone form (#12230)
            if (phoneTeam) toolbarRow?.classList.add('phone-list-bar');
            const table = (rowsFor() || artifactTable)({
                ...(rowsFor() ? { group: model.filters.group, noGoal: !!goalId, noTeam: !inbox, isUnverified, goalCell, placeOf, controlsHost: toolbarRow, redraw: draw, readGoal: readArtifactGoal, copy: copyArtifactLink, download: downloadOneArtifact, statusOf: item => Tags.reviewWords(item.tags, item.review, item.produced_by), total: model.counts?.matched, setGroup: group => setFilters({ ...model.filters, group, ...(group ? { sort: F.EMPTY.sort } : {}) }), /* a grouped list keeps its groups, not a sort: the sort a header left is dropped, so the Filters badge does not count one (task #23301) */ starRun: (item, button) => toggleStar(managedHex(item), readableName(item), button, item) } : {}),
                thumbnailURL: item => thumbnailPath(item) ? serverUrl(thumbnailPath(item), inbox ? serverOf(item) : server()) : '',
                showUploader: !model.scope,
                label: `Artifacts, ${model.items.length}`, ...(inbox ? { layout: 'fixed' } : {}), bare: !!model.scope || phoneTeam, compact: !!model.scope, fold: model.scope ? 'none' : 'column', foldAt: 40, rows: shown, groupBy: by ? (it) => groupHead(it, by, shown, !model.hasMore) : undefined, rowKey: itemKey, current: currentArtifact(), sortBar: inbox && !phoneTeam, state: artifactState, rowName: item => Tags.nameWithTags(readableName(item), item.tags),
                selectable: model.scope ? null : { contextKey: model.key, canSelect: item => !!linkOf(item)?.preview, actions: (phoneTeam || (rowsFor() && isPhoneLayout())) ? phoneBarActions(artifactBulkActions()) : artifactBulkActions(), onChange: keys => mountSelection(toolbarRow, keys.size ? table.bar : null), ...((phoneTeam || (rowsFor() && isPhoneLayout())) ? { longPress: true, iconBar: true, clearLabel: 'Cancel' } : {}) },
                open: (item, tr) => (hooks.openFile ? hooks.openFile(item, tr.querySelector('.ir-name, .dt-primary'), model.items) : openArtifact(item, tr.querySelector('.ir-name, .dt-primary'))), // a goal's page opens a file in its own review pane (task #23709)
                paged: model.hasMore || model.truncated,
                onPageSort: sort => setFilters({ ...model.filters, sort, ...(rowsFor() ? { group: '' } : {}) }),
                details: model.scope ? detailsLink : null,
                star: item => { const hex = managedHex(item); return hex ? starControl(item, { hex, name: readableName(item) }) : null; },
                nameBadge: item => {
                    const origin = originBadge(item), n = Math.max(item.earlier_versions || 0, (item.version || 1) - 1), newest = supersededBy(item), badge = item.new_comments > 0 ? 'New comments' : newest ? `Superseded by v${item.versions}` : origin || (n > 0 ? `v${item.version || n + 1}, ${n} earlier version${n > 1 ? 's' : ''}` : ''); if (!badge) return null; // agents replied in the Operator's thread on this file and it is not opened (#12026)
                    const note = DT.tag(badge); note.classList.add('dt-note', 'team-artifact-badge');
                    if (item.new_comments > 0) note.classList.add('team-artifact-badge-news'); // a short fixed word: it is not cut to 'New comme...' (#17454)
                    if (newest && !(item.new_comments > 0)) { // an older version says what replaced it, and the badge opens that version when the list has it (#17454)
                        note.title = 'A newer version of this file replaced this one.'; note.classList.add('team-artifact-badge-news');
                        if (newest !== true) { note.tabIndex = 0; note.setAttribute('role', 'link'); const go = e => { e.stopPropagation(); openArtifact(newest, note); }; note.addEventListener('click', go); note.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } }); }
                    }
                    if (origin) note.classList.add(`team-artifact-badge-${isUnverified(item) ? 'unverified' : item.source === 'shared' ? 'shared' : 'received'}`);
                    if (isUnverified(item)) note.classList.add('dt-warning'); return note;
                },
                ...(inbox || phoneTeam ? { mail: item => ({ data: { artifactId: itemKey(item) }, lead: { node: artifactThumbnail({ ...item, name: readableName(item) }, { size: 32, url: thumbnailPath(item) ? serverUrl(thumbnailPath(item), inbox ? serverOf(item) : server()) : '' }), square: true, name: String(readableName(item)).split('.').pop() }, title: readableName(item), ask: uploaderText(item) || '—', askTag: isOperatorUpload(item), starred: !!item.starred, snippet: [placeOf(item), item.task_id ? taskCell(item).textContent : taskText(item), versionLineOf(item)].filter(Boolean).join(' · '), time: DT.timeCell(item.updated_at || item.created_at).textContent, tip: [`Uploaded by: ${uploaderText(item) || '—'}`, multipleServers() ? `${teamNameOf(item)} \u00b7 ${serverLabel(serverOf(item))}` : placeOf(item), taskText(item)].filter(Boolean).join(' \u00b7 ') }) } : {}), // a phone's row (#9583): its hover names the team and the computer, as the dropped columns did: a file glyph, the name, its team and task, when it changed
                tagsWidth: !inbox && !model.scope ? '10rem' : '',
                updatedWidth: model.scope ? '' : '9rem', // the lists with a Goal column keep "yesterday 3:00 AM" whole (the narrow lists drop nothing here and keep 7.5 rem)
                tagsDropAt: inbox ? 62 : 0, // the Inbox list is crowded (a team, a task): its Tags go first, before Team and Task
                afterName: [...(inbox ? (model.filters.team
                    ? serverColumns().map(c => ({ ...c, width: '7rem' })) // one team chosen: its computer is the one place the row names it, so this column stays, a phone's included
                    : multipleServers() // several computers on this hub (#9408): the team by its own name, its computer in a column of its own, one line each; a narrow list drops both and the row's hover and preview name the computer
                        ? [{ key: 'team', label: 'Team', width: '8rem', dropAt: 52, tone: 'tertiary', cell: item => teamNameOf(item) },
                            { key: 'server', label: 'Computer', width: '7.5rem', dropAt: 52, tone: 'tertiary', cell: item => serverLabel(serverOf(item)) }]
                        : [{ key: 'team', label: 'Team', width: '8rem', dropAt: 52, nowrap: false, tone: 'tertiary', cell: item => placeOf(item) }]) : []),
                    ...(model.scope || by === 'goal' ? [] : [{ key: 'goal', label: 'Goal', width: inbox && multipleServers() ? '6.5rem' : '10rem', dropAt: 52, tone: 'tertiary', cell: goalCell }])], // the goal of the file's task, one line (ellipsis, the whole name on hover), a link to the goal (#9274): the Operator finds it the more useful column; the task is in the row's tooltip, its preview and, grouped by task, the group's head (#8617); the head says it where the list is grouped by task; an agent's own list has none // the team's words carry its computer ("alpha · Box Two"), so two same-named teams are told apart (#8774)
                nameTitle: item => [readableName(item), inbox ? placeOf(item) : '', taskText(item), originBadge(item)].filter(Boolean).join(' · '),
                footer: { auto: !model.truncated && !model.error, text: `Showing ${model.items.length} of ${model.counts?.matched ?? model.items.length}${model.truncated ? '+' : ''}`,
                    more: model.hasMore ? { label: 'Load more', busy: !!model.controller, run: () => { if (!model.loadingMore) loadArtifacts({ append: true }); } } : null },
            });
            if (!inbox && !model.scope && toolbarRow) { const columns = table.el.querySelector('.cols-hidden-bar'); if (columns) { toolbarRow.querySelector('.cols-hidden-bar')?.remove(); toolbarRow.append(columns); } }
            if (selectionBar !== table.bar) { heldFiles.end(); selectionBar = table.bar; wireHeld(table.bar); } // a new table is a new selection bar: the confirmation of the old one is over
            // This table never folds: optional columns disappear as its container narrows.
            if (phoneTeam) { const bleed = document.createElement('div'); bleed.className = 'goals-bleed'; bleed.append(table.el); body.append(bleed); } else body.append(table.el); mountSelection(toolbarRow, artifactState.selected.size ? table.bar : null);
            if (!rowsFor() && !model.scope && !phoneTeam && matchMedia('(max-width: 760px)').matches) toolbarRow?.append(table.selectButton); // a team's list on a phone selects by long press, with no Select button
        }
        root._share?.attach();
        if (model.truncated) body.append(el('p', 'goals-note', 'Some older artifacts are not included in this list.'));
        if (!model.scope) {
            const names = Object.entries(model.tagCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t);
            bar.setOptions(TAG_KEY, names, Object.fromEntries(names.map(t => [t, `${t} (${model.tagCounts[t]})`])));
        }
        if (!model.scope) { const seen = noteChoices(model.items); bar.setOptions('task', seen.tasks.map(([id]) => id), Object.fromEntries(seen.tasks)); bar.setOptions('goal', seen.goals.map(([id]) => id), Object.fromEntries(seen.goals)); }
        if (inbox && bar.setOptions) bar.setOptions('team', model.teams.map(t => t.board_id), Object.fromEntries(model.teams.map(t => [t.board_id, `${teamLabel(t.board_id, t.team)} (${t.all})`]))); // the teams that hold artifacts, with what each holds
    bar.names([...new Set(model.items.flatMap(i => [i.produced_by, i.sent_by]).filter(n => typeof n === 'string' && n))].sort().slice(0, 50)); // the names on screen, offered in the Uploaded by field
        bar.set(model.filters, barCounts());
        drawnRows = model.items.length;
        if (tableAt) { const now = body.querySelector('.dt-box'); if (now) now.scrollTop = tableAt; }
        if (box && box.scrollTop !== at) box.scrollTop = at; // the same place in the list, as the redraw left the box shorter for a moment
        if (openAt != null) putRow(box, open, openAt); // uploads came in above the file open in the pane: its row stays put, not the scroll number
        // Load more: the button again, or, when the last page came and the button is gone, the first new row (the keyboard stays in the list, not on the page)
        if (held === '#load-more') (body.querySelector('.dt-more') || body.querySelectorAll('[data-artifact-id]')[Math.min(rowsBefore, model.items.length - 1)])?.focus({ preventScroll: true });
        else if (held === '#retry') (body.querySelector('.team-artifacts-retry') || body.querySelector('[data-artifact-id]') || bar.node.querySelector('.list-bar-search'))?.focus({ preventScroll: true }); // Retry is drawn away by the answer: the list's first row, never the page
        else if (held) body.querySelector(`[data-artifact-id="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    }

    const sources = (list) => (Array.isArray(list) ? list.map(v => { const at = String(v).indexOf('/'); const server = at < 0 ? String(v) : String(v).slice(0, at), board = at < 0 ? '' : String(v).slice(at + 1); return board ? `${server}, board ${board} (claimed by the sender)` : server; }).join('\n') : '');

    /** The sheet's own link on an agent's row (the row itself opens the preview): the item's facts and actions, as the team page's rows open them. */
    function detailsLink(item) {
        const b = DT.link('', () => openArtifactSheet(item, b));
        const NS = 'http://www.w3.org/2000/svg', icon = document.createElementNS(NS, 'svg'); // an outline "i" in a circle: the font's info is a filled disc, which is loud on every row (#10433)
        icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('class', 'artifact-details-icon'); icon.setAttribute('aria-hidden', 'true'); icon.setAttribute('focusable', 'false');
        for (const [tag, attrs] of [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 11v5.5' }], ['path', { d: 'M12 7.6v.1' }]]) { const part = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, String(v)); icon.append(part); }
        b.append(icon);
        b.title = `Details for ${readableName(item)}`;
        b.classList.add('artifact-details');
        b.setAttribute('aria-label', `Details for ${readableName(item)}`);
        return b;
    }

    /** The Goal column (#9274): the goal of the file's task, a link that opens it, on one line (cut with an ellipsis; the whole title is its tooltip); empty for a file with no task or a task with no goal. */
    function goalCell(item) {
        if (!item.goal_id || !item.goal_title) return '';
        const b = numbered(DT.link('', () => {
            const team = inbox ? item.board_id : model.project, id = Number(item.goal_id);
            if (!team || !id) return;
            if (inbox) importOnce('./nav.js').then(m => m.go({ view: 'inbox-goals', sub: 'goals', id: team, item: id }, { from: readableName(item) })).catch(() => {});
            else if (typeof window.openTeamPage === 'function') window.openTeamPage(team, { tab: 'goals', item: id });
        }), 'goal', item.goal_id, item.goal_title);
        b.dataset.goalLink = String(item.goal_id);
        return b;
    }

    /** The task of a row as text and, when it has one, a link that opens the task's page (#8617): the row's tooltip says it; the Goal column replaced its own column (#9274). */
    function taskCell(item) {
        if (!item.task_id) return taskText(item);
        const b = numbered(DT.link('', () => { importOnce('./task_navigation.js').then(m => m.openTask(inbox ? item.board_id : model.project, item.task_id)).catch(() => {}); }), 'task', item.task_id, item.task_title, inbox ? item.board_id : model.project);
        b.dataset.taskLink = String(item.task_id);
        return b;
    }

    /** An older version of a file that a newer one replaced: the newer version's row when this list has it, else true; false for any other row. */
    function supersededBy(item) {
        if (!item.tags?.includes('superseded') || !(item.versions > item.version)) return false;
        return model.items.find(o => o.file_id && o.file_id === item.file_id && o.version === item.versions) || true;
    }

    function viewerOptions(item) {
        const link = linkOf(item), hex = link?.hex, team = inbox ? item.board_id : model.project;
        return { hex, server: link?.server, board: splitKey(team).name, filename: readableName(item), createdAt: item.created_at, mediaType: item.media_type, fileId: item.file_id, versionLine: item.version_line,
            knownVersions: item.versions > 1 || item.version > 1 || item.earlier_versions > 0,
            ...(item.produced_by ? { uploader: { role: String(item.produced_by), hex, server: link?.server, board: splitKey(team).name, seriesId: String(item.series_id || '') } } : {}),
            ...(item.goal_id && item.goal_title ? { goal: String(item.goal_title), goalId: String(item.goal_id), goalTeam: team } : {}) };
    }
    function viewerContext(item, opener) {
        const by = !model.scope && !inbox ? model.filters.group : '';
        return fileContext(by ? orderByGroup(model.items, by) : model.items, item, { key: itemKey, options: viewerOptions, opener });
    }
    function openArtifact(item, opener) {
        const key = itemKey(item), link = linkOf(item), name = readableName(item);
        if (model.scope && link) {
            importOnce('./preview_pane.js').then(m => m.openArtifactTab(link.hex ? `coral://artifacts/${link.hex}` : item.uri || '', {
                server: link.server, board: splitKey(inbox ? item.board_id : model.project).name, filename: name, mediaType: item.media_type, opener,
                onClose: () => { const back = opener?.isConnected ? opener : root?.querySelector(`tr[data-key="${CSS.escape(key)}"] .dt-primary`); back?.focus({ preventScroll: true }); },
                contentURL: link.contentURL, externalURL: link.preview ? undefined : link.url,
                tagging: link.hex ? { project: model.project, tags: item.tags, review: item.review, editable: local(), offer: teamTags, onChange: tags => retag(link.hex, tags) } : undefined, // the tags in the preview's head (#8594)
            }));
            root?.querySelectorAll('tr[data-key], .ir-row[data-key]').forEach(r => { if (r.dataset.key === key) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); });
            return;
        }
        openArtifactSheet(item, opener);
    }

    /** The file the page was opened for: opened in the detail pane with its row in view, once its page of the list is read. One the list does not have (an older version of a file) opens in the viewer by its id, as the list of versions opens one. */
    let wanted = null;
    function openWanted() {
        if (!root?.isConnected || !root.getClientRects().length) { wanted = null; return; } // the person went elsewhere meanwhile
        if (model.error || model.waiting) return; // Retry reads the list again, and the file opens then
        const { id, name, pages } = wanted, item = model.items.find(it => managedHex(it) === id);
        if (!item && model.hasMore && pages < 40) { wanted.pages++; queueMicrotask(() => { if (wanted) loadArtifacts({ append: true }); }); return; }
        wanted = null;
        if (!item) { importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(id, { server: server(), board: splitKey(model.project).name, filename: name })).catch(() => showToast('The file could not be opened', true)); return; }
        const row = () => root.querySelector(`[data-key="${CSS.escape(itemKey(item))}"]`);
        row()?.scrollIntoView({ block: 'center', behavior: 'instant' }); // hold the destination, after the Cmd+K jump (#27207)
        openArtifact(item, row()?.querySelector('.dt-primary, .ir-name') || null);
    }

    /** The team's tags with how many files carry each, for the editor's offer. */
    const teamTags = () => Object.entries(model.tagCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    /** A file's tags changed (in its sheet or the selection bar): the list's rows and the team's counts say so without another read. */
    function retag(hex, tags) {
        for (const it of model.items) if (managedHex(it) === hex) it.tags = tags.length ? tags : undefined;
        const counts = {};
        for (const it of model.items) for (const t of it.tags || []) counts[t] = (counts[t] || 0) + 1;
        if (model.counts && !F.isFiltered(model.filters)) model.tagCounts = counts; // the whole list is loaded only when it fits one page; otherwise the next read has the counts
        else loadArtifacts({ keep: true });
        draw();
    }

    function openArtifactSheet(item, opener, { focus = true } = {}) {
        const key = itemKey(item), link = linkOf(item), un = isUnverified(item), name = readableName(item);
        const hex = link && link.hex;
        const received = item.source === 'received';
        const facts = [
            ['MIME', un ? '' : item.media_type || 'Unknown'], // the header says the type, the size and when (#7775): nothing here repeats it
            ...(inbox ? (multipleServers() ? [['Team', teamNameOf(item)], ['Computer', serverLabel(serverOf(item))]] : [['Team', placeOf(item)]]) : []), ['Version', versionLineOf(item)], ['Task', taskCell(item)], ...(item.goal_id && item.goal_title ? [['Goal', goalCell(item)]] : []), ['Producer', item.produced_by ? nameSpan(item.produced_by, { board: inbox ? item.board_id : model.project }) : item.produced_by], // the Task fact is the same link as the column: a phone drops the column
            ['Status', un ? 'Link not verified: this team has not uploaded this file, so Coral shows no size, type or preview' : ''],
            ['Sent to', item.source === 'shared' ? item.shared_to : ''], ['Sent by', (item.source === 'shared' || received) && item.sent_by ? nameSpan(item.sent_by) : ''],
            ['Received from', received ? item.received_from : ''], ['Board (claimed by the sender)', received ? item.from_board : ''],
            ['Also received from', received ? sources(item.also_received_from) : ''], ['Checked', received ? 'Not scanned: this file came from another computer' : ''],
            ['Source', item.source], ['References', item.reference_count],
        ];
        const actions = [];
        // Approve from the panel, whichever of its two buttons is pressed (the header's, #15120 walk 3 N4, and the actions bar's, #15338): one routine that sends the decision, retags the row and opens the sheet again, so the other button goes too (#15601: the header's Approve left the bar's Approve on an approved file)
        const approveHere = () => importOnce('./artifact_review.js').then(async m => {
            const out = await m.approveRow(inbox ? item.board_id : model.project, { id: hex, hex, name, team: inbox ? item.board_id : model.project, series_id: item.series_id, version: item.version });
            m.sayApproved(name, out); const tags = (item.tags || []).filter(t => t !== REVIEW && t !== 'changes requested' && t !== 'read').concat('approved'); retag(hex, tags); openArtifactSheet({ ...item, tags, review: { state: 'approved', at: out.review?.at || new Date().toISOString() } }, opener, { focus: false }); // the panel says Approved at once
        });
        if (link) {
            if (link.inline) actions.push({ label: 'Open', primary: true, run: () => importOnce('./preview_pane.js').then(m => m.openArtifactTab(item.uri || '', { server: link.server, board: splitKey(inbox ? item.board_id : model.project).name, contentURL: item.content_url, mediaType: item.media_type, filename: name, phoneFull: true })) });
            else if (hex) actions.push({ label: 'Open', primary: true, run: () => importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(hex, { ...viewerOptions(item), server: link.server, ...viewerContext(item, opener) }), () => window.open(link.url, '_blank', 'noopener,noreferrer')) });
            if (link.preview) actions.push({ label: 'Share', render: () => artifactFooterShare({ hex, url: link.url, server: link.server, filename: name, mediaType: item.media_type }) });
            else actions.push({ label: 'Open link', primary: true, href: link.url });
            if (!link.preview) actions.push({ label: 'Copy link', menu: 2, run: () => { copyText(hex ? `coral://artifacts/${hex}` : new URL(link.url, location.href).href).then(ok => showToast(ok ? 'Link copied' : 'The link could not be copied', !ok)); } });
            if (fileIdOf(item)) actions.push({ label: 'Copy file ID', menu: 3, title: 'The file\'s stable id: pass it to --new-version-of (add @<version> for one version)', run: () => copyFileId(item, showToast) });
            if (hex && item.earlier_versions > 0) actions.push({ label: `${item.earlier_versions + 1} versions`, menu: 3, title: 'List every version of this file, newest last', run: () => importOnce('./artifact_version_list.js').then(m => { const server = link.server, board = splitKey(inbox ? item.board_id : model.project).name; return m.openVersionList({ hex, server, board, name, current: { hex, created_at: item.created_at, produced_by: item.produced_by }, earlier: [], open: v => importOnce('./artifact_viewer.js').then(a => a.openArtifactViewer(v.hex, { server, filename: name, board })) }); }).catch(() => showToast('The versions could not be listed', true)) });
            if (hex) actions.push({ label: 'Star', menu: 4, description: 'Adds it to your Starred list', title: item.starred ? 'Starred (click to remove the star)' : 'Star: add it to your Starred list (it can still be cleaned up)', pressed: !!item.starred, run: b => toggleStar(hex, name, b, item) });
            if (hex && (item.tags || []).includes(IGNORED)) actions.push({ label: 'Unignore', title: 'Put it back in Needs you', run: () => importOnce('./artifact_review.js').then(async m => { const out = await m.unignoreRow(inbox ? item.board_id : model.project, { id: hex }); retag(hex, out.tags || (item.tags || []).filter(t => t !== IGNORED).concat(REVIEW)); showToast(`Back in Needs you: ${name}`); }).catch(e => showToast(e.message, true)) });
            if (hex && !isUnverified(item)) { // the Operator's own way to put a file in Needs you, and to take it out (#13152)
                const inReview = (item.tags || []).includes(REVIEW);
                // (the panel's Approve is the primary button below, #15338: #15329 had added a second one, so a file waiting for review showed two)
                actions.push(inReview ? { label: 'Remove from review', menu: 1, description: 'Takes it out of Needs you', title: 'Take it out of Needs you', run: () => changeReview(reviewFiles([item]), true, name).then(r => { if (r) showToast(r.failed ? `Could not remove it from review: ${r.why}` : 'Removed from review', !!r.failed); }) }
                    : { label: 'Send for review', menu: 1, description: 'Puts it in Needs you to approve or ask for changes', title: 'Put it in Needs you to approve or ask for changes', run: () => changeReview(reviewFiles([item]), false, name).then(r => { if (r) showToast(r.failed ? `Could not send it for review: ${r.why}` : 'Sent for review: it is in Needs you', !!r.failed); }) });
            }
            // while the file waits for review the header already has Approve beside Request changes (#15120): the bar keeps one only for 'Approve anyway' after changes were asked, or where the header has none (#15627)
            const headerApproves = Tags.isWaitingWords(Tags.reviewWords(item.tags, item.review, item.produced_by)) && local();
            if (hex && !isUnverified(item) && (item.tags || []).includes(REVIEW) && !headerApproves) { // the panel says 'Waiting for your review': the decision is here too, not only in the viewer and Needs you (#15338, walk 23)
                const asked = (item.tags || []).includes('changes requested');
                actions.push({ label: asked ? 'Approve anyway' : 'Approve', primary: true, title: asked ? 'Approve this version as it is' : 'Approve it: it leaves Needs you and the agent is told', run: () => approveHere().catch(e => e.said || showToast(e.message, true)) });
            }
            if (hex && local()) {
                const on = model.kept.has(hex);
                actions.push({ label: 'Keep', menu: 5, description: 'Coral\u2019s cleanup never deletes it', title: on ? 'Kept: Coral\u2019s cleanup never deletes this file (click to release)' : 'Keep: Coral\u2019s cleanup never deletes this file', pressed: on, run: b => toggleKeep(hex, name, b) });
                actions.push({ label: 'Delete', menu: 9, danger: true, run: () => deleteArtifact(hex, name, sizeText(item.size)) });
            }
        }
        const note = ''; // the help line is gone (#14963): Star and Keep say what they do in the More menu, under their names (#10539)
        const editor = hex ? Tags.tagEditor({ project: inbox ? item.board_id : model.project, hex, tags: item.tags, editable: local(), offer: teamTags, onChange: tags => retag(hex, tags) }) : null; // a stored file's tags (#8594)
        const reviewText = hex ? Tags.reviewWords(item.tags, item.review, item.produced_by) : ''; // the review's state in words, with the time of an approval, above the tags (#136584)
        let head = editor;
        if (editor && reviewText) {
            head = document.createElement('div'); head.className = 'artifact-sheet-head';
            const line = document.createElement('span'); line.className = 'artifact-review-line'; line.setAttribute('role', 'status'); line.textContent = reviewText;
            head.append(line, editor);
            if (Tags.isWaitingWords(reviewText) && local()) { // review from the list, in two clicks (walk 3 N4): Approve here; Request changes opens the viewer's form
                const team = inbox ? item.board_id : model.project, row = { ...item, id: hex, hex, team, name }, acts = document.createElement('div'); acts.className = 'artifact-sheet-review'; acts.setAttribute('role', 'group'); acts.setAttribute('aria-label', 'Review this file');
                const approve = document.createElement('button'); approve.type = 'button'; approve.className = 'btn btn-primary'; approve.textContent = 'Approve';
                approve.addEventListener('click', async () => { approve.disabled = true; try { await approveHere(); } catch (e) { if (!e.said) showToast(e.message, true); approve.disabled = false; } });
                const changes = document.createElement('button'); changes.type = 'button'; changes.className = 'btn'; changes.textContent = 'Request changes';
                changes.addEventListener('click', () => { const open = actions.find(x => x.label === 'Open'); open?.run(); const t0 = Date.now(), tick = () => { const b = document.querySelector('#artifact-viewer .artifact-review-changes:not([hidden])'); if (b) b.click(); else if (Date.now() - t0 < 4000) setTimeout(tick, 100); }; tick(); }); // sleep-ok: waits for the viewer to draw its own button
                acts.append(approve, changes); head.append(acts);
            }
        }
        const dropped = ['team', 'goal'].filter(k => { const th = root?.querySelector(`th[data-key="${k}"]`); return !!th && getComputedStyle(th).display === 'none'; }).length; // a narrow box drops the row's Team and Task columns: their facts are behind Details, and the button says how many
        let closeAt = null; const openAt = topOfKey(key);
        openDetailPane({
            key, opener, note, hiddenFacts: dropped, title: name, host: hooks.detailHost || null, extra: head, backLabel: inbox ? 'Artifacts' : '', focus, focusClose: inbox, resizable: true, mainMin: inbox ? 0 : 380, // the team page's pane wears the same handle as the Inbox's (detail_pane.js: drag, keys, double click, the width kept; the agent's Artifacts sheet has a host and no handle) (#9410)
            sub: [un ? '' : typeText(item), un ? '' : sizeText(item.size), whenText(item.created_at)].filter(Boolean).join(' · '), subTitle: createdText(item), // the exact time behind the one in words
            facts: facts.filter(([, v]) => v != null && v !== ''),
            details: link && link.preview && hex ? (h, { isStale }) => { // the Operator's "Who can read this" (#5577) is behind Details with the facts, for a stored artifact
                readersAllowed(hex, link.server).then(ok => { if (ok && !isStale()) { h.add(readersBlock(hex, link.server, h)); h.add(privateBlock(hex, link.server, h)); } }).catch(() => {});
            } : null,
            body: link && link.preview ? (host, { signal, isStale }) => {
                return renderArtifact(host, hex ? `coral://artifacts/${hex}` : item.uri || '', { server: link.server, board: splitKey(inbox ? item.board_id : model.project).name, filename: name, mediaType: item.media_type, contentURL: link.contentURL }, { signal, isStale, unavailable: () => detailUnavailable(key), renderContent: renderText, openEntry: () => {}, setMeta: () => {} }); } : null,
            actions,
            beforeClose: () => { closeAt = topOfKey(key); },
            onClose: () => { root?.querySelectorAll('tr[aria-current="true"], .ir-row[aria-current="true"]').forEach(r => r.removeAttribute('aria-current')); holdRow(key, closeAt); },
        });
        holdRow(key, openAt);
        root?.querySelectorAll('tr[data-key], .ir-row[data-key]').forEach(r => { if (r.dataset.key === key) r.setAttribute('aria-current', 'true'); else r.removeAttribute('aria-current'); });
    }

    /** Show the team's artifacts in `host`; with `scope` ({ session, server, standalone, name }) one agent's (standalone: it has no team, its list has no search). hooks: onCount(n), emptyText() (the empty list's line, the team page says where its files land). */
    let external = false; // the Inbox folder draws this list's bar itself, on the folder toolbar (inbox_toolbar.js): useBar
    function disposeOwnedBar() {
        if (external) return;
        bar?.dispose?.(); // Release the list bar's document listener before switching agents or hosts.
        bar = null;
    }
    function initModel(project, scope, key) {
        clearPendingBoard(); retryLabels = false;
        artifactState = DT.tableState();
        heldFiles.end(); // a new model or context: no answer asked for the old one counts here (#13949)
        forgetChoices();
        model.controller?.abort();
        Object.assign(model, { project, scope, key, loaded: false, waiting: false, partial: null, versionless: [], items: [], hasMore: false, cursor: '', counts: null, tagCounts: {}, truncated: false, loading: false, error: '', loadingMore: false, filters: scope && scope.standalone ? { ...F.EMPTY } : F.load(scope ? `${project}::agent::${scope.session}` : goalId ? `${project}::goal::${goalId}` : project), kept: new Set() });
        if (goalId) model.filters = { ...model.filters, goal: '', group: 'task' }; // a goal's files open grouped by task (No grouping lasts the visit); the goal is the page's, never a filter
        model.filters = { ...model.filters, sort: serverArtifactSort() };
        disposeOwnedBar();
    }
    /** The Inbox folder's bar (a list bar built by the folder toolbar) is this list's bar: the list neither builds nor places one, and tells it what it holds (names, counts, filters). */
    function useBar(b, project) {
        external = true; bar = b;
        if (project !== model.key) initModel(project, null, project);
        barKey = model.key;
        attachCalendar();
    }
    /** The For review pill of the Inbox folder's toolbar: All and For review with the team tags' count, or nothing while no file carries it. */
    function reviewPills() {
        const sv = Number(model.tagCounts[SAVED]) || 0, n = Math.max(0, (Number(model.tagCounts[REVIEW]) || 0) - sv), ig = Number(model.tagCounts[IGNORED]) || 0, tag = model.filters.tag;
        if (!n && !ig && !sv && tag !== REVIEW && tag !== IGNORED && tag !== SAVED) return null;
        const current = tag === REVIEW ? 'review' : tag === IGNORED ? 'ignored' : tag === SAVED ? 'saved' : 'all';
        const items = [{ key: 'all', label: 'All', count: model.counts ? model.counts.all : model.items.length }, { key: 'review', label: 'For review', count: n }, ...(sv || tag === SAVED ? [{ key: 'saved', label: 'Saved', count: sv }] : []), ...(ig || tag === IGNORED ? [{ key: 'ignored', label: 'Dismissed', count: ig }] : [])]; // an item put away from Needs you with Dismiss (#11579): here to find again and Unignore
        return { label: 'Show artifacts', items, current, onPick: key => setFilters({ ...model.filters, tag: key === 'review' ? REVIEW : key === 'ignored' ? IGNORED : key === 'saved' ? SAVED : '' }) };
    }

    function showArtifacts(host, project, h = {}, scope = null) {
        const key = scope ? `${project}|${scope.session}` : project;
        const sameKey = key === model.key;
        if (!sameKey) {
            initModel(project, scope, key);
        } else if (scope) model.scope = scope;
        hooks = h;
        if (!host.dataset.built) {
            host.dataset.built = '1';
            const page = el('div', 'goals-page goals-table-page');
            const status = el('div', 'team-artifacts-status-live sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
            page.append(status, el('div', 'team-artifacts-body'));
            host.replaceChildren(page);
            disposeOwnedBar();
        }
        root = host.firstChild;
        root.classList.toggle('team-artifacts-layout', !scope && !external && !inbox);
        if (scope && !scope.standalone && project && !external && !inbox) { // an agent with a team: files can be dropped on its list to share them with it (#11376)
            importOnce('./operator_share.js').then(m => m.mountOperatorShare(root, { project, session: scope.session, server: scope.server, name: scope.name, reload: () => loadArtifacts({ keep: true }) })).catch(() => {});
        } else if (!scope && project && !external && !inbox) { // the team's own Artifacts tab (#15317): a visible Add files button shares files with the whole team; on a goal's page (#23709) the same button, for that goal, sits at the same end of the same bar
            importOnce('./operator_share.js').then(m => m.mountOperatorShare(root, { project, session: '', name: '', ...(goalId ? { goalId, label: 'Add files' } : { label: 'Upload', labelTail: ' file' }), primary: true, reload: () => loadArtifacts({ keep: true }) })).catch(() => {});
        } else if (root._share) importOnce('./operator_share.js').then(m => m.unmountOperatorShare(root)).catch(() => {}); // an agent with no team: nothing to share with
        watch();
        draw();
        root._share?.attach(); // the + goes beside the search once the bar is drawn
        wanted = null;
        if (h.find) { // opened from the search box (Cmd+K, task #26958): the list for its words, over what this browser kept, and the picked file open in it
            model.filters = { ...F.EMPTY, q: h.find.query, sort: model.filters.sort };
            if (h.find.file) wanted = { id: h.find.file, name: h.find.name, pages: 0 };
        }
        if (scope && sameKey && model.loaded) return Promise.resolve(); // an agent's tab drawn again (another tab and back) keeps its list until Refresh or another agent
        return loadArtifacts();
    }

    /** An artifact was made from a file of this agent (Share as artifact): its list, when it is the one on screen, reads again; otherwise the next time it is drawn (#10539). */
    function listChanged(sessionId) {
        if (!model.scope || model.scope.session !== sessionId) return;
        model.loaded = false;
        if (root && root.isConnected && root.getClientRects().length) loadArtifacts({ keep: true });
    }

    return { destroy, listChanged, loadArtifacts, showArtifacts, useBar, reviewPills, barCounts, syncCalendar: () => cal?.sync(), setFilters: next => setFilters(next), filters: () => model.filters, teams: () => model.teams, names: () => [...new Set(model.items.flatMap(i => [i.produced_by, i.sent_by]).filter(n => typeof n === 'string' && n))].sort().slice(0, 50) };
}

const teamList = createArtifactsList(); // the team page's and the agent tab's: one at a time on screen
export const { loadArtifacts, showArtifacts } = teamList;
document.addEventListener('artifact-shared', e => teamList.listChanged(e.detail && e.detail.session_id));

export { closeDetailPane };

function copyFileId(it, toast) { // Copy file ID (#14178): off the start path (task #25544). A lazy module may import only startup modules (import_hygiene), and an importOnce before the copy would lose Safari's click over http, so artifact_viewer.js has its own copy.
    const id = fileIdOf(it);
    if (!id) return Promise.resolve(false);
    const say = (t, bad) => { try { toast?.(t, bad); } catch { /* the toast is a courtesy */ } };
    const failed = () => { say('The file ID could not be copied', true); return false; };
    return copyText(id).then(ok => { if (!ok) return failed(); say('File ID copied'); return true; });
}
