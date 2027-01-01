const { beginInboxAction, askInboxAction, paintInboxAction, askFeedbackKey } = await importOnce('./inbox_action_feedback.js');
const HJ = await importOnce('./hub_join.js');
const { captureRowReturn } = await importOnce('./row_focus_return.js'); // a question's Answer takes the keyboard's way back when pressed (task #27551)
const { keepPlace: keepRowsPlace } = await importOnce('./keep_place.js'); // a team's Needs you keeps the reader's place (task #26990)
const FM = await importOnce('./filter_menu.js'); // the one filter control of the list pages (task #24554)
await importOnce('./inbox_press_guard.js'); // refuse a press on a row that moved before the lift (#16616)
import { redrawLiveList } from './list_hooks.js';
import { multipleServers, serverColumns, serverMatches, syncServerField, serverLabel as pagingServerLabel, serverOf, inboxSources, serverChoices } from './inbox_servers.js';
import { onAccountForgotten } from './local_store.js';
import { plural } from './format.js';
import { rememberFocus } from './dom_morph.js';
import { onArtifactsRev } from './artifacts_feed.js';
import { needsYou, askedRow } from './asked_before_restart.js';
const GR = await importOnce('./access_notices.js');
document.addEventListener('coral:grant-notices', () => { updateInboxTab(); renderInboxNav(true); });
const { welcomeRows, runWelcome } = await importOnce('./welcome_items.js');
import { incompleteNote, readGaps } from './needs_incomplete.js';
import { loadPendingSkills, skillRows, skillLine, skillName, openSkill } from './needs_skills.js';
import { doneGoals, nextQuietEnd, quietEndsAt, hideGoalDone, setGoalDoneCount, setClosedByAgentCount, isGoalDoneRead, markGoalDoneRead, markGoalDoneUnread, SETTING as GOAL_DONE_SETTING } from './goal_done.js';
/* The dashboard's own Inbox on the shared sidebar (#7472), loaded the first time the Inbox tab is shown (inbox_tab.js keeps the badge and the counts, which are always there).
 *
 * Three groups, the hub's /inbox order: Needs you (the agents waiting for input, from the live list the dashboard already holds), Tasks (the open tasks assigned to the Operator) and Saved (the
 * messages saved for later). A group's name opens it as a table in the centre (sidebar_groups.js): Needs you is Item, Team, When; Tasks is Task, Priority, State, Team; Saved is Message, Saved, State and
 * one quiet Done or Reopen button per row, with Open and Done as two chips with counts above it. Each row opens its item: an agent (the Agents tab), a task (a page here, which mounts the shared Inbox
 * component, inbox_panel.js, for that one task: its full text and its reply box are the component's own) or a saved message (a page here with Open, Read the whole message and, behind More, Remove).
 * The one search box searches the group on screen: it narrows the rows of Needs you and Tasks, and is the Saved search (the server matches, so it covers every saved message). Saved's Filters and Sort
 * are in Display options. The hub's own framed /inbox is not this: it keeps the frame, full width (inbox_tab.js). */
import { state } from './state.js';
import { isPhoneBar } from './phone_layout.js';

const { activateSavedReviews, mutedReviewItems, mutedWords, reviewItems, reviewStarChanged, unreadReviewItems, reviewErrors, refreshReviews, reviewsChangedOnServer, reviewGroups, setReviewRead, isRead, savedFiles, reviewPages, savedReviewPages, loadMoreReviews, loadMoreSavedFiles, queryReviews, queriedReviews, moreQueriedReviews, retryQueriedReviews, reviewQueryState, reviewQueryKey, reviewFilterOptions, countSavedReviews, reviewPageSummary } = await importOnce('./inbox_reviews.js');
import { failedUnread, refreshRuns, markSeen, runRoute, failureWords } from './automation_runs.js';
import { operatorAsks, operatorAskLoading, refreshOperatorAsks, askLine, askFull, askIsLong, askOpened, askKey, openAskDialog, askSubjects, questionContextNote, yesNoButtons, buttonsOffered } from './operator_asks.js';
import { go, note, backIs, currentRoute } from './nav.js';
import { unreadReviewCount, reviewAttentionCount } from './ask_filter.js'; // the files waiting: the full read's once it has run, else what the computers counted (#13172)

import { build, keyRoute, parse as parseRoute, inboxFolderPath, BOARDS_FOLDER, BOARDS_SUB } from './routes.js';
import { testHooksOn, serverFetch, sessionServer, normServer, boardTeamKey, keyLabel, identityKey, splitKey, goalTeamKey, nativeInbox, nativeNeeds, nativeTasks, nativeSaved, personalInboxNotice, personalInboxAllowed, personalInboxSources, decisionNeedsPerson, LOCAL_SERVER, serverUrl, isCloud } from './server_base.js';
const savedInventory = nativeSaved() ? await importOnce('./saved_inventory.js') : null;
import { teamLabel, serverLabel } from './server_status.js';
import { showView, showToast, OPERATOR_ID, versionLineOf } from './utils.js';
import { registerActions, textOf } from './actions.js';
import { hooks, tableMarkup, registerGroupSource, refreshGroupTable as refreshSharedGroupTable, openGroupTable, foldWayBack, dropPlace } from './sidebar_groups.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
import { showConfirmModal } from './confirm_dialog.js';
import { markReady } from './ready.js';
import { browserLocal } from './safe_storage.js';
import { resolveSessionIdentity, sessionStateInfo } from './session_state.js';
import { pollEvery, isPaused } from './overload.js';
import { onGoalsSeq } from './goals_feed.js';
import { setHidden } from './dom_write.js';
import { loadStyles } from './lazy_styles.js';
import { syncDisplayPanels } from './display_panel.js';
import { onViewShown } from './view_switch.js';
import { importOnce } from './import_once.js';
const { requestHint } = await importOnce('./auth_request_notice.js');
const { isTutorialGuide } = await importOnce('./tutorial_guide.js');
const { isNeedsUnread } = await importOnce('./needs_unread.js'); // the one unread rule (#22675)
const { fileContext } = await importOnce('./artifact_file_context.js');
import { claudeSignedIn, onSigninChange } from './signin_line.js';
import { markHidden } from './visible_marks.js';
const { noteBack, putBack: putPlaceBack, dropBack } = await importOnce('./back_place.js'); // the list's place for Back (task #26991)
const { numbered } = await importOnce('./goal_task_words.js');
import { onInboxHooks, setInboxCount, askOf, updateInboxTab, needsCount } from './inbox_tab.js';
const { inbox, GROUP_MODES, SAVED_KINDS, pickNeedsTab, pickAgentState, pickAgentGroup, pickGroupMode, pickActivityGroupMode, pickShowTasks, pickSavedKind } = await importOnce('./inbox_state.js'); // the remembered choices, in a leaf the folders split out of this file share (audit FE 4)
const { coralInboxAdapter, savedExpandFor, listInboxGoals, goalStateTotals, readGoalStateTotals, goalsReadFailed, goalsUnanswered, goalsUpdateNote, doneGoalsCapped, taskReadState } = await importOnce('./inbox_coral.js');
const { closedGoalRows, madeByPerson, readResults } = await importOnce('./goal_closed_items.js'); // 'Goal closed as done by <agent>' with Reopen: listed, not counted (#15257)
const WA = await importOnce('./inbox_waiting_agent.js'); // the Operator's answered asks and sent comments, still waiting on an agent (#19904, #19916)
const AW = await importOnce('./inbox_agent_wait.js'), { stillWaitingOnAgent } = AW; // what Waiting on an agent says of the agent (#19904)
const { agentLink } = await importOnce('./agent_link.js'); // an agent's name is one shared helper everywhere (#12168)
const { openedFrom, backLabelFor } = await importOnce('./inbox_back_label.js'); // the Back words of the Inbox's task and goal screens (#8861)
const saved = await importOnce('./saved.js');
const { savedRouteOpen } = await importOnce('./saved_routes.js'); // through the Hub a bookmark write is offered only for the routes it reports open (saved.js has read them)
const DT = await importOnce('./data_table.js'); // the one table (#7743): the Tasks group's page is its Tasks columns
await loadStyles('needs_actions.css'); // the actions cell's fixed slots (moved out of the start CSS, #12231)
await loadStyles('inbox_review_groups.css');
await loadStyles('inbox_folders.css'); // the Saved and Starred folders' cards (#19833)
await loadStyles('inbox_bar.css'); // one top bar for every Inbox view: the same slots, so switching views moves nothing they share (task #22925)
await loadStyles('needs_rows_compact.css'); // a computer's Needs you rows, compact: the grid and the labelled buttons (#15722); every rule is under the folded card list, so a phone is unchanged
await loadStyles('empty_state_card.css'); // Saved's empty card, as Needs you's (task #24555)
await loadStyles('inbox_agent_group.css'); // Group by Agent: the heading's icons and layout, the rows without the state they now say once (#20147)
await loadStyles('needs_phone.css'); // a phone's Needs you rows: not in the start's stylesheet (page_weight), loaded with the Inbox before a row is drawn
await loadStyles('inbox_footer.css'); // approved v4: decisions left, common controls right, below the content (#20203)
const { decorateMessage } = await importOnce('./inbox_message.js');
await loadStyles('data_table_goals.css'); // the shared goal-card rules: loaded before the first goals row is drawn, so the old card never shows for a frame (#16663)
const { el } = DT;
const { createInboxRowActions } = await importOnce('./inbox_sidebar_actions.js');
const TF = await importOnce('./task_filters.js');
const TV = await importOnce('./tasks_view.js'); // the one Tasks view
const VL = await importOnce('./view_list.js'); // the mailbox's view list (#7785)
const TB = await importOnce('./task_bulk.js'); // what the selection bar does to the selected tasks
const Toolbar = await importOnce('./team_toolbar.js'); // the selection bar takes the page's toolbar line (mountSelection)
const { mountGoal } = await importOnce('./goal_view.js');
const { arrangeReviewRows, reviewGroupLookup } = await importOnce('./inbox_review_groups.js');
const { needsLedger, needsGroupButton, needsTasksButton, forgetNeedsFocus, needsFilterChip, phoneCountText } = await importOnce('./needs_ledger.js');
const { questionWasRead, markQuestionRead, isQuestionItem } = await importOnce('./needs_question_read.js');
const GoalDecisions = await importOnce('./goal_decisions.js'); // Goals ledger; Inbox itself is lazy (#21846)
const { waitingOnAgent, needsReviewAttention, reviewChangeLabels, hasNewVersion, decidedWithNews, decidedWord, sentBackSince, sentBackChip, sentBackExcerpt, producerArchived } = await importOnce('./inbox_review_state.js');
const { starControl } = await importOnce('./artifact_star.js');
const { askSubjectLinks } = await importOnce('./ask_subject_links.js');
const { mountInboxItem } = await importOnce('./inbox_item_page.js');
const { quietFocus } = await importOnce('./quiet_focus.js');
const GF = await importOnce('./goal_filters.js'); // the Goals folder's search, pills and Filters (#8596)
const GW = await importOnce('./goal_search_words.js'); // the words of a search the State hides matches of (task #26570)
const IT = await importOnce('./inbox_toolbar.js'); // the folders' toolbar on the shared list bar
const { agentCopyButton, copyForAgent } = await importOnce('./agent_copy_button.js');
const NF = await importOnce('./needs_filters.js'); // the Needs you folder's search, pills and Filters (#8604)
const CF = await importOnce('./chat_filters.js'); // the chat folders' Filters (#8603)
let CB = null, calDone = false, calLoad = null; // the lists' Calendar (task #25813): loaded with the first list toolbar, not at start (task #25881); failed, the lists draw without it
const calRange = CF.dateRange;
const ensureCalendar = () => calLoad ||= importOnce('./calendar_button.js').then(m => { CB = m; }, () => {}).finally(() => { calDone = true; });
let AC = null, activityLoading = null, activityLoadError = false; // Activity's ledger and styles wait until its folder opens
function ensureActivity() {
    if (AC || activityLoading || activityLoadError) return;
    activityLoading = Promise.all([importOnce('./inbox_activity.js'), ensureCalendar()]).then(([m]) => {
        AC = m; m.setDays(calRange(activityFilters)); // the kept From/To (the Calendar's days) are in the first read
        if (group === 'activity') { m.refresh(() => renderInboxNav(true)); renderInboxNav(true); }
    }).catch(() => { activityLoading = null; activityLoadError = true; if (group === 'activity') renderInboxNav(true); });
}
function loadingActivity() {
    ensureActivity();
    return { title: 'Activity', rows: [], signature: String(activityLoadError), node: () => {
        const node = DT.el('div', 'empty-state'); node.append(DT.el('p', '', activityLoadError ? 'Activity could not be loaded.' : 'Loading Activity…'));
        if (activityLoadError) { const retry = DT.el('button', 'btn', 'Retry'); retry.addEventListener('click', () => { activityLoadError = false; ensureActivity(); renderInboxNav(true); }); node.append(retry); }
        return node;
    } };
}
const AF = await importOnce('./operator_activity_filters.js'); // its search and Filters
const IA = await importOnce('./inbox_artifacts.js'); // the Artifacts folder (Goal #62): every team's files in one list
const { teamLabelLink } = await importOnce('./team_label_link.js');
const { answeredHere, answerCell: agentAnswerCell, rowActions, readWholeQuestion, promptCell, promptCanSelect, promptDismiss, waitingCell, goalTaskLine } = await importOnce('./inbox_answer.js');
const { trustRows, trustGroupCell, prepareTrustRows, folderPermission, hooksRows, hooksGroupCell, prepareHooksRows } = await importOnce('./inbox_trust_group.js'); // and Codex's hooks review once per team (task #27971)
const answerCell = (s, opts) => s.trustGroup ? trustGroupCell(s) : s.hooksGroup ? hooksGroupCell(s) : agentAnswerCell(s, { ...opts, primaryOpen: true });
const promptFooter = s => { const footer = DT.el('div', 'inbox-v4-footer inbox-mail-footer'); footer.append(promptCell(s, answerCell, moreMenu, needsName, true)); return footer; }; // an unreadable request's Open agent is the main button on the row (#15501); the bare cell keeps it Default (#17450) the choices of a question or a permission, answered from the row (#10400)

/** The agent's own chat card, on the Agents tab (a row that needs an answer shows the chat card, not the terminal saved last, #10141). */
const openInAgents = s => { window.switchNavTab?.('agents'); Promise.resolve(window.selectLiveSession?.(s.name, s.agent_type, s.session_id, sessionServer(s))).then(() => window.showChatView?.()); };
/** A computer cut its list short (#14827): said once under the list. With no filter applied the way out is Filters; with one on and the list still cut, a narrower filter. A list that is complete says nothing. */
// A source can mark its wider scan truncated even when this review page is
// complete. Warn only when it also reports omitted rows or fills the 50-row page.
const cutShort = () => reviewPages().some(p => p.truncated && (p.has_more || p.total > p.loadedCount || p.loadedCount >= 50)) ? (NF.isFiltered(needsFilters) ? 'filtered' : 'open') : '';
function cutShortLine() { // "Showing 8 of 23" (the number it hides, not "cut short"); the Show more button of a computer that has more is under the list (appendReviewPaging), and one that cannot give more says how to get fewer (#17450, 4.14 rule 8)
    const c = cutShort(); if (!c) return null;
    const cut = reviewPages().filter(p => p.truncated && (c === 'filtered' || !(p.has_more && !p.ownerOnly)) && (p.has_more || p.total > p.loadedCount || p.loadedCount >= 50)); if (!cut.length) return null; // a computer that has more says its count on its own Show more line under the list (#19833); one that is cut and has no more says it here
    const shown = cut.reduce((n, p) => n + (p.loadedCount || 0), 0), total = cut.reduce((n, p) => n + Math.max(p.total || 0, p.loadedCount || 0), 0), exact = cut.every(p => p.total > p.loadedCount);
    const more = reviewPages().some(p => p.has_more), tail = more ? '' : c === 'filtered' ? ' Narrow the filters further.' : ' Use Filters to narrow it.';
    return DT.el('p', 'goals-note inbox-cut-short', `Showing ${shown} of ${total}${exact ? '' : '+'}.${tail}`);
}
/** The one quiet line under Needs you when the Operator's own switches keep files out of it (#12144): what and how many, and the way to them (their folder, Artifacts). Never counted, never pushed: a line, not an item. */
// A muted file that is more than a day old and still unread surfaces ONCE, in this quiet line only (never in the badge or a push): the ones already shown in an earlier visit are remembered in this browser, the ones shown
// in this page session stay while it lasts. A muted finished request, release summary or decision is not shown again after that.
const OLD_SEEN_KEY = 'coral-muted-old-seen';
const oldSeen = (() => { try { const v = browserLocal.getJson(OLD_SEEN_KEY, []); return new Set(Array.isArray(v) ? v.map(String) : []); } catch { return new Set(); } })();
const oldShownNow = new Set();
const dayOldMutedFiles = () => mutedReviewItems().filter(a => (a.kind || 'file') === 'file' && !isRead(a) && Date.parse(a.created_at) < Date.now() - 24 * 3600 * 1000 && (oldShownNow.has(a.hex) || !oldSeen.has(a.hex)));

function mutedLine() {
    const words = mutedWords(mutedReviewItems().filter(row => !activeNeedsTeam || row.team === activeNeedsTeam));
    if (!words) return null;
    const old = dayOldMutedFiles().filter(row => !activeNeedsTeam || row.team === activeNeedsTeam);
    for (const a of old) { oldShownNow.add(a.hex); oldSeen.add(a.hex); }
    if (old.length) browserLocal.setJson(OLD_SEEN_KEY, [...oldSeen].slice(-200));
    const p = DT.el('p', 'goals-note inbox-muted-line', `Muted by your settings: ${words}. ${dayOldWords(old)}`);
    const b = DT.el('button', 'btn btn-quiet btn-small', 'Show them'); b.type = 'button';
    b.addEventListener('click', () => openInboxGroup('artifacts'));
    const sw = DT.el('button', 'btn btn-quiet btn-small', 'Change in Settings'); sw.type = 'button'; sw.title = 'Settings, Notifications: What reaches Needs you'; // the switch that muted them is one click away (#16973)
    sw.addEventListener('click', async () => { await window.showSettingsModal?.(); (await importOnce('./settings_nav.js')).openSettingsGroup('needs-you'); });
    p.append(b, ' ', sw);
    return p;
}
/** Under a filtered list of files: how many matches the computers have, and Show more for the next 50 (#13162). */
function moreFilesLine() {
    const f = reviewFilters(), st = f && reviewQueryState();
    if (!st || st.loading || (!st.more && !st.error)) return null;
    const p = DT.el('p', 'goals-note inbox-more-files', st.error || (st.total === null ? `${st.shown} files shown. Show more to check additional files. ` : `Showing ${st.shown} of ${st.total} files for review that match. `));
    if (st.more) { const b = DT.el('button', 'btn btn-quiet btn-small', 'Show more'); b.type = 'button'; b.addEventListener('click', () => { moreQueriedReviews(f); }); p.append(b); }
    if (st.failed) { const b = DT.el('button', 'btn btn-quiet btn-small', 'Retry'); b.type = 'button'; b.addEventListener('click', () => { retryQueriedReviews(f); }); p.append(' ', b); } // the computers that did not answer are asked again, each from where it stopped
    return p;
}
const needsFoot = () => { const parts = [mutedLine(), moreFilesLine(), cutShortLine(), lastSeenLine()].filter(Boolean); if (!parts.length) return null; const wrap = DT.el('div', 'inbox-needs-foot'); wrap.append(...parts); return wrap; };
const CH = await importOnce('./mailbox_chats.js'); // the chat folders (#7776): All chats, Teams, By CLI, Tags
const IR = await importOnce('./inbox_read.js'); // which chats, boards and tasks the person has opened since they changed (#9687)
const { providerName } = await importOnce('./model_labels.js'); // a CLI by its name (Claude, Codex, Antigravity), as the Chats list says it
const { proposalItems, pendingProposals, refreshProposals, onProposalsChanged, proposalActions, openProposalDialog, proposalSummary, proposalSnippet, markedText, carriesInstructions } = await importOnce('./inbox_proposals.js'); // what agents asked to add, waiting for the Operator (#11389)
const { waitingText, shortWait, elapsedMark, refreshWaitAges, WAIT_LIMIT_MS } = await importOnce('./waiting_text.js'); // a lazy module imports only what loads at startup (import_hygiene): this one loads with it

const goalInventoryPending = () => isCloud() && !state.serversKnown && !serverChoices().length;
const $ = id => document.getElementById(id);
const { keepPlace, changesIcon, bookmarkIcon, moreMenu, tidyBulkBar, runActions, skillActions, firstTeamPart, welcomeActions, putBack, focusCameFrom, openPageShell, dayOldWords, needsAbout } = createInboxRowActions({ DT, el, $, openRun, sayLive, runWelcome, refreshGroupTable });
/** The Hub-served dashboard's own Inbox (Goal #100, nativeInbox()): Needs you, Tasks and Saved are the Hub's own pages, drawn in the centre in a frame at the constant addresses below (the addresses coral-hub gave on the board, Oct 27);
 *  the chat folders are native, and so are Goals (GET /api/goals, a View route of every online computer) and Artifacts (GET /api/team-artifacts: a View route the Hub answers owner_only for a grantee, who then has no Artifacts folder, #11071). */
const TASKS_TAB = testHooksOn() && browserLocal.get('coral-test-tasks-tab') === '1'; // the Tasks tab is out for now (#22109); only a dev build started with CORAL_TEST_HOOKS=1 shows it again, for the suites that drive the kept Tasks page (helpers/tasks_tab.js)
const HUB_FRAMES = { needs: '/inbox/hub/needs', tasks: '/inbox/hub/tasks', saved: '/inbox/hub/saved' };
const hubFrame = key => (nativeInbox() && HUB_FRAMES[key] && !((key === 'needs' && nativeNeeds()) || (key === 'tasks' && nativeTasks()) || (key === 'saved' && nativeSaved() && savedInventory?.savedInventoryReady())) ? HUB_FRAMES[key] : ''); // a Hub page's address, or '' when the folder is Coral's own (Needs you with the Hub's `needs: 'native'`, #13446)
const GROUPS = [
    { key: 'needs', label: 'Needs you', search: 'Search waiting on you', short: 'Search' },
    ...(TASKS_TAB ? [{ key: 'tasks', label: 'Tasks', search: 'Search tasks', short: 'Search' }] : []),
    { key: 'goals', label: 'Goals', search: 'Search goals', short: 'Search' }, // the open goals of every team the person runs (GET /api/goals): the team page's goal row plus a Team column (#7776)
    { key: 'artifacts', label: 'Artifacts', search: 'Search artifacts', short: 'Search' }, // every team's artifacts (GET /api/team-artifacts): the team page's list plus a Team filter (Goal #62)
    { key: 'saved', label: 'Saved', search: 'Search saved messages', short: 'Search' }, // the box beside Display options and Expand is narrow: its placeholder is the short words, its name the whole ones
    { key: 'activity', label: 'Activity', search: 'Search activity', short: 'Search' }, // what you did in Needs you (GET /api/activity, the owner's alone, read only; #12070)
];
const GROUP_KEY = 'coral.inbox.tab'; // the group last on screen, kept in this browser
let tasks = [];
let taskPending = null;
/** A folder's name and its search words: the groups above, or a chat folder (its title comes from the chat folders' own list). */
const groupMeta = key => {
    const meta = GROUPS.find(g => g.key === key);
    if (meta) return hubFrame(key) ? { ...meta, search: 'Search the Inbox' } : meta;
    return (CH.CHAT_KEY.test(key) && CH.chatFolder(key) ? { key, label: CH.chatFolder(key).title, search: CH.searchWords(key), short: 'Search' } : null);
};
const DEFAULT_GROUP = nativeInbox() ? 'chats' : 'needs';
const keyOrNeeds = key => key === 'tasks' && !TASKS_TAB ? 'needs' : key; // the Tasks tab is out for now (#22109): a saved or linked /inbox/tasks lands on Needs you
let group = (() => { const v = keyOrNeeds(browserLocal.get(GROUP_KEY)); return groupMeta(v) ? v : DEFAULT_GROUP; })();
const queries = { needs: '', tasks: '', goals: '', artifacts: '', saved: '', activity: '' }; // a chat folder keeps its search as typed under its own key // each group's own search text (lower case; Saved's goes to the server as typed)
let goalMount = null, goalOpener = null, goalScroll = 0, itemMount = null;
const itemOpeners = new Map();
const folderRoute = { view: 'inbox-goals', sub: 'goals' };
const routeForFolder = key => key === 'goals' ? folderRoute : key === 'tasks' ? { view: 'inbox-tasks', sub: 'tasks' } : key === BOARDS_FOLDER ? { view: 'inbox-' + BOARDS_SUB, sub: BOARDS_SUB } : null;
const pageGroup = () => page?.kind === 'goal' ? 'goals' : page?.kind === 'tasks' ? 'tasks' : page?.kind === BOARDS_SUB ? BOARDS_FOLDER : page ? 'saved' : group;
/** A team of the Teams folder opens its team page inside the Inbox (team mock v4, "Via Inbox → Teams"): /inbox/teams/<team>, with the folder in the history before it, so Back and "← Teams" return to the row. */
function openTeamInInbox(team, rowKey) {
    quietFocus($('inbox-view'));
    itemOpeners.set(BOARDS_FOLDER, { key: rowKey, scroll: $('group-table-view')?.scrollTop || 0 });
    note(routeForFolder(BOARDS_FOLDER));
    go({ ...keyRoute('team', team), inbox: true });
}
function openItemRoute(kind, team, id, rowKey) {
    const key = kind === 'tasks' ? 'tasks' : BOARDS_FOLDER, route = routeForFolder(key);
    quietFocus($('inbox-view'));
    itemOpeners.set(key, { key: rowKey, scroll: $('group-table-view')?.scrollTop || 0 });
    note(route);
    go({ ...route, id: team, ...(kind === 'tasks' ? { item: id } : {}) });
}
let page = null; // { kind: 'task', project, id } | { kind: 'saved', id }: the item on screen, or null

// ── Needs you ────────────────────────────────────────────────────────────
// A sign-in (Claude's account menu included) is answered only in the agent's terminal: Coral never answers one, and its row has no answers (askable). The row says where (task #27984), as an ignored wait's does.
const IN_TERMINAL = 'Answer in its terminal.';
const inTerminal = s => (s.waiting_kind === 'login' && !s.sleeping && !/terminal/i.test(s.waiting_summary || '') ? { ...s, waiting_summary: `${String(s.waiting_summary || '').trim()} ${IN_TERMINAL}`.trim() } : s);
const waitingSessions = () => (state.liveSessions || []).filter(s => needsYou(s) && !answeredHere(s)).map(askedRow).map(inTerminal); // an agent that asked something before Coral restarted is listed with its words (#10368)
const teamOf = s => s.board_project ? teamLabel(identityKey(sessionServer(s), s.board_project), s.board_label || '') : ''; // with its computer when a hub has more than one (#8774)
const sentByYou = r => !!r && r.review_sent_by === 'operator'; // the person sent this file for review themselves: the row says so, not who produced the file
const fromOf = (s, withTeam) => { if (s.operatorAsk) return [`from ${markHidden(s.operatorAsk.asker, { strict: true }).trim() || 'an agent'}`, teamOf(s)].filter(Boolean).join(' \u00b7 '); if (!s.review) return ''; const who = markHidden(s.review.produced_by, { strict: true }).trim(), team = withTeam ? teamOf(s) : ''; const n = (s.review.earlier || []).length; return [sentByYou(s.review) ? 'sent by you' : who ? `from ${who}` : 'sender unknown', team, versionLineOf(s.review), n ? `${n} earlier version${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' \u00b7 '); }; // who uploaded a file for review, from the upload's record, what hides or reorders the name written out (markHidden strict), and its team (#11456)
/** The line under a review row that says who sent it: "from <agent> · <earlier versions>", the agent's name the shared link (#12168). */
/** The wait, again, inside the item cell (#13795): a phone's row puts it at the right of the sender's line, so the Waiting column is hidden there; hidden everywhere else (the column says it). */
const commentedQuote = r => WA.commentedQuote(r, !waitingOnAgent(r) && !hasNewVersion(r));
const commentedNode = r => WA.commentedNode(r, !waitingOnAgent(r) && !hasNewVersion(r), saved.ago); // a file you commented on stays in For review with one line (#20735)
const waitMark = s => {
    const text = waitingText(s.waiting_since); if (!text) return [];
    const elapsed = elapsedMark(text);
    const mark = DT.el('span', 'inbox-review-wait'); mark.title = text; mark.dataset.waitSince = s.waiting_since; mark.dataset.waitForm = 'mark';
    const visible = DT.el('span', 'inbox-review-elapsed'); visible.dataset.elapsed = elapsed; visible.setAttribute('aria-hidden', 'true');
    mark.append(DT.el('span', 'sr-only', text), visible); return [mark];
}; // every phone kind uses one compact time; desktop's Waiting cell keeps the full words
/** One phone row for every kind (#13911, the Operator: "Layout A"): the sender or the intro on line one with the time since at its right, then the description, at most two lines; the same grid whatever the kind, so the icon, the time and the line count are the same in every row. `from` is the element that names the sender or the intro. */
const phoneRow = (s, from, desc, extra = [], whole = false) => { const wrap = DT.el('span', 'inbox-review-item inbox-agent-first'), name = DT.el('span', whole ? 'inbox-review-name inbox-whole-name' : 'inbox-review-name', desc); // whole: a waiting agent's question is said whole, wrapped (#14574)
    DT.tipIf(name, desc, () => name.scrollHeight > name.clientHeight + 1); if (extra.length) name.append(' ', ...extra); wrap.append(from, name, ...waitMark(s)); return wrap; }; // a badge that is words (New comments) goes on the description's own line, after it; a row is three lines at most (#13911)
/** A phone card's computer (#14623, the approved phone mock): with two or more computers its name is a small chip on the card's meta line, beside the sender and the time, not a Computer line of its own under the text. */
const addComputerChip = (s, tr) => {
    tr.querySelector('.inbox-computer-chip')?.remove();
    if (!isPhoneLayout() || !multipleServers()) return;
    const item = tr.querySelector('.inbox-review-item.inbox-agent-first'); if (!item) return;
    const label = pagingServerLabel(serverOf(s)); if (!label) return;
    let tags = item.querySelector(':scope > .inbox-review-tags');
    if (!tags) { tags = DT.el('span', 'inbox-review-tags'); const from = item.querySelector(':scope > .inbox-review-from'); if (from) from.after(tags); else item.prepend(tags); }
    const chip = DT.el('span', 'chip chip-tag inbox-computer-chip', label); chip.title = `On ${label}`; tags.append(chip);
};
const introNode = text => DT.el('span', 'inbox-review-from', text);
const fromNode = s => {
    const p = DT.el('span', 'inbox-review-from'), who = sentByYou(s.review) ? '' : String(s.review.produced_by || '').trim(), n = Math.max((s.review.earlier || []).length, (s.review.version || 1) - 1), rest = [versionLineOf(s.review), n ? `${n} earlier version${n === 1 ? '' : 's'}` : ''].filter(Boolean).join(' \u00b7 ');
    if (!who) { p.textContent = [fromOf(s, false), versionLineOf(s.review)].filter(Boolean).join(' \u00b7 '); return p; }
    p.append('from ', agentLink(who, { board: boardTeamKey(sessionServer(s), s.review.team) }), rest ? ' \u00b7 ' + rest : '');
    return p;
};
/** The question the uploader put on a file for review (#11555): one line, an agent's text, so hidden characters are written out and it is drawn as text only. */
const questionOf = s => (s.review && s.review.review_question ? markHidden(s.review.review_question, { strict: true }).replace(/\s+/g, ' ').trim() : '');
/** What a review row says under its name: the question first (what the person is to decide), then who uploaded it and their team (the name stays beside it, Security's condition on #11555). */
const subOf = (s, withTeam) => [s.review ? questionOf(s) : '', fromOf(s, withTeam)].filter(Boolean).join(' \u00b7 ');
/** Whether a Needs you row is unread (#11668): everything that counts in the badge is; a read review and the welcome items (listed, not alarms) are not. */
/** The marker a file's row carries while agents have replied in the Operator's comment thread and they have not opened it (#12026). */
const newCommentsTag = () => { const t = DT.tag('New comments'); t.classList.add('inbox-new-comments'); return t; };
const needsUnread = isNeedsUnread; // the ONE unread rule, shared with the Inbox tab's badge and the sidebar's count (needs_unread.js, #22675)
/** A wide screen with a real pointer shows a row's actions on its hover or focus, and the waiting time where they are the rest of the time (#11669, the operator's Gmail shot); a touch screen and a phone keep the buttons drawn. */
const hoverRows = () => false; // the buttons are always on the row's bottom line, not shown on hover (#15120, the Operator's bottom-row layout)
const hoverWrap = (s, box) => { if (!box || !hoverRows()) return box; const wrap = DT.el('div', 'inbox-actions-hover'), when = waitingText(s.waiting_since); wrap.append(box); if (when) { const w = DT.el('span', 'inbox-row-when', when); w.dataset.waitSince = s.waiting_since; w.dataset.waitForm = 'long'; wrap.append(w); } return wrap; };
/** What goes under a question to the Operator: the whole question when the name above is only its first words, and "Needs your answer" when the name already says all of it (a short question was on the row twice, #11776). */
const askOpen = new Set(); // the questions opened in their rows (#14617): the words past the preview, in place; not kept
// A waiting agent's own question (#14637): the row's line is the server's 200-character summary; when that was cut ("Wants to know: ..." ending in an ellipsis), Show all reads the whole question from the agent's chat state (the same one the answer buttons read), once and only on the click, and the row says it in place.
const agentAskText = new Map(); // key -> the whole question once read; not kept
const agentAskKey = s => `agent-ask:${sessionServer(s)}:${s.session_id}:${s.waiting_since || ''}`;
const asksToKnow = s => /^Wants to know:/.test(askOf(s)); // an agent's question; a terminal dialog's words are its own
const agentAskIsLong = s => asksToKnow(s) ? askOf(s).endsWith('\u2026') : !isItem(s) && String(s.waiting_summary || '').endsWith('\u2026'); // a terminal dialog cut at the server's 200 characters (a Codex folder trust, walk 5 item 3, task #23400) is read whole the same way
const agentAskWords = s => (askOpen.has(agentAskKey(s)) && agentAskText.get(agentAskKey(s))) ? `${asksToKnow(s) ? 'Wants to know: ' : ''}${agentAskText.get(agentAskKey(s))}` : askOf(s);
const agentAskFailed = new Set(); // the questions whose read gave nothing (refused, empty, or the agent moved on): the row says so and offers Try again; nothing is opened
const agentAskToggle = s => {
    const key = agentAskKey(s), opened = askOpen.has(key), failed = agentAskFailed.has(key), who = resolveSessionIdentity(s);
    const toggle = DT.el('button', 'btn btn-quiet btn-small inbox-ask-expand', opened ? 'Show less' : failed ? 'Retry' : 'Show all'); toggle.type = 'button'; toggle.dataset.askKey = key; toggle.setAttribute('aria-expanded', String(opened));
    toggle.setAttribute('aria-label', `${opened ? 'Show less of' : failed ? 'Retry reading the whole of' : 'Show the whole of'} the question of ${who}`);
    toggle.addEventListener('click', async e => {
        e.stopPropagation(); const began = { table: null }, mine = () => { const a = document.activeElement; return !a || a === document.body || a === toggle; }; // the keyboard is on this button (or nowhere): only then does the focus go back to it after the redraw; a person who moved on during the read is left where they are
        document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began }));
        if (askOpen.has(key)) askOpen.delete(key);
        else {
            if (!agentAskText.has(key)) { const whole = await readWholeQuestion(s).catch(() => ''); if (whole) agentAskText.set(key, whole); }
            if (agentAskText.has(key)) { askOpen.add(key); agentAskFailed.delete(key); } else agentAskFailed.add(key); // nothing read: not opened, and the row says so
        }
        const restore = mine();
        needsState.shown = null; renderInboxNav(true); document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began }));
        if (!restore) return;
        const back = () => { const b = [...(teamNeedsMount?.host || $('group-table-view') || document).querySelectorAll('.inbox-ask-expand')].find(x => x.dataset.askKey === key); if (b && document.activeElement !== b) b.focus({ preventScroll: true }); return !!b; };
        if (!back()) requestAnimationFrame(() => { if (!back()) setTimeout(back, 60); });
    });
    return toggle;
};
const agentAskControls = s => { const note = agentAskFailed.has(agentAskKey(s)) ? DT.el('span', 'inbox-ask-note', 'Could not read the whole question. The agent may have moved on.') : null; if (note) note.setAttribute('role', 'status'); return [note, agentAskToggle(s)].filter(Boolean); };
const pruneAgentAsks = rows => { const live = new Set(rows.filter(s => !isItem(s)).map(agentAskKey)); for (const k of [...askOpen]) if (k.startsWith('agent-ask:') && !live.has(k)) askOpen.delete(k); for (const k of [...agentAskFailed]) if (!live.has(k)) agentAskFailed.delete(k); for (const k of [...agentAskText.keys()]) if (!live.has(k)) agentAskText.delete(k); }; // an agent that stopped waiting, or asked something else (the key has its waiting_since), takes its opened, failed and read entries with it (#14697): they were never dropped
const agentAskExtra = s => { if (isItem(s) || !agentAskIsLong(s)) return null; const wrap = DT.el('span', 'inbox-agent-ask'), key = agentAskKey(s); if (askOpen.has(key) && agentAskText.has(key)) wrap.append(NF.openQuestion(DT.el('span', 'inbox-ask-whole'), agentAskText.get(key), `${asksToKnow(s) ? 'Wants to know: ' : ''}${agentAskText.get(key)}`)); wrap.append(...agentAskControls(s)); return wrap; }; // a row of only waiting agents (a one-line mail row): its opened words and the toggle under the line (#14637)
const ARTIFACT_REF = /(coral:\/\/artifacts\/[a-f0-9]{64})/i;
/** A coral://artifacts link in a review's question is a link, not text (#15338, walk 23): it opens that file in the viewer. */
const linkQuestion = (s, tr) => {
    const sub = s.review && (tr.matches('.nl-file-question') ? tr : tr.querySelector('.dt-subtitle')); if (!sub || !ARTIFACT_REF.test(sub.textContent)) return; // a table row's subtitle, or the ledger's question line
    const parts = sub.textContent.split(ARTIFACT_REF), { server, name: board } = splitKey(s.review.team);
    sub.textContent = '';
    for (const part of parts) {
        const hex = ARTIFACT_REF.test(part) ? part.slice(-64).toLowerCase() : '';
        if (!hex) { sub.append(part); continue; }
        const b = DT.el('button', 'btn-link inbox-question-link', `file ${hex.slice(0, 8)}`); b.type = 'button'; b.title = part;
        b.addEventListener('click', e => { e.stopPropagation(); importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(hex, { server, board })).catch(() => {}); });
        sub.append(b);
    }
};
const addAgentAskToggle = (s, tr) => { if (isItem(s) || isPhoneLayout() || !agentAskIsLong(s)) return; const sub = tr.querySelector('.dt-subtitle'); if (sub) sub.after(...agentAskControls(s)); const key = agentAskKey(s); if (askOpen.has(key) && agentAskText.has(key)) { DT.addDetailRow(tr, document.createTextNode(`${asksToKnow(s) ? 'Wants to know: ' : ''}${agentAskText.get(key)}`), 'inbox-ask-whole'); } }; // a wide row's agent question: the toggle under its words, the opened question as a full-width row under it, the table's own detail row (#14637); a phone card has both in phoneRow, a one-line mail row in its extra
const askUnder = a => questionContextNote(a) || 'Needs your answer'; // the row's name now says the whole question (askFull, #14574), so nothing of it goes under the name a second time
/** "3 earlier versions": the older uploads of one artifact that this row stands for (#11533), muted after the file's name on the top line and in the spoken name (#11719). */
/** The number the row's "version N" says: the server's, when the artifact is in a series it recorded, else the older versions of the same file and uploader that this row stands for, and itself (#12081: a second upload by name, with no series, said only "1 earlier version"). */
const versionOf = r => Number(r.version) > 1 ? Number(r.version) : (r.earlier || []).length ? r.earlier.length + 1 : 0;
const earlierWords = r => { const n = Math.max((r.earlier || []).length, (r.version || 1) - 1); return n ? `${n} earlier version${n === 1 ? '' : 's'}` : ''; };
/** "3 earlier versions" as a link: it opens the list of the file's versions (#15285), with Open and Restore; lazy, so the start bundle holds only this line. */
const kindWord = k => (Object.hasOwn(KIND_WORD, k) ? KIND_WORD[k] : ''); const KIND_WORD = { done: 'Finished request', release: 'Release summary', decided: 'Decisions made for you', digest: 'Daily digest' }; // what a report from Coral is called in its row (#19812, the mocks)
const earlierLink = s => {
    const b = DT.el('button', 'inbox-review-earlier default-notice-link', earlierWords(s.review)); b.type = 'button'; b.title = 'See every version of this file';
    b.addEventListener('click', e => {
        e.stopPropagation(); const r = s.review, server = sessionServer(s);
        Promise.all([importOnce('./artifact_version_list.js'), importOnce('./artifact_review.js')]).then(([list, review]) => list.openVersionList({
            anchor: b, hex: r.hex, server, board: splitKey(r.team).name, name: r.name, current: r, earlier: r.earlier,
            open: v => importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(v.hex, { server, filename: r.name, board: splitKey(r.team).name })),
            restore: r.produced_by ? v => review.askToRestore(r.team, r, v) : null,
        })).catch(() => showToast('The versions could not be listed', true));
    });
    return b;
};
const needsName = s => s.grantNotice ? s.display_name : s.waitItem ? (s.waitItem.agent?.name || 'Unknown agent') : s.skillReview ? skillName(s.skillReview) : s.goalDone ? `Goal: ${markedText(s.goalDone.title)}` : s.proposal ? markedText(s.proposal.proposer) : s.review ? s.review.produced_by || 'Unknown agent' : s.autorun ? s.autorun.name : s.operatorAsk ? s.operatorAsk.asker : s.welcome ? s.welcome.title : resolveSessionIdentity(s);
const needsAgentName = s => s.waitItem ? (s.waitItem.agent?.name || 'Unknown agent') : s.proposal ? markedText(s.proposal.proposer) : s.review ? s.review.produced_by || 'Unknown agent' : s.operatorAsk ? s.operatorAsk.asker : s.welcome ? 'Coral' : s.skillReview ? markedText(s.skillReview.publisher_agent || '') : s.grantNotice || s.goalDone || s.autorun || s.goalClosed ? '' : resolveSessionIdentity(s);
// With a filter on, the file rows are what the computers answer for it (#13162, Stage 1): the first 50 matches of each team with Show more; until the answer is in, the rows of the whole list the page already holds, matched as before.
const plainTeam = t => { for (const c of ['This computer', ...(state.servers || []).map(sv => serverLabel(sv.id))]) if (c && t.endsWith(` · ${c}`)) return t.slice(0, -(c.length + 3)); return t; }; // a team the list names with its computer ('skyline · This computer', #8774): the reviews' own query knows only the team's name
const reviewFilters = () => { const f = NF.clean(activeNeedsTeam ? { ...needsFilters, team: splitKey(activeNeedsTeam).name, server: splitKey(activeNeedsTeam).server } : needsFilters.team ? { ...needsFilters, team: plainTeam(needsFilters.team) } : needsFilters); return reviewQueryKey(f) ? f : null; };
const reviewRows = () => { const f = reviewFilters(); queryReviews(f || needsFilters); const asked = f ? queriedReviews(f) : null; return (asked || reviewItems()).map(a => ({ queried: !!asked, review: a, goal: a.goal_id && a.goal_title ? { id: a.goal_id, title: String(a.goal_title), board: a.team } : null, task: a.task_id ? { id: a.task_id, title: String(a.task_title || '') } : null, session_id: a.reviewKey, display_name: a.name, board_project: splitKey(a.team).name, server: splitKey(a.team).server, waiting_kind: 'review', waiting_summary: 'For review', waiting_since: sentBackSince(a) })); };
/** A failed run of a job or workflow that nobody has opened (#9296): a row of Needs you like a review, opened on its job's or workflow's page, dismissed (marked opened) without opening it. */
const runRows = () => failedUnread().map(r => ({ autorun: r, session_id: `automation-run:${r.key}`, display_name: r.name, board_project: '', server: '', waiting_kind: 'run', waiting_summary: failureWords(r) ? `Run failed: ${failureWords(r)}` : 'Run failed', waiting_since: r.finishedAt || r.at }));
/** What agents asked to add to a team, waiting for the Operator (#11389): a row of Needs you like a review, opened in its dialog. */
const proposalRows = () => proposalItems().map(p => ({ proposal: p, session_id: p.rowKey, display_name: markedText(p.proposer), board_project: splitKey(p.board_id).name, board_label: markedText(p.board_label || ''), server: p.server || LOCAL_SERVER, waiting_kind: 'proposal', waiting_summary: proposalSummary(p), waiting_since: p.created_at }));
/** An active goal whose tasks are all done (#11825): ONE row of Needs you, "Goal #N looks done: <title>" with its Done-when line; Close goal, Not yet and Dismiss. Each computer keeps its own goal identity and actions. */
const goalTeamHere = g => { const k = splitKey(g.board_id); return k.name ? identityKey(k.server, k.name) : ''; };
let uncommittedMod = null, uncommittedLoading = null; // team_uncommitted.js, loaded the first time a goal looks done (#17284)
const uncommittedNote = g => { // "3 files in shop not committed" on a goal's row, for a team on this computer; read in the background and the list drawn again when it arrives
    if (splitKey(g.board_id).server !== LOCAL_SERVER) return '';
    if (!uncommittedMod) { uncommittedLoading ||= importOnce('./team_uncommitted.js').then(m => { uncommittedMod = m; renderInboxNav(true); }).catch(() => { uncommittedLoading = null; }); return ''; } // a failed load is forgotten, so the next redraw tries again (#19340); one load and one redraw for the whole list, not one per goal row
    uncommittedMod.loadNote(splitKey(g.board_id).name, () => renderInboxNav(true));
    return uncommittedMod.noteFor(splitKey(g.board_id).name);
};
const goalDoneRows = () => noteListed(doneGoals(goals, goalTeamHere)).map(g => ({ goalDone: g, session_id: `goal_done:${goalTeamHere(g)}:${g.id}`, display_name: `Goal: ${markedText(g.title)}`, board_project: splitKey(goalTeamHere(g)).name, server: splitKey(goalTeamHere(g)).server, waiting_kind: 'goal_done', waiting_summary: [(g.done_when || g.doneWhen) ? `Done when: ${markedText(g.done_when || g.doneWhen)}` : 'Every task is done.', uncommittedNote(g)].filter(Boolean).join(' \u00b7 '), waiting_since: quietEndsAt(g) ? new Date(quietEndsAt(g)).toISOString() : (g.looks_done_at || g.updated_at) })); // since the row appeared: its last task's completion (#12081) plus the quiet period (#12161), not since the goal was made or edited
const noteListed = rows => { importOnce('./goal_done_listed.js').then(m => m.noteListed(rows, goalTeamHere)).catch(() => {}); return rows; }; // the rows drawn are told to the computer once each: its "shown once" entry (#21470)
let closedGoals = [], closedReadAt = 0; // goals closed as done lately, read at most once a minute apart from the open goals (#15257)
const closedByAgentRows = () => String(state.settings?.inbox_goal_closed).toLowerCase() !== 'true' ? [] : closedGoalRows(closedGoals, goalTeamHere, { reopen: async g => { try { const r = await (await importOnce('./goal_write.js')).goalWrite(g.board_id, 'goal_update', g.id, `/goals/${g.id}`, 'PATCH', { subscriber_id: OPERATOR_ID, state: 'active' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); closedGoals = closedGoals.filter(x => !(x.id === g.id && x.board_id === g.board_id)); syncGoalDoneCount(); sayLive(`Reopened goal #${g.id}. The team read it on the board.`); showToast(`Goal #${g.id} reopened. The team read it on the board.`); refreshGoals(true); renderInboxNav(true); } catch (e) { showToast(`Not reopened: ${e && e.message || 'try again'}`, true); } }, open: (g, item) => openClosedResult(g, item), dismissed: () => { syncGoalDoneCount(); renderInboxNav(true); } });
/** A finished goal's result (task #25094): the goal's page on its Artifacts tab with the file open, and Back returns to Needs you as it was. */
function openClosedResult(g, item) {
    const focusedRow = document.activeElement?.closest?.('tr[data-key], .nl-row[data-needs-key]');
    itemOpeners.set('needs', { key: focusedRow?.dataset.key || focusedRow?.dataset.needsKey || '', scroll: $('group-table-view')?.scrollTop || 0 });
    goalArtifactIntent = { team: g.board_id, id: g.id, tab: 'artifacts', item, files: {} };
    go({ ...folderRoute, id: g.board_id, item: g.id });
}
const goalDoneLine = g => `Goal looks done: ${markedText(g.title)}`;
/** A question an agent asked the Operator (post --ask, wait --operator, #11417): a row of Needs you, opened whole in a dialog with a Reply box. */
// Identical question text can represent distinct scopes. Never answer one as a duplicate of another.
function separateRequests(ask) {
    const copies = ask.duplicates || [];
    if (!requestHint(ask) && !copies.some(requestHint)) return [ask];
    const all = [ask, ...copies], plain = all.filter(a => !requestHint(a));
    const scoped = all.filter(requestHint).map(a => ({ ...a, duplicates: [] }));
    if (plain.length) scoped.push({ ...plain[0], duplicates: plain.slice(1) });
    return scoped;
}
const askRows = () => operatorAsks().flatMap(separateRequests).map(a => ({ operatorAsk: a, session_id: askKey(a), display_name: a.asker, board_project: a.board, board_label: a.board_label || '', server: a.server || '', waiting_kind: 'ask', waiting_summary: lineOfAsk(a), waiting_since: a.at }));
// A question's one line, by its words: a draw reads the rows several times and a busy Needs you has 230 questions, each line a dozen Markdown passes (task #27105). askLine reads only the text.
const askLines = new Map();
const lineOfAsk = a => { const t = String(a?.text ?? ''); let l = askLines.get(t); if (l === undefined) { if (askLines.size > 2000) askLines.clear(); askLines.set(t, l = askLine(a)); } return l; };
const isItem = s => !!(s.grantNotice || s.waitItem || s.review || s.autorun || s.proposal || s.goalDone || s.skillReview || s.operatorAsk || s.welcome); // a row that is not an agent: a review or a run, shown as an item
const needsDetails = s => !isItem(s) && !!s.agent_type && !askOf(s); // #12740: a missing agent question gets a placeholder in any table
// What waits on each row (#11442, #11455): the server's waits_on_this on an agent row and on a review row, said by inbox_blockers.js (lazy); until it has loaded, or on a row without the field, the row says nothing and looks as it did.
let BL = null;
let LS = null; // the last-known rows of computers that went offline (#15380, C): loaded the first time a Hub has a registered computer, nothing of it at start
const needLastSeen = () => { if (LS || !state.hub || !(state.servers || []).some(s => s && s.id && s.id !== 'local')) return; importOnce('./inbox_last_seen.js').then(m => { LS = m; refreshGroupTable('hub-inbox'); }).catch(() => {}); };
const lastSeenLine = () => (LS ? LS.node(state.servers || []) : null);
const markTitle = t => markHidden(t, { strict: true }); // a task's or a goal's title is an agent's text: what hides or reorders it is written out (#11442, #11399)
const waitsOf = s => (BL ? BL.infoOf(s.review ? s.review.waits_on_this : s.waits_on_this) : null);
const closesCallout = s => { const g = waitingOnAgent(s.review) ? waitsOf(s)?.closes : ''; if (!g) return []; const c = DT.el('span', 'inbox-closes-goal'); c.append(DT.el('span', 'inbox-closes-label', 'Last task of goal'), DT.el('span', 'inbox-closes-text', `\u201c${markTitle(g)}\u201d`)); return [c]; }; // the goal a sent-back file would close, as the mock shows it
const blocksOf = s => { if (!BL || NF.kindOf(s) === 'permission') return ''; let info = waitsOf(s); if (info?.closes && waitingOnAgent(s.review)) { if (!info.count) return ''; info = { ...info, closes: '' }; } return BL.phraseOf(info, markTitle); }; /* a sent-back row's green Last task of goal callout names the goal: the blockers line does not name it again (#20190, walk item 10; mock v3 .ib-callout-success) */ // mock v3: a permission row has only its Task chip, no 'waits on this' (#20146)
const blocksShortOf = s => (BL ? BL.shortPhraseOf(waitsOf(s), markTitle) : ''); // a phone's one-line row
function askBlockers() { // loaded once, when a row carries the field; the table is drawn again with the phrases
    if (BL || !allNeeds().some(s => (s.review || s).waits_on_this)) return;
    importOnce('./inbox_blockers.js').then(m => { BL = m; refreshGroupTable('hub-inbox'); }).catch(() => {});
}
let answered = '', answeredTimer, answeredSawEmpty = false; // what an answer given here went through as, for five minutes: the row is gone and the list says so (#10720)
const answeredRows = new Map(); // `${server}:${session_id}` -> { began, at }: a row answered here, waiting for the agent to stop waiting (#14408)
document.addEventListener('coral:inbox-answered', e => { clearTimeout(answeredTimer); answered = e.detail.said; answeredSawEmpty = false; answeredTimer = setTimeout(() => { answered = ''; renderInboxNav(true); }, 3e5); if (e.detail.began && e.detail.session_id) {
        const k = `${e.detail.server || ''}:${e.detail.session_id}`;
        answeredRows.set(k, { began: e.detail.began, at: Date.now() });
        // The server clears the agent's wait while it answers, so the feed can have taken the row out of the data before this event: that redraw was held under the resting pointer, and nothing would draw again for 2 s (task #24040). The row is gone from the data: its one unheld redraw is now.
        if (!needsRows().some(s => `${sessionServer(s)}:${s.session_id}` === k)) { answeredRows.delete(k); document.dispatchEvent(new CustomEvent('coral:action-result', { detail: e.detail.began })); }
    }
    renderInboxNav(true); redrawLiveList(); // the folder counts and the team lines drop it now too, not only an emptied list (task #28607)
});
const waitRows = () => { WA.load({ onChange: () => renderInboxNav(true) }); const shown = new Set(reviewItems().filter(a => waitingOnAgent(a) || WA.commentedNode(a, !waitingOnAgent(a) && !hasNewVersion(a), saved.ago)).map(a => String(a.id || '').toLowerCase())); return WA.rows(hex => shown.has(hex)); }; // a sent-back file is one row, not also a 'Comment sent' (#20017); a comment shown on its For review row is not listed twice (#20735)
const everyNeed = () => [...GR.rows(), ...waitingSessions(), ...reviewRows(), ...waitRows(), ...runRows(), ...proposalRows(), ...goalDoneRows(), ...skillRows(), ...askRows(), ...closedByAgentRows()]; // no Getting started items: uncounted (#19274)
let activeNeedsTeam = '';
let teamNeedsMount = null;
const forNeedsTeam = (row, team) => !!row.board_project && boardTeamKey(sessionServer(row), row.board_project) === team;
const allNeeds = () => { const rows = everyNeed().filter(row => !activeNeedsTeam || forNeedsTeam(row, activeNeedsTeam)); prepareTrustRows(rows, () => renderInboxNav(true)); prepareHooksRows(rows, () => renderInboxNav(true)); return rows.map(s => folderPermission(s) ? { ...s, waiting_kind: 'permission' } : s); };

const needsText = s => [s.grantNotice ? s.waiting_summary : '', s.waitItem ? `${WA.titleOf(s.waitItem)} ${s.waiting_summary} ${s.display_name}` : '', s.operatorAsk ? `${s.operatorAsk.asker} ${askLine(s.operatorAsk)}` : '', s.proposal ? `${s.proposal.title} ${s.proposal.proposer}` : '', s.goalDone ? `${s.goalDone.title} ${s.waiting_summary}` : '', s.skillReview ? `${skillName(s.skillReview)} ${s.waiting_summary}` : '', s.review?.name || '', s.autorun ? `${s.autorun.name} ${s.waiting_summary}` : '', needsName(s),resolveSessionIdentity(s), sessionStateInfo(s).label, askOf(s), teamOf(s), s.goal?.title || '', s.task?.title || ''].join(' ').toLowerCase();
let needsFilters = NF.loadFilters(), needsBar = null;
if (needsFilters.kind === 'welcome') needsFilters = NF.clean({ ...needsFilters, kind: '' });
const joinCardsAllowed = (ignoreKind = false) => inbox.needsTab !== 'agent' && !activeNeedsTeam && !(ignoreKind ? ['team', 'agent', 'goal', 'longer'] : ['kind', 'team', 'agent', 'goal', 'longer']).some(k => needsFilters[k]) && (!needsFilters.server || needsFilters.server === LOCAL_SERVER);
const needsKinds = ['review', 'permission', 'question', 'goal_done', ...NF.KINDS.filter(k => !['review', 'permission', 'question', 'goal_done', 'welcome', 'answered_ask', 'comment_sent'].includes(k))]; // the pills of Waiting on you; the second tab names its own
// The two tabs of Needs you (#19904, the approved two-tab mock): Waiting on you (default) and Waiting on an agent (files the Operator sent back). Kept in this browser; a team's own page shows both together, as before.
let tabPicked = false; // walk 5 item 4 (task #23400): the remembered tab opens unless it is empty and the other has items, once per page, before the person picks a tab; the remembered choice is kept
const reviewsIn = () => reviewPages().every(x => x.ownerOnly || x.loaded || x.error); // no page yet (no team) is nothing to wait for
const tabKinds = { you: '', agent: '' }; // the kind pill of each tab, kept apart
const isAgentRow = s => !!(s.waitItem || (s.review && stillWaitingOnAgent(s.review)));
const refOf = s => s.review || s.agentRef; // what the agent-state reader takes: a file's own fields, or the item's agent and team // a reply from the agent brings the file back to Waiting on you
// Waiting on an agent has options of its own: the agent's state in the Filters panel, and Agent / Goal / None in the header's one Group by (task #23162, mock v3). Kept in this browser; the other tab never sees them.
const agentHeading = r => { const ws = AW.agentWaitState(refOf(r)), who = markHidden(ws.who || 'Unknown agent', { strict: true }); return { key: `agent:${ws.who}`, label: `${who}${ws.state ? ` \u00b7 ${AW.STATE_WORD[ws.state]}` : ''}` }; }; // Group by Agent: a heading per agent, with its state
const groupedAgents = () => inbox.agentGroup && inbox.needsTab === 'agent'; // grouped by agent, the heading says who and in what state: a row does not say it again (mock v3, #20147)
const goalHeading = (r, rows) => { const g = r.goal && r.goal.id ? r.goal : null, n = rows.filter(x => isAgentRow(x) && !x.review?.starred && (g ? x.goal?.id === g.id : !x.goal?.id)).length; return { key: `goal:${g ? g.id : 'none'}`, label: `${g ? `Goal #${g.id}${g.title ? ` \u00b7 ${markHidden(String(g.title), { strict: true })}` : ''}` : NO_GOAL} \u00b7 ${n} waiting` }; }; // Group by Goal on Waiting on an agent (mock v3): a heading per goal, rows with none under No goal
const agentStateOk = s => !inbox.agentState || AW.agentWaitState(refOf(s)).state === inbox.agentState;
const inTab = s => (inbox.needsTab === 'agent' ? isAgentRow(s) && agentStateOk(s) : !isAgentRow(s));
const setAgentState = v => { pickAgentState(v); needsOrder = null; needsState.shown = null; renderInboxNav(true); };
const setAgentGroup = v => { pickAgentGroup(v); needsOrder = null; needsState.shown = null; renderInboxNav(true); };
/** The Filters-panel field of Waiting on an agent: Agent state (All, Awake, Asleep, Archived). Its Group by is the header's (task #23162). */
const agentFields = () => {
    const field = (cls, label, value, options, onChange) => { const l = DT.el('label', `list-bar-field ${cls}`), sel = DT.el('select', 'field list-bar-select'); for (const [v, t] of options) { const o = DT.el('option', null, t); o.value = v; sel.append(o); } sel.value = value; sel.addEventListener('change', () => onChange(sel.value)); l.append(DT.el('span', 'list-bar-field-label', label), sel); return l; };
    return [field('inbox-agent-state-field', 'Agent state', inbox.agentState, [['', 'All'], ['awake', 'Awake'], ['asleep', 'Asleep'], ['archived', 'Archived']], setAgentState)];
};
const setNeedsTab = tab => { tabPicked = true; if (tab === inbox.needsTab) return; tabKinds[inbox.needsTab] = needsFilters.kind; pickNeedsTab(tab); needsFilters = { ...needsFilters, kind: tabKinds[tab] || '' }; persistNeedsFilters(); needsOrder = null; needsState.shown = null; liveGoals(); renderInboxNav(true); };
const GROUP_MODE_LABEL = { none: 'None', goal: 'Goal', task: 'Goal and task' };
// Group by (#14729): None (default), Goal, Goal and task. Kept in this browser; old checkbox 'on' maps to Goal and task.
// Show tasks (goal #347, task #22404): with Group by Goal, a task's row over its items; Off unless turned On in this browser (task #28914).
let needsTaskTick = 0;
const setNeedsShowTasks = on => { pickShowTasks(on); needsState.shown = null; renderInboxNav(true); };
const setGroupMode = mode => { pickGroupMode(mode); needsState.shown = null; renderInboxNav(true); };
// Activity keeps a Group by of its own (#22043): Needs you's key above stays Needs you's; the first load after the split copies today's shared choice into Activity's key once, then each page reads and saves only its own.
const setActivityGroupMode = mode => { pickActivityGroupMode(mode); renderInboxNav(true); };
/** The Group by option of a Filters panel: a labelled choice, named for a screen reader as a group of its own. `value` and `onChange` are the page's own choice (#22043). */
const groupModeField = (id, cls, value = inbox.groupMode, onChange = setGroupMode) => { const label = DT.el('label', `list-bar-field ${cls}`), select = DT.el('select', 'field list-bar-select inbox-group-mode'); select.id = id; for (const m of GROUP_MODES) { const o = DT.el('option', null, GROUP_MODE_LABEL[m]); o.value = m; select.append(o); } select.value = value; select.addEventListener('change', () => onChange(select.value)); label.append(DT.el('span', 'list-bar-field-label', 'Group by'), select); return label; };
// Which task headings are open or shut, as the person last left them (this browser only); a task not touched yet is open while anything in it is unread, shut otherwise (#14441).
const TASK_OPEN_KEY = 'coral-inbox-task-open';
const taskOpenState = (() => { try { const v = browserLocal.getJson(TASK_OPEN_KEY, {}); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } })();
// A heading's own toggle is the person's action on the table (#14373's rule): its redraw is not held under a resting pointer. The action names the table it began in and asks that one for the redraw once the state has changed.
const ownRedraw = change => { const began = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began })); change(); document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began })); };
const taskHeads = { open: (key, hasUnread) => (typeof taskOpenState[key] === 'boolean' ? taskOpenState[key] : hasUnread), toggle: (key, open) => ownRedraw(() => { taskOpenState[key] = open; const keys = Object.keys(taskOpenState); if (keys.length > 200) delete taskOpenState[keys[0]]; browserLocal.setJson(TASK_OPEN_KEY, taskOpenState); needsState.shown = null; renderInboxNav(true); }) };
taskHeads.setAll = (keys, open) => ownRedraw(() => { for (const k of keys) taskOpenState[k] = open; for (const k of Object.keys(taskOpenState).slice(0, -200)) delete taskOpenState[k]; browserLocal.setJson(TASK_OPEN_KEY, taskOpenState); needsState.shown = null; renderInboxNav(true); });
const storyOpenState = new Set(); // task headings whose story is on: history, so shut until asked for, and not kept (#14444)
taskHeads.storyOpen = key => storyOpenState.has(key);
taskHeads.toggleStory = (key, on) => ownRedraw(() => { if (on) storyOpenState.add(key); else storyOpenState.delete(key); needsState.shown = null; renderInboxNav(true); });
const NO_GOAL = 'No goal';
/** Files for review still to read (#16619): the active window's, not an unfinished page from another filter. A count drawn while it holds is a lower bound and says so with a '+' until the last page is in (#22206: kept on the ledger). */
// The first draw can show questions before the review page arrives. Keep rows usable while counts settle (#27060).
let firstCountsReady = false;
const askLoadingNote = () => operatorAskLoading().map(server => `Loading questions from ${server === LOCAL_SERVER ? 'This computer' : serverLabel(server)}…`).join(' ');
const needsCountLoading = () => !activeNeedsTeam && (!firstCountsReady || !reviewsIn() || operatorAskLoading().length > 0);
const moreReviewsToCome = () => (reviewFilters() ? !!reviewQueryState()?.more : reviewPages().some(p => p.has_more));
const reviewSourceLabel = key => `${keyLabel(key)} · ${splitKey(key).server === LOCAL_SERVER ? 'This computer' : serverLabel(splitKey(key).server)}`;
const goalLabel = s => { const a = needsAbout(s); return a.goalId && a.goalTitle ? String(a.goalTitle) : NO_GOAL; }; // the goal a row's task serves (a review's artifact roll-up, #8579; an agent's task, #7302; a question asked on a goal's task, task #23413), or the words for none: the goal the ledger groups the row under, so a Goal filter keeps every row of its group
const needsCtx = { text: needsText, teamOf, nameOf: needsAgentName, goalOf: goalLabel };
const matchesNeeds = (s, filters) => NF.matches(s, s.queried ? { ...filters, q: '', team: '', agent: filters.agent === 'Unknown agent' ? filters.agent : '', longer: '', goal: reviewQueryState()?.goalFiltered ? '' : filters.goal } : filters, needsCtx) && serverMatches(s, filters);
let needsNewOnly = false;
const orderedNeeds = () => NF.ordered(allNeeds().filter(s => inTab(s) && (!needsNewOnly || inbox.needsTab !== 'you' || needsUnread(s)) && matchesNeeds(s, needsFilters)), inbox.needsTab === 'agent' ? { ...needsFilters, sort: 'oldest' } : needsFilters, s => (BL ? BL.weightOf(waitsOf(s)) : 0));
let needsOrder = null; // what the person has seen, in its order (#12636): a computer that answers late adds its rows at the end, it never moves the ones under the finger
const needsKey = s => `${sessionServer(s)}:${s.session_id}`;
const filteredNeeds = () => { const kept = NF.keepOrder(orderedNeeds(), needsKey, needsOrder, JSON.stringify([needsFilters, queries.needs]), s => sessionServer(s) !== 'local'); if (needsOrder?.sig !== kept.memory.sig) needsState.unreadOrder = null; needsOrder = kept.memory; return kept.rows; };
// The rows and the overflow menu must apply the same per-producer cutoff.
const needsReviewGroups = rows => {
    const files = rows.filter(s => s.review && !s.review.starred);
    const retained = new Set(files.filter(s => needsState.unreadOrder?.has(needsKey(s))).map(s => s.review.reviewKey));
    return reviewGroups(files.map(s => s.review), retained);
};
const needsOverflow = () => needsReviewGroups(filteredNeeds()).filter(g => g.more.length);
/** Grouped on Waiting on an agent, every row of one agent (or one goal) sits together, in the order of the group's first row: a divider is drawn where the group changes, so a thread row and a file row of one agent apart would each get a heading (#20190, walk item 9: two Writer headings). */
const clusterAgentRows = rows => { if (inbox.needsTab !== 'agent' || !(inbox.agentGroup || inbox.agentGoal)) return rows; const keyOf = (r, i) => isAgentRow(r) && !r.review?.starred ? (inbox.agentGroup ? `agent:${AW.agentWaitState(refOf(r)).who}` : `goal:${r.goal?.id || 'none'}`) : `row:${i}`, by = new Map(); rows.forEach((r, i) => { const k = keyOf(r, i); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }); return [...by.values()].flat(); };
let liveAttention = null;
if (!isCloud()) importOnce('./live_needs.js').then(m => {
    liveAttention = m;
    m.watchLiveAttention(() => { updateInboxTab(); renderInboxNav(true); });
    m.refreshLiveAttention();
}).catch(() => {});

const needsRows = () => {
    const all = filteredNeeds(), visible = new Set(needsReviewGroups(all).flatMap(g => g.rows.map(a => a.reviewKey)));
    return [...hooksRows(trustRows(clusterAgentRows(arrangeReviewRows(all.filter(s => !s.review || s.review.starred || visible.has(s.review.reviewKey)), inbox.groupReviews)), () => renderInboxNav(true)), () => renderInboxNav(true)), ...(activeNeedsTeam || inbox.needsTab !== 'you' || NF.isFiltered(needsFilters) ? [] : welcomeRows())]; // Getting started: on Waiting on you only, last, and only while nothing is filtered: a filtered view lists only what matches (task #23413, the Operator; it was untouched by search and filters, #19274); the header and unread badges count the first-team row too (#27875)
};
/** The Needs you folder's toolbar (#8604): the search, the kind pills (All, Permission, Question, Needs input), the Filters icon (Team, Agent, Waiting longer than, Sort), the chips of what is on. */
function inboxNeedsToolbar() {
    if (!needsBar) {
        needsBar = IT.folderToolbar({
            idp: 'inbox-needs', noun: 'agent', searchLabel: 'Search waiting on you',
            ...(inbox.needsTab === 'agent' ? {} : { sorts: { values: NF.SORTS, labels: NF.SORT_LABEL, aria: 'Sort by how long they have waited' } }), // Waiting on an agent is always longest waiting first, as its line says (#20017)
            fields: [
                { type: 'select', key: 'team', id: 'inbox-needs-team', label: 'Team', values: [], labels: {}, any: activeNeedsTeam ? `This team: ${keyLabel(activeNeedsTeam)}` : 'Any team' },
                { type: 'select', key: 'agent', id: 'inbox-needs-agent', label: 'Agent', values: [], labels: {}, any: 'Any agent' },
                { type: 'select', key: 'goal', id: 'inbox-needs-goal', label: 'Goal', values: [], labels: {}, any: 'Any goal' },
                { type: 'select', key: 'longer', id: 'inbox-needs-longer', label: 'Waiting longer than', values: NF.LONGER, labels: NF.LONGER_LABEL, any: 'Any time' },
            ],
            model: { EMPTY: NF.EMPTY, clean: NF.clean, chips: NF.chips, isFiltered: NF.isFiltered, without: NF.without },
        }, next => {
            needsFilters = next; persistNeedsFilters(); queries.needs = next.q.toLowerCase();
            const input = $('inbox-search'); if (input && group === 'needs') input.value = next.q; // the sidebar's box shows the same words
            renderInboxNav(true);
        });
    }
    const all = allNeeds();
    const facets = reviewFilterOptions();
    const rowTeams = all.map(teamOf).filter(Boolean), teams = [...new Set([...rowTeams, ...facets.teams.filter(t => !rowTeams.some(r => plainTeam(r) === t && r !== t))])].sort(), // the reviews' plain 'skyline' is the rows' 'skyline · This computer': one choice, not two (and the plain one matched no row, so it hid permissions and questions)
 names = [...new Set([...all.map(needsAgentName).filter(Boolean), ...facets.agents])].sort();
    const goalNames = [...new Set([...all.filter(s => s.review || s.goal).map(goalLabel).filter(title => !facets.goals.some(g => g.title === title)), ...facets.goals.map(g => g.value)])].sort((a, b) => (a === NO_GOAL) - (b === NO_GOAL) || a.localeCompare(b)); // review rows and rows with a goal: "No goal" last
    if (!NF.isFiltered(needsFilters) && !inbox.agentState) { const theirs = all.filter(isAgentRow).length; tabTotals.agent = theirs; tabTotals.you = all.length - theirs + (activeNeedsTeam ? 0 : HJ.joinCount()); }
    if (!tabPicked && !activeNeedsTeam && reviewsIn() && (NF.isFiltered(needsFilters) || inbox.agentState || tabTotals.you || tabTotals.agent)) { // settles on the first list with something in it
        tabPicked = true; const other = inbox.needsTab === 'agent' ? 'you' : 'agent';
        if (!NF.isFiltered(needsFilters) && !inbox.agentState && !tabTotals[inbox.needsTab] && tabTotals[other]) { tabKinds[inbox.needsTab] = needsFilters.kind; inbox.needsTab = other; needsFilters = { ...needsFilters, kind: tabKinds[other] || '' }; }
    }
    const rows = all.filter(s => inTab(s) && matchesNeeds(s, { ...needsFilters, kind: '' }));
    // Kind chips describe the rows selected, including read items.
    // Unread attention remains in the folder and Inbox notification badges.
    const gettingStarted = inbox.needsTab === 'you' && !activeNeedsTeam ? welcomeRows().length + (joinCardsAllowed(true) ? HJ.joinCount(needsFilters.q) : 0) : 0; // the rows Getting started draws on Waiting on you are in All, the total and unread attention, as the ledger counts them (#27875)
    const shownKinds = needsKinds.filter(k => k === needsFilters.kind || rows.some(s => NF.kindOf(s) === k)); // the kind picked stays listed with nothing of it waiting: the Kind control names it and its menu checks it, the way back to All (task #23567)
    const counts = shownKinds.map(k => rows.filter(s => NF.kindOf(s) === k).length);
    const moreReviews = moreReviewsToCome(), loading = needsCountLoading(); // keep the active-window paging guard from integ
    const agentKinds = [['review', 'Sent back'], ['answered_ask', 'Answered ask'], ['comment_sent', 'Comment sent']].map(([key, label]) => ({ key, label, count: rows.filter(x => (x.waitItem ? x.waitItem.kind : 'review') === key).length })).filter(k => k.count || k.key !== 'comment_sent'); // Waiting on an agent names its own kinds (task #23162): nothing there is unread
    const ledgerPills = inbox.needsTab === 'agent' ? { label: 'Show agents waiting on', current: needsFilters.kind || 'all', menuItems: [{ key: 'all', label: 'All', count: rows.length }, ...agentKinds], items: [{ key: 'all', label: 'All' }, ...agentKinds], onPick: key => { needsNewOnly = false; needsFilters = { ...needsFilters, kind: key === 'all' ? '' : key }; persistNeedsFilters(); needsOrder = null; renderInboxNav(true); } } : { label: 'Show Needs you', current: needsNewOnly ? 'new' : needsFilters.kind || 'all', menuItems: [{key:'all',label:'All'}, {key:'new',label:'Unread',count:rows.filter(needsUnread).length}, ...shownKinds.map((key,i) => ({key,label:NF.KIND_LABEL[key],count:key === 'review' && moreReviews ? `${counts[i]}+` : counts[i]}))], items: [{key:'all',label:'All'},{key:'new',label:'Unread'},{key:'question',label:'Questions'}], onPick: key => { needsNewOnly = key === 'new'; needsFilters = {...needsFilters,kind:['all','new'].includes(key) ? '' : key}; persistNeedsFilters(); needsOrder = null; renderInboxNav(true); } };
    const node = needsBar.draw({
        filters: needsFilters,
        options: { team: { values: teams, labels: {} }, agent: { values: names, labels: {} }, goal: { values: goalNames, labels: {} } },
        pills: ledgerPills ? ledgerPills : !rows.length && !needsFilters.kind && welcomeRows().length ? null : { label: 'Show agents waiting on', current: needsFilters.kind || 'all',
            items: [{ key: 'all', label: 'All', count: moreReviews ? `${rows.length + gettingStarted}+` : rows.length + gettingStarted }, ...(inbox.needsTab === 'agent' ? [['review', 'Sent back'], ['answered_ask', 'Answered ask']].map(([k, label]) => ({ key: k, label, count: rows.filter(x => NF.kindOf(x) === k).length })) : shownKinds.map((k, i) => ({ key: k, label: NF.KIND_LABEL[k], count: k === 'review' && moreReviews ? `${counts[i]}+` : counts[i] })))],
            onPick: key => { needsFilters = { ...needsFilters, kind: key === 'all' ? '' : key }; persistNeedsFilters(); renderInboxNav(true); } },
    });
    const signature = JSON.stringify([inbox.needsTab, inbox.agentState, inbox.agentGroup, inbox.agentGoal, all.filter(isAgentRow).map(s => AW.agentWaitState(refOf(s)).state), inbox.groupMode, needsFilters, teams, names, goalNames, counts, moreReviews, needsNewOnly, rows.length, rows.filter(needsUnread).length]);
    // The list bar above syncs live choices, including computers. Leave its tablist
    // and tools in place when their inputs are unchanged, preserving keyboard focus.
    const mine = all.filter(s => !isAgentRow(s) && needsUnread(s)).length + (activeNeedsTeam ? 0 : welcomeRows().filter(needsUnread).length + HJ.joinCount()); // the ledger header's unread rule, including the first-team row as in the nav badge (#27875)
    const theirs = all.filter(isAgentRow).length;
    // A count settling must not detach the focused question while its first shortcut loads.
    if (needsTable?.el.isConnected) needsTable.setLoading?.(loading);
    if (!activeNeedsTeam && !rows.length) {
        // The phone header outlives the ledger when the empty state replaces it.
        const count = document.querySelector('#top-phone-bar .nl-phone-count');
        if (count) count.textContent = phoneCountText({ ...needsHeadCfg(), loading }, needsRows().filter(s => !s.grantNotice), needsUnread); // the ledger's own rows, wording and numbers: '0 of N' while filters match nothing, and Getting started's rows (Launch your first team) counted as the list draws them (task #27166)
    }
    const inactive = all.some(s => isAgentRow(s) && ['asleep', 'archived'].includes(AW.agentWaitState(refOf(s)).state));
    const controls = JSON.stringify([inbox.needsTab, mine, theirs, loading, moreReviews, inbox.agentState, inbox.agentGroup, inbox.agentGoal, inbox.groupMode, inbox.needsShowTasks, needsFilters, isPhoneLayout(), inactive]);
    // Group by goal is an option of the Filters panel, with the other ways to show the list (#14378, the Operator): not a checkbox always on the page under the header. It is shut with the panel, so it takes no room until asked for.
    const menu = node.querySelector('.list-bar-menu'); menu?.classList.add('inbox-filter-pop');
    const sortSel = menu && [...menu.querySelectorAll('select')].find(x => [...x.options].some(o => o.value === 'blockers')); // Waiting on an agent is always longest waiting first (its line says so), so the Sort field says that too and is not a choice there (final walk S4)
    if (sortSel) sortSel.closest('label')?.toggleAttribute('hidden', true);
    if (sortSel) { const fixed = inbox.needsTab === 'agent'; sortSel.value = fixed ? 'oldest' : needsFilters.sort; sortSel.disabled = fixed; sortSel.title = fixed ? 'Waiting on an agent is always longest waiting first' : ''; }
    // bar.set writes the stored sort each time. The agent tab always overrides it.
    if (node._needsControls === controls) return { node, signature };
    if (menu && !menu.querySelector('.inbox-group-review-toggle')) {
        const label = groupModeField('inbox-needs-group-mode', 'inbox-group-review-toggle');
        menu.insertBefore(label, menu.querySelector(':scope > .list-bar-clear-all, :scope > .list-bar-done')); // before the panel's own buttons (a null reference appends)
    }
    menu?.querySelectorAll('.inbox-agent-state-field, .inbox-agent-group-field').forEach(e => e.remove());
    if (menu && inbox.needsTab === 'agent') menu.insertBefore(...[(f => { const frag = document.createDocumentFragment(); frag.append(...f); return frag; })(agentFields()), menu.querySelector(':scope > .list-bar-clear-all, :scope > .list-bar-done')]);
    const groupToggle = node.querySelector('.inbox-group-review-toggle');
    if (groupToggle && inbox.needsTab === 'agent') groupToggle.hidden = true; // that tab has its own Group by
    else if (groupToggle) groupToggle.hidden = (!!needsFilters.kind && needsFilters.kind !== 'review') || (!reviewItems().length && needsFilters.kind !== 'review');
    node.querySelectorAll('.nl-visible-group').forEach(e => e.remove()); // Group by and Show tasks: both are drawn again below
    { if (groupToggle) groupToggle.hidden = true; const agentTab = inbox.needsTab === 'agent', visible = agentTab ? needsGroupButton(inbox.agentGroup ? 'agent' : inbox.agentGoal ? 'goal' : 'none', setAgentGroup, { modes: [['agent', 'Agent'], ['goal', 'Goal'], ['none', 'None']], tintWhenGrouped: true }) : needsGroupButton(inbox.groupMode === 'none' ? 'none' : 'goal', setGroupMode, { tintWhenGrouped: true }); (node.querySelector('.list-bar-search-row') || node).append(visible); if (agentTab ? inbox.agentGoal : inbox.groupMode !== 'none') visible.after(needsTasksButton(inbox.needsShowTasks, setNeedsShowTasks)); /* Waiting on an agent: one Group by, Agent / Goal / None (task #23162); Show tasks with Goal only */ const box = node.querySelector('input[type=search]'); if (box) { box.placeholder = 'Search Needs you'; box.setAttribute('aria-label', 'Search Needs you'); } }
    node.querySelectorAll('.skip-link, .inbox-filter-note').forEach(e => e.remove()); /* the bar is kept between draws: what was added to it last time goes first */
    const skip = DT.el('a', 'skip-link', 'Skip to the list'); skip.href = '#'; skip.addEventListener('click', e => { e.preventDefault(); document.querySelector('#group-table-view .nl-row, #group-table-view tbody tr:not(.dt-group) button, #group-table-view tbody tr:not(.dt-group) a')?.focus(); }); node.prepend(skip); // a keyboard user passes the search and filters (walk 7 M3)
    node.querySelectorAll('.inbox-needs-tabs').forEach(e => e.remove());
    { const box = node.querySelector('input[type=search]'), words = inbox.needsTab === 'agent' ? 'Search waiting on an agent' : 'Search waiting on you'; if (box && box.getAttribute('aria-label') === (words === 'Search waiting on you' ? 'Search waiting on an agent' : 'Search waiting on you')) { box.setAttribute('aria-label', words); if (box.placeholder === (words === 'Search waiting on you' ? 'Search waiting on an agent' : 'Search waiting on you')) box.placeholder = words; } }
    { // the two tabs: what waits on the Operator, and what waits on an agent (the Operator's sent-back files); only the first counts toward the badges
        const bar = DT.el('div', 'inbox-needs-tabs'); bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', 'Needs you');
        for (const [key, label, n] of [['you', 'Waiting on you', mine], ['agent', 'Waiting on an agent', theirs]]) {
            const b = DT.el('button', `inbox-needs-tab${inbox.needsTab === key ? ' is-on' : ''}`); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(inbox.needsTab === key)); b.dataset.needsTab = key; const count = DT.el('span', 'chip chip-count inbox-needs-tab-count', key === 'you' && loading ? 'Loading…' : key === 'you' && moreReviews ? `${n}+` : String(n)); if (key === 'you') count.hidden = !loading && !moreReviews && n === 0; if (key === 'agent' && inactive) count.append(DT.el('span', 'inbox-needs-tab-dot')); // Keep the label exact and separate the count in plain text as well as in the flex layout.
            b.append(DT.el('span', 'inbox-needs-tab-label', label)); if (!count.hidden) b.append(' ', count);
            if (!(key === 'you' && loading)) b.setAttribute('aria-label', count.hidden ? label : `${label}, ${count.textContent} ${key === 'you' ? 'unread' : n === 1 ? 'item' : 'items'}`); // the badge alone says the count; the name says what it counts
            b.addEventListener('click', () => setNeedsTab(key)); bar.append(b);
        }
        (node.querySelector(':scope > .list-bar-search-row') || node).prepend(bar); // on the heading's line, as the mock draws it; the heading itself stays for a screen reader
    }

    if (needsFilters.team && !activeNeedsTeam) { const n = DT.el('p', 'goals-note inbox-filter-note', `Filtered by team: ${needsFilters.team} `), c = DT.el('button', 'btn', 'Clear'); c.type = 'button'; c.setAttribute('aria-label', `Clear the team filter: ${needsFilters.team}`); c.addEventListener('click', () => { needsFilters = { ...needsFilters, team: '', server: '' }; persistNeedsFilters(); renderInboxNav(true); }); n.append(c); node.append(n); } /* a team filter kept from last time says so above the list (walk 15 M2, #15259) */
    if (!node.querySelector('.inbox-copy-for-agent')) {
        node.querySelectorAll('.needs-more').forEach(e => e.remove());
        const copy = agentCopyButton('needs_you', 'Coral’s Needs you list: what agents and the board wait on the Operator for.', { className: 'inbox-copy-for-agent', label: 'Copy Needs you for an agent' }); // the robot, as on every other page (#22056)
        const tools = DT.el('span', 'needs-more needs-tools'); tools.append(copy); // Collapse all / Expand all is the shared one just left of Filters (inbox_fold_all.js, task #24045) // one group: the icons sit together, apart from the heading (#22056)
        const filters = node.querySelector('#inbox-needs-toggle'); if (filters) filters.after(tools);
    }
    node.classList.toggle('needs-ledger-toolbar', true);
    node.classList.toggle('nl-filtered', NF.isFiltered(needsFilters) || !!needsFilters.kind); // a filtered list keeps its whole bar on a phone, also when nothing matches: the way to clear it (task #23531)
    const ledger = true, extra = node.querySelector('.needs-tools');
    if (ledger) { // mock v4 (task #22678): search, Group by, Show tasks, then Filters (an intended difference, as on Activity) and Kind at the right; Kind holds All, Unread and the kinds, so the All/Unread/Questions chips are gone
        let tools = node.querySelector('.nl-toolbar-actions'); if (!tools) { tools = DT.el('div', 'nl-toolbar-actions'); (node.querySelector('.list-bar-search-row') || node).append(tools); }
        for (const selector of ['.nl-visible-group', '.nl-show-tasks', '.inbox-fold-all', '#inbox-needs-toggle']) { const control = node.querySelector(selector); if (control) tools.insertBefore(control, tools.querySelector(':scope > .inbox-kind-control')); } // before Kind, which stays last and is not moved: its open menu stays open (task #22815); Collapse all goes just left of Filters, where inbox_fold_all.js places it, so the two never move it back and forth (task #24045)
    }
    node.querySelector('.inbox-fold-all')?.sync();
    if (extra) { extra.append(...node.querySelectorAll('.inbox-copy-for-agent')); extra.hidden = ledger; } // no robot on Waiting on you (the Orchestrator's ruling); Collapse all sits just left of Filters (the Operator, task #24045)

    node._needsControls = controls;
    return { node, signature }; // not the folds' state: Collapse all follows them itself (inbox_fold_all.js, synced above), and a list whose folds were just drawn changed it from nothing to open, which drew all its rows again (task #25542)
}

// ── Tasks ────────────────────────────────────────────────────────────────
const RANK = { high: 0, medium: 1, low: 2 };
const TASK_GLYPH = { Waiting: 'schedule', Queued: 'schedule', 'In progress': 'hourglass_top', Blocked: 'block', 'In review': 'rate_review', Done: 'check_circle' }; // a phone row's leading glyph: the task's state
const stateOf = t => TV.taskWord(t);
const inboxTasksState = DT.tableState();
let needsState = DT.tableState();

function reviewViewerOptions(row) { return { openLatest: true, review: { earlier: row.earlier, earlier_versions: row.earlier_versions, version: row.version }, server: splitKey(row.team).server, filename: row.name, mediaType: row.media_type, fileId: row.file_id, versionLine: row.version_line, board: splitKey(row.team).name, uploader: row.produced_by ? { role: String(row.produced_by), hex: row.hex, server: splitKey(row.team).server, board: splitKey(row.team).name, seriesId: String(row.series_id || '') } : undefined, goal: row.goal_id && row.goal_title ? String(row.goal_title) : '', goalId: row.goal_id ? String(row.goal_id) : '', goalTeam: row.team || '', task: row.task_id ? String(row.task_title || `Task #${row.task_id}`) : '', from: subOf({ review: row, board_project: splitKey(row.team).name, server: splitKey(row.team).server }, true) }; }

export async function openReview(row, extra = {}) {
    // Capture the currently rendered list before lazy loading or marking this file read can redraw it.
    const reviews = needsRows().filter(s => s.review);
    const current = reviews.find(s => s.review.reviewKey === row.reviewKey);
    const opener = document.activeElement?.closest('tr') || (teamNeedsMount?.host || $('group-table-view'))?.querySelector(`tr[data-key="${CSS.escape(current ? needsKey(current) : '')}"]`);
    const files = current ? fileContext(reviews, current, { key: needsKey, opener, options: s => ({ hex: s.review.hex, ...reviewViewerOptions(s.review) }) }) : {};

    if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox' && !teamNeedsMount?.host?.isConnected) { window.switchNavTab?.('hub-inbox'); await openInboxGroup('needs'); } // the dialog says Inbox › Needs you: it opens over the Inbox, not over the page a link or a notice was on (walk 5, task #23400)
    const { openArtifactViewer } = await importOnce('./artifact_viewer.js', 'the file viewer').catch(() => ({})); // a failed load is said (importOnce's toast) and the next click tries again: a page left open across an update must not have rows that do nothing (#11963)
    if (!openArtifactViewer) return;
    openArtifactViewer(row.hex, { ...reviewViewerOptions(row), server: splitKey(row.team).server, ...files, ...extra }); // the newest version itself: a diff only when Compare is pressed (#11628)
}
/** A row's action clears it from the list: the list is drawn again, and the person keeps their place (#11558). Called before the write, it notes where the page and the list are scrolled and the row beside this one (the next, or the
 * previous at the end); the function it returns, called after the write, waits for the redraw (the frame the row is gone, before it is painted), puts the scroll back and puts the focus on that neighbour's first button. */

/** Four words, the item's name, the task link and the goal need about 1360 px of window (the sidebar takes 320 of it): narrower, and on a phone, the other rows' second action is in the row's menu. */
const compactActions = () => isPhoneLayout() || !matchMedia('(min-width: 1360px)').matches;





/** A row's less used actions in one menu behind a three-dot button (menu_button.js: arrow keys, Escape back to the button, Tab or a tap elsewhere closes). items: [{ label, title, run(button) }]. */


let drawnNeedsKeys = new Set(); // the rows the Needs table on screen shows
/** The bulk bar as the approved list draws it (#19833): Approve and Save for later with their marks, Dismiss, and Changes, Mark read and Mark unread behind one More; the bar's own buttons stay the ones that act. */

let needsTable = null; // the Needs you table on screen: a bulk action clears its selection when it is done
/** A phone's Needs you selection (#11671, the operator's Gmail-style rows): long-press a row to select it, tap to add more, and the bar that takes the toolbar's line acts on all of them, one request per item through the same routes as a row's own buttons (no bulk route). An action that does not fit every selected row is off. */
export function needsBulkActions() {
    const reviews = rows => rows.length > 0 && rows.every(s => s.review && !isTutorialGuide(s.review) && !decisionNeedsPerson(splitKey(s.review.team).server));
    const markable = rows => rows.length > 0 && rows.every(s => isQuestionItem(s) || s.goalDone || (s.review && !decisionNeedsPerson(splitKey(s.review.team).server))); // a file and a goal that looks done are read and unread the same way (#12029)
    const readOf = s => isQuestionItem(s) ? questionWasRead(s) : s.goalDone ? isGoalDoneRead(goalTeamHere(s.goalDone), s.goalDone) : isRead(s.review);
    const setReadOf = (s, read) => isQuestionItem(s) ? markQuestionRead(s, read) : s.goalDone ? (read ? markGoalDoneRead : markGoalDoneUnread)(goalTeamHere(s.goalDone), s.goalDone) : setReviewRead(s.review, read, { click: true });
    const tell = async (text, announce = text, opts) => { const { showToast, announceNotice } = await importOnce('./notifications.js'); showToast(text, false, undefined, opts); announceNotice(announce); };
    const each = async (rows, fn) => { let ok = 0; const bad = []; for (const s of rows) { const feedback = beginInboxAction(document.querySelector(`[data-needs-key="${CSS.escape(`${sessionServer(s)}:${s.session_id}`)}"]`), `Saving: ${needsName(s)}…`); try { await fn(s); feedback.done(); ok++; } catch (e) { feedback.fail(e); bad.push(e && e.message ? e.message : 'not saved'); } } return { ok, bad }; };
    const words = (verb, r, total) => r.bad.length ? `${verb} ${r.ok} of ${total}: ${[...new Set(r.bad)].slice(0, 2).join('; ')}${new Set(r.bad).size > 2 ? `; and ${new Set(r.bad).size - 2} more` : ''}` : `${verb} ${r.ok}`;
    const done = () => { needsTable?.clear(); };
    const hasRequest = rows => rows.some(s => requestHint(s.operatorAsk));
    const unopened = rows => rows.filter(s => s.review && !isRead(s.review)).length;
    return [
        { label: 'Approve', hidden: rows => !reviews(rows), icon: () => { const i = DT.el('span', 'material-icons', 'check'); i.setAttribute('aria-hidden', 'true'); return i; }, disabled: rows => !reviews(rows), askWhen: (n, rows) => n > 1 || unopened(rows) > 0, confirm: (n, rows) => { const m = unopened(rows || []); return n === 1 ? 'Approve this file? It is not opened yet.' : `Approve ${n} files?${m ? ` ${m} of them ${m === 1 ? 'is' : 'are'} not opened yet.` : ''}`; }, /* several files, or one nobody opened (#12059, #11999) */ run: async rows => { const { approveRow } = await importOnce('./artifact_review.js'); const r = await each(rows, s => approveRow(s.review.team, s.review)); done(); tell(words('Approved', r, rows.length)); } },
        { label: 'Save for later', hidden: rows => !reviews(rows), icon: bookmarkIcon, disabled: rows => !reviews(rows), run: async rows => { const { saveRow } = await importOnce('./artifact_review.js'); const r = await each(rows, s => saveRow(s.review.team, s.review)); done(); tell(words('Saved', r, rows.length)); } },
        { label: 'Dismiss', icon: () => { const i = DT.el('span', 'material-icons', 'block'); i.setAttribute('aria-hidden', 'true'); return i; }, disabled: rows => hasRequest(rows) || rows.some(s => s.proposal), why: rows => hasRequest(rows) ? 'Open the authorization request to review it.' : rows.some(s => s.proposal) ? 'a proposal is approved or rejected, not dismissed.' : '', /* a proposal is approved or rejected, not ignored (selecting one is for later actions) */ run: async rows => {
            if (hasRequest(rows)) return;
            for (const s of rows) beginInboxAction(document.querySelector(`[data-needs-key="${CSS.escape(`${sessionServer(s)}:${s.session_id}`)}"]`), `Dismissing: ${needsName(s)}…`);
            const { ignoreRow, unignoreRow } = await importOnce('./artifact_review.js'), asks = await importOnce('./ask_ignore.js'), undo = [];
            const r = await each(rows, async s => {
                if (s.review) { await ignoreRow(s.review.team, s.review); undo.push(() => unignoreRow(s.review.team, s.review)); }
                else if (s.operatorAsk && (s.operatorAsk.kind === 'ask' || s.operatorAsk.kind === 'agent')) { await asks.closeAsk(s.operatorAsk); undo.push(() => asks.reopenAsk(s.operatorAsk)); }
                else if (s.welcome?.onDismiss) { s.welcome.onDismiss(); if (s.welcome.onUndo) undo.push(s.welcome.onUndo); }
                else if (s.waitItem) await (await importOnce('./inbox_waiting_agent.js')).dismiss(s.waitItem); // Stop waiting, as the row's own More says (walk #20067 row 13)
                else if (s.autorun) markSeen(s.autorun);
                else if (s.goalDone) undo.push(await hideGoalDone(goalTeamHere(s.goalDone), s.goalDone, 'ignore'));
                else if (promptCanSelect(s)) await promptDismiss(s);
                else throw new Error(s.welcome ? `${needsName(s)}: use ${s.welcome.go || 'its button'}` : `${needsName(s)} cannot be dismissed`); /* it names the row it skipped and what to press instead (#15339, walk 23 H4) */
            });
            if (rows.some(s => s.waitItem)) renderInboxNav(true);
            asks.refreshOperatorAsks(true); syncGoalDoneCount(); done();
            tell(words('Dismissed', r, rows.length), `${words('Dismissed', r, rows.length)}.${undo.length ? ' Undo is in the notice.' : ''}`, undo.length ? { action: { label: 'Undo', onClick: () => { undoAll(undo, 'What was not put back is still dismissed.', () => { asks.refreshOperatorAsks(true); reviewsChangedOnServer(); refreshReviews(true); syncGoalDoneCount(); renderInboxNav(true); }, () => tell('Back in Needs you')); } } } : undefined); // one after the other: goals share one hidden list that each undo rewrites (#12328)
        } },
        { label: 'Mark done', hidden: rows => rows.length > 0 && !rows.some(s => s.goalDone), more: true, disabled: rows => !(rows.length === 1 && rows[0].goalDone), run: rows => { done(); openGoalDone(rows[0].goalDone, true); } }, // a goal that looks done: its two answers are in the bar's menu on a phone, where the row has no buttons; a ninth icon made the bar wider than a 360 px toolbar (#12328)
        { label: 'Not yet', hidden: rows => rows.length > 0 && !rows.some(s => s.goalDone), more: true, disabled: rows => !(rows.length > 0 && rows.every(s => s.goalDone)), run: async rows => {
            const undo = [], r = await each(rows, async s => { undo.push(await hideGoalDone(goalTeamHere(s.goalDone), s.goalDone, 'not-yet')); });
            syncGoalDoneCount(); done();
            tell(words('Hidden until a task is added:', r, rows.length), `${words('Hidden until a task is added:', r, rows.length)}.${undo.length ? ' Undo is in the notice.' : ''}`, undo.length ? { action: { label: 'Undo', onClick: () => { undoAll(undo, 'What was not put back is still hidden.', () => { syncGoalDoneCount(); renderInboxNav(true); }); } } } : undefined); // one after the other: each undo rewrites the hidden list, and two at once keep only the last write (#12328)
        } },
        { label: 'Changes', hidden: rows => !reviews(rows), more: true, disabled: rows => !(rows.length === 1 && reviews(rows)), run: rows => { done(); openReview(rows[0].review, { requestChanges: true }); } }, // a change request is words for one file: with several selected it is off,
        { label: 'Mark read', more: true, hidden: rows => !markable(rows), disabled: rows => !markable(rows) || rows.every(readOf), run: async rows => { const r = await each(rows.filter(s => !readOf(s)), s => setReadOf(s, true)); syncGoalDoneCount(); done(); tell(words('Marked read', r, r.ok + r.bad.length)); } },
        { label: 'Mark unread', more: true, hidden: rows => !markable(rows), disabled: rows => !markable(rows) || !rows.some(readOf), run: async rows => { const r = await each(rows.filter(readOf), s => setReadOf(s, false)); syncGoalDoneCount(); done(); tell(words('Marked unread', r, r.ok + r.bad.length)); } },
    ];
}

/** A review row's actions, the one set on every screen (#11552, approved by the operator): Approve, Changes, Deny, Dismiss as words, in that order; Mark unread (a read row) in More, and on a phone Deny and Dismiss too. The row itself opens the file. Each action that clears the row keeps the person's place. */
export function reviewActions(row, inSaved = false) { // inSaved (#11641, #11799): a saved file has the same actions as a Needs you row; its menu has Move to Needs you, not Save for later
    const compact = compactActions(), box = DT.el('div', 'inbox-review-actions inbox-slots'); // option B's four slots: Approve, Request changes, Save, the dots (the same on every width)
    const file = markHidden(row.name, { strict: true }); // what a button, a menu and a spoken line call the file: hidden characters written out (Security's SHOULD, #11552)
    const errorText = DT.el('span', 'inbox-review-error'); errorText.setAttribute('role', 'alert');
    const failed = (b, error) => { if (b.isConnected) b.disabled = false; errorText.textContent = error.message; };
    const word = (text, name, cls, run) => { const b = DT.el('button', `btn btn-small ${cls}`.trim(), text); b.type = 'button'; b.setAttribute('data-slot', text.toLowerCase()); b.setAttribute('aria-label', `${name}: ${file}`); b.addEventListener('click', () => run(b)); if (text === 'Approve') b.classList.add('inbox-main-action'); return b; }; // a button's place is its column (data-slot): the same x on every row (#11630)
    const approve = b => { b.disabled = true; errorText.textContent = ''; const settle = keepPlace(b); // replaces Mark reviewed (#136584): it clears the row, marks the review approved and tells the agent that uploaded it
        return importOnce('./artifact_review.js').then(async ({ approveRow, sayApproved }) => { sayApproved(row.name, await approveRow(row.team, row)); sayLive(`Approved ${file}.`); await settle(); }).catch(error => failed(b, error)); };
    const approveUnopened = b => showConfirmModal('Approve without opening?', `${file} has not been opened. Approve it without reading it?`, () => approve(b), () => openReview(row), { label: 'Approve', cancelLabel: 'Open it first', danger: false }); // a stray click on the hover button approved a report unread (#11999, the operator): an unread file asks first; Open it first (or Escape) opens it
    const approveNote = b => { const settle = keepPlace(b); return importOnce('./artifact_review.js').then(({ openApproveNoteDialog }) => openApproveNoteDialog(row.team, row, async () => { sayLive(`Approved ${file} with a note.`); await settle(); })).catch(error => failed(b, error)); }; // #11888: approved with one short comment for the agent, not shown again
    const deny = b => { const settle = keepPlace(b); return importOnce('./artifact_review.js').then(({ openDenyDialog }) => openDenyDialog(row.team, row, async () => { sayLive(`Denied ${file}.`); await settle(); })).catch(error => failed(b, error)); };
    const ignore = b => { b.disabled = true; errorText.textContent = ''; const settle = keepPlace(b);
        return importOnce('./artifact_review.js').then(async ({ ignoreRow, sayIgnored }) => { const out = await ignoreRow(row.team, row); if (stillWaitingOnAgent(row)) WA.dismissArtifact(row.id); sayIgnored(row.team, row, out); sayLive(`Dismissed ${file}.`); await settle(); }).catch(error => failed(b, error)); };
    const save = b => { b.disabled = true; errorText.textContent = ''; const settle = keepPlace(b); // Save for later (#11641): out of Needs you, kept in Saved, nobody told
        return importOnce('./artifact_review.js').then(async ({ saveRow, saySaved }) => { const out = await saveRow(row.team, row); saySaved(row.team, row, out); sayLive(`Saved ${file} for later.`); await settle(); }).catch(error => failed(b, error)); };
    const unsave = b => { b.disabled = true; errorText.textContent = '';
        return importOnce('./artifact_review.js').then(async ({ unsaveRow }) => { await unsaveRow(row.team, row); sayLive(`${file} is back in Needs you.`); }).catch(error => failed(b, error)); };
    box._ignore = ignore; // a swipe on a phone is the same Dismiss (#11642)
    if (!inSaved && isTutorialGuide(row) && !decisionNeedsPerson(splitKey(row.team).server)) {
        box.append(word('Dismiss', 'Dismiss', 'btn-quiet', ignore), errorText);
        return box;
    }
    const unread = b => { b.disabled = true; errorText.textContent = ''; return setReviewRead(row, false, { click: true }).then(() => sayLive(`Marked ${file} unread.`)).catch(error => failed(b, error)); };
    const bookmark = !inSaved && !decisionNeedsPerson(splitKey(row.team).server); // Save and Star remain separate footer controls at both widths (#20203)
    let saveButton = null; // Save for later is an icon on phones and a word on desktop.
    if (bookmark) { const mark = DT.el('button', 'btn btn-quiet btn-icon inbox-bookmark'); mark.type = 'button'; mark.setAttribute('data-slot', 'save'); mark.setAttribute('aria-label', `Save for later: ${file}`); mark.title = 'Save for later'; if (isPhoneLayout()) mark.append(bookmarkIcon()); else { mark.className = 'btn btn-quiet btn-small inbox-bookmark'; mark.textContent = 'Save'; } /* a computer's row says it in a word (#15722) */ mark.addEventListener('click', () => save(mark)); saveButton = mark; }
    if (inSaved && !decisionNeedsPerson(splitKey(row.team).server)) { const mark = DT.el('button', 'btn btn-quiet btn-small inbox-bookmark inbox-bookmark-saved'); mark.type = 'button'; mark.setAttribute('data-slot', 'save'); mark.setAttribute('aria-pressed', 'true'); mark.setAttribute('aria-label', `Saved for later: ${file}. Move back to Needs you`); mark.title = 'Saved for later: press to move it back to Needs you'; if (isPhoneLayout()) { mark.className = 'btn btn-quiet btn-icon inbox-bookmark inbox-bookmark-saved'; mark.append(bookmarkIcon()); } else mark.textContent = 'Saved'; mark.addEventListener('click', () => unsave(mark)); saveButton = mark; } // a saved file keeps its place in the row's right-hand trio, Save, Star, More: Saved is the Save pressed (#20508)
    const menu = [];
    if (decidedWithNews(row)) { menu.push({ label: 'Got it', title: 'Take it out of Needs you; nobody is told', run: ignore }); } // already decided: the reply is to be read (the row opens the file at its thread), not decided on again (#16399)
    else if (!inSaved && stillWaitingOnAgent(row) && !decisionNeedsPerson(splitKey(row.team).server)) { // Waiting on an agent (#19904): the quiet set, not the Approve / Request changes the Operator already used on this file
        const ws = AW.agentWaitState(row), wake = AW.wakeButton(ws), open = DT.el('button', 'btn btn-quiet btn-small inbox-open-file', 'Open file'); open.type = 'button'; open.setAttribute('data-slot', 'open-file'); open.setAttribute('aria-label', `Open file: ${file}`); open.addEventListener('click', () => openReview(row));
        const agent = ws.live ? agentLink(ws.who, { board: boardTeamKey(sessionServer(row), row.team), session: ws.live.session_id, cls: 'btn btn-quiet btn-small inbox-open-agent', text: 'Open agent', label: `Open ${markHidden(ws.who, { strict: true })}` }) : null;
        box.append(...(inbox.agentGroup && inbox.needsTab === 'agent' ? [open] : [wake, open, agent]).filter(Boolean)); // grouped by agent, the heading has Wake / Start agent: the rows do not say it again (final gap walk)
        menu.push(...AW.menuItems(row, ws, { addNote: () => openReview(row, { requestChanges: true }), openBoard: () => go(keyRoute('team', boardTeamKey(sessionServer(row), row.team))) }), { label: 'Approve anyway', title: 'Approve the file as it is; the agent is told', run: b => (isRead(row) ? approve(b) : approveUnopened(b)) }, { label: 'Stop waiting', title: 'Take it off this list; nobody is told', run: ignore });
    }
    else if (!decisionNeedsPerson(splitKey(row.team).server)) { // through Coral Hub a guest cannot decide
        box.append(word('Approve', 'Approve', waitingOnAgent(row) || (WA.commentedOn(row.id) && commentedNode(row)) ? 'btn-quiet inbox-approve-action' : 'inbox-approve-action', b => (isRead(row) ? approve(b) : approveUnopened(b))));
        const changes = DT.el('button', 'btn btn-quiet btn-icon inbox-changes'); changes.type = 'button'; changes.setAttribute('data-slot', 'changes'); changes.setAttribute('aria-label', `Request changes: ${file}`); changes.append(changesIcon()); if (isPhoneLayout()) { changes.className = 'btn inbox-changes'; changes.replaceChildren('Request changes'); } else { changes.className = 'btn btn-quiet btn-small inbox-changes'; changes.replaceChildren('Request changes'); } /* the row's button says what the form it opens is called: it said Comment beside a Comments header that opens the thread, and nobody found Request changes (#16909, walk 41 F6, walk 26 M1) */ /* a phone's card says it in words beside Approve, as the approved mock does (#14627) */ changes.addEventListener('click', () => openReview(row, { requestChanges: true })); box.append(changes); if (saveButton) box.append(saveButton); // option B (the operator's pick, #12231): one Approve, a quiet icon for Request changes, Save beside it, the rest in the dots
        menu.push({ label: 'Approve with a note', title: 'Approve it with one short comment for the agent; it is not shown again', run: approveNote }, { label: 'Dismiss', title: 'Take it out of Needs you; nobody is told', run: ignore }, { label: 'Deny', title: 'A final no: the agent is told', danger: true, run: deny });
        if (inSaved) menu.push({ label: 'Move to Needs you', title: 'Put it back in Needs you as it was', run: unsave });
        else if (!bookmark) menu.push({ label: 'Save for later', title: 'Keep it in Saved, out of Needs you; nobody is told', run: save });
    }
    menu.push({ label: 'Copy version ID', title: 'The id of this version only', run: b => { const hex = row.id; return importOnce('./artifact_clipboard.js').then(m => m.copyArtifactId(hex)).catch(error => failed(b, error)); } });
    if (isRead(row) && !inSaved) { box.classList.add('inbox-review-actions-read'); menu.push({ label: 'Mark unread', title: 'Count it in Needs you again', run: unread }); }
    if (menu.length) { const more = moreMenu(menu, file); more.setAttribute('data-slot', 'dots'); box.append(more); }
    box.append(errorText); return box;
}

/** A review file's two decisions for its row's ⋯ (task #26694, the Operator: "No approve option in the menu"): Approve and Request changes, the same steps as the file's own review view. None for a file
 *  already decided, one still waiting on its agent, or one a guest cannot decide through the Hub. An unopened file asks first, as everywhere (#11999): Open it first opens it. */
function fileDecisions(row) {
    if (!row || isTutorialGuide(row) || decidedWithNews(row) || stillWaitingOnAgent(row) || decisionNeedsPerson(splitKey(row.team).server)) return [];
    const file = markHidden(row.name, { strict: true });
    const approve = () => importOnce('./artifact_review.js').then(async ({ approveRow, sayApproved }) => { sayApproved(row.name, await approveRow(row.team, row)); sayLive(`Approved ${file}.`); })
        .catch(e => e?.said || importOnce('./notifications.js').then(m => m.showToast(`${file} was not approved: ${e?.message || 'try again'}`, true)));
    return [
        { label: 'Approve', title: 'Approve the file; the agent is told', run: () => isRead(row) ? approve() : showConfirmModal('Approve without opening?', `${file} has not been opened. Approve it without reading it?`, approve, () => openReview(row), { label: 'Approve', cancelLabel: 'Open it first', danger: false }) },
        { label: 'Request changes', title: 'Say what to change; the agent is told', run: () => openReview(row, { requestChanges: true }) },
    ];
}

/** Waiting on an agent, an ask the Operator answered or a comment the Operator sent (#19904, #19916): what its row opens, says and does; the code is a lazy module (the start path stays net zero). */
const { openWaitItem, waitItemCell, waitItemActions } = (await importOnce('./inbox_waiting_rows.js')).make({ folderRoute, openItemRoute, moreMenu, redraw: () => renderInboxNav(true), grouped: () => inbox.agentGroup && inbox.needsTab === 'agent' });
/** A failed run opens on its job's or workflow's page; opening it is what clears it from Needs you. */
function openRun(run) { markSeen(run); go(runRoute(run)); }
/** What a button an agent put on a question may open (#11643): the page runs these only after the server claimed the button and named its stored action. */
const isCheckAsk = a => a.kind === 'ask' && Array.isArray(a.buttons) && a.buttons.some(b => /^approve-(check|automation|queue-address)$/.test(b.action)); // a check's, an automation's or a Deploys address's approval (#20139, #21505, task #24843)
const askWholeInRow = a => isCheckAsk(a) || (yesNoButtons(a) && !a.cut); // its row says every word, so Approve and Deny stay on the row at any length: nothing is approved unread (task #25872, the #19833 MUST)
const askRunners = {
    task: (a, id) => { const team = boardTeamKey(a.server, a.board); openItemRoute('tasks', team, id, `${team}#${id}`); }, // the question's own computer (#14396): a bare team name is this one's
    goal: (a, id) => go({ ...folderRoute, id: boardTeamKey(a.server, a.board), item: id }),
    artifact: async (a, hex) => { const { openArtifactViewer } = await importOnce('./artifact_viewer.js'); openArtifactViewer(hex, { server: splitKey(boardTeamKey(a.server, a.board)).server, board: splitKey(boardTeamKey(a.server, a.board)).name, filename: `File from ${markHidden(a.asker, { strict: true })}` }); },
};
/** A question to the Operator: Answer opens it whole with the reply box (#11417). */
const askActionErrors = new Map();
function askActions(a) {
    const box = DT.el('div', `inbox-review-actions inbox-slots${compactActions() ? ' inbox-slots-compact' : ''}`);
    const who = markHidden(a.asker, { strict: true });
    const reply = DT.el('button', 'btn btn-small', 'Answer'); reply.type = 'button'; reply.setAttribute('data-slot', 'approve'); // Answer sits where Approve does (#11630); it is the row's main button
    reply.classList.add('inbox-main-action'); // Answer, as the approved action set names it (#11552); the dialog it opens still has the reply box
    // Once the modal opens it replaces this feedback; leave no cosmetic disable timer behind a quick Close/reopen (#26515).
    reply.setAttribute('aria-label', `Answer the question of ${who}`); reply.addEventListener('click', async () => { const restoreRow = captureRowReturn(reply), feedback = beginInboxAction(reply.closest('.nl-row,tr'), 'Opening answer…', { leave: false }); try { await paintInboxAction(); await openAskDialog(a, () => $('group-table-view')?.querySelector('input[type=search]')?.focus({ preventScroll: true }), { ...askRunners, restoreRow }); feedback.done(); } catch (error) { feedback.fail(error); } });
    const check = isCheckAsk(a); // a custom check waits for the Operator (#20139): its Approve and Deny come from a lazy module
    const offers = a.kind === 'ask' && (!askIsLong(a) || askWholeInRow(a)) && !check ? buttonsOffered(a) : []; // an approval's own two buttons are drawn by its module, never again as plain offers (a short question drew them twice, task #24843)
    if (check) { box.classList.remove('inbox-slots'); box.classList.add('inbox-yesno-actions'); reply.classList.remove('inbox-main-action'); reply.removeAttribute('data-slot'); importOnce('./check_approval.js').then(m => m.addCheckButtons(a, box, who)); }
    if (offers.length === 2 && yesNoButtons(a)) { // an explicit Yes / No question is answered from its row: Approve is Yes, Deny is No, through the same claim the dialog uses (#19833, the approved design)
        box.classList.remove('inbox-slots'); box.classList.add('inbox-yesno-actions'); reply.classList.remove('inbox-main-action'); reply.removeAttribute('data-slot');
        for (const b of [offers.find(o => o.label === 'Yes'), offers.find(o => o.label === 'No')]) {
            const yes = b.label === 'Yes', btn = DT.el('button', `btn btn-small ${yes ? 'inbox-main-action inbox-approve-action' : 'inbox-deny-action'}`, yes ? 'Approve' : 'Deny'); btn.type = 'button';
            btn.setAttribute('aria-label', `${yes ? 'Approve' : 'Deny'}, reply ${b.label} to the question of ${who}`);
            btn.addEventListener('click', async e => {
                e.stopPropagation(); const feedback = askInboxAction(a, `${yes ? 'Approving' : 'Denying'}: ${who}…`); btn.disabled = true;
                try { if (await (await importOnce('./leave_at_once.js')).answerFromRow(a, b, who)) sayLive(`Sent ${b.label} to ${who}.`); } finally { feedback.done(); btn.disabled = false; } // the row goes as it is sent, back if it is refused (task #26937)
            });
            box.append(btn);
        }
    }
    else if (offers.length >= 1 && offers.length <= 3 && !yesNoButtons(a)) { // a question with buttons shows them in its row (#20016, walk #20009): a reply is sent from here, any other action opens the question, where the dialog runs it
        for (const b of offers) {
            const btn = DT.el('button', 'btn btn-small inbox-offer', b.label.length > 40 ? `${b.label.slice(0, 39)}\u2026` : b.label); btn.type = 'button'; btn.title = b.label; btn.setAttribute('aria-label', `${b.label}, reply to the question of ${who}`);
            btn.addEventListener('click', async e => {
                e.stopPropagation();
                if (!/^reply$/.test(b.action)) { reply.click(); return; }
                const feedback = askInboxAction(a, `Sending ${b.label}: ${who}…`); btn.disabled = true;
                try { if (await (await importOnce('./leave_at_once.js')).answerFromRow(a, b, who)) sayLive(`Sent ${b.label} to ${who}.`); } finally { feedback.done(); btn.disabled = false; } // the row goes as it is sent, back if it is refused (task #26937)
            });
            box.append(btn);
        }
        box.classList.remove('inbox-slots'); box.classList.add('inbox-yesno-actions'); reply.classList.remove('inbox-main-action'); reply.removeAttribute('data-slot');
    }
    if (offers.length && !yesNoButtons(a)) { reply.textContent = 'Custom answer'; reply.classList.add('inbox-custom-answer'); }
    box.append(reply);
    if (a.kind === 'ask' || a.kind === 'agent') { // a wait has no ask row to close: only a question is ignorable
        const failed = DT.el('span', 'inbox-review-error', askActionErrors.get(askKey(a)) || ''); failed.setAttribute('role', 'alert');
        const ignore = (no, answered) => { const feedback = askInboxAction(a, `${answered ? 'Marking answered' : 'Dismissing'}: ${who}…`); no.disabled = true; askActionErrors.delete(askKey(a)); failed.textContent = ''; const settle = keepPlace(no);
            return importOnce('./ask_ignore.js').then(async ({ ignoreAsk }) => { await ignoreAsk(a, who, answered); feedback.done(); sayLive(`${answered ? 'Marked answered in chat' : 'Dismissed'}: the question of ${who}.`); await settle(); }).catch(error => { feedback.fail(error); no.disabled = false; askActionErrors.set(askKey(a), error.message); renderInboxNav(true); }); };
        box._ignore = ignore;
        { const no = DT.el('button', 'btn btn-small btn-quiet', 'Dismiss'); no.type = 'button'; no.setAttribute('data-slot', 'ignore'); no.setAttribute('aria-label', `Dismiss the question of ${who}`); no.addEventListener('click', () => ignore(no)); box.append(no, ...(a.kind === 'agent' ? [moreMenu([{ label: 'Dismiss', title: 'Take it out of Needs you; nobody is told', run: ignore }, { label: 'Answered in chat', title: 'Close it; the agent is not told it was dismissed', run: no => ignore(no, true) }], `the question of ${who}`)] : []), failed); } // Keep Dismiss direct; an agent wait with additional actions still has More.
    }
    return box;
}



/** The tab's badge counts the goal items too: told after every read of the goals and of what was hidden (#11825). */
let quietTimer = 0;
document.addEventListener('coral:welcome-changed', () => syncGoalDoneCount()); // a Getting started item done or dismissed lowers the number (#20017)
function syncGoalDoneCount() {
    setGoalDoneCount(goalDoneRows().filter(needsUnread).length); /* Getting started rows count in the badge too, as they do on the tab (#20017) */ setClosedByAgentCount(closedByAgentRows().filter(needsUnread).length); updateInboxTab(); // a goal the person made that an agent closed counts until they dismiss or reopen it (#16753)
    clearTimeout(quietTimer); // a goal still in its quiet period (#12161) is drawn when the period ends, with no refresh needed
    const due = nextQuietEnd(goals, goalTeamHere);
    if (due !== null) quietTimer = setTimeout(() => { syncGoalDoneCount(); renderInboxNav(true); }, Math.min(due, 2 ** 31 - 1) + 250);
}
/** The goal's page, from its item; with close the Close dialog is opened on it, set to Done, once the page is up (#11825). */
let closeAfterOpen = null;
function openGoalDone(g, close = false, rowKey = '') {
    markGoalDoneRead(goalTeamHere(g), g).then(() => { syncGoalDoneCount(); renderInboxNav(true); }).catch(error => sayLive(`Not marked read: ${error && error.message ? error.message : 'try again'}.`)); // opening it is reading it (#11983)
    closeAfterOpen = close ? { team: g.board_id, id: g.id } : null;
    const focusedRow = document.activeElement?.closest?.('tr[data-key], .nl-row[data-needs-key]');
    const row = rowKey || focusedRow?.dataset.key || focusedRow?.dataset.needsKey || '', place = $('group-table-view')?.scrollTop || 0; // read before the focus moves off the row (#11964)
    quietFocus($('inbox-view'));
    itemOpeners.set('needs', { key: row, scroll: place }); // Back returns to Needs you as it was (its place), not to the Goals tab (#11950)
    go({ ...folderRoute, id: g.board_id, item: g.id });
}
/** A "Goal looks done" item's actions (#11825): Close goal (the goal's Close dialog, set to Done), Not yet (hidden until a task is added) and Dismiss (hidden for good, Undo in the notice); on a phone Dismiss is in the menu. */
/** A skill's Needs you actions: Review opens the Skills tab; a no-scripts skill also has Approve with a file-count confirm (#17403). */


/** A notice's Undo (task #28945): what could not be put back is said, in the server's words, with Try again; never a silent nothing. */
async function undoAll(steps, stays, redraw, done) {
    const left = [];
    let why = '';
    for (const step of steps) { try { await step(); } catch (e) { left.push(step); why = e?.message || why; } } // one after the other: each may rewrite the same hidden list (#12328)
    redraw();
    if (!left.length) return done?.();
    const { showToast } = await importOnce('./notifications.js');
    showToast(`Undo did not work${why ? `: ${why}` : ''}. ${stays}`, true, 30000, { action: { label: 'Try again', onClick: () => { undoAll(left, stays, redraw, done); } } });
}
function goalDoneActions(g) {
    const box = DT.el('div', 'inbox-review-actions inbox-goaldone-actions'), title = markedText(g.title), team = goalTeamHere(g);
    const said = text => { sayLive(text); };
    const hide = async (mode, toast) => {
        const feedback = beginInboxAction(box.closest('.nl-row,tr'), `${mode === 'ignore' ? 'Dismissing' : 'Saving for later'}: ${title}…`);
        try {
            const undo = await hideGoalDone(team, g, mode); feedback.done();
            const { showToast } = await importOnce('./notifications.js');
            showToast(toast, false, 30000, { action: { label: 'Undo', onClick: () => { undoAll([undo], 'It is still hidden.', () => { syncGoalDoneCount(); renderInboxNav(true); }); } } });
            said(`${toast}.`);
        } catch (e) { feedback.fail(e); said(`Not saved: ${e && e.message ? e.message : 'try again'}.`); }
        syncGoalDoneCount();
        renderInboxNav(true);
    };
    const btn = (label, aria, cls, run) => { const b = DT.el('button', `btn btn-small ${cls}`, label); b.type = 'button'; b.setAttribute('aria-label', aria); b.addEventListener('click', e => { e.stopPropagation(); run(); }); return b; };
    const close = async () => {
        const feedback = beginInboxAction(box.closest('.nl-row,tr'), `Opening goal: ${title}…`, { leave: false, minDuration: 150 });
        try { await paintInboxAction(); openGoalDone(g, true); feedback.done(); } catch (error) { feedback.fail(error); }
    };
    box.append(btn('Close goal', `Close goal ${g.id}: ${title}`, 'inbox-main-action inbox-approve-action', close), btn('Not yet', `Not yet for goal ${g.id}: ${title}`, '', () => hide('not-yet', 'Hidden until a task is added')));
    const menu = [];
    box.append(btn('Dismiss', `Dismiss goal ${g.id}: ${title}`, 'btn-quiet inbox-goaldone-dismiss', () => hide('ignore', 'Dismissed')));
    if (!isGoalDoneRead(team, g)) menu.push({ label: 'Mark read', title: 'Keep it listed, out of the count', run: async () => { try { await markGoalDoneRead(team, g); said(`Goal ${g.id} is marked read.`); } catch (e) { said(`Not saved: ${e && e.message ? e.message : 'try again'}.`); } syncGoalDoneCount(); renderInboxNav(true); } }); // A sole read-state action is direct at the footer's right (#20203).
    if (isGoalDoneRead(team, g)) { // opened: listed, not counted, as a read file is (#11983)
        box.classList.add('inbox-review-actions-read');
        menu.push({ label: 'Mark unread', title: 'Count it in Needs you again', run: async () => { try { await markGoalDoneUnread(team, g); said(`Goal ${g.id} is back in Needs you.`); } catch (e) { said(`Not saved: ${e && e.message ? e.message : 'try again'}.`); } syncGoalDoneCount(); renderInboxNav(true); } });
    }
    if (menu.length) box.append(moreMenu(menu, title));
    return box;
}

/** A welcome item's actions (#11443): its own action, and a quiet Dismiss for all but the welcome itself. */




const dockSavedState = DT.tableState();
const savedState = DT.tableState(); // one word set for a task's state (Queued, In progress, Blocked, In review, Done), here as everywhere
let taskFilters = { ...TF.EMPTY }, taskState = 'all', taskBar = null;
const wh = { goals: new Set() }, noteWorkSearch = (k, q) => importOnce('./work_search.js').then(m => m.noteWork(wh, k, q, goals, () => renderInboxNav(true))); // work_search.js (#19237)
const taskMatches = t => serverMatches(t, taskFilters) // the source query matches body text as well as the title (#17325, #19237)
    && (!taskFilters.team || t.project === taskFilters.team)
    && (!taskFilters.priority || t.priority === taskFilters.priority)
    && (!taskFilters.from || Date.parse(t.updated_at || t.created_at) >= new Date(taskFilters.from + 'T00:00:00').getTime());
const taskRows = () => tasks.filter(t => (!isCloud() || personalInboxAllowed(t.server)) && taskMatches(t) && (taskState === 'all' || stateOf(t) === taskState)).sort((a, b) => (RANK[a.priority] ?? 3) - (RANK[b.priority] ?? 3));
onAccountForgotten(() => {
    tasks = [];
    taskFilters = { ...TF.EMPTY };
    taskState = 'all';
    queries.tasks = '';
    queries.saved = '';
    inboxTasksState.selected.clear();
    const input = $('inbox-search');
    if (input && (group === 'tasks' || group === 'saved')) input.value = '';
    if (!$('inbox-local')?.hidden) renderInboxNav(true);
});
function inboxTaskToolbar() {
    if (!taskBar) {
        taskBar = TV.tasksToolbar('mine', next => {
            inboxTasksState.selected.clear();
            taskFilters = next;
            queries.tasks = next.q;
            refreshTasks();
            const input = $('inbox-search');
            if (input && group === 'tasks') input.value = next.q;
            renderInboxNav(true);
        });
        taskBar.node.classList.add('inbox-tasks-toolbar', 'inbox-folder-toolbar'); importOnce('./team_picker.js').then(m => m.enhanceTeamSelects(taskBar.node)); // the one team picker (task #26578)
        taskBar.node.querySelector('.list-bar-search-row').classList.add('gt-toolbar');
    }
    const taskTeams = [...new Set(tasks.map(t => t.project))].sort((a, b) => teamLabel(a).localeCompare(teamLabel(b)));
    TF.setTeamNames(new Map(taskTeams.map(k => [k, teamLabel(k)])));
    taskBar.setOptions('team', taskTeams, Object.fromEntries(taskTeams.map(k => [k, teamLabel(k)])));
    taskBar.set({ ...taskFilters, q: queries.tasks });
    syncServerField(taskBar);
    if (!inboxTasksState.selected.size) Toolbar.mountSelection(taskBar.node.querySelector('.list-bar-search-row'), null);
    const states = ['Queued', 'Waiting', 'In progress', 'In review', 'Blocked'];
    const rows = tasks.filter(taskMatches);
    const active = document.activeElement;
    const held = taskBar.node.contains(active) ? (active.matches('.team-tb-select') ? 'select' : active.dataset.filter) : null;
    IT.adoptPills(taskBar.node, { label: 'Show tasks that are', current: taskState,
            items: [{ key: 'all', label: 'All', count: taskState === 'all' ? taskCount(rows.length) : undefined }, ...states.map(key => ({ key, label: key, count: taskState === 'all' || taskState === key ? taskCount(rows.filter(t => stateOf(t) === key).length) : undefined }))],
            onPick: key => { inboxTasksState.selected.clear(); taskState = key; refreshTasks(); renderInboxNav(true); } });
    if (held) {
        const next = held === 'select' ? taskBar.node.querySelector('.team-tb-select') : [...taskBar.node.querySelectorAll('[data-filter]')].find(el => el.dataset.filter === held);
        next?.focus({ preventScroll: true });
    }
    return { node: taskBar.node, signature: JSON.stringify([taskFilters, queries.tasks, taskState, taskTeams]) };
}
let taskQuery = '';
const taskCount = n => taskReadState().capped || taskReadState().failed ? `${n}+` : n;
async function refreshTasks(append = '') {
    const requested = JSON.stringify([taskFilters, taskState]);
    if (taskPending && taskPending.query === requested) return taskPending.promise;
    if (requested !== taskQuery) { taskQuery = requested; tasks = []; }
    const pending = {};
    taskPending = pending; pending.query = requested;
    pending.promise = (async () => {
    try {
        const rows = await coralInboxAdapter.listTasks({ filters: { ...taskFilters, q: queries.tasks }, status: taskState, append });
        if (taskPending !== pending) return;
        tasks = rows;
        setInboxCount('tasks', tasks.length, tasks.filter(t => t.priority === 'high').length);
    } catch { if (taskPending !== pending) return; tasks = []; }
    renderInboxNav(true);
    })().finally(() => { if (taskPending === pending) taskPending = null; });
    return pending.promise;
}

// ── Goals ────────────────────────────────────────────────────────────────
let openAt = 0; // when the open goals were last read: with Done saved as the filter the FIRST read is of the open goals (the other pills' counts), and they are read again once a minute (#14663)
const closedKnown = { done: false, dropped: false }; // the finished and the dropped goals are read only while their pill is picked: a count is not known before that (#14641, #16371; Security's one read per gap, #13389)
let goals = []; // the open goals of every team (GET /api/goals): id, board_id, title, outcome, state, rollup, updated_at
const goalTeam = g => teamLabel(g.board_id); // with its computer when a hub has more than one: two teams called alpha are two (#8774)
let goalFilters = GF.loadFilters(), goalBar = null, goalToolbarCache = null, goalMenuCounts = null, goalMenuCountsAt = 0;
let activityFilters = AF.loadFilters(), activityBar = null;
const goalRows = () => heldGoalOrder(GF.ordered(goals.filter(g => GF.matches(g, wh.goals.has(`${g.board_id}#${g.id}`) ? { ...goalFilters, q: '' } : goalFilters, goalTeam, { withDone: !goalFilters.state }) && serverMatches(g, goalFilters)), goalFilters));
// Tasks #26993, #27056: while Inbox > Goals or a chat folder is scrolled or a mouse rests on it, rows keep the order the reader saw (new ones take their slot); with the reader gone, or
// a new filter, sort or visit, the fresh order is drawn.
const heldOrders = new Map(); // folder -> { sig, keys, behind }
let pointerOnList = false, restedAt = null; // restedAt: the scrollers' places when the pointer came to rest at the top
function listHeld() {
    if (pointerOnList) return true;
    if (restedAt) return false;
    for (let e = $('group-table-view'); e; e = e.parentElement) if (e.scrollTop > 4) return true;
    return (document.scrollingElement?.scrollTop || 0) > 4;
}
function heldOrder(folder, rows, keyOf, sig) {
    const slot = heldOrders.get(folder);
    if (!slot || slot.sig !== sig || group !== folder || !listHeld()) { heldOrders.set(folder, { sig, keys: rows.map(keyOf), behind: false }); return rows; }
    const at = new Map(slot.keys.map((k, i) => [k, i])), known = rows.filter(r => at.has(keyOf(r))).sort((a, b) => at.get(keyOf(a)) - at.get(keyOf(b)));
    const before = new Map(); let pending = [];
    let lead = null;
    for (const r of rows) if (!at.has(keyOf(r))) pending.push(r); else { if (lead) before.set(keyOf(r), pending); else lead = pending; pending = []; }
    // shown rows in their old order; a new one at the top when newest, else before the row it precedes
    const out = [...(lead || []), ...known.flatMap(r => [...(before.get(keyOf(r)) || []), r]), ...pending];
    if (out.some((r, n) => r !== rows[n])) slot.behind = true;
    slot.keys = out.map(keyOf);
    return out;
}
function freshOrderIfFree() {
    const slot = heldOrders.get(group);
    if (!slot?.behind || listHeld()) return;
    heldOrders.delete(group); refreshGroupTable('hub-inbox');
}
function leftList() { // back to the top with the fresh order; the last hold lets go
    pointerOnList = false; delete $('group-table-view')?.dataset.pointerRests;
    const at = restedAt; restedAt = null;
    if (!at) return freshOrderIfFree();
    importOnce('./keep_place.js').then(m => { m.letGo(); for (const [e, top] of at) e.scrollTop = top; freshOrderIfFree(); });
}
if (typeof document !== 'undefined') {
    document.addEventListener('scroll', freshOrderIfFree, { capture: true, passive: true });
    // sidebar_groups.js holds the row under a resting pointer (data-pointer-key)
    document.addEventListener('pointerover', e => {
        const host = e.pointerType !== 'touch' && e.target.closest?.('#group-table-view'), row = host && e.target.closest('[data-key],[data-row-key]');
        if (!host) return;
        if (!pointerOnList) { restedAt = []; for (let x = host; x; x = x.parentElement) restedAt.push([x, x.scrollTop]); if (restedAt.some(([, t]) => t > 4)) restedAt = null; }
        pointerOnList = true; host.dataset.pointerRests = 1;
        if (row) host.dataset.pointerKey = row.dataset.key ?? row.dataset.rowKey;
    }, true);
    document.addEventListener('pointerout', e => { if (pointerOnList && !e.relatedTarget?.closest?.('#group-table-view')) leftList(); }, true);
    for (const k of ['wheel', 'keydown', 'pointerdown']) document.addEventListener(k, () => { restedAt = null; }, { capture: true, passive: true });
}
const goalKeyOf = g => `${g.board_id}#${g.id}`;
const heldGoalOrder = (rows, filters) => heldOrder('goals', rows, goalKeyOf, JSON.stringify(filters));
/** The goals a search matches in the states the State filter hides, by state ({ done: 2, dropped: 1 }; task #26570): the list says so, with one click to All. */
function goalOtherStates() {
    const out = {}; if (!goalFilters.q || !goalFilters.state) return out;
    for (const g of goals) { const s = String(g.state || '').toLowerCase(); if (s !== goalFilters.state && GF.matches(g, { ...goalFilters, state: '' }, goalTeam, { withDone: true }) && serverMatches(g, goalFilters)) out[s] = (out[s] || 0) + 1; }
    return Object.fromEntries(GF.STATES.filter(k => out[k]).map(k => [k, out[k]]));
}
/** The list with the line of the matches its State hides above it ("1 more done goal matches. Show it"). */
function withOtherStates(words, others, list) {
    if (!words) return list;
    const box = DT.el('div'), m = DT.el('p', 'goals-note goals-other-states', words + ' '), b = DT.el('button', 'btn btn-small', GW.otherStatesAction(others)); b.type = 'button'; b.addEventListener('click', showGoalsAllStates); m.append(b); box.append(m, list); return box;
}
function showGoalsAllStates() { goalFilters = { ...goalFilters, state: '' }; GF.saveFilters(goalFilters); renderInboxNav(true); refreshGoals(); }
/** New goal at the right of the Goals toolbar (#11593, the operator): the existing New goal form (goals_view.js, lazy), on the team the Team filter names, else the first; with more than one team the form asks which. */
function newGoalAction() {
    const b = DT.el('button', 'btn btn-primary goals-new', 'New goal'); b.type = 'button';
    b.addEventListener('click', async () => { // the same door as the home card: with no team it says so and offers Start a team (never a form that cannot create)
        const { startGoalFromHome } = await importOnce('./home_goal.js');
        const fallback = [...new Set(goals.map(g => g.board_id))].map(k => ({ key: k, label: goalTeam({ board_id: k }) })).sort((x, y) => x.label.localeCompare(y.label));
        startGoalFromHome({ project: goalFilters.team, fallback, onCreated: () => refreshGoals(), openGoal: (team, id) => go({ view: 'inbox-goals', sub: 'goals', id: team, item: id }) });
    });
    return b;
}
/** The Goals folder's toolbar (#8596; mock v4, task #22678): the search, View (its panel: View, State, Team, Driver, Updated since, archived teams, Sort), Collapse all, New goal, and the chips of what is on. */
function inboxGoalsToolbar() {
    if (!goalBar) {
        goalBar = IT.folderToolbar({
            idp: 'inbox-goals', noun: 'goal', searchLabel: 'Search goals',
            sorts: { values: GF.SORTS, labels: GF.SORT_LABEL, aria: 'Sort goals' },
            fields: [
                { type: 'select', key: 'team', id: 'inbox-goals-team', label: 'Team', values: [], labels: {}, any: 'Any team' },
                { type: 'select', key: 'driver', id: 'inbox-goals-driver', label: 'Driver', values: [], labels: {}, any: 'Any driver' },
                { type: 'date', key: 'from', id: 'inbox-goals-from', label: 'Updated since' },
                { type: 'check', key: 'archived', id: 'inbox-goals-archived', label: 'Include archived teams', wrapClass: 'list-bar-kept' },
            ],
            model: { EMPTY: GF.EMPTY, clean: GF.clean, chips: f => GF.chips(f).filter(c => c.key !== 'q'), isFiltered: f => GF.isFiltered({ ...f, state: f.state === 'active' ? '' : f.state }), without: GF.without }, // Active is how the folder opens, not a filter the person set (#16371); no Search chip: the box on the row shows the words (task #26570, as Chats, #10484)
        }, next => {
            const archivedChanged = next.archived !== goalFilters.archived;
            const searchStarted = !!next.q && !goalFilters.q && !(closedKnown.done && closedKnown.dropped);
            goalFilters = next; GF.saveFilters(next); noteWorkSearch('goals', next.q); if (archivedChanged) { closedReadAt = 0; openAt = 0; refreshGoals(); } // the archived teams' goals come from their own read
            else if (searchStarted) refreshGoals(); // a search looks in every state (task #26570): the done and dropped goals are read once, as the All pick reads them
            const input = $('inbox-search'); if (input && group === 'goals') input.value = next.q; // the sidebar's box shows the same words
            renderInboxNav(true);
        });
    }
    const teams = [...new Set(goals.map(g => g.board_id))].sort((a, b) => goalTeam({ board_id: a }).localeCompare(goalTeam({ board_id: b })));
    const drivers = [...new Set(goals.map(g => g.driver).filter(Boolean))].sort();
    GF.setTeamNames(new Map(teams.map(t => [t, goalTeam({ board_id: t })])));
    const rows = goals.filter(g => GF.matches(g, { ...goalFilters, state: '' }, goalTeam, { withDone: true })); // every state, finished goals too: the pills count them
    const totals = goalStateTotals(); // the server's true count per state (the goals read is a page: its length is not the total, #22180)
    const counts = GF.STATES.map(key => totals && Number.isFinite(totals[key]) ? totals[key] : rows.filter(g => String(g.state || '').toLowerCase() === key).length);
    const stateChoices = { label: 'Show goals that are', current: goalFilters.state || 'all',
            items: [{ key: 'all', label: 'All', count: totals ? counts.reduce((a, b) => a + b, 0) : rows.length }, /* #21846: All includes closed goals through one existing multi-state read. */ ...GF.STATES.map((key, i) => ({ key, label: GF.STATE_LABEL[key], count: !totals && GF.CLOSED.includes(key) && !closedKnown[key] ? undefined : counts[i] }))],
            onPick: key => { const was = goalFilters.state; goalFilters = { ...goalFilters, state: key === 'all' ? '' : key }; GF.saveFilters(goalFilters); renderInboxNav(true); if (was !== goalFilters.state && (!goalFilters.state || GF.CLOSED.includes(was) || GF.CLOSED.includes(goalFilters.state))) refreshGoals(); /* the Done and Dropped pills read their own goals again (one read each) */ } };
    const signature = JSON.stringify([goalFilters, teams.map(t => [t, goalTeam({ board_id: t })]), drivers, counts, rows.length]);
    if (goalToolbarCache?.signature === signature && goalToolbarCache.node.contains(goalToolbarCache.menu)) return goalToolbarCache;
    const node = goalBar.draw({
        filters: goalFilters,
        options: { team: { values: teams, labels: Object.fromEntries(teams.map(t => [t, goalTeam({ board_id: t })])) }, driver: { values: drivers } },
        action: newGoalAction(),
    });
    node.classList.add('gc-toolbar');
    const row = node.querySelector('.list-bar-search-row'), panel = node.querySelector('.list-bar-menu');
    row.querySelector('.gc-states')?.remove();
    panel.querySelectorAll('.goals-view-menu').forEach(e => e.remove());
    const search = node.querySelector('.list-bar-search-wrap');
    if (search && search.parentElement !== row) row.insertBefore(search, row.querySelector(':scope > .inbox-fold-all') || row.querySelector('.list-bar-toggle')); // before Collapse all, which stays just left of Filters (task #24045); the box is on the page, as on Artifacts, Activity and Teams, not behind Filters (task #26570, walk #26565 MUST 1; it was moved in by #23923)
    panel.append(GoalDecisions.goalViewMenu()); // Collapse all is the Inbox's one icon after Filters (task #24045; was here, #23923)
    node.querySelectorAll('.gl-state-field, .team-tb-pills, .team-tb-select, .inbox-pill-field').forEach(e => e.remove());
    const chips = FM.filterMenu('inbox-goals-state', { name: 'State', label: 'Goal state', items: stateChoices.items, current: stateChoices.current, onPick: stateChoices.onPick, wrapClass: 'gc-states' }); // the one filter control (task #24554), not a row of chips
    row.insertBefore(chips, row.querySelector('.list-bar-toggle'));
    // One State control, not two (task #24554): the Filters panel's State menu (goal_state_menu.js, task #22888) is gone; the row's menu reads the server's true counts when it opens, as that one did.
    chips.querySelector('.filter-menu-btn').addEventListener('click', async () => { try { if (!(goalMenuCounts && Date.now() - goalMenuCountsAt < 60000)) { const totals = await readGoalStateTotals(goalFilters.archived); if (goalsReadFailed() || !totals) return; goalMenuCounts = Object.fromEntries([['all', GF.STATES.reduce((n, k) => n + (totals[k] || 0), 0)], ...GF.STATES.map(k => [k, totals[k] || 0])]); goalMenuCountsAt = Date.now(); } if (chips.isConnected) FM.setCounts(chips, goalMenuCounts); } catch { /* the counts it has stay; the choices still work */ } });
    return goalToolbarCache = { node, signature, menu: panel.querySelector('.goals-view-menu') };
}
/** The Activity folder's toolbar (#12070): the search, Filters (Team, Action, Since) and the order, on the shared list bar. The Computer field is offered only where a Hub-served dashboard reads several computers' records (#15730). */
let activityCal = null; // the Activity folder's Calendar (task #25813)
const notDays = f => JSON.stringify({ ...f, from: '', to: '', sort: '' }); // what the Activity dots follow: every filter but the date and the order (the server takes them all, task #26023)
function activityChanged(next) {
    const dotsMoved = notDays(next) !== notDays(activityFilters);
    activityFilters = next; AF.saveFilters(next);
    if (dotsMoved) activityCal?.refresh();
    if (AC && AC.setDays(calRange(next))) AC.refresh(() => renderInboxNav(true)); // other days: the record is read again for them
    const input = $('inbox-search'); if (input && group === 'activity') input.value = next.q; // the sidebar's box shows the same words
    renderInboxNav(true);
}
/** An Activity read to the end with nothing on the picked days: the Calendar's quiet line with Clear the date (the mock's empty day, task #25813). */
function activityDayEmpty(spec) {
    if (!spec || !activityCal || !calRange(activityFilters) || spec.rows.length || !AC.readOk()) return spec;
    return { ...spec, empty: undefined, node: () => activityCal.emptyNote() };
}
function inboxActivityToolbar() {
    if (!AC) { ensureActivity(); return { node: DT.el('div'), signature: 'activity-loading' }; }
    if (!activityBar) {
        activityBar = IT.folderToolbar({
            idp: 'inbox-activity', noun: 'action', searchLabel: 'Search activity',
            sorts: { values: AF.SORTS, labels: AF.SORT_LABEL, aria: 'Sort activity' },
            fields: [
                { type: 'select', key: 'team', id: 'inbox-activity-team', label: 'Team', values: [], labels: {}, any: 'Any team' },
                { type: 'select', key: 'agent', id: 'inbox-activity-agent', label: 'Agent', values: [], labels: {}, any: 'Any agent' },
                { type: 'select', key: 'goal', id: 'inbox-activity-goal', label: 'Goal', values: [], labels: {}, any: 'Any goal' },
                { type: 'select', key: 'decision', id: 'inbox-activity-decision', label: 'Decision', values: AF.DECISIONS, labels: AF.DECISION_LABEL, any: 'Any decision' },
                { type: 'select', key: 'action', id: 'inbox-activity-action', label: 'Action', values: AF.ACTIONS, labels: AF.ACTION_LABEL, any: 'Any action' },
                { type: 'date', key: 'from', id: 'inbox-activity-from', label: 'From' }, { type: 'date', key: 'to', id: 'inbox-activity-to', label: 'To' }, // the Calendar's days (task #25813)
            ],
            model: { EMPTY: AF.EMPTY, clean: AF.clean, chips: f => AF.chips(f).filter(c => c.key !== 'dates'), isFiltered: AF.isFiltered, without: AF.without }, // the date is the Calendar's line under the bar, with Clear (task #25870)
        }, activityChanged);
        activityCal = CB?.attachCalendar(activityBar.bar, { key: 'inbox-activity', noun: 'item',
            range: () => calRange(activityFilters),
            pick: r => { const next = AF.clean({ ...activityFilters, from: r?.from || '', to: r?.to || '' }); activityBar.bar.set(next); activityChanged(next); },
            read: (month, tz) => AC.readDays(month, tz, activityFilters),
            toggled: on => { AC?.setCalendarOpen(on); if (group === 'activity') renderInboxNav(true); }, // open, the rows are the mock's day list (task #25870)
            container: tableHost, after: () => activityBar.bar.node, focusList: focusFirstRow });
    }
    queueMicrotask(() => { if (group === 'activity') activityCal?.sync(); }); // once the table under the bar is drawn: the month goes back beside it
    const teams = AC.teams();
    AF.setTeamNames(new Map(teams.map(t => [t, teamLabel(t)])));
    AF.setServerNames(new Map(serverChoices().map(id => [id, pagingServerLabel(id)])));
    const pills = AC.showPills(activityFilters, (important, kind) => { const next = { ...activityFilters, important, kind }, moved = notDays(next) !== notDays(activityFilters); activityFilters = next; AF.saveFilters(activityFilters); if (moved) activityCal?.refresh(); renderInboxNav(true); }); // Important and the kinds move the dots too (task #26023)
    const node = activityBar.draw({ filters: activityFilters, pills, options: { team: { values: teams, labels: Object.fromEntries(teams.map(t => [t, teamLabel(t)])) }, agent: { values: AC.agents(), labels: {} }, goal: { values: AC.goals(), labels: {} } } });
    activityBar.bar.showField('server', multipleServers());
    node.querySelector('.al-visible-group')?.remove(); // Group by is on the toolbar, as the mock draws it (Gemini's MUST-4 on task #22405): Day, Goal, or Goal & task; right after the search (mock v4, task #22621)
    { const gb = needsGroupButton(inbox.activityGroupMode, setActivityGroupMode, { modes: [['none', 'Day'], ['goal', 'Goal'], ['task', 'Goal & task']], id: 'activity-group-by', cls: 'al-visible-group' }), sw = node.querySelector('.list-bar-search-row > .list-bar-search-wrap'); if (sw) sw.after(gb); else (node.querySelector('.list-bar-search-row') || node).append(gb); }
    AC.mountPresets(node);
    return { node, signature: JSON.stringify([activityFilters, teams, AC.countsKey(activityFilters), inbox.activityGroupMode, serverChoices()]) };
}
// The sidebar's Goals count is on every Inbox page, so every page reads the goals (one read per gap, as Needs you did): a page opened on Activity or Saved said 0 (#22338).
const goalsVisible = () => $('inbox-local')?.hidden === false;
let goalSettingsAt = Date.now(); // startup already reads settings; recheck only with visible goals after the short TTL
function refreshGoals(force = true) {
    if (goalInventoryPending()) return null;
    if (_goalsReading) return _goalsReading; // one in flight: whoever asks during it gets it
    if (!force && (document.hidden || isPaused() || state.inboxFresh(['goals', 'skills'], _goalsAt, goalsGap()))) return null; // the goals read takes the waiting skills too (readGoals)
    _goalsAt = Date.now();
    _goalsReading = readGoals().then(ok => { _goalsFails = ok ? 0 : Math.min(_goalsFails + 1, 8); }, () => { _goalsFails = Math.min(_goalsFails + 1, 8); }).then(() => { if (_goalsFails) state.inboxFailed?.(['goals', 'skills']); }).finally(() => { _goalsReading = null; if (group === 'goals' && _goalsFails) renderInboxNav(true); }); // a read that went through drew at its end (readGoals); only a failed one draws again, for its failed state: two draws in one task were a 200 ms task on Windows CI (task #27652)
    return _goalsReading;
}
document.addEventListener('coral:team-removed', e => { // Remove team: its closed-goal rows and goals leave the Inbox now, not at the next read, which would list a Reopen for a team that is gone (#16895)
    const k = splitKey((e.detail && e.detail.team) || ''), id = k.name ? identityKey(k.server, k.name) : ''; if (!id) return;
    closedGoals = closedGoals.filter(g => goalTeamHere(g) !== id); goals = goals.filter(g => goalTeamHere(g) !== id); closedReadAt = 0;
    syncGoalDoneCount(); renderInboxNav(true);
});
let _goalsSeqTimer = 0;
onGoalsSeq(() => { goalMenuCountsAt = 0; _goalsAt = 0; clearTimeout(_goalsSeqTimer); _goalsSeqTimer = setTimeout(() => { if (goalsVisible() && !document.hidden && !isPaused()) refreshGoals(true); }, 300); }); // a goal write anywhere moves the change counter: the Goals count and list read again at once, not on the next poll (#15229)
async function readGoals() {
    let ok = true, followWithDone = false, closedRead = Promise.resolve();
    if (!isCloud() && Date.now() - closedReadAt > 60000) { // the goals an agent closed lately, for their row; an independent read that cannot replace the main list’s failure state
        closedReadAt = Date.now();
        closedRead = (async () => {
            try { closedGoals = (await listInboxGoals(true, goalFilters.archived, { background: true })).filter(g => String(g.state || '').toLowerCase() === 'done' && g.closed_by); } catch { /* the rows stay as they were */ }
            readResults(closedGoals, goalTeamHere).then(found => { if (found) renderInboxNav(true); }).catch(() => {}); // what a finished goal made, for its row's Open result (task #25094)
            syncGoalDoneCount();
        })(); // the count moves with the rows it counts: they are drawn from closedGoals as soon as it is read, and the sync at the end of this read waits for the settings and the skills (#18067: goal_closed_row read the count between the two)
    }
    const peopleRead = !isCloud() ? importOnce('./people.js').then(m => m.loadPeople(false)).catch(() => {}) : Promise.resolve(); // the names are known when the goal and task rows draw (task #25389)
    try {
        const want = group === 'goals' && (!goalFilters.state || goalFilters.q) ? 'all' : GF.CLOSED.includes(goalFilters.state) ? goalFilters.state : '', fresh = openAt > 0 && Date.now() - openAt < 60000, kind = want && fresh ? want : '', read = await listInboxGoals(kind || false, goalFilters.archived); ok = !goalsReadFailed();
        if (ok && kind) { if (kind === 'all') { closedKnown.done = true; closedKnown.dropped = true; } else closedKnown[kind] = true; }
        if (ok && !kind) { openAt = Date.now(); followWithDone = !!want; } // a page opened on Done or Dropped read the open goals first: those follow at once
        { const miss = ok ? new Set() : goalsUnanswered(), isOf = k => g => String(g.state || '').toLowerCase() === k, isClosed = g => GF.CLOSED.includes(String(g.state || '').toLowerCase()); goals = kind === 'all' ? [...read, ...goals.filter(g => miss.has(g.server))] : kind ? [...goals.filter(g => miss.has(g.server) || !isOf(kind)(g)), ...read] : [...read, ...goals.filter(g => isClosed(g) || miss.has(g.server))]; } // a computer that gave no answer keeps its last goals and the ones that answered are taken now: one refusing computer does not blank the list (#22362) // one read per gap: the other kinds stay as the last read left them
    } catch { ok = false; } // a read that throws keeps the last open goals: the badge does not drop to 0 and come back (#16631)
    await Promise.all([closedRead, peopleRead]);
    if (!isCloud() && Date.now() - goalSettingsAt >= 30000) try { // Local hidden state lives in this computer's settings; Hub goals carry per-computer done_state.
        goalSettingsAt = Date.now();
        const r = await fetch('/api/settings');
        if (r.ok) { const saved = (await r.json()).settings || {}; state.settings = { ...(state.settings || {}), [GOAL_DONE_SETTING]: saved[GOAL_DONE_SETTING] || '', inbox_goal_closed: saved.inbox_goal_closed || '' }; /* inbox_goal_closed: 'Goals an agent closed' is off unless saved on (task #25682) */ }
    } catch { /* the list this page has stays */ }
    await loadPendingSkills({ hub: nativeInbox(), sources: inboxSources(), urlOf: serverUrl }); // the skills that wait for the Operator are items of Needs you too (#12139); the Hub has no skill store, so its Inbox reads the one list of what waits (/api/needs-you?kind=skill) and shows each as text to approve at the computer (#13841)
    syncGoalDoneCount();
    renderInboxNav(true);
    if (followWithDone) return readGoals(); // the open goals are known now (openAt), so this read is of the finished ones
    return ok;
}

// ── Chats ────────────────────────────────────────────────────────────────
const chatFilters = new Map(), chatBars = new Map(), chatCals = new Map(); // folder key -> its filters, its toolbar, its Calendar
const tableHost = () => { const h = $('group-table-view'); return h?.querySelector(':scope > .vl-panel') || h; }; // where the Calendar's month goes beside the list (a phone's panel holds the page)
const notDates = f => JSON.stringify({ ...f, from: '', to: '' }); // what the Calendar's dots follow: the search and filters, not the date itself
/** The first row of the list takes the keyboard (the Calendar's Enter: "picks the day and moves to the first row of the list"). */
const focusFirstRow = () => { const b = $('group-table-view')?.querySelector('.cal-row, .dt-primary, .ir-row, .nl-row'); if (b) { b.focus({ preventScroll: false }); return true; } return false; };
const chatFiltersOf = key => { if (!chatFilters.has(key)) chatFilters.set(key, { ...CF.loadFilters(key), q: queries[key] || '' }); return chatFilters.get(key); };
/** A chat folder read to the end with nothing on the picked days: the Calendar's one quiet line with Clear the date, not the folder's own empty words (the mock's empty day, task #25813). */
function chatDayEmpty(key, spec) {
    const cal = chatCals.get(key);
    if (!spec || !cal || !calRange(chatFiltersOf(key)) || spec.rows.length || Number.parseInt(spec.count, 10) !== 0) return spec; // the count is 0, or "0 of 212" with a date on
    return { ...spec, empty: undefined, node: () => cal.emptyNote() };
}
/** A chat folder's toolbar (#8603): the search and the Filters icon beside it (CLI, Agent, Tag, Dates: the fields the folder does not already decide), the chips below; one bar per folder, kept. */
function inboxChatsToolbar(key) {
    const has = new Set(CF.fieldsFor(key)), calList = has.has('dates') && key !== BOARDS_FOLDER;
    // A list with a Calendar waits for it, so its toolbar is drawn once, whole; Teams and the lists without one draw at once (a placeholder then a redraw moved Teams' toolbar, task #25977)
    if (calList && !calDone) { ensureCalendar().then(() => group === key && renderInboxNav(true)); return { node: DT.el('div'), signature: 'calendar-loading' }; }
    if (!chatBars.has(key)) {
        const fields = [];
        const withCal = !!CB && calList; // the Calendar is on the four lists the mock draws (Chats, Activity, the two Artifacts), not on Teams: Teams keeps its Dates in Filters (task #25870)
        if (has.has('cli')) fields.push({ type: 'select', key: 'cli', id: 'inbox-chats-cli', label: 'CLI', values: CF.CLIS.map(c => c[0]), labels: Object.fromEntries(CF.CLIS), any: 'Any CLI' });
        if (has.has('agent')) fields.push({ type: 'text', key: 'agent', id: 'inbox-chats-agent', className: 'list-bar-by', label: 'Agent', max: 80, placeholder: 'Agent name' });
        if (has.has('tagId')) fields.push({ type: 'select', key: 'tagId', id: 'inbox-chats-tag', label: 'Tag', values: [], labels: {}, any: 'Any tag' });
        if (has.has('dates')) fields.push({ type: 'date', key: 'from', id: 'inbox-chats-from', label: 'From' }, { type: 'date', key: 'to', id: 'inbox-chats-to', label: 'To' });
        if (has.has('automated')) fields.push({ type: 'check', key: 'automated', id: 'inbox-chats-automated', label: 'Show automated runs', wrapClass: 'list-bar-field list-bar-kept' }); // one setting for every chat list (task #26579)
        const changed = next => {
            const dotsMoved = notDates(next) !== notDates(chatFiltersOf(key));
            const automatedMoved = next.automated !== chatFiltersOf(key).automated;
            chatFilters.set(key, next); CF.saveFilters(key, next);
            if (automatedMoved) { for (const k of chatFilters.keys()) chatFilters.set(k, { ...chatFilters.get(k), automated: next.automated }); CH.resetChatLists(); CH.loadChatCounts(() => renderInboxNav(true)); for (const cal of chatCals.values()) cal.refresh(); } // every list reads again, with or without the automated runs; the folders' numbers follow
            if (dotsMoved) chatCals.get(key)?.refresh();
            queries[key] = next.q;
            const input = $('inbox-search'); if (input && group === key) input.value = next.q; // the sidebar's box shows the same words
            if (nativeInbox()) CH.resetChatLists(key); // a search sent on Enter is one read of each online computer, even for words read before (a list kept from then would answer it with no request)
            renderInboxNav(true);
        };
        const tb = IT.folderToolbar({ idp: 'inbox-chats', noun: 'chat', searchLabel: CH.searchWords(key), fields, commitOnEnter: nativeInbox(), model: { EMPTY: CF.EMPTY, clean: CF.clean, chips: withCal ? f => CF.chips(f).filter(c => c.key !== 'dates') : CF.chips, isFiltered: CF.isFiltered, without: CF.without } }, changed); // with a Calendar the date is its line under the bar, with Clear (task #25870)
        chatBars.set(key, tb);
        if (withCal) chatCals.set(key, CB.attachCalendar(tb.bar, { key: `inbox-chats:${key}`, noun: 'chat',
            range: () => calRange(chatFiltersOf(key)),
            pick: r => { const next = CF.clean({ ...chatFiltersOf(key), from: r?.from || '', to: r?.to || '' }); tb.bar.set(next); changed(next); },
            read: (month, tz) => CH.readChatDays(key, chatFiltersOf(key).q, { ...CF.toParams(key, chatFiltersOf(key)), ...(multipleServers() && chatFiltersOf(key).server ? { server: chatFiltersOf(key).server } : {}) }, month, tz),
            toggled: on => { CH.setCalendarOpen(key, on); if (group === key) renderInboxNav(true); }, // open, the rows are the mock's day list (task #25870)
            container: tableHost, after: () => tb.bar.node, focusList: focusFirstRow }));
    }
    queueMicrotask(() => chatCals.get(key)?.sync()); // once the table under the bar is drawn: the month goes back beside it
    const tags = CH.chatTags();
    CF.setTagNames(new Map(tags.map(t => [String(t.id), t.name])));
    const filters = chatFiltersOf(key);
    const teams = key === BOARDS_FOLDER ? teamsBar() : null; // the Teams folder: All, Active and Archived with their counts, and + New team (task #22530, team mock v4)
    const node = chatBars.get(key).draw({ filters, options: { tagId: { values: tags.map(t => String(t.id)), labels: Object.fromEntries(tags.map(t => [String(t.id), t.name])) } }, ...(teams || {}) });
    if (teams && isPhoneLayout()) { // a phone's Teams bar shows its All / Active / Archived choice in the row, "All 5 ▾" (the mock), not in the Filters panel
        const row = node.querySelector('.list-bar-search-row'), field = node.querySelector('.inbox-pill-field'), sel = field?.querySelector('.team-tb-select');
        if (row && sel) { field.remove(); sel.classList.add('tl-pick'); row.insertBefore(sel, row.querySelector(':scope > .list-bar-toggle, :scope > .team-tb-action')); }
    }
    const hiddenN = CH.automatedHidden(), autoLabel = node.querySelector('#inbox-chats-automated')?.parentElement?.querySelector('.list-bar-field-label'); // "12 automated hidden" beside the control (task #26579)
    if (autoLabel) autoLabel.textContent = hiddenN ? `Show automated runs (${hiddenN} hidden)` : 'Show automated runs';
    return { node, signature: JSON.stringify([key, filters, hiddenN, tags.map(t => [t.id, t.name]), teams && teams.sig]) };
}

async function teamsShowPick(key) { (await importOnce('./teams_list.js')).setTeamsShow(key); renderInboxNav(true); refreshGroupTable('hub-inbox'); }
let newTeamButton = null;
function teamsBar() {
    const n = CH.teamTally(), current = CH.teamsShowNow();
    const newTeam = () => { window.showLaunchModal?.(); window._selectLaunchType?.('team'); }, bar = isPhoneBar();
    if (!newTeamButton) { newTeamButton = document.createElement('button'); newTeamButton.type = 'button'; newTeamButton.addEventListener('click', newTeam); }
    newTeamButton.textContent = isPhoneLayout() ? '+ Team' : '+ New team'; newTeamButton.className = `btn btn-small${isPhoneLayout() ? '' : ' btn-primary'} tl-new`; // the mock: "+ Team", outlined, in a phone's bar
    if (bar) CH.teamsPhoneHead(n.active, newTeam); // a phone with the top bar (the mock): "Teams 4" and + Team up there, a Search button in the row
    return { pills: { label: 'Show teams', panelLabel: 'Show', current, items: [{ key: 'all', label: 'All', count: n.all }, { key: 'active', label: 'Active', count: n.active }, { key: 'archived', label: 'Archived', count: n.archived }], onPick: teamsShowPick },
        action: bar ? CH.teamsFindButton() : newTeamButton, sig: [n, current, isPhoneLayout(), bar] };
}

// ── Saved ────────────────────────────────────────────────────────────────
let savedBar = null;
/** The Saved page's toolbar (#8602; mock v4, task #22754): the search, All / Files / Messages and the Filters icon (Show Open or Done, Type, Team, From, Saved since, Sort) on the same filters as the sidebar's Display options. */
/** Saved's All · Files · Messages switch (mock v4, task #22405; beside Open/Done, the Orchestrator's option 2): a filter of the tab's rows in the page, remembered per viewer, no request. */
const savedTabFiles = () => { const v = saved.savedView(); return savedFiles().filter(a => !v.query || [a.name, a.produced_by].join(' ').toLowerCase().includes(v.query.toLowerCase())).filter(a => (v.tab === 'done') === !a.tags?.includes('for review')); };
const savedKindTally = () => { const file = savedTabFiles().length, message = saved.savedView().shown.length; return { all: file + message, file, message }; };
function savedKindSwitch(node) {
    loadStyles('saved_ledger.css'); // the switch is drawn on an empty Saved page too, before the ledger (and its sheet) ever loads
    const n = savedKindTally(), host = node.querySelector(':scope > .list-bar-search-row') || node;
    let box = host.querySelector(':scope > .saved-kind-switch');
    if (!box) { box = document.createElement('div'); box.className = 'saved-kind-switch'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Kind'); host.insertBefore(box, host.querySelector(':scope > .list-bar-toggle') || host.querySelector(':scope > .agent-copy')); } // the switches together, then Filters (Gemini's MUST-5 on task #22405)
    box.replaceChildren(...SAVED_KINDS.map(([key, label]) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small btn-quiet'; b.dataset.kind = key; b.textContent = `${label} ${n[key]}`; b.setAttribute('aria-pressed', String(inbox.savedKind === key));
        b.addEventListener('click', () => { pickSavedKind(key); renderInboxNav(true); }); return b; }));
}
function inboxSavedToolbar() {
    if (!savedBar) {
        savedBar = IT.folderToolbar(saved.savedPageSpec(), next => {
            saved.setSavedFilters(next);
            const input = $('inbox-search'); if (input && group === 'saved') input.value = next.q || ''; // the sidebar's box shows the same words
        });
    }
    const v = saved.savedView(), filters = saved.savedFiltersNow(), options = saved.savedPageOptions();
    const node = savedBar.draw({ filters, options }); // mock v4 (task #22754): no Open | Done segment and no robot on the bar; Open / Done is the Filters panel's first field (the Orchestrator's ruling)
    const panel = node.querySelector('.list-bar-menu');
    let show = panel?.querySelector(':scope > .saved-show-field');
    if (panel && !show) {
        show = document.createElement('label'); show.className = 'list-bar-field saved-show-field';
        const word = document.createElement('span'); word.className = 'list-bar-field-label'; word.textContent = 'Show';
        const pick = document.createElement('select'); pick.className = 'field list-bar-select'; pick.id = 'inbox-saved-show';
        for (const [key, text] of [['open', 'Open'], ['done', 'Done']]) { const o = document.createElement('option'); o.value = key; o.textContent = text; pick.append(o); }
        pick.addEventListener('change', () => saved.setSavedTab(pick.value));
        show.append(word, pick); panel.prepend(show);
    }
    const pick = show?.querySelector('select'); if (pick && pick.value !== v.tab) pick.value = v.tab;
    node.querySelector('.inbox-folder-head')?.classList.toggle('sr-only', isPhoneLayout()); // the phone's app bar says Saved: the head is for a screen reader, and the census knows a label by this class (task #22720)
    savedKindSwitch(node);
    return { node, signature: JSON.stringify([filters, v.tab, v.totals, options, countSavedReviews(), inbox.savedKind, savedKindTally()]) };
}
/** The sidebar's Saved number is the Open tab's (designer, task #22181): the open messages and the saved files still to decide, never a Done one. The files are counted from the rows
 *  once every page has come in, as the Open tab lists them (a decision made since the page was read moves the row to Done at once; the page's tag count would still hold it, the beta walk's
 *  "2 with Open empty"); the server's tag count stands in only while a page has not come in, with a "+". The messages are the server's open count, which no filter of the page changes. */
const savedOpenWords = () => {
    const pages = savedReviewPages(), loaded = pages.length > 0 && pages.every(p => p.ownerOnly || (p.loaded && !p.error && !p.truncated && !p.has_more));
    const files = loaded ? savedFiles().filter(a => a.tags?.includes('for review')).length : countSavedReviews().value;
    return `${saved.savedView().totals.open + files}${loaded && savedKnown() ? '' : '+'}`;
};
const savedKnown = () => { const v = saved.savedView(); return !isCloud() || (!v.openIncomplete && !v.loading && !v.error); };

// ── The sidebar list ─────────────────────────────────────────────────────
/** The number beside a folder. Needs you counts what the Inbox badge counts (an alarm: an agent, a review, a run, a proposal, a question); the welcome items are listed but are not alarms, so they are not in either (#11622). */
/** The goals agents proposed that wait for the Operator (a row in Needs you): the Goals folder counts them, it said 0 while one waited (#11894). */
const goalProposals = () => pendingProposals().filter(p => p.kind === 'goal');
const countOf = key => key === 'needs' ? needsCount(unreadReviewCount()) : key === 'tasks' ? ((personalInboxNotice('tasks') || taskReadState().failed || taskReadState().capped) ? `${taskRows().length}+` : taskRows().length) : key === 'goals' ? goals.filter(g => !['done', 'dropped'].includes(String(g.state || '').toLowerCase())).length + goalProposals().length : key === 'artifacts' ? IA.artifactCount() ?? undefined : key === 'saved' ? savedOpenWords() : undefined;
/** The folders of the Inbox (#7785, the mailbox mock): one view list, a name and a count each. Needs you, Tasks and Saved open their table in the centre; */
const FOLDER_ICONS = { needs: 'notifications', tasks: 'checklist', goals: 'flag', saved: 'saved-bookmark', artifacts: 'inventory_2', activity: 'checklist',
    chats: 'chat_bubble_outline', [BOARDS_FOLDER]: 'forum', 'chats-notes': 'edit_note', 'chats-starred': 'star', 'chats-active': 'bolt', 'chats-archived': 'folder' }; // UI/UX's existing subset choices (#8866); tagged folders keep their colour dot
/* The phone drawer had a Boards group (#9583): each team's board, which the Chats folder Teams already lists, under a word a new user does not know. It was taken out with the menu's other repeats (task #25098, the v2.1.31
 * phone walk L2); an open board is under Teams, as on a computer. */
const navCurrent = () => pageGroup();
const FOLDER_TIPS = { needs: 'Agents waiting for you: a question, a permission or a review', tasks: 'Tasks assigned to you, not the ones your agents work on (those are on each team\u2019s page and goal)', goals: 'The open goals of your teams', saved: 'Messages you saved for later', artifacts: 'Files agents shared', activity: 'What you did in Needs you' }; // one line each (#10074)
// The Needs you number is the unread ones, and when the list holds more (read files are listed, not counted: #9277) it says so as the kind pills do, "1 of 4" (#12789, the Operator: "Needs you 0" over a table of read files). The welcome items are listed and never counted (#11622): they do not make it "0 of 5" on a new install.
// #13979 (Hub beta: "0 of 1" meant nothing to a person, and the Operator kept the unread number): the badge is the unread count alone; when the list holds more, its tooltip and its spoken name say "1 unread, 4 in the list".
const agentStatusNode = () => { const rows = allNeeds().filter(isAgentRow); if (!rows.length) return null; const n = { awake: 0, asleep: 0, archived: 0 }; for (const r of rows) { const k = AW.agentWaitState(refOf(r)).state; if (k in n) n[k]++; } return AW.statusNode(rows.length, n); }; // the tab's one line above the list (#19904)
const needsCountWords = () => { if (inbox.needsTab === 'agent') return ''; const unread = countOf('needs'), listed = allNeeds().filter(inTab).length; return listed > unread ? `${unread} unread, ${listed} in the list` : ''; };
const needsStatusLine = () => AW.statusLine(activeNeedsTeam ? teamNeedsCount(activeNeedsTeam).value : countOf('needs'), allNeeds().filter(inTab).length + (activeNeedsTeam ? 0 : welcomeRows().length)); // the line under the Waiting on you tab's filters (#19904); on a team page the team's own unread count
/** The sidebar's groups, one list for this dashboard and the Hub-served one (#13256): Your work (Needs you, Activity, Saved, Goals, Tasks, Artifacts: one group, #21325), the same order and words. Under the Hub an entry shows only where the Hub serves it
 *  (a native group in GROUPS: Artifacts not for a grantee; Activity is the owner-only record from linked computers) and a Hub-frame page keeps no number of its own (the page says it). */
const folderSections = () => {
    const hub = nativeInbox(), shown = key => !hub || (GROUPS.some(g => g.key === key) && (key !== 'artifacts' || !IA.artifactsOwnerOnly())), framed = key => !!hubFrame(key);
    const item = (key, label, count, extra) => shown(key) ? [{ key, label, count: framed(key) ? undefined : count, ...extra }] : [];
    const pending = needsCountLoading();
    const needs = pending ? undefined : countOf('needs');
    const sections = [
        { title: 'Your work', items: [...item('needs', 'Needs you', needs, { alert: !hub && needs > 0, words: pending ? 'Loading…' : needsCountWords(), loading: pending }), ...item('activity', 'Activity'), ...item('saved', 'Saved', countOf('saved')), ...item('goals', 'Goals', countOf('goals')), ...(TASKS_TAB ? item('tasks', 'Tasks', countOf('tasks')) : []), ...item('artifacts', 'Artifacts', countOf('artifacts'))] },
    ].filter(section => section.items.length);
    return [...sections, ...CH.chatSections()].map(section => ({ ...section, items: section.items.map(item => ({ ...item, tip: FOLDER_TIPS[item.key], icon: FOLDER_ICONS[item.key] || (item.key.startsWith('chats-cli-') ? `cli:${item.key.slice(10)}` : undefined) })) }));
};
let _navKey = null, _folders = null, _poll = 0;
// The goals are read again with the live updates (api.js's list of sessions -> updateInboxTab), under coral-hub Security's four conditions (#13389), kept at the reader's own entry (refreshGoals) so showInbox, a goal action
// and the live update cannot overlap: one read in flight (a caller during it gets that read); a live update (not forced) only while the browser tab is visible, and not while a Coral is shedding load (429); a failed or
// refused read backs the next live one off (doubling, at most 10 minutes: no retry loop); at most one live read in 30 s, far inside the Hub's 60 reads a minute per computer. showInbox and the actions force a read
// (the person asked for the page, or changed a goal) but still never overlap another.
let _goalsAt = 0, _goalsFails = 0, _goalsReading = null;
const goalsGap = () => { const base = Number(globalThis.__coralGoalsMs) || 30000; return _goalsFails ? Math.min(base * 2 ** _goalsFails, 600000) : base; };
let needsBootCountsReady = false;
const liveGoals = () => { if (!goalsVisible()) return; if (isCloud() && group === 'needs' && !needsBootCountsReady) return; refreshGoals(false); };
/** What the phone's ☰ drawer lists for the Inbox (#13596): every folder the sidebar has, with its count, the open one marked, and the pick. Read when the drawer opens. */
state.inboxFolderRows = () => ({ sections: folderSections(), current: navCurrent(), pick: pickFolder });
/** A folder was picked: a page that is open gives way, and the folder's table opens with the keyboard at its heading. */
function pickFolder(key) {
    if (page) closePage(false);
    setGroup(key);
    noteFolder(key);
    openGroupTable('hub-inbox', key, { focus: true });
    const route = routeForFolder(key); if (route) note(route);
}
/** The address follows the folder (#8652): /inbox/<folder>, so a link, Back and a reload keep it. Goals, Tasks and Teams are other page families' paths (#8571, #8633) where this build has them. A folder that has no path (the route
 *  parser does not know it) leaves the address as it is; the old /chats address is replaced by the folder's, not stacked under it (Back would otherwise come back to it and rewrite it). */
function noteFolder(key) {
    if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox') return;
    const path = inboxFolderPath(key), route = path ? parseRoute(path) : null;
    if (!route) return;
    const cur = currentRoute();
    if (cur && cur.view === route.view && cur.sub === route.sub && cur.folder === route.folder) return; // already on this folder's family (an item's page is under the folder's path: its own handler owns the address)
    if (cur && cur.view === 'chats' && (cur.id || cur.query)) return; // a chat's own address, or the Chats list with its search in the address (/chats?q=...): the filters are in it, so it stays
    note(route, { replace: !!cur && cur.view === 'chats' });
}
/** The folders in the sidebar. Only drawn when a count or the current folder changed (this runs for every message of the feed). */
let dragging = null; // the review row being dragged toward Saved (#11641)
/** A review row dropped on the Saved folder is saved for later, as its three dots' item does. */
function wireSaveDrop(list) {
    if (list._saveDrop) return; list._saveDrop = true;
    const target = e => e.target.closest?.('.view-list-item[data-key="saved"]');
    list.addEventListener('dragover', e => { if (dragging && target(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; target(e).classList.add('drop-over'); } });
    list.addEventListener('dragleave', e => target(e)?.classList.remove('drop-over'));
    list.addEventListener('drop', e => { const t = target(e); if (!t || !dragging) return; e.preventDefault(); t.classList.remove('drop-over'); const row = dragging; dragging = null;
        importOnce('./artifact_review.js').then(async ({ saveRow, saySaved }) => { const out = await saveRow(row.team, row); saySaved(row.team, row, out); sayLive(`Saved ${markHidden(row.name, { strict: true })} for later.`); }).catch(error => sayLive(error.message)); });
}
/** The collapsed rail keeps one icon per folder (#15347, the Operator: "Collapsing the inbox can still show the icons"): the same glyphs as the list, a tooltip and an accessible name; a click opens the folder and the rail stays collapsed. */
function drawRail(sections, here) {
    const rail = $('sidebar-rail-inbox'); if (!rail) return;
    const items = sections.flatMap(sec => sec.items);
    rail.hidden = !items.length || !document.querySelector('.layout[data-sidebar-pane="hub-inbox"]'); // only while the Inbox's pane is the sidebar on screen (the layout's data-sidebar-pane)
    rail.replaceChildren(...items.map(it => {
        const b = DT.el('button', 'btn btn-quiet btn-icon btn-small sidebar-rail-btn sidebar-rail-folder'), n = Number(it.count) || 0, name = n ? `${it.label}, ${it.words || n}` : it.label;
        b.type = 'button'; b.dataset.key = it.key; b.title = it.tip ? `${it.label}: ${it.tip}` : it.label; b.setAttribute('aria-label', name);
        if (it.key === here) b.setAttribute('aria-current', 'page');
        const glyph = _folders?.querySelector(`[data-key="${it.key}"] .view-list-icon`)?.cloneNode(true); if (glyph) b.append(glyph);
        if (n && it.key === 'needs') { const badge = DT.el('span', 'chip chip-count sidebar-rail-badge', n > 99 ? '99+' : n); badge.setAttribute('aria-hidden', 'true'); b.append(badge); } // a red badge is a notification: only Needs you has one (#15797); the other folders' counts are items, said in the name and the tooltip
        b.addEventListener('click', () => pickFolder(it.key));
        return b;
    }));
}
/** Waiting on you is empty but agents are waited on: the empty result has View Waiting on an agent and, quiet beside it, Go to Agents (the mock). Added here, not in the shared empty-state markup (the start path's weight). */
function addEmptyAgentsButton() {
    const e = $('group-table-view')?.querySelector('.empty-state');
    if (!e || group !== 'needs' || inbox.needsTab !== 'you' || activeNeedsTeam || emptyFiltered() || e.querySelector('[data-on-click="inbox-empty-agents"]') || !/View Waiting on an agent/.test(e.textContent)) return;
    const p = DT.el('p', 'empty-state-hint'), b = DT.el('button', 'btn btn-quiet', 'Go to Agents'); b.type = 'button'; b.setAttribute('data-on-click', 'inbox-empty-agents'); p.append(b); e.append(p);
}
/** A search that finds nothing waiting says where its words ARE (task #23300, beta walk 1: "lamp" matched 4 Activity rows and 2 files while Needs you said only that nothing matched): "1 in Activity",
 *  "2 in Artifacts", each a button that opens that view with the same search. Counted once per search (Activity from its record, Artifacts with a one-row read of the server's total), after the draw. */
let elsewhere = { q: '', counts: null };
async function countElsewhere(q) {
    const words = q.toLowerCase(), out = [];
    try { if (!AC) { ensureActivity(); await activityLoading; } if (AC) { await AC.refresh(); out.push({ key: 'activity', label: 'Activity', n: AC.filtered({ ...activityFilters, q: words }).length }); /* the person's own Activity filters: the number is what the click shows */ } } catch { /* Activity could not be read: not offered */ }
    try { const n = await IA.artifactMatches(q); if (Number.isFinite(n)) out.push({ key: 'artifacts', label: 'Artifacts', n }); } catch { /* not offered */ }
    return out;
}
function addEmptyElsewhere() {
    const e = $('group-table-view')?.querySelector('.empty-state'), q = String(needsFilters.q || '').trim();
    if (!e || group !== 'needs' || inbox.needsTab !== 'you' || !q || e.querySelector('.inbox-empty-elsewhere')) return;
    if (elsewhere.q !== q) { const mine = elsewhere = { q, counts: null }; countElsewhere(q).then(c => { if (elsewhere === mine) { mine.counts = c; addEmptyElsewhere(); } }); return; }
    if (!elsewhere.counts) return;
    const found = elsewhere.counts.filter(c => c.n > 0), p = DT.el('p', 'empty-state-hint inbox-empty-elsewhere');
    if (!found.length) p.textContent = `Not found in ${elsewhere.counts.map(c => c.label).join(' or ') || 'other views'} either.`;
    else { p.append(DT.el('span', 'inbox-empty-elsewhere-lead', 'Found elsewhere:')); for (const c of found) { const b = DT.el('button', 'btn btn-quiet', `${c.n} in ${c.label}`); b.type = 'button'; b.addEventListener('click', () => { pickFolder(c.key); const input = $('inbox-search'); if (input) input.value = q; filterInbox(q); }); p.append(b); } }
    e.querySelector('.empty-state-line')?.after(p);
}
// The lazy Inbox owns this pause; startup's shared table code stays unchanged.
let openingReadRedrawHeld = false;
// The first open of Needs you reads its questions, goals, files and proposals at once, and each answer that came in drew every row again (300 rows three times, task #25542): until they are
// all in (at most half a second) the table keeps its first draw and is drawn once when they are. Later opens have the rows already.
let firstReadsHold = null, firstNeedsShown = false;
function holdFirstNeedsDraw(reads) {
    if (firstNeedsShown || group !== 'needs' || !reads.length || isCloud()) return; // not on the Hub: its computers answer a round trip apart (their proposals last), and holding the draw for them put the first paint 240 ms later (639 -> 883 ms) and let a second wave of reads in before it (task #25780)
    firstNeedsShown = true;
    const hold = firstReadsHold = { deferred: false }, release = () => { if (firstReadsHold !== hold) return; firstReadsHold = null; if (hold.deferred) renderInboxNav(true); };
    Promise.allSettled(reads).then(release); setTimeout(release, 500);
}
const holdingFirstNeeds = () => !!firstReadsHold && group === 'needs'; // the module's folder (refreshGroupTable has a group of its own)
function refreshGroupTable(kind) {
    if (kind === 'hub-inbox' && holdingFirstNeeds()) { firstReadsHold.deferred = true; return; }
    if (kind === 'hub-inbox' && document.querySelector('#artifact-viewer[data-hold-inbox-read="1"]:not([hidden])')) { openingReadRedrawHeld = true; return; }
    openingReadRedrawHeld = false;
    // sidebar_groups.js keeps the place (the row being read) through the draw and the rows mounted after it (task #26696). Native anchoring must not apply a second correction.
    const host = $('group-table-view');
    if (host) host.style.overflowAnchor = 'none';
    refreshSharedGroupTable(kind);
}
function renderInboxNav(force = false) {
    if (document.querySelector('#artifact-viewer[data-hold-inbox-read="1"]:not([hidden])')) { openingReadRedrawHeld = true; return; }
    openingReadRedrawHeld = false;
    if (document.body.dataset.navTab === 'hub-inbox') {
        HJ.loadJoinRequests(() => { updateInboxTab(); renderInboxNav(true); });
        GR.refresh();
    }
    syncReviewPagingControls();
    if (!document.querySelector('#artifact-viewer[data-hold-inbox-read="1"]:not([hidden])')) teamNeedsMount?.redraw();
    const list = $('inbox-nav-list');
    if (!list) return;
    wireSaveDrop(list);
    if (group === 'artifacts' && nativeInbox() && IA.artifactsOwnerOnly()) setGroup('needs', { auto: true }); // the Artifacts folder on screen (or kept from last time) is gone for a grantee: Needs you, not an empty page (#11071)
    const here = navCurrent(), sections = folderSections();
    // what the tables show is part of the key too: the folder list is drawn from the counts, but the table on screen is refreshed (refreshGroupTable below) only when a row of it changed
    const needs = needsRows(), tk = taskRows(), sv = saved.savedView().shown.map(saved.savedItemFacts);
    const liveAsks = new Set(operatorAsks().map(askKey)); for (const key of askActionErrors.keys()) if (!liveAsks.has(key)) askActionErrors.delete(key);
    const key = JSON.stringify([HJ.joinSignature(), incompleteNote(), askLoadingNote(), goalsUpdateNote(), taskReadState(), [...askActionErrors], reviewAttentionCount(), reviewPagingSignature(), loadingEmpty(), needsCountLoading(), reviewQueryState(), here, sections, queries.needs, queries.tasks, answered, page && `${page.kind}:${page.project || ''}#${page.id}`,
        needs.map(s => [sessionServer(s), s.session_id, s.display_name, s.trustGroup?.members.map(m => m.session.session_id), s.hooksGroup?.members.map(m => m.session.session_id), s.waiting_kind, s.waiting_since, teamOf(s), askOf(s), s.operatorAsk?.may_no_longer_apply, s.review ? [s.review.version, s.review.opened_version, s.review.new_comments, s.review.starred, s.review.goal_id, s.review.goal_title] : null]), tk.map(t => [t.project, t.id, t.title, t.priority, t.status, t.board, t.updated_at, t.artifact_count]), sv.map(f => [f.id, f.which, f.saved, f.state]), savedFiles().map(a => a.reviewKey), mutedWords(mutedReviewItems()), dayOldMutedFiles().map(a => a.hex)]); // the quiet Muted line is part of what the table shows: a change that only moves muted files redraws it (#12881)
    if (!force && key === _navKey) return;
    _navKey = key;
    if (needsRows().some(s => s.waiting_since) && !_poll) _poll = pollEvery(() => { if (document.body.dataset.navTab === 'hub-inbox' && group === 'needs') { renderInboxNav(true); refreshAges($('group-table-view')); } }, 30000); // "waiting 4 min" in the Needs you table moves on while the tab is open: the tick repaints the ages of the table on screen and asks nothing (#9551 'never polled'). Reviews refresh when the server's artifact revision moves (inbox_reviews.js), proposals and goals with the live updates (inbox_tab.js updateInboxTab)
    if (_folders && list.contains(_folders)) VL.update(_folders, { sections, current: here });
    else { _folders = VL.build({ id: 'inbox-folders', label: 'Inbox views', sections, current: here, onPick: pickFolder }); list.replaceChildren(_folders); }
    const pageList = page && $('inbox-page')?.querySelector('[data-view-list="inbox-goal-folders"], [data-view-list="inbox-item-folders"]'); // an opened item's own folder list (a phone's select) follows the counts too: it was drawn once, with the counts of that moment (#8681)
    if (pageList) VL.update(pageList, { sections, current: here });
    drawRail(sections, here);
    setHidden(document.querySelector('.sidebar-header[data-header="hub-inbox"] [data-group-toggle]'), true); // folders do not fold: the collapse-all button has nothing to fold
    syncLeadStrip(sections, here);
    refreshGroupTable('hub-inbox'); addEmptyAgentsButton(); addEmptyElsewhere();
    liveAttention?.mountLiveAttention(group === 'needs' && inbox.needsTab === 'you' ? $('group-table-view') : null, activeNeedsTeam ? splitKey(activeNeedsTeam).name : '');
    // An answered row leaves as soon as the agent stops waiting (#14408, with the server's state of #14345): that is the Answer's own result, so the table it was answered in redraws once, not held under a resting pointer
    for (const [k, a] of answeredRows) {
        if (Date.now() - a.at > 3e5) answeredRows.delete(k);
        else if (!needsRows().some(s => `${sessionServer(s)}:${s.session_id}` === k)) { answeredRows.delete(k); document.dispatchEvent(new CustomEvent('coral:action-result', { detail: a.began })); }
    }
}

// The folder strip's COUNTS are not in the signature that rebuilds a phone's table (the lead's signature below): they are written into the strip where it is (syncLeadStrip), so a count that arrives does not draw the rows again (#11692).
/** The folder strip a phone's table carries on top of its rows follows the counts where it is, instead of the table being drawn again for it (#11692). */
function syncLeadStrip(sections, here) {
    const strip = $('group-table-view')?.querySelector('[data-view-list="inbox-folders-page"]');
    if (strip) VL.update(strip, { sections, current: here });
}
/** A count arrived (the Artifacts folder's): the folder list and an open item's own list follow it, and nothing else is drawn. The table on screen is not touched: renderInboxNav ends by drawing it again, and for the Artifacts folder that
 *  emptied the list and built it a second time within a few milliseconds when the count came in (#11692: a visible flash, and a click that landed between the two). The folder going away (a grantee) still takes the full draw. */
function renderFolderCounts() {
    const list = $('inbox-nav-list');
    if (!list || !_folders || !list.contains(_folders) || (group === 'artifacts' && nativeInbox() && IA.artifactsOwnerOnly())) { renderInboxNav(true); return; }
    const here = navCurrent(), sections = folderSections();
    VL.update(_folders, { sections, current: here });
    syncLeadStrip(sections, here);
    const pageList = page && $('inbox-page')?.querySelector('[data-view-list="inbox-goal-folders"], [data-view-list="inbox-item-folders"]');
    if (pageList) VL.update(pageList, { sections, current: here });
}

/** Paging controls live outside the rows; each button follows only its computer's cursor. */
/** "Loading…" is on screen only while the list is empty, so only then does a read's ending change what is drawn (#14841): it is part of the keys of the folder list and of the tables, and a list with rows keeps its draw, and the links in it, as it is (#14524). */
const loadingEmpty = () => (group === 'needs' && !needsRows().length && !reviewItems().length && reviewPages().some(p => p.loading && !p.loaded)) || (group === 'saved' && !saved.savedView().shown.length && savedReviewPages().some(p => p.loading && !p.loaded)); // (a first read only: a page already read that is read again keeps what is drawn, #14906)
function reviewPagingSignature() {
    return [reviewPages(), savedReviewPages()].map(pages => pages.map(p => [p.server, p.error, p.has_more, p.next_cursor, p.loadedCount, p.has_more || p.error || p.truncated ? p.total : null, p.truncated])); // a page's total is drawn only on its Show more line or a cut-short note: a total that lands as 0 behind a whole page (the first open of Needs you) drew every row again (task #25542)
}
function syncReviewPagingControls() {
    const host = $('group-table-view');
    if (!/:(needs|saved)$/.test(host?.dataset.group || '')) return; // the paging buttons are drawn on Needs you and Saved only: a Goals read does not search its 312 goals' rows for them (task #27988)
    const pages = new Map();
    for (const [stream, items] of [['review', reviewPages()], ['saved', savedReviewPages()]]) {
        for (const page of items) pages.set(JSON.stringify([stream, page.server]), page);
    }
    for (const button of host.querySelectorAll('[data-review-more]')) {
        const page = pages.get(JSON.stringify([button.dataset.reviewStream, button.dataset.reviewMore]));
        if (!page) continue;
        const action = page.error ? 'Retry' : 'Show more';
        button.disabled = !!page.loading;
        if (button.textContent !== (page.loading ? 'Loading…' : action)) button.textContent = page.loading ? 'Loading…' : action;
        button.setAttribute('aria-label', `${action} ${button.dataset.reviewStream === 'saved' ? 'saved files' : 'review files'} from ${pagingServerLabel(page.server)}`);
    }
}
function appendReviewPaging(host, savedPage = false) {
    for (const page of (savedPage ? savedReviewPages() : reviewPages())) {
        if (page.ownerOnly) continue;
        if (!page.has_more && !page.error) continue;
        const line = DT.el('p', 'inbox-review-more');
        const label = pagingServerLabel(page.server), shownN = page.loadedCount || 0, totalN = Math.max(page.total || 0, shownN); // as the approved footer says it: how many of how many, on which computer (#19833)
        line.append(document.createTextNode(savedPage || !(page.truncated || cutShort()) || !shownN ? `${label}: ` : `Showing ${shownN}${totalN > shownN ? ` of ${totalN}` : ''} review items on ${label}.`));
        const button = DT.el('button', 'btn btn-small', page.loading ? 'Loading…' : page.error ? 'Retry' : 'Show more');
        button.type = 'button'; button.disabled = page.loading;
        button.dataset.reviewMore = page.server;
        button.dataset.reviewStream = savedPage ? 'saved' : 'review';
        button.setAttribute('aria-label', `${page.error ? 'Retry' : 'Show more'} ${savedPage ? 'saved files' : 'review files'} from ${pagingServerLabel(page.server)}`);
        button.addEventListener('click', async () => {
            const heldFocus = document.activeElement === button, folder = group;
            button.disabled = true;
            try { await (savedPage ? loadMoreSavedFiles : loadMoreReviews)(page.server); }
            catch (error) { sayLive(error.message); }
            renderInboxNav(true);
            if (heldFocus && folder === group && document.activeElement === document.body) {
                const replacement = [...document.querySelectorAll('[data-review-more]')].find(b => b.dataset.reviewMore === page.server && b.dataset.reviewStream === (savedPage ? 'saved' : 'review'));
                (replacement || $('group-table-title'))?.focus({ preventScroll: true });
            }
        });
        line.append(button); host.append(line);
    }
}

// ── The tables ───────────────────────────────────────────────────────────
/** Saved uses the same columns in the Inbox and dock; only its opener and table state differ. */
/** The Saved page's head words, as the approved list draws them: "1 file · 3 messages" (#19841). */
const savedHeadWords = (files, messages) => `${files} file${files === 1 ? '' : 's'} \u00b7 ${messages} message${messages === 1 ? '' : 's'}`;
const savedCapNote = v => {
    if (!v.capped) return '';
    if (v.cappedSources?.length) {
        const names = v.cappedSources.map(s => s.label || s.id).join(', ');
        const st = v.tab === 'done' ? 'done' : 'open';
        return `Showing the first 200 ${st} saved messages from ${names}; more ${st} saved messages may be available.`;
    }
    return 'More saved messages may be available on the source computer.';
};
const savedDownNote = d => d.ownerOnly ? `Only this computer's owner sees Saved on ${d.label || d.id}.`
    : d.state ? `${d.label || d.id} did not answer, so its ${d.state} saved messages are not shown.`
        : `${d.label || d.id} did not answer, so its saved messages are not shown.`;
function appendSavedRetries(host, downList, state) {
    if (!isCloud()) return;
    for (const d of downList) {
        if (d.ownerOnly || d.update) continue;
        const line = DT.el('p', 'inbox-review-more inbox-saved-retry');
        const label = d.label || d.id;
        const st = d.state || state;
        line.append(document.createTextNode(`${label} (${st}): `));
        const button = DT.el('button', 'btn btn-small', d.loading ? 'Loading…' : 'Retry');
        button.type = 'button'; button.disabled = !!d.loading;
        button.dataset.savedRetryServer = d.id; button.dataset.savedRetryState = st;
        button.setAttribute('aria-label', `Retry ${st} saved messages from ${label}`);
        button.addEventListener('click', async () => {
            const heldFocus = document.activeElement === button;
            button.disabled = true;
            await saved.retrySavedSource(d.id, st);
            if (heldFocus && document.activeElement === document.body) {
                const next = [...document.querySelectorAll('[data-saved-retry-server]')].find(b => b.dataset.savedRetryServer === d.id && b.dataset.savedRetryState === st);
                (next || $('group-table-title') || $('saved-table'))?.focus({ preventScroll: true });
            }
        });
        line.append(button); host.append(line);
    }
}
function savedListSpec(where = '') {
    activateSavedReviews();
    const v = saved.savedView();
    const rows = v.shown.map(saved.savedItemFacts);
    const dock = where === 'dock-tab';
    const multi = rows.some(f => f.serverName);
    const retryableDown = isCloud() && v.down.some(d => !d.ownerOnly && !d.update);
    const empty = v.loading ? 'Loading saved items' : v.error ? v.error : v.filtered ? 'No saved messages match this search.' : v.notice || v.scoped || (v.tab === 'done' ? 'Nothing is marked done.' : 'Nothing is saved for later.');
    const files = dock ? [] : savedFiles().filter(a => !v.query || [a.name, a.produced_by].join(' ').toLowerCase().includes(v.query.toLowerCase())); // the saved review files, listed above the messages (#11641)
    const spec = { title: 'Saved', count: dock ? rows.length : savedHeadWords(files.length, rows.length), noun: ['item', 'items'], headless: dock, chipsLabel: 'Show',
        chips: !dock ? [] : [{ action: 'inbox-saved-chip', data: { tab: 'open' }, label: 'Open', count: v.totals.open, pressed: v.tab === 'open' }, { action: 'inbox-saved-chip', data: { tab: 'done' }, label: 'Done', count: v.totals.done, pressed: v.tab === 'done' }],
        empty: dock && retryableDown ? null : { card: !(v.loading || v.error || v.filtered || v.notice || v.scoped), icon: 'bookmark', line: empty, hint: v.loading || v.error || v.down?.some(s => s.update) || v.filtered || v.tab === 'done' ? '' : 'Save a message from a chat or a board with its bookmark, or a file in Needs you with Save for later.' },
        note: [v.notice, v.browserOnly ? `${v.readOnly ? 'Read-only. ' : ''}Search filters the first 200 saved messages loaded from each owned computer.` : v.query ? 'The search covers every saved message, not only these.' : '', savedCapNote(v), ...v.down.map(savedDownNote)].filter(Boolean).join(' '), rows,
        signature: JSON.stringify([v.notice, v.capped, v.cappedSources, v.down, multi, rows.map(f => [f.id, f.which, f.saved, f.state, f.gone, f.done, f.serverName])]),
        node: () => {
            const tableEl = (!dock || rows.length || !retryableDown) ? DT.dataTable({ rowModes: { kind: 'item', file: 'message' }, label: `Saved, ${rows.length}`, compact: true, bare: !dock, rows, rowKey: f => f.id, state: dock ? dockSavedState : savedState, sortBar: !dock, rowName: f => f.which,
                open: (f, row) => dock ? openDockSavedSheet(f.id, row.querySelector('.dt-primary')) : openSavedPage(f.id),
                mail: f => ({ lead: { text: f.title || f.which, name: f.title || f.which }, title: f.title || f.which, medium: true, snippet: f.snip, time: f.saved, data: { id: String(f.id) }, tip: multi && f.serverName ? `${f.which} \u00b7 ${f.serverName}` : '' }), // the snippet as the name cuts it, so the words on the row are the words in its name // a phone's row (#9583): who it is from, the message, when it was saved, one line, in the Inbox and in the agent dock alike (Done is inside the item, not on every row, #9786)
                columns: [
                    { key: 'message', label: 'Message', primary: true, width: 'grow', line: 1, cell: f => { // the sender (14/600), then the message in the secondary colour: a list of who said what reads at a glance; the button's name is still the whole words
                        const b = DT.primaryButton('', f.which); b.dataset.id = f.id; b.title = multi && f.serverName ? `${f.which} · ${f.serverName}` : f.which;
                        b.classList.add('dt-saved-message');
                        const lead = f.title && f.which.startsWith(`${f.title}, `) ? f.title : ''; // the button's text stays the whole words (f.which: "Agent One, The release plan"): the comma between is read by a screen reader and not drawn
                        b.classList.add('inbox-saved-message');
                        if (lead) { const sep = DT.el('span', 'sr-only', ', '); const who = DT.el('span', 'dt-saved-who inbox-saved-who', lead); if (f.team) who.append(DT.el('span', 'inbox-saved-team', f.team)); b.append(who, sep, DT.el('span', 'dt-saved-text inbox-saved-text', f.which.slice(lead.length + 2))); } else b.append(DT.el('span', 'dt-saved-text inbox-saved-text', f.which));
                        return b; } }, // a narrow row drops the Computer column (#8981): its name stays one hover or one sheet away
                    ...(dock ? (multi ? [{ key: 'machine', label: 'Computer', line: 0, cell: f => f.serverName || '' }] : []) : serverColumns().map(c => ({ ...c, line: 0 }))), // a folded row is one line: the message, when it was saved and its action (#8981); the machine and the state stay as columns where the table is wide
                    { key: 'saved', label: 'Saved', tone: 'tertiary', align: 'end', line: 1, tiny: true, fixed: !dock, width: dock ? undefined : '8rem', cell: f => f.saved },
                    ...(rows.some(f => f.state && f.state.toLowerCase() !== v.tab) ? [{ key: 'state', label: 'State', line: 0, cell: f => (f.state ? DT.tag(f.state) : '') }] : []), // the Open and Done filter already says it: a State column that repeats it on every row is drawn only when a row's state is something else (gone)
                    { key: 'action', label: 'Action', hideLabel: true, line: 1, tiny: true, fixed: !dock, width: dock ? undefined : '6rem', cell: f => {
                        if (f.gone || !savedRouteOpen('done')) return '';
                        const b = DT.el('button', 'btn btn-small dt-quiet dt-hover-action inbox-saved-done', f.done ? 'Reopen' : 'Done'); b.type = 'button'; b.setAttribute('aria-label', `${f.done ? 'Reopen, move back to Open' : 'Mark done'}: ${f.which}`); // drawn on the row's hover and keyboard focus (css); always on a touch screen
                        b.addEventListener('click', async () => { const it = saved.findSavedItem(f.id); if (!it) return; const done = !it.done_at; if (await saved.savedSetDone(it, done)) sayLive(done ? 'Marked done' : 'Moved back to Open'); });
                        return b; } },
                ] }).el : null;
            if (!dock || !retryableDown) return tableEl;
            const wrap = DT.el('div', 'saved-dock-wrap');
            if (tableEl) wrap.append(tableEl);
            appendSavedRetries(wrap, v.down, v.tab);
            return wrap;
        } };
    if (dock) return spec;
    const tabFiles = files.filter(a => (v.tab === 'done') === !a.tags?.includes('for review')); // a file still to decide is Open; one approved or denied keeps "saved" and is Done (#22133)
    const allEntries = [...tabFiles.map(a => ({ kind: 'file', a, at: Date.parse(a.saved_at || a.updated_at || a.created_at || '') || 0, server: serverOf(a), team: reviewSourceLabel(a.team), when: saved.ago(a.saved_at || a.updated_at || a.created_at || '') })), ...v.shown.map(it => ({ kind: 'message', it, f: saved.savedItemFacts(it), at: Date.parse(it.saved_at || '') || 0, server: serverOf(it), team: String(it.team || ''), when: saved.savedItemFacts(it).saved }))].sort((x, y) => (saved.savedFiltersNow().sort === 'oldest' ? -1 : 1) * (y.at - x.at)); // one list, newest saved first, or oldest when the toolbar says so (#20508): a file's saved_at (#20519) orders it, and an older server's list has none, so its newest version's time stands in
    const entries = inbox.savedKind === 'all' ? allEntries : allEntries.filter(e => e.kind === inbox.savedKind); // the All · Files · Messages switch (task #22405)
    const loadingMore = savedReviewPages().some(p => p.has_more || p.error || (p.loading && !p.loaded) || p.truncated);
    const kindEmpty = inbox.savedKind === 'file' ? { line: 'No saved files here.', hint: 'A file is saved from Needs you: Save for later on its row keeps it here.' } : { line: 'No saved messages here.', hint: 'Save a message from a chat or a board with its bookmark.' }; // where each is saved from (task #23300, beta walk 1: mock v4 has Save for later on a Needs you row, none on Artifacts rows)
    return { ...spec, count: ((w) => plural(entries.length, w, w))(v.tab === 'done' ? 'done' : 'saved'), empty: entries.length || loadingMore || retryableDown ? null : allEntries.length ? kindEmpty : spec.empty, signature: JSON.stringify([spec.signature, v.tab, inbox.savedKind, reviewPagingSignature(), loadingEmpty(), tabFiles.map(a => [a.reviewKey, a.name, a.starred, a.tags])]), node: () => {
        const wrap = DT.el('div', 'saved-files-wrap saved-ledger-wrap'), host = DT.el('div', 'saved-ledger-host');
        if (!entries.length && !loadingMore && !retryableDown && allEntries.length) { const card = DT.el('div', 'empty-state'); card.append(DT.el('p', 'empty-state-line', kindEmpty.line), DT.el('p', 'empty-state-hint', kindEmpty.hint)); wrap.append(card); } // Files with only messages saved (or Messages with only files): the list is drawn, so it says so itself (task #23300: it was blank)
        wrap.append(host); appendSavedRetries(wrap, v.down, v.tab); appendReviewPaging(wrap, true);
        if (entries.length) importOnce('./saved_ledger.js').then(m => m.fillSavedLedger(host, entries.map(savedLedgerRow), { phone: isPhoneLayout() })).catch(e => { console.error('saved list', e); document.getElementById('group-table-view')?.removeAttribute('data-drawn'); }); // a failed fill leaves no signature: the next refresh fills again (task #25658)
        return wrap; } };
}
/** A saved file's or message's facts and actions for the Saved page's row (saved_ledger.js, #22108). */
const SAVED_TAGS = [['for review', 'To review', 'blue'], ['approved', 'Approved', 'green'], ['denied', 'Denied', 'red']]; // the verdict as the tag under Done (the mock); Denied in Activity's red (Orchestrator, round 4)
function savedLedgerRow(e) {
    if (e.kind === 'file') {
        const a = e.a, name = markHidden(a.name, { strict: true }), server = splitKey(a.team).server, canAct = !isCloud() && !decisionNeedsPerson(server), version = (/^version (\d+)/.exec(a.version_line || '') || [])[1] || (a.earlier?.length ? String(a.earlier.length + 1) : ''); // the server's version line, else the versions this row stands for
        const tag = a.new_comments > 0 ? [null, 'New comments', 'blue'] : (SAVED_TAGS.find(([t]) => a.tags?.includes(t)) || []); // agents replied in its thread: that is the news, as Needs you says it
        const failed = error => showToast(error?.message || `Couldn't change ${name}.`, true), toDecide = !!a.tags?.includes('for review');
        return { key: `file:${a.reviewKey}`, kind: 'file', name, media: a.media_type || '', version, at: e.at ? new Date(e.at).toISOString() : '', open: () => openReview(a), // at: the time saved, for the shared row's time (task #22405)
            team: { text: multipleServers() ? e.team : splitKey(a.team).name, open: () => go(keyRoute('team', a.team)) }, // "This computer" is left out when there is one
            goal: a.goal_id && a.goal_title ? { text: `#${Number(a.goal_id)} ${markHidden(String(a.goal_title), { strict: true })}`, open: () => go({ ...folderRoute, id: a.team, item: Number(a.goal_id) }) } : null,
            agent: { text: markHidden(a.produced_by || '', { strict: true }) }, text: questionOf({ review: a }) ? `"${questionOf({ review: a })}"` : '', starred: !!a.starred, tag: tag.length ? { text: tag[1], tone: tag[2] } : null, time: e.when, // the agent's question in quote marks, as the mock and Needs you (#22094)
            remove: canAct ? { label: 'Remove from Saved', title: toDecide ? 'Put it back in Needs you as it was' : 'Take it out of Saved; its verdict stays', run: () => importOnce('./artifact_review.js').then(async ({ unsaveRow }) => { await unsaveRow(a.team, a); sayLive(toDecide ? `${name} is back in Needs you.` : `${name} is out of Saved.`); }).catch(failed) } : null,
            star: canAct && a.hex ? { on: !!a.starred, run: () => starControl(a, { hex: a.hex, name, reviewPin: true, onChange: on => { reviewStarChanged(a, on); renderInboxNav(true); } })?.click() } : null,
            more: canAct ? [{ label: 'Copy version ID', title: 'The id of this version only', run: () => importOnce('./artifact_clipboard.js').then(m => m.copyArtifactId(a.id)).catch(failed) }, { label: 'Dismiss', title: 'Take it out of Saved; nobody is told', run: () => importOnce('./artifact_review.js').then(async ({ ignoreRow, sayIgnored }) => { const out = await ignoreRow(a.team, a); if (stillWaitingOnAgent(a)) WA.dismissArtifact(a.id); sayIgnored(a.team, a, out); sayLive(`Dismissed ${name}.`); }).catch(failed) }] : [] }; // the toast with Undo, as Dismiss in Needs you
    }
    const f = e.f, words = String(f.snip || '').trim(), cut = words.search(/[.!?\n](\s|$)/), head = (cut > 0 && cut < 90 ? words.slice(0, cut + 1) : words.slice(0, 90)) || f.title || f.which, rest = words.slice(head.length).trim();
    const it = () => saved.findSavedItem(f.id);
    return { key: `msg:${f.id}`, kind: 'message', name: head, label: f.which, version: '', at: e.at ? new Date(e.at).toISOString() : '', open: () => openSavedPage(f.id),
        team: f.team ? { text: multipleServers() ? reviewSourceLabel(boardTeamKey(e.it.server, f.team)) : keyLabel(boardTeamKey(e.it.server, f.team)), open: () => go(keyRoute('team', boardTeamKey(e.it.server, f.team))) } : null, goal: e.it.goal?.id && f.team ? { text: `#${Number(e.it.goal.id)} ${markHidden(String(e.it.goal.title || ''), { strict: true })}`.trim(), open: () => go({ ...folderRoute, id: boardTeamKey(e.it.server, f.team), item: Number(e.it.goal.id) }) } : null, // a board message's task goal, read live (#22133) (#22206: with more than one computer a saved message's team names its computer as a saved file does, as the old Saved table's Team cell did)
        agent: { text: (f.kind === 'board' ? f.author : f.title) || '' }, text: rest, /* a board message's writer, not its board (task #23300: the team's name sat in the avatar); an agent's chat is that agent's */ starred: false, tag: f.gone ? { text: 'Gone', tone: 'grey' } : null, time: e.when,
        remove: !f.gone && savedRouteOpen('remove') ? { label: 'Remove from Saved', run: async () => { const x = it(); if (x && await saved.savedRemove(x)) sayLive('Removed from saved'); } } : null, star: null,
        more: !f.gone && savedRouteOpen('done') ? [{ label: f.done ? 'Reopen' : 'Mark done', title: f.done ? 'Move it back to Open' : 'Move it to Done', run: async () => { const x = it(); if (!x) return; const d = !x.done_at; if (await saved.savedSetDone(x, d)) sayLive(d ? 'Marked done' : 'Moved back to Open'); } }] : [] };
}

/** A message of the agent's Saved tab, as a sheet over the dock panel (the pane the Artifacts tab uses, detail_pane.js): what the Inbox's page holds (the text, why it cannot be opened, Read the whole message) with Open (the chat) and Remove from saved in its bar. Back, the close button and Escape return to the Saved table, the focus on the row. */
let dockSheetId = '';
async function openDockSavedSheet(id, opener) {
    const it = saved.findSavedItem(id);
    if (!it) return;
    const f = saved.savedItemFacts(it);
    const { openDetailPane, closeDetailPane } = await importOnce('./detail_pane.js');
    let snippetEl = null; // the saved snippet gives way to the whole text once it has come (#7660)
    const x = f.gone ? null : savedExpandFor(it, f.which, { auto: true, onText: has => { if (snippetEl) snippetEl.hidden = has; } });
    const back = () => closeDetailPane({ restoreFocus: true });
    const cannotOpen = f.gone || f.noopen;
    const actions = [];
    if (!cannotOpen) actions.push({ label: f.open.text, primary: true, ariaLabel: f.open.name, run: () => saved.savedOpen(it) });
    if (!f.gone && savedRouteOpen('done')) actions.push({ label: f.done ? 'Reopen' : 'Done', ariaLabel: `${f.done ? 'Reopen, move back to Open' : 'Mark done'}: ${f.which}`, run: async () => { const now = saved.findSavedItem(id); if (!now) return; const done = !now.done_at; if (await saved.savedSetDone(now, done)) { sayLive(done ? 'Marked done' : 'Moved back to Open'); back(); } } }); // a phone's rows have no Done button: it is in the item (#9786)
    if (savedRouteOpen('remove')) actions.push({ label: 'Remove from saved', ariaLabel: `Remove from saved: ${f.which}`, run: async () => { if (await saved.savedRemove(it)) { sayLive('Removed from saved'); back(); } } });
    dockSheetId = id;
    openDetailPane({
        key: `saved:${id}`, title: f.title, sub: [f.said ? `Said ${f.said}` : '', `Saved ${f.saved}`, f.state, f.serverName].filter(Boolean).join(' · '),
        host: $('agentic-saved-detail-pane'), opener, actions,
        body: doc => {
            const link = el('button', 'back-link', '\u2190 Saved'); link.type = 'button'; link.addEventListener('click', back);
            snippetEl = el('p', 'inbox-saved-snippet', f.snippet || '(no text)');
            doc.append(link, snippetEl);
            if (cannotOpen && f.why) doc.append(el('p', 'inbox-saved-why', f.why));
            if (x && !x.root.hidden) doc.append(x.region); // the whole text, read at once; a long one scrolls in the sheet
        },
        onClose: () => {
            dockSheetId = '';
            if (!opener.isConnected) $('saved-table')?.querySelector('.group-chip, .dt-primary')?.focus({ preventScroll: true }); // the row went (removed, or the table was drawn again)
        },
    });
}

/** Needs you, narrowed to one goal's rows (a goal page's "Review them", #11885): the page's own Goal filter, set to the goal's title for this view only. */
export function showNeedsForGoal(title) {
    needsFilters = NF.clean({ ...NF.EMPTY, goal: String(title || '') }); queries.needs = ''; // not saved: the person's own filters stay what they were for the next visit (#11913)
    const input = $('inbox-search'); if (input && group === 'needs') input.value = '';
    renderInboxNav(true);
}

/** The dock's Saved tab (#saved-table, saved.js render): the same table for the page's scope, drawn into the dock; the keyboard stays on the control it was on when it is still there. */
export function drawDockSaved(host) {
    const held = host.contains(document.activeElement) ? document.activeElement : null;
    const was = held && { cls: held.className, id: held.dataset.id || held.closest('tr')?.dataset.key || '', tab: held.dataset.tab || '' };
    const spec = savedListSpec('dock-tab'), html = tableMarkup(spec), signature = html + spec.signature;
    if (host.dataset.drawn !== signature) {
        const folded = !!host.querySelector('.dt-box.dt-folded');
        host.innerHTML = html;
        const slot = host.querySelector('.group-table-node');
        if (slot) { const table = spec.node(); table.classList.toggle('dt-folded', folded); slot.replaceWith(table); }
        host.dataset.drawn = signature;
    }
    if (dockSheetId && !saved.savedView().shown.some(i => saved.savedItemFacts(i).id === dockSheetId)) importOnce('./detail_pane.js').then(m => m.closeDetailPane()); // another agent's Saved is on screen, or the message left the list: its sheet goes
    if (!was) return;
    const same = [...host.querySelectorAll('.dt-primary, .dt-quiet, .group-chip')].find(e => e.className === was.cls && (e.dataset.id || e.closest('tr')?.dataset.key || '') === was.id && (e.dataset.tab || '') === was.tab);
    (same || host.querySelector('.group-chip, .dt-primary'))?.focus({ preventScroll: true }); // a removed row leaves focus on the first control

}

/** A chat of a folder opens in the chat viewer with its way back ("<- folder"): the folder is kept in state for the viewer and for the browser's Back. */
async function openChat(c) {
    if (nativeInbox() && !c.server) return; // a Hub's row names its computer: with none there is no "local" to fall back to, so nothing opens (fail closed)
    state.inboxFolder = { key: group, label: (groupMeta(group) || {}).label || 'All chats' };
    CH.chatOpened(c); renderInboxNav(true); // opened: read at its stamp, and the folders' unread numbers go down in memory, no request (#9687, #9703)
    const isGroup = c.type === 'group' || String(c.session_id || '').startsWith('board:');
    if (isGroup) { const { historyServer } = await importOnce('./history_source.js'); openTeamInInbox(identityKey(c.server || historyServer(), c.title || String(c.session_id).replace(/^board:/, '')), c.session_id); return; } // a team opens its team page in the Inbox, an archived one too, without restoring it (team mock v4)
    const live = (state.liveSessions || []).find(s => s.session_id === c.session_id && normServer(sessionServer(s)) === normServer(c.server || LOCAL_SERVER)); // an agent this computer has running now: its chat is the live one, with the message box (#12654); the history view is a transcript only
    if (live) { openInAgents(live); return; }
    const { setHistorySource } = await importOnce('./history_source.js');
    if (!setHistorySource(c.server || 'local')) return;
    const q = chatFiltersOf(group).q; // a search that found this chat opens at its matching message, not the newest (#17801)
    if (q) return importOnce('./chat_search.js').then(m => m.openAtMatch(q, c)).catch(() => window.selectHistorySession?.(c.session_id, null, c));
    return CH.openHistory(c); // a job run with no conversation says why (#17447); the rest opens as it did
}

/** A Hub page in the centre (Needs you, Tasks, Saved for later): one iframe, its address a constant from HUB_FRAMES, never built from a URL, a hash or a message; nothing is posted to it or read from it, so the
 *  folder has no count of ours. The frame is made the first time the folder is shown and the same element is handed back on a redraw of that folder; picking another folder takes it out, and its page loads again. */
const hubFrames = new Map();
// A folder's redraw wipes the page's table view; a loaded Hub page stays attached and hidden, and loses its class while hidden so the phone's edge-to-edge rules (:has(.inbox-frame)) see only the shown one (an iframe taken out and put back loads its page again, #17584)
hooks.wipe = (host, html) => { host.querySelectorAll(':scope > iframe').forEach(f => { f.hidden = true; f.className = ''; }); host.querySelectorAll(':scope > :not(iframe)').forEach(c => c.remove()); host.insertAdjacentHTML('afterbegin', html); };
function hubFrameTable(key) {
    const meta = GROUPS.find(g => g.key === key);
    return { title: meta.label, count: null, noun: ['item', 'items'], rows: [{}], signature: `hub-frame:${key}`, node: () => {
        if (!hubFrames.has(key)) {
            const f = document.createElement('iframe');
            f.className = 'inbox-frame'; f.title = meta.label;
            f.setAttribute('referrerpolicy', 'no-referrer');
            f.setAttribute('allow', ''); // no camera, microphone, geolocation or other powerful features
            f.setAttribute('src', HUB_FRAMES[key]);
            hubFrames.set(key, f);
        }
        const frame = hubFrames.get(key); frame.hidden = false; frame.className = 'inbox-frame'; if (frame.getAttribute('src') !== HUB_FRAMES[key]) frame.src = HUB_FRAMES[key];
        if (!frame.isConnected) return frame;
        const here = document.createElement('div'); here.hidden = true; return here; // already on the page (kept, hidden by the last draw): shown where it is, never moved, for a moved iframe loads its page again
    } };
}

// The team badge is unfiltered, independent of which review pages the table has loaded.
const teamReviewTotals = new Map();
onArtifactsRev(team => {
    for (const [key, entry] of teamReviewTotals) {
        if (team && team !== key) continue;
        entry.at = 0; entry.complete = false; entry.dirty = true;
        if (!entry.pending && (state.selectedTeam === key && $('team-page-view')?.getClientRects().length || document.getElementById('desktop-team-needs')?.dataset.team === key)) refreshTeamNeedsCount(key, true); // the team page, or the bar over its Orchestrator's chat (task #28043): a file approved anywhere leaves the count at once
    }
});
// A team's row marks only what an agent is blocked on (task #27118, the Operator): a waiting agent (a permission or sign-in prompt, a question), a question posted to the person, an access request. Files in review,
// proposals, finished goals and skills stay in the Needs you tab and its count (teamNeedsCount). Only what the person has not yet seen counts (task #27631, the Operator: "after a user has looked at all the things, they should no longer be in needs you"): a seen item stays listed, dimmed, until answered.
export const teamBlockedRows = team => [...GR.rows(), ...waitingSessions(), ...askRows()].filter(row => forNeedsTeam(row, team)); // seen or not
export const teamBlockedUnread = team => teamBlockedRows(team).filter(needsUnread); // what the team row's "N needs you" counts, and its Needs you group lists (task #27984)
export const teamBlockedCount = team => teamBlockedUnread(team).length;
/** A team's Needs you count as its tab draws it: '' owner only, the number, 'N+' partial, '…' unknown. */
export const teamNeedsText = count => count.ownerOnly ? '' : count.complete ? count.value : count.value ? `${count.value}+` : '…';
export function teamNeedsCount(team) {
    const rows = [...GR.rows(), ...waitingSessions(), ...askRows(), ...proposalRows(), ...goalDoneRows(), ...skillRows()].filter(row => forNeedsTeam(row, team));
    const nonReview = rows.filter(needsUnread).length;
    const review = teamReviewTotals.get(team);
    // While viewing a complete unfiltered team list use its current rows for
    // the badge too. Never replace a wider total with a partial or filtered page.
    const scope = activeNeedsTeam === team && !NF.isFiltered(needsFilters) && !needsNewOnly && reviewFilters();
    const files = scope && queriedReviews(scope);
    const page = files && reviewQueryState();
    const completeList = page && !page.loading && !page.error && !page.more && page.total === files.length && !review?.ownerOnly;
    const unreadFiles = completeList ? files.filter(needsReviewAttention) : null;
    const source = splitKey(team).server;
    const incomplete = readGaps().some(gap => gap.source === source);
    const reviewsOwnerOnly = !!review?.ownerOnly;
    const ownerOnly = reviewsOwnerOnly && !personalInboxAllowed(source);
    return { value: nonReview + (unreadFiles?.length ?? review?.value ?? 0), complete: !!review?.complete && !incomplete, ownerOnly, reviewsOwnerOnly, firstReviewName: unreadFiles ? unreadFiles[0]?.name || '' : review?.complete ? review.firstReviewName || '' : '' };
}
export function refreshTeamNeedsCount(team, force = false) {
    const previous = teamReviewTotals.get(team);
    if (previous?.pending) return previous.pending;
    if (!force && previous?.at && Date.now() - previous.at < 30000) return Promise.resolve(teamNeedsCount(team));
    const source = splitKey(team), entry = { value: previous?.value || 0, complete: false, at: Date.now(), pending: null, dirty: false };
    teamReviewTotals.set(team, entry);
    refreshOperatorAsks(); refreshProposals();
    const query = new URLSearchParams({ tag: 'for review', waiting: '1', muted: '0', versions: 'newest', limit: '1', team: source.name });
    entry.pending = (async () => {
        try {
            const response = await serverFetch(source.server, `/api/team-artifacts?${query}`, { signal: AbortSignal.timeout(5000) }), body = await response.json();
            if (response.status === 403 && (body.code === 'owner_only' || body.error === 'owner_only')) { entry.value = 0; entry.complete = true; entry.ownerOnly = true; }
            else if (response.ok && Number.isSafeInteger(body.total) && body.total >= 0 && !body.partial && !body.truncated && !body.failed_boards?.length) { entry.value = body.total; entry.complete = true; entry.firstReviewName = String(body.artifacts?.[0]?.name || ''); }
        } catch { /* no unread source is certified as zero */ }
        finally { entry.pending = null; }
        if (entry.dirty) return refreshTeamNeedsCount(team, true);
        document.dispatchEvent(new CustomEvent('coral:team-needs-count', { detail: { team } }));
        return teamNeedsCount(team);
    })();
    return entry.pending;
}

const needsProfiles = new Map();
function persistNeedsFilters() { if (!activeNeedsTeam) NF.saveFilters(needsFilters); }
export function showTeamNeeds(host, team, { onCount = () => {} } = {}) {
    // A refresh of this same mounted page uses its existing press-aware redraw instead of tearing down the held control.
    if (teamNeedsMount?.host === host && teamNeedsMount.team === team) {
        teamNeedsMount.onCount = onCount;
        teamNeedsMount.redraw();
        return teamNeedsMount.dispose;
    }
    const scrollPlaces = [];
    for (let node = host; node; node = node.parentElement) if (node.scrollTop) scrollPlaces.push([node, node.scrollTop]);
    const page = document.scrollingElement;
    if (page?.scrollTop && !scrollPlaces.some(([node]) => node === page)) scrollPlaces.push([page, page.scrollTop]);
    teamNeedsMount?.dispose();
    const prior = { filters: needsFilters, bar: needsBar, order: needsOrder, query: queries.needs, state: needsState, table: needsTable };
    const profile = needsProfiles.get(team) || { filters: NF.clean({ ...NF.EMPTY }), bar: null, order: null, query: '', state: DT.tableState(), table: null };
    activeNeedsTeam = team; prior.tab = inbox.needsTab; inbox.needsTab = 'you'; // a team's Needs you is one list of what waits on the Operator (mock v4)
    needsFilters = profile.filters; needsBar = profile.bar; needsOrder = profile.order; queries.needs = profile.query; needsState = profile.state; needsTable = profile.table;
    const toolbarHost = DT.el('div', 'team-needs-toolbar'), body = DT.el('div', 'team-needs-body');
    // Build the replacement before attaching it: emptying the live page first clamps its scroll position and moves the control under a held pointer.
    let disposed = false, drawing = false, signature = '', pressed = null, deferred = false, releaseTimer = 0;
    // A live update does not replace what the finger is pressing (#21716): while a press is down inside this page, the redraw waits through its click, then happens once. A press older than 10 s, or on a control that has left the page, holds nothing.
    const holding = () => !!pressed && Date.now() - pressed.at < 10000 && pressed.el.isConnected && host.contains(pressed.el);
    const letGo = () => { clearTimeout(releaseTimer); releaseTimer = 0; if (!pressed) return; pressed = null; if (deferred) { deferred = false; setTimeout(() => { if (!holding()) redraw(); }, 0); } };
    const onDown = e => { if (e.target instanceof Element && host.contains(e.target) && e.target.closest('button, a, [data-on-click], [role="button"]')) { clearTimeout(releaseTimer); releaseTimer = 0; pressed = { el: e.target, at: Date.now() }; } };
    host.addEventListener('pointerdown', onDown, true);
    // Touch compatibility clicks can follow pointerup in a later task. Keep the row through that click; a cancelled/no-click press still releases within 500 ms.
    const onUp = () => { clearTimeout(releaseTimer); releaseTimer = setTimeout(letGo, 500); };
    document.addEventListener('pointerup', onUp, true); document.addEventListener('click', letGo, true); document.addEventListener('pointercancel', letGo, true); window.addEventListener('blur', letGo);
    const redraw = () => { if (!disposed && host.isConnected && !host.hidden) keepRowsPlace(host, redrawNow); }; // rows that arrive above the reader leave the row being read where it was, and wait for any finger on the page (task #26990)
    const redrawNow = () => {
        if (disposed || drawing || !host.isConnected || host.hidden) return;
        if (holding()) { if (!deferred) { deferred = true; setTimeout(function again() { if (disposed || !deferred) return; if (holding()) { setTimeout(again, 300); return; } deferred = false; redraw(); }, 300); } return; } // a lift that never arrives is not waited for past the 10 s above
        drawing = true;
        try {
            const spec = needsListSpec(), toolbar = inboxNeedsToolbar();
            const count = teamNeedsCount(team);
            (teamNeedsMount?.onCount || onCount)(count.ownerOnly ? '' : count.complete ? count.value : count.value ? `${count.value}+` : '…');
            if (count.ownerOnly) { toolbarHost.replaceChildren(); body.replaceChildren(DT.el('p', 'goals-note', "Only this computer's owner sees this.")); signature = ''; return; }
            const sig = `${spec.signature}|${count.reviewsOwnerOnly ? 'ro' : ''}`;
            if (sig === signature && host.contains(toolbar.node)) { refreshAges(body); return; } // same rows: only the age words move on, in place
            signature = sig;
            if (!toolbarHost.contains(toolbar.node)) toolbarHost.replaceChildren(toolbar.node);
            const restoreFocus = rememberFocus(body);
            const focused = document.activeElement, href = focused?.getAttribute('href'), key = focused?.closest('tr')?.dataset.key;
            const list = !spec.rows?.length && spec.empty ? (() => { const box = DT.el('div', spec.empty.card ? 'empty-state empty-state-card' : 'empty-state'); if (spec.empty.card && spec.empty.icon) box.dataset.emptyIcon = spec.empty.icon; /* a list with nothing in it at all is Needs you's card; loading or a search's miss stays a line (task #24555) */ box.append(DT.el('p', 'empty-state-line', spec.empty.line)); if (spec.empty.hint) box.append(DT.el('p', 'empty-state-hint', spec.empty.hint)); return box; })() : spec.node(); // nothing waiting: a sentence, as the Inbox says it (#15239, walk 10 M15), not a bare header
            body.replaceChildren(list);
            if (spec.status && !(spec.empty && !spec.rows?.length)) { const st = DT.el('p', 'item-meta group-table-status', spec.status); st.setAttribute('role', 'status'); body.prepend(st); } // the line that says how many are unread and how many are listed, as the Inbox's list does (#20018)
            if (count.reviewsOwnerOnly) { const ro = DT.el('p', 'item-meta team-needs-reviews-owner-only', "Files in review on this computer are only shown to its owner."); ro.setAttribute('role', 'status'); body.prepend(ro); }
            const foot = spec.foot?.(); if (foot) body.append(foot);
            if (href) [...body.querySelectorAll('a[href]')].find(link => link.getAttribute('href') === href && link.closest('tr')?.dataset.key === key)?.focus({ preventScroll: true });
            else restoreFocus();
            host.classList.add('team-needs-list');
        } finally { drawing = false; }
    };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        clearTimeout(releaseTimer);
        document.removeEventListener('pointerup', onUp, true); document.removeEventListener('click', letGo, true); document.removeEventListener('pointercancel', letGo, true); window.removeEventListener('blur', letGo);
        needsProfiles.set(team, { filters: needsFilters, bar: needsBar, order: needsOrder, query: queries.needs, state: needsState, table: needsTable });
        needsFilters = prior.filters; needsBar = prior.bar; needsOrder = prior.order; queries.needs = prior.query; needsState = prior.state; needsTable = prior.table;
        activeNeedsTeam = ''; inbox.needsTab = prior.tab;
        persistNeedsFilters(); teamNeedsMount = null;
        document.removeEventListener('coral:needs-updated', redraw);
        document.removeEventListener('coral:team-needs-count', redraw);
        queryReviews(needsFilters);
    };
    teamNeedsMount = { redraw, dispose, host, team, onCount };
    document.addEventListener('coral:needs-updated', redraw);
    document.addEventListener('coral:team-needs-count', redraw);
    redraw();
    host.replaceChildren(toolbarHost, body);
    for (const [node, top] of scrollPlaces) node.scrollTop = top;
    Promise.allSettled([refreshReviews(true), refreshOperatorAsks(true), refreshTeamNeedsCount(team)]).then(redraw);
    return dispose;
}

const openNeedsItem = (s, row) => { if (s.waitItem) { openWaitItem(s); return; } if (s.skillReview) { openSkill(s.skillReview); return; } if (s.goalDone) { openGoalDone(s.goalDone, false, `${sessionServer(s)}:${s.session_id}`); return; } if (s.proposal) { openProposalDialog(s.proposal, 'view'); return; } if (s.review) { openReview(s.review); return; } if (s.autorun) { openRun(s.autorun); return; } if (s.operatorAsk) { const node = row || [...document.querySelectorAll('[data-inbox-ask]')].find(n => n.dataset.inboxAsk === askFeedbackKey(s.operatorAsk)), restoreRow = captureRowReturn(node?.contains(document.activeElement) ? document.activeElement : node || undefined), feedback = beginInboxAction(node, 'Opening answer\u2026', { leave: false }); paintInboxAction().then(() => openAskDialog(s.operatorAsk, undefined, { ...askRunners, restoreRow })).then(() => feedback.done(), e => feedback.fail(e)); return; } /* the row says it is opening at once, as its Answer did (#26353) */ if (s.welcome?.open) { s.welcome.open(); return; } if (s.welcome) { runWelcome(s.welcome.id); return; } if (!s.review && !s.autorun && s.waiting_kind === 'permission') { importOnce('./inbox_agent_card.js').then(m => { if (m.canOpenCard(s)) m.openAgentCard(s); else openInAgents(s); }); return; } openInAgents(s); };


/** Waiting on an agent on the shared ledger (task #23162, the #19904 card's facts on the shared row): the kind chip, the question as an answered ask's title, "Waiting on X" with the agent's state (and how long an asleep one has slept), Wake or Start agent first, then Open file or Open agent and Nudge; the rest in the row's More. null for a row that waits on the Operator. */
const sleptFor = t => { const m = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60000)); return Number.isFinite(m) ? (m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`) : ''; };
function agentWaitOf(s) {
    if (!isAgentRow(s)) return null;
    const it = s.waitItem, ws = AW.agentWaitState(refOf(s)), grouped = groupedAgents(), who = markHidden(ws.who || (it ? it.agent?.name : s.review.produced_by) || 'the agent', { strict: true });
    const team = it ? boardTeamKey(LOCAL_SERVER, it.board || '') : needsAbout(s).team;
    const line = DT.el('span', 'nl-wait-line');
    if (!grouped) {
        line.append(AW.waitTarget(agentLink(who, { board: team, session: ws.live?.session_id || '' })));
        const chip = AW.stateChip(refOf(s)); if (chip) { const said = AW.stateLine(who, ws.state, it ? it.kind : ''); if (said) chip.title = said; /* the inactive agent's sentence, as the #19904 card's line said it: the chip's tooltip and name */ if (ws.state === 'asleep' && ws.live?.last_timestamp) { const t = sleptFor(ws.live.last_timestamp); if (t) chip.append(` ${t}`); } line.append(' ', chip); }
    }
    const kind = it ? it.kind : 'review', wakeNode = grouped ? null : AW.wakeButton(ws, it?.kind);
    const wake = wakeNode ? { label: `${wakeNode.textContent} ${who}`, title: wakeNode.getAttribute('aria-label'), primary: true, run: () => wakeNode.click() } : null;
    const actions = [], more = [];
    if (it) { if (it.kind === 'comment_sent') actions.push({ label: 'Open thread', run: () => openWaitItem(s) }); }
    else actions.push({ label: 'Open file', run: () => openNeedsItem(s) });
    if (ws.live) actions.push({ label: 'Open agent', run: () => openInAgents({ ...ws.live, server: sessionServer(s) }) });
    if (ws.state === 'awake') actions.push({ label: 'Nudge', title: `Nudge ${who}`, run: () => AW.nudge(it || s.review, ws) });
    more.push(...AW.menuItems(it || s.review, ws, { addNote: () => openNeedsItem(s), openBoard: () => go(keyRoute('team', team)) }).filter(m => !/^Nudge /.test(m.label)));
    more.push({ label: 'Stop waiting', title: 'Take it off this list; nobody is told', run: () => { if (it) { WA.dismiss(it); renderInboxNav(true); } else importOnce('./artifact_review.js').then(async m => { const out = await m.ignoreRow(s.review.team, s.review); WA.dismissArtifact(s.review.id); m.sayIgnored(s.review.team, s.review, out); }).then(() => renderInboxNav(true)).catch(() => {}); } }); // the file and the request-changes comment that shares its row go together, as the #19904 card's Stop waiting did (inbox_controls_sendback item 8)
    return {
        chip: kind === 'answered_ask' ? { text: 'Answered ask', tone: 'purple' } : kind === 'comment_sent' ? { text: 'Comment sent', tone: 'purple' } : { text: '↺ Sent back', tone: 'purple' },
        title: it ? WA.titleOf(it) : null, kindLabel: kind === 'answered_ask' ? 'Answered ask' : kind === 'comment_sent' ? 'Comment sent' : '', line, note: kind === 'answered_ask' ? 'No reply or task update yet' : '', wake, actions, more,
        ask: it ? null : sentBackExcerpt(s.review, splitKey(s.review.team).server, splitKey(s.review.team).name), // a sent-back file says what you asked for, and the agent's reply, as its #19904 card did (inbox_file_header)
    };
}
/** Grouped by Agent (mock v3, #20147): one head per agent, in the order of its longest-waiting row, with its name, its state, Wake or Start agent once, Open agent and Nudge; the team once when its rows share one. */
function agentHeads(rows) {
    const by = new Map(); for (const r of rows) { const ws = AW.agentWaitState(refOf(r)), k = ws.who || (r.waitItem ? r.waitItem.agent?.name : r.review?.produced_by) || ''; if (!by.has(k)) by.set(k, { ws, rows: [] }); by.get(k).rows.push(r); }
    return [...by].map(([k, g]) => {
        const ws = g.ws, first = g.rows[0], who = markHidden(k || 'Unknown agent', { strict: true }), line = DT.el('span', 'nl-wait-line'), chip = AW.stateChip(refOf(first));
        if (chip) { const said = AW.stateLine(who, ws.state, first.waitItem?.kind || ''); if (said) chip.title = said; if (ws.state === 'asleep' && ws.live?.last_timestamp) { const t = sleptFor(ws.live.last_timestamp); if (t) chip.append(` ${t}`); } line.append(chip); }
        const w = AW.wakeButton(ws, first.waitItem?.kind), wake = w ? { label: `${w.textContent} ${who}`, title: w.getAttribute('aria-label'), primary: true, run: () => w.click() } : null;
        const actions = [...(ws.live ? [{ label: 'Open agent', run: () => openInAgents({ ...ws.live, server: sessionServer(first) }) }] : []), ...(ws.state === 'awake' ? [{ label: 'Nudge', title: `Nudge ${who}`, run: () => AW.nudge(first.waitItem || first.review, ws) }] : [])];
        const teams = new Set(g.rows.map(r => r.waitItem ? boardTeamKey(LOCAL_SERVER, r.waitItem.board || '') : needsAbout(r).team)), teamKey = teams.size === 1 ? [...teams][0] : undefined;
        return { key: `agent:${k}`, rows: g.rows, head: { title: who, line, wake, actions, more: [], teamKey, team: teamKey && !activeNeedsTeam ? { key: teamKey, full: teamLabel(teamKey, first.board_label || ''), name: first.board_label || '' } : null } };
    });
}
/** Each active filter of Needs you (not the search: its box shows it) with what takes it off: a phone draws them as chips (task #23413). */
let needsBanner = null; // the banner over Needs you's list drawn last
/* Needs you drawn in place (task #27105): when only its rows changed, sidebar_groups.js asks patch() instead of building the page again. The list on the page stays, its rows that
 * did not change stay (needs_ledger.js), and what sits around it (notices, lines, the foot, the banner) is drawn again as a whole draw does. */
let needsPatch = null;
function patchNeeds(x) {
    const host = $('group-table-view'), wrap = host?.querySelector('.inbox-needs-results'), ledger = wrap?.querySelector(':scope > .needs-ledger');
    if (!ledger || needsTable?.el !== ledger) return false;
    needsPatch = { wrap, ledger }; try { x.node(); } finally { needsPatch = null; }
    host.querySelectorAll('.inbox-needs-foot').forEach(f => f.remove()); const foot = x.foot?.(); if (foot) (host.querySelector('.vl-panel') || host).append(foot);
    const b = x.banner?.(); if (b) host.querySelector('.gt-toolbar')?.after(b);
    return true;
}
const needsFilterChips = () => NF.chips(needsFilters).filter(c => c.key !== 'q').map(c => ({ label: c.label, clear: () => { needsFilters = NF.clean(NF.without(needsFilters, c.key)); persistNeedsFilters(); renderInboxNav(true); } }));
/** The numbers Needs you's header says: the ledger draws them, and the phone header that outlives the ledger (an empty state in its place) is written from the same (task #27166). */
function needsHeadCfg() {
    // a filter narrows the rows, never the count (task #23413): the header's new count is the Inbox badge's own number (countOf, needsCount: the menu and the bottom badge read it too); each filter on has a chip that removes it
    const agentTab = inbox.needsTab === 'agent', filterChips = needsFilterChips(), everyRow = filterChips.length ? [...allNeeds().filter(inTab), ...(activeNeedsTeam || inbox.needsTab !== 'you' ? [] : welcomeRows())] : null; // a search keeps its own count: the header says what it found (#16619)
    return { notices: agentTab ? 0 : needsRows().filter(s => s.grantNotice).length + (joinCardsAllowed() ? HJ.joinCount(needsFilters.q) : 0), loading: needsCountLoading(), more: !agentTab && moreReviewsToCome(), filterChips, counts: everyRow ? { all: Math.max(everyRow.length, countOf('needs')), unread: countOf('needs') } : null,
        phoneCount: agentTab ? waitingOnYouPhoneCount : undefined }; // Needs you counts Waiting on you only, as the badges do (#19904): the agent tab's count is on its tab
}
function waitingOnYouPhoneCount() {
    const yours = allNeeds().filter(x => !isAgentRow(x));
    return `${yours.length + (activeNeedsTeam ? 0 : welcomeRows().length + HJ.joinCount())}${moreReviewsToCome() ? '+' : ''} · ${yours.filter(needsUnread).length} unread`;
}
function newNeedsList(rows) {
    const open = (s, node) => { if (s.operatorAsk) openNeedsItem(s, node); markQuestionRead(s); if (!s.operatorAsk) openNeedsItem(s); }; // a question's row says it is opening before the read mark redraws the list
    const link = (label, route) => { const a = DT.el('a', '', markHidden(label, { strict: true })); a.href = build(route); a.dataset.route = ''; return a; };
    const hid = v => markHidden(String(v || ''), { strict: true });
    const agentTab = inbox.needsTab === 'agent', grouped = agentTab ? inbox.agentGroup || inbox.agentGoal : inbox.groupReviews;
    return needsLedger({ reuse: needsPatch?.ledger, ...needsHeadCfg(), rows, state: needsState, grouped, oldestFirst: agentTab, showTasks: grouped && !groupedAgents() && inbox.needsShowTasks, groupLabel: agentTab ? (inbox.agentGroup ? 'Agent' : inbox.agentGoal ? 'Goal' : 'None') : '', groupHeads: groupedAgents() ? agentHeads : undefined, server: sessionServer, onTasks: () => { needsTaskTick++; needsState.shown = null; renderInboxNav(true); },
        agentRef: s => { const who = needsAgentName(s); return who ? { name: hid(who), board: needsAbout(s).team, session: s.operatorAsk ? s.operatorAsk.session_id || '' : s.review ? s.review.session_id || '' : s.session_id } : null; }, // R2: the asker, sender or uploader
        teamRef: s => { if (activeNeedsTeam) return null; /* a team's page says its team once, in its header */ const team = needsAbout(s).team; return splitKey(team).name ? { key: team, full: teamLabel(team, s.board_label || ''), name: s.board_label || '' } : (t => t ? { text: t } : null)(multipleServers() ? pagingServerLabel(serverOf(s)) : teamOf(s)); }, // R1: the row's own team name, not its board id (#11895)
        goalFacts: a => goals.find(g => g.board_id === a.team && Number(g.id) === a.goalId) || null, openTask: a => go({ view: 'inbox-tasks', sub: 'tasks', id: a.team, item: a.taskId }), searching: !!queries.needs.trim() || NF.isFiltered(needsFilters), decidedFile: s => !!s.review && decidedWithNews(s.review), keyOf: s => `${sessionServer(s)}:${s.session_id}`, about: needsAbout, unread: needsUnread, name: s => s.skillReview ? skillLine(s.skillReview) : s.goalDone?.title || needsName(s), 
        words: s => s.operatorAsk ? askOpened(s.operatorAsk) : askOf(s) || s.waiting_summary || '', quoteFileQuestion: s => !!s.review && !decidedWithNews(s.review), linkQuestion, fileQuestion: s => s.review && decidedWithNews(s.review) ? `${decidedWord(s.review)} · ${Number(s.review.new_comments)} new comments` : [questionOf(s), Number(s.review?.new_comments) > 0 ? `${Number(s.review.new_comments)} new comments` : ''].filter(Boolean).join(' · '), contextNote: s => s.operatorAsk ? questionContextNote(s.operatorAsk) : s.goalDone?.new_comments > 0 ? 'New comments' : s.proposal && carriesInstructions(s.proposal) ? 'Carries instructions' : '', // a row's Approve makes the task as proposed, so the row says when it carries instructions (#11389)
        fileCommented: s => { const line = s.review && commentedNode(s.review); return line ? [commentedQuote(s.review), line].filter(Boolean) : null; }, // the For review table's You commented line and quote (#20735), on the ledger's file row (#22262)
        agentWait: agentWaitOf, blocks: s => NF.kindOf(s) === 'permission' || !BL ? '' : BL.phraseOf(waitsOf(s), markTitle), /* the whole phrase: the goal is named here once, the ledger has no Last task of goal callout (task #23262) */ agentWaitKind: s => !isAgentRow(s) ? '' : s.waitItem ? s.waitItem.kind : 'review', questionExtra: s => s.welcome?.id === 'first' ? firstTeamPart('body') : agentAskExtra(s), questionBox: (box, s, text) => { const raw = s.operatorAsk ? askOpened(s.operatorAsk, { code: true }) : text; NF.openQuestion(box, /^```/.test(raw) ? raw : raw.split('\n').slice(1).join('\n'), text); if (s.operatorAsk && askIsLong(s.operatorAsk)) { box.classList.add('nl-question-capped'); box.tabIndex = 0; box.setAttribute('aria-label', 'The whole question'); } }, askInRow: s => !!s.operatorAsk && isCheckAsk(s.operatorAsk), // a check's or an automation's approval keeps its words, script and card in its row (task #27128); a long one is about 12 lines high, scrolled in place (task #25872)
        
        eligible: s => !!(s.waitItem || s.review || s.operatorAsk || s.welcome || s.autorun || s.proposal || s.goalDone || promptCanSelect(s)),
        secondaryActions: s => !isItem(s) ? rowActions(s) : [], onFoldChange: () => document.querySelector('.inbox-fold-all')?.sync(), kindIcon: NF.kindIcon, open, openTerminal: s => { markQuestionRead(s); openInAgents(s); }, readQuestion: markQuestionRead, bulkActions: needsBulkActions(), dismissPrompt: s => promptCanSelect(s) ? promptDismiss(s).catch(e => showToast(e.message || 'Not dismissed', true)) : undefined,
        agentLink: s => agentLink(markHidden(needsAgentName(s), { strict: true }), { board: needsAbout(s).team, session: s.operatorAsk ? s.operatorAsk.session_id || '' : s.session_id }),
        goalLink: a => numbered(link('', { ...folderRoute, id: a.team, item: a.goalId }), 'goal', a.goalId, markHidden(a.goalTitle || '', { strict: true })),
        taskLink: a => numbered(link('', { view: 'inbox-tasks', sub: 'tasks', id: a.team, item: a.taskId }), 'task', a.taskId, markHidden(a.taskTitle || '', { strict: true }), a.team),
        openGoal: a => go({ view: 'inbox-goals', sub: 'goals', id: a.team, item: a.goalId }),
        
        dragFile: (node, s) => { if (!s.review || decisionNeedsPerson(splitKey(s.review.team).server)) return; node.draggable = true; node.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-coral-review', s.review.reviewKey); e.dataTransfer.effectAllowed = 'move'; dragging = s.review; }); node.addEventListener('dragend', () => { dragging = null; }); }, // a file row dragged onto Saved is saved (#11641), as the table's rows were
        decideFile: s => fileDecisions(s.review),
        saveLater: s => s.review && !isTutorialGuide(s.review) && !decisionNeedsPerson(splitKey(s.review.team).server) ? () => importOnce('./artifact_review.js').then(async ({ saveRow, saySaved }) => { const out = await saveRow(s.review.team, s.review); saySaved(s.review.team, s.review, out); sayLive(`Saved ${markHidden(s.review.name, { strict: true })} for later.`); }).catch(e => { showToast(e.message || 'Not saved', true); throw e; }) : null, // #22132: the row's Save for later, the same write as the bulk bar's (#11641)
        fileDraft: s => { const n = Number(s.review?.draft_count); return n > 0 ? (n === 1 ? '1 comment not sent · Draft review' : `${n} comments not sent · Draft review`) : ''; },
        
        actions: s => s.waitItem ? waitItemActions(s) : s.proposal ? proposalActions(s.proposal) : s.skillReview ? skillActions(s.skillReview) : s.goalDone ? goalDoneActions(s.goalDone) : s.review ? document.createElement('span') : s.autorun ? runActions(s.autorun) : s.operatorAsk ? askActions(s.operatorAsk) : s.welcome ? welcomeActions(s.welcome) : s.waiting_kind === 'permission' ? answerCell(s, { dismiss: true, omitCommandQuestion: true }) : promptCell(s, answerCell, moreMenu, needsName, isPhoneLayout()) });
}

/** The shared Needs you table specification; team-page mounting reuses these exact rows and actions. */
/** The review query's state for a redraw's signature: a background refresh flips `loading` on and off with nothing new to show, and with rows on the list that must not rebuild them (task #26708). */
const refreshAges = root => { refreshWaitAges(root); importOnce('./inbox_row.js').then(m => m.refreshRowTimes(root)).catch(() => {}); }; // the ages move on in place (task #26717)
const quietLoading = (st, shown) => (st && shown ? { ...st, loading: false } : st);
export function needsListSpec() {
    askBlockers();
    // the goal its task serves (#7302) is a column when any row has one; the goal's cell opens it on its board
    pruneAgentAsks(allNeeds());
    needLastSeen(); if (LS) LS.remember(state.servers || [], everyNeed(), sessionServer, needsText); // what each online computer shows now is what is listed for it if it goes offline (memory only)
    const listed = needsRows(), grants = listed.filter(s => s.grantNotice), rows = listed.filter(s => !s.grantNotice), dirOf = s => String(s.working_directory || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    if (answered) { if (!listed.length) answeredSawEmpty = true; else if (answeredSawEmpty) { clearTimeout(answeredTimer); answered = ''; answeredSawEmpty = false; } } // the answer is said while the list is empty after it: a newer request that came and went makes it old news (task #27950)
    const goalOf = s => s.goal && s.goal.id && s.goal.title;
    const goal = rows.some(goalOf);
    const total = filteredNeeds().length, hidden = allNeeds().filter(inTab).length - total, rowsCounted = listed.filter(needsUnread).length, totalCounted = filteredNeeds().filter(needsUnread).length; // what the filters hide is said above the list, with the way to show it (#10399)
    const cards = !isPhoneLayout(); // a computer's rows are cards with their buttons on the bottom line; the phone keeps its own (#15162)
    const paging = reviewFilters() ? reviewQueryState() : null;
    const allPages = paging ? paging.more || paging.loading || paging.failed || paging.error : activeNeedsTeam && teamReviewTotals.get(activeNeedsTeam)?.complete && !reviewPages().some(p => p.has_more || p.error || p.truncated) ? false : !reviewPages().length || reviewPages().some(p => p.has_more || (p.loading && !p.loaded) || p.error || p.truncated); // (a page already read that is read again is not 'loading' for the empty line: it would blink, #14906)
    const agentMore = inbox.needsTab === 'agent' && !paging && !reviewErrors().length && !emptyFiltered() ? reviewPages().filter(p => p.has_more && !p.ownerOnly) : [];
    agentMoreShown = agentMore.length > 0; // the empty state's button reads Show more only then, and its click does what it says (task #28205 review)
    const openPages = inbox.needsTab === 'agent' && !paging ? reviewPages().some(p => p.loading && !p.loaded) : allPages; // Waiting on an agent waits only for a computer's first read: more review files on a computer, a refresh of a list already read or a failed read do not hold its empty state back (that showed "Loading review files…" for good, task #28185); a failed read says so in its empty state, with Retry
    const attention = reviewFilters() ? { value: paging?.attentionTotal ?? filteredNeeds().filter(s => s.review && needsUnread(s)).length, complete: Number.isSafeInteger(paging?.attentionTotal) } : reviewAttentionCount();
    const reviewCount = !needsFilters.kind || needsFilters.kind === 'review' ? attention.value : 0;
    const showJoins = joinCardsAllowed();
    const joinAttention = showJoins ? HJ.joinCount(needsFilters.q) : 0;
    const totalAttention = filteredNeeds().filter(s => !s.review && needsUnread(s)).length + reviewCount + joinAttention;
    const manyTeams = new Set(allNeeds().map(teamOf).filter(Boolean)).size > 1; // with two or more teams waiting, a one-line row names its team
    const waitingForServers = (isCloud() && !state.serversKnown) || operatorAskLoading().length > 0;
    return { title: 'Needs you', noun: ['item', 'items'], rows: listed, count: (!needsFilters.kind || needsFilters.kind === 'review') ? `${totalAttention}${attention.complete ? '' : '+'}` : totalCounted > rowsCounted ? `${rowsCounted} of ${totalCounted}` : totalCounted, status: inbox.needsTab === 'agent' || !activeNeedsTeam ? '' : needsStatusLine(), note: [...reviewErrors(), incompleteNote(), askLoadingNote(), inbox.needsTab === 'agent' && WA.failedToRead() ? 'Some waiting items could not be read.' : ''].filter(Boolean).join(' '), empty: grants.length || (showJoins && HJ.hasJoinCards(needsFilters.q)) ? null : waitingForServers ? { line: 'Loading Needs you…', hint: 'Checking linked computers…' } : openPages || window.needsRows?.hidden() ? null : { line: reviewErrors().length ? 'Review documents could not be refreshed' : emptyFiltered() ? `Nothing waiting on ${inbox.needsTab === 'agent' ? 'an agent' : 'you'} matches ${NF.sentence(emptyFilterNames())}` : agentMore.length ? 'Nothing waiting on an agent in the files read so far' : inbox.needsTab === 'agent' ? 'Nothing waiting on an agent' : LS?.offline(state.servers || []).length ? 'No live items waiting on you' : 'You\u2019re all caught up', hint: reviewErrors().length ? 'Some computers could not be read. Try again to check what needs you.' : emptyFiltered() ? emptyFilterHint() : agentMore.length ? `Some review files on ${agentMore.map(p => pagingServerLabel(p.server)).map(l => l === 'This computer' ? 'this computer' : l).join(', ')} are not read yet: a file you sent back for changes may be among them.` : inbox.needsTab === 'agent' ? 'Files you send back for changes, answered questions an agent hasn\u2019t picked up yet, and comments sent to an agent appear here until they respond.' : LS?.offline(state.servers || []).length ? 'Some computers are offline. Their last known items are listed separately below.' : answered || 'Nothing is waiting on you right now. New files for review, agent questions, and permission prompts appear here.' + (TASKS_TAB ? ' Tasks assigned to you live under Tasks.' : ''), go: reviewErrors().length ? (inbox.needsTab === 'agent' ? { action: 'inbox-empty-go', label: 'Retry' } : undefined) : agentMore.length ? { action: 'inbox-empty-go', label: 'Show more' } : emptyFiltered() ? { action: 'inbox-empty-go', label: showAllLabel() } : activeNeedsTeam && inbox.needsTab !== 'agent' ? { action: 'inbox-empty-go', label: 'Go to Agents' } : inbox.needsTab === 'agent' ? { action: 'inbox-empty-go', label: 'View past actions in Activity' } : allNeeds().some(isAgentRow) ? { action: 'inbox-empty-go', label: `View Waiting on an agent (${allNeeds().filter(isAgentRow).length})` } : { action: 'inbox-empty-go', label: 'Go to Agents' } },
        patch() { return patchNeeds(this); }, foot: needsFoot, banner: () => { const chips = listed.length ? [] : needsFilterChips(), sg = DT.el('div'), away = chips.length ? DT.el('div') : sg; if (away !== sg) { const row = DT.el('div', 'nl-phone-chips nl-filter-chips'); for (const f of chips) row.append(needsFilterChip(f)); sg.append(away, row); } away.hidden = true; /* no empty row before the lazy notice mount */ if (needsBanner && needsBanner !== sg) needsBanner.remove(); needsBanner = sg; importOnce('./inbox_away.js').then(m => { sg.closest('.inbox-folder-toolbar')?.after(sg); m.mountAway(away, claudeSignedIn() === false); }).catch(() => {}); return sg; }, /* the last banner goes when a new one is drawn (mountAway retires only its own slot); a filtered result with nothing in it: on a phone each filter is a chip that removes it (task #23413) */ signature: JSON.stringify([isPhoneLayout() || matchMedia('(pointer: coarse)').matches, rows.map(questionWasRead), HJ.joinSignature(), showJoins, grants.map(s => s.grantNotice), welcomeRows().map(w => w.welcome), LS ? LS.signature(state.servers || []) : 0, cards, [...askActionErrors], [...askOpen, ...[...agentAskFailed].map(k => `failed:${k}`)], reviewPagingSignature(), quietLoading(reviewQueryState(), listed.length), needsCountWords(), cutShort(), loadingEmpty(), mutedWords(mutedReviewItems()), dayOldMutedFiles().map(a => a.hex), inbox.groupReviews, inbox.groupMode + (inbox.groupReviews ? JSON.stringify([taskOpenState, [...storyOpenState]]) : ''), inbox.needsShowTasks, needsTaskTick, inbox.groupReviews ? goals.filter(g => !activeNeedsTeam || goalTeamHere(g) === activeNeedsTeam).map(g => [g.board_id, g.id, g.state, g.driver]).sort((x, y) => (String(x[0]) + '/' + x[1]).localeCompare(String(y[0]) + '/' + y[1])) : 0, rows.map(s => !!s.review?.starred), hidden, answered || '', manyTeams, needsOverflow().map(g => [g.name, g.more.map(a => a.reviewKey)]), reviewErrors(), incompleteNote(), askLoadingNote(), rows.map(blocksOf), rows.map(s => s.review ? WA.commentedOn(s.review.id)?.id || '' : ''), rows.map(s => s.review && isAgentRow(s) ? AW.agentWaitState(refOf(s)).state : ''), rows.map(s => [s.operatorAsk ? [s.operatorAsk.id, s.operatorAsk.text, s.operatorAsk.may_no_longer_apply] : 0, sessionServer(s), s.session_id, s.display_name, s.trustGroup?.members.map(m => m.session.session_id), s.hooksGroup?.members.map(m => m.session.session_id), s.waiting_kind, s.waiting_since, Date.now() - Date.parse(s.waiting_since) >= 36e5, Date.now() - Date.parse(s.waiting_since) >= WAIT_LIMIT_MS, teamOf(s), askOf(s), goalOf(s) ? s.goal.id : 0, s.task ? [s.task.id, s.task.title] : 0, dirOf(s), s.review ? [needsReviewAttention(s.review), s.review.version, s.review.opened_version, s.review.new_comments, waitingOnAgent(s.review)] : 0, s.proposal ? s.proposal.state : 0])]), // the words move on with the clock: they are part of what was drawn
        node: () => { const inPlace = needsPatch, wrap = inPlace ? inPlace.wrap : DT.el('div', 'inbox-needs-results'); if (inPlace) { for (const c of [...wrap.childNodes]) if (c !== inPlace.ledger) c.remove(); } else wrap.addEventListener('pointerdown', e => { const tr = e.target.closest('tr.inbox-kind-row'); if (tr && wrap.contains(tr)) { tr.tabIndex = -1; tr.focus({ preventScroll: true }); } }); /* in place (patchNeeds): only the list stays; what goes before it is put before it below */ wrap.append(...grants.map(s => GR.card(s.grantNotice))); window.needsRows?.paint(wrap); { const line = inbox.needsTab === 'agent' ? agentStatusNode() : null; if (line) wrap.append(line); } let pruned = false; { const here = new Set(rows.map(r => `${sessionServer(r)}:${r.session_id}`)); for (const k of [...needsState.selected]) if (!here.has(k)) { needsState.selected.delete(k); needsState.rowCache?.delete(k); pruned = true; } } /* a row that has gone is no longer selected: '1 selected' with nothing ticked (#15339, walk 23 H3) */ const groupBase = reviewGroupLookup(rows, inbox.groupReviews, r => !needsReviewAttention(r), reviewSourceLabel, taskHeads, inbox.byTask), groupFor = r => (isAgentRow(r) && !r.review?.starred ? (inbox.agentGroup ? agentHeading(r) : inbox.agentGoal ? goalHeading(r, rows) : null) : groupBase(r)); /* the tab is the divider: Waiting on an agent is not a heading inside Needs you any more (#19904) */ const oneLineNeeds = cards ? false : !rows.some(isItem); const useLedger = true; const table = useLedger ? null : DT.dataTable({ label: `Needs you, ${rows.length}`, ...(cards ? { fold: 'always' } : !oneLineNeeds ? { foldAt: () => isPhoneLayout() ? 48 : 40 } : {}), rows, orderRows: list => clusterAgentRows(arrangeReviewRows(list, inbox.groupReviews)), groupSorted: true, groupBy: groupFor, keepOrder: true, orderKey: JSON.stringify([needsFilters, queries.needs]), rowKey: s => `${sessionServer(s)}:${s.session_id}`, unread: needsUnread, ...{ selectable: { contextKey: 'inbox-needs', longPress: true, iconBar: isPhoneLayout(), clearLabel: isPhoneLayout() ? 'Cancel' : 'Done', canSelect: s => !!(s.waitItem || s.review || s.operatorAsk || s.welcome || s.autorun || s.proposal || s.goalDone || promptCanSelect(s)), actions: needsBulkActions(), onChange: keys => { tidyBulkBar(table.bar); Toolbar.mountSelection((teamNeedsMount?.host || $('group-table-view'))?.querySelector('.gt-toolbar'), keys.size ? table.bar : null); } } }, decorate: (s, tr) => { NF.decorateKindRow(tr); if (inbox.agentGroup && isAgentRow(s) && !s.review?.starred) { const key = agentHeading(s).key, mine = rows.filter(r => isAgentRow(r) && !r.review?.starred && agentHeading(r).key === key); AW.decorateGroupHead(tr, { count: mine.length, since: mine.map(r => r.waiting_since).filter(Boolean).sort()[0], ws: AW.agentWaitState(refOf(s)), wake: AW.agentWaitState(refOf(s)).state === 'archived' || mine.some(r => !r.waitItem || !AW.WAKES[r.waitItem.kind]) }); } if (cards && tr.classList.contains('inbox-kind-row')) tr.classList.add('inbox-card-tr'); addComputerChip(s, tr); addAgentAskToggle(s, tr); linkQuestion(s, tr); const footer = tr.querySelector('td[data-key=review]'); if (footer) { footer.classList.add('inbox-v4-footer'); if (inbox.needsTab === 'agent') footer.classList.add('inbox-agent-footer'); } decorateMessage(s, tr); if (!needsUnread(s)) tr.classList.add('dt-read'); if (s.welcome && s.welcome.dismiss) { tr.dataset.welcomeId = s.welcome.id; tr._welcome = s.welcome; } if (s.review && !decisionNeedsPerson(splitKey(s.review.team).server)) {
                const cell = tr.querySelector('td[data-key="agent"]');
                const star = starControl(s.review, { labelled: !isPhoneLayout(), hex: s.review.hex, name: markHidden(s.review.name, { strict: true }), reviewPin: true, onChange: on => { const focused = document.activeElement === star; reviewStarChanged(s.review, on); needsOrder = null; needsState.shown = null; renderInboxNav(true); if (focused) requestAnimationFrame(() => (teamNeedsMount?.host || $('group-table-view'))?.querySelector(`tr[data-key="${CSS.escape(needsKey(s))}"] .inbox-review-star`)?.focus({ preventScroll: true })); } });
                let anchor = null;
                if (cell && star) { anchor = cell.querySelector('.inbox-review-item'); if (anchor) { anchor.classList.add('inbox-review-star-anchor'); star.classList.add('inbox-review-star'); const bar = tr.querySelector('.inbox-review-actions'); if (bar) { const dots = bar.querySelector('[data-slot="dots"]'); if (dots) dots.before(star); else bar.insertBefore(star, bar.querySelector('.inbox-review-error')); const common = DT.el('span', 'inbox-common-actions'), controls = [...bar.children].filter(n => n.matches('.inbox-bookmark, .inbox-review-star, .inbox-row-more')); if (controls.length) { controls[0].before(common); common.append(...controls); } } /* #20239: Save, Star, More; DOM and keyboard order match the footer. */ else anchor.append(star); } } /* a computer's star is a labelled button at the end of the bottom row (#15722) */ // on a phone card the star is placed by CSS at the end of the button row (#14683: the dots are at the top right, as in the approved mock)
                if (anchor && s.review.starred) {
                const goalContext = s.review.goal_id ? `Goal: ${markHidden(s.review.goal_title || '', { strict: true })}` : ''; // no #N in the Inbox (task #23888)
                const fullContext = [goalContext, reviewSourceLabel(s.review.team)].filter(Boolean).join(' · ');
                anchor.after(DT.el('span', 'inbox-pinned-context', fullContext));
                const filename = anchor.querySelector('.inbox-review-name');
                if (filename) {
                    const computer = splitKey(s.review.team).server === LOCAL_SERVER ? 'Local' : serverLabel(splitKey(s.review.team).server);
                    const inline = DT.el('span', 'inbox-pinned-inline-context', s.review.goal_id ? `${computer} · ` : ` · ${reviewSourceLabel(s.review.team)}`);
                    inline.title = fullContext;
                    // A pin is outside its goal group. Lead with its compact identity
                    // inside the existing clamp, even with enlarged phone text.
                    if (s.review.goal_id) { const title = DT.el('span', 'inbox-pinned-filename'), first = filename.firstChild; if (first) { first.replaceWith(title); title.append(first); } filename.prepend(inline); } else filename.append(inline);
                    filename.setAttribute('aria-label', `${filename.getAttribute('aria-label')}, ${fullContext}`);
                }
            }
            } if (s.review && !decisionNeedsPerson(splitKey(s.review.team).server)) { tr.draggable = true; tr.addEventListener('dragstart', e => { e.dataTransfer.setData('application/x-coral-review', s.review.reviewKey); e.dataTransfer.effectAllowed = 'move'; dragging = s.review; }); tr.addEventListener('dragend', () => { dragging = null; }); } }, state: needsState, rowName: s => s.waitItem ? `${WA.titleOf(s.waitItem)}, ${WA.KIND_WORD[s.waitItem.kind]}, waiting on ${WA.whoOf(s.waitItem)}` : s.review ? `${s.review.name}${earlierWords(s.review) ? `, ${earlierWords(s.review)}` : ''}, for review, ${teamOf(s)}` : s.autorun ? `${s.autorun.name}, run failed` : s.operatorAsk ? `${s.operatorAsk.asker}, asks you` : s.welcome ? s.welcome.title : resolveSessionIdentity(s),
            open: openNeedsItem, // the same dispatcher as the approved Needs you list
            columns: [
                { key: 'agent', label: 'Item', primary: true, width: 'grow', ...(rows.some(s => s.proposal) ? (rows.some(s => s.review || s.operatorAsk) ? { min: rows.every(isItem) ? 30 : 14, share: 3 } : { min: 14, share: 1 }) : rows.some(isItem) ? { min: 24, share: 2 } : {}), sort: true, sortValue: s => resolveSessionIdentity(s), line: 1, ...(oneLineNeeds || rows.some(s => s.review || s.operatorAsk || s.autorun) || !rows.some(s => s.proposal) || rows.some(needsDetails) ? { subtitle: s => (s.welcome && isPhoneLayout() ? '' : needsDetails(s) ? 'Waiting for details…' : s.operatorAsk ? askUnder(s.operatorAsk) : s.review ? questionOf(s) || 'For review' : s.autorun && !oneLineNeeds ? askOf(s) : oneLineNeeds ? (askOf(s) || 'Waiting for details…') : !rows.some(x => x.proposal) ? askOf(s) : ''), subtitleTitle: s => (s.review || s.operatorAsk ? subOf(s, true) : oneLineNeeds || !rows.some(x => x.proposal) ? askOf(s) : '') } : {}), // a permission agent's "Wants to run: ..." starts its own preview line where no proposal has the What was asked column (the Operator: no Waiting for column, #12649) // a list of agents: the ask is the row's one second line, under the name (UI/UX: the row's purpose is to decide from the list); a file for review says who uploaded it there, and its team when two or more teams wait (#11456)
                    cell: s => NF.withKindIcon(s, (s => { if (s.waitItem) return waitItemCell(s); if (s.operatorAsk) { const opened = askOpen.has(askKey(s.operatorAsk)) || askWholeInRow(s.operatorAsk), name = DT.el('span', opened ? 'inbox-review-name inbox-ask-name inbox-ask-words' : 'inbox-review-name inbox-ask-name', (opened ? askOpened(s.operatorAsk) : askFull(s.operatorAsk)) || markHidden(s.operatorAsk.asker, { strict: true })); if (opened) NF.openQuestion(name, askOpened(s.operatorAsk, { code: true }), askOpened(s.operatorAsk)); const wrap = DT.el('span', 'inbox-review-item inbox-agent-first'); wrap.append(agentLink(markHidden(s.operatorAsk.asker, { strict: true }).trim() || 'an agent', { board: boardTeamKey(sessionServer(s), s.operatorAsk.board), cls: 'inbox-review-from' }), name); if (askIsLong(s.operatorAsk) && !askWholeInRow(s.operatorAsk)) { const more = DT.el('button', 'btn btn-quiet btn-small inbox-ask-expand', opened ? 'Show less' : 'Show all'); more.type = 'button'; more.dataset.askKey = askKey(s.operatorAsk); more.setAttribute('aria-expanded', String(opened)); more.setAttribute('aria-label', `${opened ? 'Show less of' : 'Show the whole of'} the question of ${markHidden(s.operatorAsk.asker, { strict: true }).trim() || 'an agent'}`); more.addEventListener('click', e => { e.stopPropagation(); const key = askKey(s.operatorAsk), began = { table: null }; document.dispatchEvent(new CustomEvent('coral:action-start', { detail: began })); if (askOpen.has(key)) askOpen.delete(key); else askOpen.add(key); needsState.shown = null; renderInboxNav(true); document.dispatchEvent(new CustomEvent('coral:action-result', { detail: began })); const back = () => { const b = [...document.querySelectorAll('#group-table-view .inbox-ask-expand')].find(x => x.dataset.askKey === key); if (b && document.activeElement !== b) b.focus({ preventScroll: true }); return !!b; }; if (!back()) requestAnimationFrame(() => { if (!back()) setTimeout(back, 60); }); }); wrap.append(more); } const about = askSubjectLinks({ ...s.operatorAsk, asker: markHidden(s.operatorAsk.asker, { strict: true }) }, askSubjects(s.operatorAsk), sessionServer(s), route => go(route)); const askMeta = DT.el('span', 'inbox-meta'); askMeta.append(DT.el('span', 'inbox-kind inbox-kind-ask', isCheckAsk(s.operatorAsk) ? (s.operatorAsk.buttons.some(b => b.action === 'approve-queue-address') ? 'Address approval' : 'Check approval') : yesNoButtons(s.operatorAsk) ? 'Approval question' : 'Question'), ...(about ? [about] : [])); wrap.append(askMeta); /* the approved list: the kind word, then the goal and task it is about as chips (#19812) */ wrap.append(...waitMark(s)); return wrap; } // a question to the Operator reads like a review row: its first line, then who asked and their team
                     if (s.skillReview && isPhoneLayout()) return phoneRow(s, introNode('Skill to approve'), s.skillReview.hub ? skillLine(s.skillReview) : `${skillName(s.skillReview)} version ${s.skillReview.version} · ${s.waiting_summary}`); if (s.skillReview) { const line = skillLine(s.skillReview), name = DT.el('span', 'inbox-review-name', line); DT.tipIf(name, line, () => name.scrollWidth > name.clientWidth); return name; } if (s.goalDone && isPhoneLayout()) return phoneRow(s, introNode('Goal looks done'), markedText(s.goalDone.title || ''), s.goalDone.new_comments > 0 ? [newCommentsTag()] : []); if (s.goalDone) { const line = goalDoneLine(s.goalDone), name = DT.el('span', 'inbox-review-name', line); DT.tipIf(name, line, () => name.scrollWidth > name.clientWidth); if (!(s.goalDone.new_comments > 0)) return name; const lead = DT.el('span', 'inbox-review-item'); lead.append(name, newCommentsTag()); return lead; /* agents replied in the Operator's thread on this goal (#12073) */ } if (s.welcome && isPhoneLayout()) return phoneRow(s, (() => { const f = introNode(s.welcome.title); f.classList.add('inbox-welcome-name'); if (s.welcome.optional) f.append(DT.el('span', 'inbox-welcome-optional', ' \u00b7 optional')); return f; })(), askOf(s));
  if (s.welcome) { const name = DT.el('span', 'inbox-review-name inbox-welcome-name', s.welcome.title); DT.tipIf(name, s.welcome.title, () => name.scrollWidth > name.clientWidth); if (s.welcome.optional) name.append(DT.tag('optional')); return name; }
  if (s.proposal) { const name = DT.el('span', 'inbox-review-name', markedText(s.proposal.title)); DT.tipIf(name, markedText(s.proposal.title), () => name.scrollWidth > name.clientWidth); if (!isPhoneLayout()) return name; const lead = DT.el('span', 'inbox-review-item inbox-agent-first'); lead.append(DT.el('span', 'inbox-review-from', markedText(s.proposal.proposer)), name, ...waitMark(s)); return lead; /* a phone: the proposer's name is line one, the proposal and the time since line two, as for a file or a question (#13829, the Operator: this one is not following the pattern) */ } if (s.autorun && isPhoneLayout()) return phoneRow(s, introNode('Run failed'), `${s.autorun.name} · ${String(s.waiting_summary || '').replace(/^Run failed:? ?/, '')}`.replace(/ · $/, ''));
  if (s.autorun) { const name = DT.el('span', 'inbox-review-name', s.autorun.name); DT.tipIf(name, s.autorun.name, () => name.scrollWidth > name.clientWidth); return name; } if (s.review) {
    const title = markTitle(/^plan-goal-\d+\.md$/i.test(s.review.name) ? (s.goal && s.goal.title) || 'Plan' : s.review.name); // a goal's plan card says the goal, not its file name (#19273)
    const name = DT.primaryButton(title, `Open ${title}`);
    name.classList.add('inbox-review-name'); name.dataset.reviewArtifact = s.review.id;
    const reasons = reviewChangeLabels(s.review);
    if (waitingOnAgent(s.review)) reasons.unshift(`Changes requested · waiting on ${markHidden(s.review.produced_by || 'the agent', { strict: true })}`);
    for (const text of reasons) { if (waitingOnAgent(s.review) && text.startsWith('Changes requested')) continue; if (isPhoneLayout() && hasNewVersion(s.review) && text.startsWith('New version')) continue; const reason = DT.el('span', 'inbox-review-reason', text); if (/^\d+ new comments?$/.test(text)) reason.classList.add('inbox-new-comments'); name.append(reason); }
    name.setAttribute('aria-label', [`Open ${title}`, ...(versionOf(s.review) > 1 && !hasNewVersion(s.review) ? [`version ${versionOf(s.review)}`] : []), ...reasons].join(', '));
    const wrap = DT.el('span', 'inbox-review-item inbox-agent-first'), sender = sentByYou(s.review) ? DT.el('span', 'inbox-review-from', 'sent by you') : agentLink(markHidden(s.review.produced_by, { strict: true }).trim() || 'sender unknown', { board: boardTeamKey(sessionServer(s), s.review.team), cls: 'inbox-review-from' });
    if (groupedAgents()) { const st = AW.agentWaitState(s.review).state; if (st === 'asleep' || st === 'archived') wrap.setAttribute('data-wait-state', st); } // the row's tint and rail (mock v3) when the state line is the heading's alone
    const pills = DT.el('span', 'inbox-pills'); // the goal and the task a review serves, as pills that open them: only where the file really has one (#16576)
    if (goalOf(s)) { const g = DT.el('button', 'inbox-pill inbox-pill-goal', WA.pillWords(s.goal.title)); g.type = 'button'; g.addEventListener('click', () => go({ ...folderRoute, id: s.review.team, item: String(s.goal.id) })); g.dataset.goalPill = String(s.goal.id); g.title = `Goal: ${s.goal.title}`; g.setAttribute('aria-label', `Goal: ${s.goal.title}`); pills.append(g); }
    if (s.task) { const t = DT.el('button', 'inbox-pill inbox-pill-task', `Task #${s.task.id}`); t.type = 'button'; t.addEventListener('click', () => openItemRoute('tasks', s.review.team, String(s.task.id), `${s.review.team}#${s.task.id}`)); t.dataset.taskPill = String(s.task.id); t.title = `Task: ${s.task.title || `#${s.task.id}`}`; t.setAttribute('aria-label', `Task: ${s.task.title || s.task.id}`); pills.append(t); }
    const readWords = `${isRead(s.review) ? ', read' : ', unread'}${waitingOnAgent(s.review) && !(s.review.new_comments > 0) ? ', waiting on agent, not counted' : ''}`;
    if (isPhoneLayout()) {
const tags = DT.el('span', 'inbox-review-tags');
if (versionOf(s.review) > 1) { const version = DT.el('span', 'inbox-review-version', `v${versionOf(s.review)}`); version.title = hasNewVersion(s.review) ? `New version v${versionOf(s.review)}` : `Version ${versionOf(s.review)}`; version.setAttribute('aria-hidden', 'true'); tags.append(version); }
if (waitingOnAgent(s.review) && earlierWords(s.review)) tags.append(earlierLink(s)); // the earlier versions open from a sent-back card too, as in the mock
wrap.append(sender, name); if (tags.childNodes.length) wrap.append(tags); if (pills.childNodes.length) wrap.append(pills); if (!waitingOnAgent(s.review)) { const meta = DT.el('span', 'inbox-meta inbox-phone-meta'); meta.append(DT.el('span', 'inbox-kind', 'For review'), document.createTextNode(` · ${markHidden(s.review.produced_by || 'sender unknown', { strict: true })}${versionLineOf(s.review) ? ` · ${versionLineOf(s.review)}` : ''}`)); if (earlierWords(s.review)) meta.append('\u00a0· ', earlierLink(s)); if (Number(s.review.draft_count) > 0) { const count = Number(s.review.draft_count); meta.append(DT.el('span', 'inbox-draft-count', count === 1 ? '1 comment not sent · Draft review' : `${count} comments not sent · Draft review`)); } const said = commentedNode(s.review); if (said) { meta.append('\u00a0· ', said, ...(commentedQuote(s.review) ? [' ', commentedQuote(s.review)] : [])); wrap.setAttribute('data-commented', ''); } wrap.append(meta); }
wrap.append(DT.el('span', 'sr-only', `${waitingOnAgent(s.review) ? ` Waiting on ${markHidden(s.review.produced_by || 'the agent', { strict: true })}` : ''}${earlierWords(s.review) ? `, ${earlierWords(s.review)}` : ''}${readWords}`), ...waitMark(s)); if (waitingOnAgent(s.review)) { const meta = DT.el('span', 'inbox-meta inbox-sent-back-meta'); meta.append(sentBackChip(markHidden(s.review.produced_by || 'the agent', { strict: true }), !groupedAgents() && producerArchived(s.review, state.liveSessions)), ...(groupedAgents() ? [] : [AW.waitTarget(DT.el('strong', '', markHidden(s.review.produced_by || 'the agent', { strict: true })))])); const chip = !groupedAgents() && AW.stateChip(s.review); if (chip) meta.append(chip); wrap.append(sentBackExcerpt(s.review, splitKey(s.review.team).server, splitKey(s.review.team).name), meta, ...(groupedAgents() ? [] : AW.stateNodes(s.review, '', false)), ...closesCallout(s)); } return wrap;
    }
    const vn = versionOf(s.review), ver = DT.el('span', 'inbox-review-version', vn > 1 ? ` \u00b7 version ${vn}` : ''); ver.hidden = vn < 2;
    const meta = DT.el('span', 'inbox-meta');
    meta.append(...(waitingOnAgent(s.review) ? [sentBackChip(markHidden(s.review.produced_by || 'the agent', { strict: true }), !groupedAgents() && producerArchived(s.review, state.liveSessions)), ...(groupedAgents() ? [] : [AW.waitTarget(sender), ...(AW.stateChip(s.review) ? [AW.stateChip(s.review)] : [])])] : [DT.el('span', `inbox-kind inbox-kind-${kindWord(s.review.kind) ? s.review.kind : 'file'}`, (kindWord(s.review.kind) || 'For review')), sender]), ver, ...(earlierWords(s.review) ? [earlierLink(s)] : []), ...(pills.childNodes.length ? [pills] : []), ...[commentedNode(s.review), commentedQuote(s.review)].filter(Boolean));
    if (!waitingOnAgent(s.review) && WA.commentedOn(s.review.id) && commentedNode(s.review)) wrap.setAttribute('data-commented', '');
    if (Number(s.review.draft_count) > 0) { const count = Number(s.review.draft_count); meta.append(DT.el('span', 'inbox-draft-count', count === 1 ? '1 comment not sent · Draft review' : `${count} comments not sent · Draft review`)); }
    wrap.append(name, ...(waitingOnAgent(s.review) ? [sentBackExcerpt(s.review, splitKey(s.review.team).server, splitKey(s.review.team).name)] : []), meta, ...(waitingOnAgent(s.review) && !groupedAgents() ? AW.stateNodes(s.review, '', false) : []), ...(waitingOnAgent(s.review) ? closesCallout(s) : []), DT.el('span', 'sr-only', `${versionLineOf(s.review) ? `, ${versionLineOf(s.review)}` : ''}${readWords}`), ...waitMark(s)); return wrap;
} if (isPhoneLayout()) { const f = DT.primaryButton(resolveSessionIdentity(s), `Open ${resolveSessionIdentity(s)}`); f.classList.add('inbox-review-from'); Object.assign(f.dataset, { name: s.name, agentType: s.agent_type, sessionId: s.session_id, server: sessionServer(s) }); const row = phoneRow(s, f, agentAskWords(s), [], true); if (agentAskIsLong(s)) row.append(...agentAskControls(s)); return row; }
  const w = DT.personButton(resolveSessionIdentity(s), `Open ${resolveSessionIdentity(s)}`); Object.assign(w.querySelector('.dt-primary').dataset, { name: s.name, agentType: s.agent_type, sessionId: s.session_id, server: sessionServer(s) }); return w; })(s)) },
                ...(rows.some(s => s.proposal) && !oneLineNeeds ? [{ key: 'asks', label: rows.some(x => x.proposal) ? 'What was asked' : 'Waiting for', ...(rows.some(x => x.proposal) ? (rows.some(s => s.review || s.operatorAsk) ? { lineGrow: true, min: 18, share: 1 } : { lineGrow: true, min: 22, share: 4 }) : { width: 'content', max: 20, drop: 2 }), line: 2, cell: s => {
                    if (s.proposal) { const pr = s.proposal, wrap = DT.el('span', 'inbox-proposal-what'); const phone = isPhoneLayout(); if (!phone) wrap.append(DT.el('span', 'inbox-proposal-line', `${markedText(pr.proposer)} proposes a ${pr.kind === 'goal' ? 'goal' : 'task'}`)); const snip = proposalSnippet(pr); if (snip && !phone) wrap.append(DT.el('span', 'inbox-proposal-body', snip)); /* a phone's two lines are the proposer and the proposal; what kind it is and its excerpt are in the card */ if (carriesInstructions(pr)) wrap.append(DT.tag('Carries instructions')); wrap.title = markedText(pr.title); return wrap; } // the proposer's name and the proposal's words are text: the row says what is asked
                    if (s.review || s.operatorAsk || s.autorun || s.waitItem) return ''; if (s.welcome || s.goalDone || s.skillReview) { const why = DT.el('span', null, askOf(s)); why.title = askOf(s); return why; } // the whole reason is the tooltip: the line is one
                    if (!s.review) { if (s.operatorAsk) return ''; const ask = askOf(s); if (!ask) return ''; const why = DT.el('span', null, ask); why.title = ask; if (!isItem(s) && !isPhoneLayout() && agentAskIsLong(s)) why.append(' ', ...agentAskControls(s)); return why; } // the whole ask is the tooltip: the row is one line
                    const metadata = DT.el('span', 'inbox-review-metadata'); metadata.append(fromNode(s), ...(questionOf(s) ? [DT.el('span', 'inbox-review-question', questionOf(s))] : []), DT.el('span', null, decidedWithNews(s.review) ? decidedWord(s.review) : 'For review'), DT.el('span', 'inbox-review-team', teamOf(s))); // on a phone the uploader leads this line (the line under the name is cut beside the buttons); elsewhere it is the one under the name (#11456)
                    if (s.task) { const t = numbered(DT.link('', () => openItemRoute('tasks', s.review.team, String(s.task.id), `${s.review.team}#${s.task.id}`)), 'task', s.task.id, s.task.title, s.review.team); t.classList.add('inbox-review-task'); t.dataset.taskLink = String(s.task.id); metadata.append(t); } // the task a review is for opens in the Inbox, in place (#8917): with the item's own words, not under the goal where it read as a second goal (#9060)
                    return metadata;
                } }] : []), // no row has a question: no empty column
                ...(rows.some(s => s.agent_type) ? [{ key: 'cli', label: 'CLI', drop: oneLineNeeds ? 7 : 1, ...(oneLineNeeds ? { width: '6rem', dropAt: 36 } : {}), sort: true, sortValue: s => providerName(s.agent_type) || '', line: 2, cell: s => (s.agent_type ? DT.tag(providerName(s.agent_type)) : '') }] : []),
                ...(rows.some(dirOf) ? [{ key: 'folder', label: 'Folder', drop: 5, ...(oneLineNeeds ? { width: '10rem', dropAt: rows.some(blocksOf) ? 62 : 52 } : {}), sort: true, sortValue: s => dirOf(s) || '', line: cards ? 2 : 0, cell: s => dirOf(s) || '' }] : []), // the folder an agent works in tells two of one name apart (#7122)
                ...(isPhoneLayout() ? [] : serverColumns().map(c => (oneLineNeeds ? { ...c, width: '8rem', dropAt: 52 } : c))), // a phone card says the computer as a chip on its meta line (addComputerChip, #14623)
                ...(rows.every(s => s.autorun) ? [] : [{ key: 'team', label: 'Team', ...(oneLineNeeds ? { width: '13rem', dropAt: 36 } : { max: 26, drop: 7 }), sort: true, sortValue: s => teamOf(s), line: cards ? 1 : 0, cell: s => s.board_project ? teamLabelLink(identityKey(sessionServer(s), s.board_project), { full: teamOf(s), name: s.board_label || '' }) : teamOf(s) }]), // a run belongs to no team: with only runs there is no Team column
                ...(goal || rows.some(s => s.review) ? [{ key: 'goal', label: 'Goal', ...(oneLineNeeds ? { width: '10rem', dropAt: 36 } : { min: 16, share: 1, drop: 3 }), sort: true, sortValue: s => (goalOf(s) ? s.goal.title : '\uffff'), line: rows.some(isItem) ? 2 : 0, cell: s => {
                    if ((s.review || s.waitItem) && !oneLineNeeds) return ''; // a Waiting on an agent row has its goal and task as chips in its meta line (the mock)
                    if (!s.review) { if (!oneLineNeeds) return goalTaskLine(s, DT.link, go, goalTeamKey(s)) || ''; if (!goalOf(s)) return ''; const l = numbered(DT.link('', () => { const team = goalTeamKey(s), id = Number(s.goal.id); if (team && id) go({ view: 'inbox-goals', sub: 'goals', id: team, item: id }); }), 'goal', s.goal.id, s.goal.title); l.dataset.goalId = String(s.goal.id); return l; }
                    const cell = DT.el('span', 'inbox-review-goal');
                    if (goalOf(s)) { const l = numbered(DT.link('', () => go({ ...folderRoute, id: s.review.team, item: String(s.goal.id) })), 'goal', s.goal.id, s.goal.title); l.dataset.goalId = String(s.goal.id); l.dataset.goalLink = String(s.goal.id); cell.append(l); } else cell.append(DT.el('span', 'inbox-review-nogoal', NO_GOAL));
                    // one line, one goal (#9060): the task is not a second link under the goal (a task named like its goal read as two goals): it is in the tooltip, and the review's preview has it as a fact
                    cell.title = [goalOf(s) ? `Goal: ${s.goal.title}` : NO_GOAL, s.task ? `Task: ${s.task.title || `#${s.task.id}`}` : ''].filter(Boolean).join(' \u00b7 ');
                    return cell;
                } }] : []),
                ...(rows.some(blocksOf) ? [{ key: 'blocks', label: 'Blocks', ...(oneLineNeeds ? { width: '9rem', dropAt: 52 } : { width: 'content', max: 30, drop: 8 }), line: 2, cell: s => { const p = blocksOf(s); if (!p) return ''; const e = DT.el('span', /^Last task of goal/.test(p) ? 'inbox-blocks inbox-blocks-closes' : 'inbox-blocks', oneLineNeeds ? blocksShortOf(s) : p); e.title = p; return e; } }] : []), // a list of agents is one line a row: the short form fits its 9 rem, the whole sentence is the tooltip // what waits on the row (#11442)
                { key: 'waiting', label: 'Waiting', ...(oneLineNeeds ? { width: '9rem', dropAt: 36 } : { min: rows.some(isItem) ? 12 : 18 }), tone: 'tertiary', align: 'end', sort: true, sortValue: s => s.waiting_since || '', firstDir: 'desc', line: 1, cell: s => waitingCell(s, hoverRows() && rows.some(isItem), isAgentRow(s))}, // N7 (#17451): grey and short ("2 h"); the amber triangle only past the limit (a day), never colour alone
                { key: 'review', label: 'Actions', fixed: true, align: 'end', width: rows.some(s => s.goalDone) ? '17rem' : rows.some(s => s.proposal || s.review) ? '15rem' : '13.5rem', line: cards ? 3 : 1, cell: s => (!isItem(s) && s.agent_type && !s.review && !s.autorun ? promptCell(s, answerCell, moreMenu, needsName, isPhoneLayout()) : s.welcome ? welcomeActions(s.welcome) : hoverWrap(s, s.waitItem ? waitItemActions(s) : s.proposal ? proposalActions(s.proposal) : s.skillReview ? skillActions(s.skillReview) : s.goalDone ? goalDoneActions(s.goalDone) : s.review ? reviewActions(s.review) : s.autorun ? runActions(s.autorun) : s.operatorAsk ? askActions(s.operatorAsk) : '')) },
            ], sortBar: false, ...(oneLineNeeds ? { oneLine: true, resize: true } : {}), ...(oneLineNeeds ? { mail: s => ({ lead: { text: needsName(s), name: needsName(s) }, kindIcon: NF.kindIcon(s), title: needsName(s), medium: true, starred: !!(s.review && s.review.starred), team: teamOf(s), teamAlways: multipleServers() || manyTeams, nameTeam: true, snippetTip: true, computer: multipleServers() ? pagingServerLabel(serverOf(s)) : '', snippet: [blocksShortOf(s), askOf(s) || sessionStateInfo(s).label].filter(Boolean).join(' \u00b7 '), snippetTitle: [blocksOf(s), askOf(s) || sessionStateInfo(s).label].filter(Boolean).join(' \u00b7 '), state: askOf(s) || sessionStateInfo(s).label, time: DT.shortTime(s.waiting_since), unread: true, mark: 'attention', answers: promptFooter(s), ...(agentAskExtra(s) ? { extra: agentAskExtra(s) } : {}), actions: [] }) } : {}) }); // a phone's row is the mail row: the agent, then the ask on a second line, amber and bold (every row of Needs you is unanswered); a list with a review or a run keeps its own actions. One line a row (Goal #79) for a list of agents: the ask is the row's tooltip, a narrow list drops it, then the team, the folder and the CLI; a list with a review item or a failed run keeps its own folded rows
            if (showJoins) HJ.mountJoinRequests(wrap, needsFilters.q || queries.needs);
            const redesigned = useLedger ? newNeedsList(rows) : null; { const list = redesigned ? redesigned.el : table.el, show = rows.length || !grants.length; if (inPlace && list === inPlace.ledger) { if (show) { for (const c of [...wrap.childNodes]) if (c !== list) wrap.insertBefore(c, list); } else list.remove(); } else { inPlace?.ledger.remove(); if (show) wrap.append(list); } } needsTable = redesigned || table; document.querySelector('.inbox-fold-all')?.sync(); drawnNeedsKeys = new Set(rows.map(r => `${sessionServer(r)}:${r.session_id}`)); if (pruned && !redesigned) Toolbar.mountSelection((teamNeedsMount?.host || $('group-table-view'))?.querySelector('.gt-toolbar'), needsState.selected.size ? table.bar : null); /* the toolbar still holds the old bar, with the old count */
            if (!rows.length && openPages) wrap.append(DT.el('p', 'goals-note', paging?.error ? 'Review files could not be read.' : !reviewPages().length ? 'Waiting for a computer to connect.' : (paging?.loading || reviewPages().some(p => p.loading)) ? 'Loading review files…' : 'More review files are available.'));
            if (!reviewFilters() && (!needsFilters.kind || needsFilters.kind === 'review')) appendReviewPaging(wrap);
            if (!redesigned && inbox.groupReviews && rows.some(s => s.review)) wrap.append(DT.el('p', 'goals-note inbox-review-group-note', 'Counts describe the documents shown. More may appear as computers finish loading; additional documents are listed below when a producer has more than ten.'));
            if (isPhoneLayout() && !redesigned) { const bar = (teamNeedsMount?.host || $('group-table-view'))?.querySelector('.gt-toolbar'); Toolbar.mountSelection(bar, needsState.selected.size ? table.bar : null); bar?.querySelectorAll('.dt-select-toggle').forEach(b => b.remove()); if (bar && table.selectButton && rows.some(table.eligible)) (bar.querySelector('.list-bar-search-row') || bar).append(table.selectButton); } // the bar takes the toolbar's line while rows are selected; a Select button (44 px) is the visible way in, the long press the quick one (#17128, walk 49)
            if (hidden > 0) {
                const only = needsFilters.kind && !needsFilters.q && !needsFilters.team && !needsFilters.agent && !needsFilters.goal && !needsFilters.longer && !needsFilters.server;
                if (rows.some(r => !r.welcome)) { // some waiting rows remain: a line says how many the filters hide
                    const p = DT.el('p', 'goals-note inbox-filter-hidden', `${hidden} hidden by the ${only ? `${NF.KIND_LABEL[needsFilters.kind] || needsFilters.kind} filter` : 'filters'}. `);
                    p.append(DT.link('Show all', showAllNeeds));
                    wrap.prepend(p);
                } else { // only Getting started is left: the approved filtered result, the card with its icon, line and Show all, above those rows (#19919, MUST-8)
                    const card = DT.el('div', 'empty-state'), hint = DT.el('p', 'empty-state-hint'), go = DT.el('button', 'btn', 'Show all'); go.type = 'button'; go.addEventListener('click', showAllNeeds); hint.append(go);
                    card.append(DT.el('p', 'empty-state-line', `Nothing waiting on ${inbox.needsTab === 'agent' ? 'an agent' : 'you'} matches ${NF.sentence(emptyFilterNames())}`), ...(emptyFilterHint() ? [DT.el('p', 'empty-state-hint', emptyFilterHint())] : []), hint); wrap.prepend(card);
                    const chips = needsFilterChips(); if (listed.length && chips.length) { const row = DT.el('div', 'nl-phone-chips nl-filter-chips'); for (const f of chips) row.append(needsFilterChip(f)); wrap.prepend(row); } // With no listed items the banner owns these chips; do not duplicate them above the empty card (#23714).
                }
            }
            for (const g of needsOverflow()) {
                const p = DT.el('p', 'inbox-review-more', `${g.name}: ${g.more.length} more for review. `);
                for (const team of new Set(g.more.map(a => a.team))) p.append(DT.link(`Open ${keyLabel(team)} artifacts`, () => go(keyRoute('team', team, 'artifacts'))));
                wrap.append(p);
            }
            if (rows.some(r => (r.welcome && r.welcome.dismiss) || r.review || (r.operatorAsk && (r.operatorAsk.kind === 'ask' || r.operatorAsk.kind === 'agent')) || r.autorun) && (isPhoneLayout() || matchMedia('(pointer: coarse)').matches)) importOnce('./welcome_swipe.js').then(m => m.attachWelcomeSwipe(wrap)).catch(() => {}); // a touch screen, or a phone-sized window whatever its pointer says (#11765), swipes a row away (#11542); lazy
            return wrap; } };
}

onSigninChange(() => { if (document.body.getAttribute('data-nav-tab') === 'hub-inbox') renderInboxNav(true); }); // Claude's sign-in changed while Needs you is open: the notice comes or goes (#15093)
for (const q of [PHONE_QUERY, '(pointer: coarse)']) matchMedia(q).addEventListener('change', () => { if (document.body.getAttribute('data-nav-tab') === 'hub-inbox') renderInboxNav(true); }); // a window that becomes a phone's or a touch screen's (or stops being) draws Needs you's rows as that layout's (#15162; the pointer too, #22555)
registerGroupSource('hub-inbox', {
    holdRedraw: true, // not redrawn under a held pointer (#12636): a row answered elsewhere would move the one under the finger
    newCount: () => document.querySelector('.inbox-needs-results:not(.saved-files-wrap)') ? needsListSpec().rows.filter(r => !drawnNeedsKeys.has(`${sessionServer(r)}:${r.session_id}`)).length : undefined, // rows that arrived while a pointer rested on the list (#15339, walk 23 M9)
    // Artifacts owns its live rows and preview. Inventory revisions must not replace that component.
    signature: () => group === 'artifacts' ? '' : JSON.stringify([state.hub, state.servers, claudeSignedIn()]),
    toolbar: key => hubFrame(key) ? null : key === 'needs' ? inboxNeedsToolbar() : key === 'tasks' ? inboxTaskToolbar() : key === 'goals' ? inboxGoalsToolbar() : key === 'saved' ? inboxSavedToolbar() : key === 'activity' ? inboxActivityToolbar() : CH.CHAT_KEY.test(key) ? inboxChatsToolbar(key) : key === 'artifacts' ? IA.artifactsToolbar(() => renderFolderCounts()) : ({ search: { id: 'inbox-search', label: 'Search the Inbox' } }), // the page's toolbar line, the same shape for Needs you, Tasks and Saved (#7723)
    keys: () => GROUPS.map(g => g.key),
    redraw: () => renderInboxNav(true),
    table: key => {
        if (hubFrame(key)) return hubFrameTable(key);
        if (key === 'needs') return needsListSpec();
        if (key === 'tasks') {
            const rows = taskRows();
            const unfinished = taskReadState().pages.some(p => p.has_more || p.error);
            return { title: 'Tasks', note: isCloud() ? [personalInboxNotice('tasks'), ...taskReadState().pages.map(p => p.error && p.error.replace(/\.$/, '') + '.').filter(Boolean), taskReadState().failed && !taskReadState().pages.some(p => p.error) ? 'Some owned computers did not answer.' : '', taskReadState().capped ? 'Load more to see older matching tasks.' : ''].filter(Boolean).join(' ') : '', noun: ['task', 'tasks'], rows, empty: unfinished ? null : { line: queries.tasks || TF.isFiltered(taskFilters) || taskState !== 'all' ? 'No task matches the filters.' : (isCloud() && personalInboxNotice('tasks') || 'No tasks assigned to you.'), hint: queries.tasks || TF.isFiltered(taskFilters) || taskState !== 'all' ? undefined : "The tasks of your agents are in each team's Tasks tab." },
                signature: JSON.stringify([isCloud() ? personalInboxNotice('tasks') : '', taskReadState(), rows.map(t => [t.project, t.id, t.title, t.priority, t.status, t.board, t.updated_at, t.artifact_count, IR.isUnread('task', `${t.project}#${t.id}`, t.updated_at || t.created_at)])]), // the read state is part of what is drawn (#9687)
                node: () => {
                    const row = document.querySelector('#group-table-view .gt-toolbar');
                    const t = TV.tasksTable('mine', rows, { tweak: columns => columns.flatMap(c => c.key === 'team' ? [...serverColumns(), c] : [c]), ctx: { teamOf: t => teamLabel(t.project) }, reuse: { sig: t => JSON.stringify([t, teamLabel(t.project), DT.timeCell(t.updated_at || t.created_at).textContent, multipleServers()]) }, rowKey: t => `${t.project}#${t.id}`, // only my tasks: no who; the Team column because the group spans teams
                        open: t => { IR.markRead('task', `${t.project}#${t.id}`, t.updated_at || t.created_at); openItemRoute('tasks', t.project, t.id, `${t.project}#${t.id}`); }, unread: t => IR.isUnread('task', `${t.project}#${t.id}`, t.updated_at || t.created_at), state: inboxTasksState, mail: t => ({ unread: IR.isUnread('task', `${t.project}#${t.id}`, t.updated_at || t.created_at), lead: { icon: TASK_GLYPH[stateOf(t)] || 'pending', square: true, name: stateOf(t) }, title: t.title, team: teamLabel(t.project), snippet: stateOf(t), state: stateOf(t), time: DT.shortTime(t.updated_at || t.created_at), data: { taskId: String(t.id) } }),
                        ...(!isCloud() ? { selectable: { contextKey: 'inbox-tasks', actions: TB.inboxTaskActions(() => { inboxTasksState.selected.clear(); refreshTasks(); }), onChange: keys => row && Toolbar.mountSelection(row, keys.size ? t.bar : null) } } : {}) }); // the bar takes the toolbar's line while tasks are selected
                    if (row) { Toolbar.mountSelection(row, inboxTasksState.selected.size ? t.bar : null); row.querySelectorAll('.dt-select-toggle').forEach(b => b.remove()); if (isPhoneLayout() && t.selectButton) row.append(t.selectButton); }
                    const wrap = DT.el('div', 'inbox-tasks-list'); wrap.append(t.el);
                    for (const p of taskReadState().pages) {
                        if (!p.has_more && !p.error) continue;
                        const b = DT.el('button', 'btn btn-small', p.error ? 'Retry tasks' : 'Load more');
                        b.type = 'button'; b.dataset.taskMore = p.server; b.disabled = !!p.loading;
                        b.setAttribute('aria-label', `${p.error ? 'Retry tasks' : 'Load more tasks'} from ${pagingServerLabel(p.server)}`);
                        b.addEventListener('click', async () => {
                            const held = document.activeElement === b; b.disabled = true; await refreshTasks(p.server);
                            if (held) ([...document.querySelectorAll('[data-task-more]')].find(n => n.dataset.taskMore === p.server) || $('group-table-title'))?.focus({ preventScroll: true });
                        }); wrap.append(b);
                    }
                    return wrap;
                } };
        }
        if (CH.CHAT_KEY.test(key)) {
            return chatDayEmpty(key, CH.chatsSpec(key, { order: (rows, keyOf, sig) => heldOrder(key, rows, keyOf, sig), clearSearch: () => { const had = !!chatFiltersOf(key).q; chatFilters.set(key, { ...chatFiltersOf(key), q: '' }); if (had) chatCals.get(key)?.refresh(); queries[key] = ''; const input = $('inbox-search'); if (input && group === key) input.value = ''; if (nativeInbox()) CH.resetChatLists(key); renderInboxNav(true); }, selection: bar => Toolbar.mountSelection($('group-table-view')?.querySelector('.gt-toolbar'), bar), query: chatFiltersOf(key).q, params: CF.toParams(key, chatFiltersOf(key)), server: chatFiltersOf(key).server, redraw: () => refreshGroupTable('hub-inbox'), nav: () => renderInboxNav(true), open: openChat,
                after: () => { CH.loadChatCounts(() => renderInboxNav(true)); refreshGroupTable('hub-inbox'); } }));
        }
        if (key === 'goals') {
            const rows = goalRows();
            GoalDecisions.updateGoalTracker(rows);
            const waitingGoals = goalProposals().length, waitingNote0 = waitingGoals ? `${waitingGoals} goal${waitingGoals === 1 ? '' : 's'} an agent proposed ${waitingGoals === 1 ? 'is' : 'are'} waiting for your approval in Needs you.` : '';
            const waitingNote = [goalsUpdateNote(), waitingNote0, !goalFilters.state && doneGoalsCapped('all') ? 'Each computer shows up to 100 goals, oldest first. Newer goals may be missing when this limit is reached.' : '', goalFilters.state === 'done' && doneGoalsCapped() ? 'Each computer shows up to 100 finished goals, oldest first. Newer goals may be missing when this limit is reached.' : ''].filter(Boolean).join(' ');
            const hasDone = goals.some(g => String(g.state || '').toLowerCase() === 'done');
            const narrowed = GF.isFiltered({ ...goalFilters, state: goalFilters.state === 'active' ? '' : goalFilters.state }); // the list opens on Active (#16371): that chip alone is the default, not a narrowing
            const pendingGoals = goalInventoryPending() || (!!_goalsReading && !openAt && !goals.length);
            const others = goalOtherStates(), elsewhere = GW.otherStatesText(goalFilters.state, rows.length, others); // a search the State hides matches of says so (task #26570)
            const totalsNow = goalStateTotals(), hiddenN = !rows.length && !narrowed && !goalFilters.q && goalFilters.state && totalsNow ? GF.STATES.filter(k => k !== goalFilters.state).reduce((n, k) => n + (Number(totalsNow[k]) || 0), 0) : 0, stateHides = hiddenN > 0 && !pendingGoals; // the State pill alone empties the list while other states hold goals: the list says which state it shows and offers all of them (task #27950)
            const unanswered = goalsReadFailed() && !rows.length, emptyLine = pendingGoals ? 'Loading goals…' : goalsUpdateNote() || (unanswered ? 'A computer did not answer, so this list may be incomplete.' : (stateHides ? `No ${GF.STATE_LABEL[goalFilters.state].toLowerCase()} goals.` : '') || elsewhere || (narrowed ? 'No goal matches the search and filters.' : goalFilters.state === 'done' ? 'No finished goals.' : hasDone ? 'All goals are done.' : 'No open goals.'));
            return { title: 'Goals', noun: ['goal', 'goals'], count: `${plural(rows.length, 'goal')} · ${rows.filter(g => g.state === 'active').length} active` /* what the list shows, filters and team included (task #24522: it said 54 active, every computer's total, over 15 rows) */, rows, ...(waitingNote ? { note: waitingNote } : {}), empty: !goals.length && !hasDone && !pendingGoals && !unanswered && !goalsUpdateNote() && !narrowed && !stateHides ? null : { line: emptyLine, ...(stateHides && !unanswered ? { go: { action: 'inbox-empty-go', label: `Show all ${hiddenN}` } } : elsewhere && !pendingGoals && !unanswered ? { go: { action: 'inbox-empty-go', label: GW.otherStatesAction(others) } } : {}), hint: pendingGoals || unanswered || goalsUpdateNote() || elsewhere || stateHides ? undefined : waitingNote || (narrowed ? undefined : goalFilters.state === 'done' || hasDone ? undefined : "Press New goal to create one, or an Orchestrator can propose one too.") },
                signature: JSON.stringify([pendingGoals, elsewhere, rows.length > 40 ? GoalDecisions.goalTrackerShape(rows) : rows.map(g => [g.board_id, g.id, g.title, g.outcome, g.state, g.updated_at, g.rollup])]),
                node: () => withOtherStates(elsewhere, others, GoalDecisions.goalTracker({ goals: rows, teamOf: goalTeam, newGoal: () => newGoalAction().click(),
                    openTeam: g => go(keyRoute('team', g.board_id, 'messages')),
                    questions: g => operatorAsks().filter(a => identityKey(a.server, a.board) === g.board_id && Number(a.goal_id) === g.id),
                    openQuestion: a => a.answered ? importOnce('./activity_dialog.js').then(m => m.openThread({ ...a, team: identityKey(a.server, a.board), item_id: a.id }, { openBoard: x => go(keyRoute('team', x.team, 'messages', Number(x.item_id))), openTask: x => openItemRoute('tasks', x.team, Number(x.task_id), `${x.team}#${x.task_id}`) })) : openAskDialog(a, undefined, askRunners),
                    dismissQuestion: a => importOnce('./ask_ignore.js').then(m => m.ignoreAsk(a, a.asker)).catch(e => showToast(e.message, true)),
                    openGoal: (g, tab) => { goalArtifactIntent = { team: g.board_id, id: g.id, tab }; goalOpener = { team: g.board_id, id: g.id }; goalScroll = $('group-table-view')?.scrollTop || 0; note(folderRoute); go({ ...folderRoute, id: g.board_id, item: g.id }); },
                    openFile: (g, item, opener, files) => { goalArtifactIntent = { team: g.board_id, id: g.id, tab: 'artifacts', item, files }; goalOpener = { team: g.board_id, id: g.id }; goalScroll = $('group-table-view')?.scrollTop || 0; note(folderRoute); go({ ...folderRoute, id: g.board_id, item: g.id }); },
                    closeGoal: g => { closeAfterOpen = { team: g.board_id, id: g.id }; go({ ...folderRoute, id: g.board_id, item: g.id }); },
                })) };
        }
        if (key === 'artifacts') return IA.artifactsSpec();
        if (key === 'activity' && !AC) return loadingActivity();
        if (key === 'activity') return activityDayEmpty(AC.spec(activityFilters, { file: (r, current = () => true) => ['approve', 'changes', 'deny'].includes(r.action) ? importOnce('./activity_file_dialog.js').then(m => current() && m.openFileDecision(r, { openFile: (r => importOnce('./artifact_viewer.js').then(m => current() && m.openArtifactViewer(r.version || r.item_id, { server: splitKey(r.team).server, filename: r.title || 'file', board: splitKey(r.team).name }))) })) : (r => importOnce('./artifact_viewer.js').then(m => current() && m.openArtifactViewer(r.version || r.item_id, { server: splitKey(r.team).server, filename: r.title || 'file', board: splitKey(r.team).name })))(r), viewer: r => importOnce('./artifact_viewer.js').then(m => m.openArtifactViewer(r.version || r.item_id, { server: splitKey(r.team).server, filename: r.title || 'file', board: splitKey(r.team).name })), board: x => go(keyRoute('team', x.team, 'messages', Number(x.item_id))), taskOf: x => openItemRoute('tasks', x.team, Number(x.task_id), `${x.team}#${x.task_id}`), goal: r => go({ ...folderRoute, id: r.team, item: Number(r.item_id) }), question: r => (r.action === 'answer' || r.action === 'dismiss') ? importOnce('./activity_dialog.js').then(m => m.openThread(r, { openBoard: x => go(keyRoute('team', x.team, 'messages', Number(x.item_id))), openTask: x => openItemRoute('tasks', x.team, Number(x.task_id), `${x.team}#${x.task_id}`) })) : go(keyRoute('team', r.team, 'messages', Number(r.item_id))), task: r => openItemRoute('tasks', r.team, Number(r.item_id), `${r.team}#${r.item_id}`), agent: r => { const live = (state.liveSessions || []).find(s => s.name === r.item_id || s.session_id === r.item_id); if (live) openInAgents(live); else showToast('This agent is no longer available.'); }, message: async r => { if (r.action.startsWith('saved_')) { await saved.loadSaved(); const id = `${LOCAL_SERVER}:${r.item_id}`; if (saved.findSavedItem(id)) openSavedPage(id); else showToast('This saved message is no longer available.'); } else go(keyRoute('team', r.team, 'messages', Number(r.item_id))); }, chat: r => openChat({ session_id: r.item_id, server: LOCAL_SERVER, ...(r.item_id.startsWith('board:') ? { type: 'group', title: r.item_id.slice(6) } : {}) }), job: (r, target) => go(runRoute({ kind: 'job', parentId: target.jobId, runId: target.runId })), workflow: async r => { try { const { requestJson } = await importOnce('./request_json.js'); const run = await requestJson('GET', `/api/workflows/runs/${Number(r.item_id)}`); const id = Number(run.workflow_id); if (!Number.isSafeInteger(id) || id < 1) throw new Error('This workflow run has no available workflow.'); go({ view: 'automations', folder: 'workflows', id, run: Number(r.item_id) }); } catch (e) { showToast(e.message || 'This workflow run is no longer available.'); } } }, { grouped: inbox.activityGroupMode !== 'none', byTask: inbox.activityGroupMode === 'task', tasks: taskHeads, taskSignature: JSON.stringify([inbox.activityGroupMode, taskOpenState, [...storyOpenState]]) }));
        if (key === 'saved') return savedListSpec();
        return null;
    },
    lead: () => { if (isPhoneBar()) return { none: true }; const here = navCurrent(), sections = folderSections(); return { signature: JSON.stringify([here, sections.map(sec => [sec.title, sec.items.map(i => i.key)])]), node: () => VL.build({ id: 'inbox-folders-page', label: 'Inbox views', sections, current: here, onPick: pickFolder, drawer: true, tabs: true }) }; }, // a phone: the folders are one select on top of the table
    isEmpty: () => false, // the tab opens its group's table itself (showInbox)
    showList: () => { closePage(false); window.switchNavTab?.('hub-inbox'); },
    empty: () => { closePage(false); window.switchNavTab?.('hub-inbox'); },
});

/** Which group is on screen: the search box is named for it and holds its text, and Display options (Saved's Filters and Sort) is there for Saved only. */
function setGroup(key, { auto = false } = {}) {
    if (!groupMeta(key)) key = 'needs';
    const was = group;
    if (was === 'needs' && key !== 'needs') forgetNeedsFocus(); // a later Needs you is a fresh open: no old row takes the keyboard (#12319)
    if (was && was !== key && (queries[was] || '') && !hubFrame(was)) filterInbox(''); // the sidebar's search is for the list on screen: it does not follow the person to another folder or wait for their next visit, hiding a real item with no word of why (#17020, walk 46)
    group = key;
    if (was !== key) heldOrders.delete(key); // a visit starts in the fresh order (tasks #26993, #27056)
    liveGoals();
    if (key === 'tasks' && nativeTasks()) refreshTasks();
    if (key === 'saved' && !hubFrame(key)) { saved.loadSaved(); activateSavedReviews(); }
    if (key === 'activity' && was !== 'activity') { if (AC) AC.refresh(() => renderInboxNav(true)); else ensureActivity(); } // the record is read when its folder is picked (#12070)
    if (!auto) { _autoFrom = ''; browserLocal.set(GROUP_KEY, key); } // a folder the person chose is the remembered one; Needs you opened for them (auto) is not (#10212)
    const input = $('inbox-search'), g = groupMeta(key);
    if (input) {
        const text = key === 'saved' ? (saved.savedView().query || queries.saved) : (queries[key] || '');
        if (input.placeholder !== (g.short || g.search)) input.placeholder = g.short || g.search;
        if (input.getAttribute('aria-label') !== g.search) input.setAttribute('aria-label', g.search); // the name stays whole whatever the placeholder says (a placeholder as short as the box's default no longer skips it)
        if (input.value !== text) input.value = text;
        const hubPage = !!hubFrame(key); input.disabled = hubPage; setHidden(input.closest('.sidebar-search'), hubPage || (!!g && isPhoneLayout())); importOnce('./phone_bar.js').then(m => m.repaintPhoneBarSearch()); // a Hub page has its own search, so this box is not shown above it (#11838); on a desktop the sidebar's box is back for the Inbox's own tabs and shares each tab's search with the page's box (#15912, the Operator: 'We lost the search in our sidebar for the inbox'); a phone has the page's box alone and its top bar drops its field (#11859)
    }
    const btn = document.querySelector('.sidebar-pane[data-pane="hub-inbox"] [data-display-button]');
    if (btn) { setHidden(btn, key !== 'saved' || !!hubFrame(key)); syncDisplayPanels(); }
    const rail = $('sidebar-rail-search');
    if (rail && document.body.getAttribute('data-nav-tab') === 'hub-inbox') { rail.title = g.search; rail.setAttribute('aria-label', g.search); }
    if (was !== key) renderInboxNav(true);
}

let personalSourceKey = '';
savedInventory?.watchSavedInventory();
document.addEventListener('coral:servers-updated', () => {
    if (!isCloud()) return;
    const key = JSON.stringify([hubFrame('saved'), state.serversKnown, state.serversFresh, personalInboxSources().map(s => [s.id, s.owner, s.shared, s.status, s.effective_mode, s.coral_version, s.version, s.label])]);
    if (key === personalSourceKey) return;
    personalSourceKey = key;
    tasks = tasks.filter(t => personalInboxAllowed(t.server));
    saved.savedInventoryChanged();
    if (!document.getElementById('nav-tab-hub-inbox')?.classList.contains('active')) return;
    if (group === 'goals' && !goalInventoryPending()) refreshGoals(true);
    if (group === 'tasks' && nativeTasks()) refreshTasks();
    if (group === 'saved' && nativeSaved()) {
        if (page?.kind === 'saved' && hubFrame('saved')) closePage(false);
        setGroup('saved');
        if (!page && $('group-table-view')?.dataset.group === 'hub-inbox:saved') openGroupTable('hub-inbox', 'saved');
    }
    renderInboxNav(true);
});

// The table on screen names the group (its data-group), a page names its own: the search and Display options follow.
onViewShown(id => {
    if (itemMount && id !== 'inbox-view') closePage(false); // release the shared Board before another page takes it
    if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox') return;
    if (id === 'group-table-view') {
        const g = ($('group-table-view')?.dataset.group || '').split(':');
        if (g[0] === 'hub-inbox' && g[1] !== group) setGroup(g[1]); // a table that is already the group on screen sets nothing again (it would store Needs you, opened for the person, as the remembered folder, #10212)
        if (page) { const wasGoal = page.kind === 'goal'; goalMount?.dispose(); goalMount = null; page = null; if (wasGoal) refreshGoals(); /* a goal closed on its page leaves Needs you */ $('inbox-page').hidden = true; $('inbox-view')?.removeAttribute('data-phone-item'); renderInboxNav(true); }
    }
});

/** Words searched from elsewhere (the sidebar's Search all chats, #10263): they go into the group's box and the search runs as if typed. */
export function setInboxSearch(value) {
    const input = $('inbox-search');
    if (input) input.value = String(value || '');
    filterInbox(value);
}

/** The search box was typed in: it narrows the group on screen (Saved's is the server's search). */
export function filterInbox(value) {
    const text = String(value || '').trim();
    if (hubFrame(group)) return; // a Hub page has its own search
    if (group === 'saved') { queries.saved = text; saved.setSavedQuery(text); return; }
    if (group === 'artifacts') { IA.setArtifactSearch(text); return; } // the folder's own search box shows the same text
    queries[group] = CH.CHAT_KEY.test(group) || group === 'tasks' ? text : text.toLowerCase();
    if (group === 'tasks') { inboxTasksState.selected.clear(); taskFilters = { ...taskFilters, q: text }; refreshTasks(); } // a chat search goes to the server as typed
    if (CH.CHAT_KEY.test(group)) { const was = chatFiltersOf(group).q; chatFilters.set(group, { ...chatFiltersOf(group), q: text }); if (was !== text) chatCals.get(group)?.refresh(); if (nativeInbox()) CH.resetChatLists(group); } // the Calendar's dots follow the search typed here too (task #26023) // the sidebar's box and the page's share the one search (#8603); on a Hub it is sent on Enter, one read of each online computer every time
    if (group === 'needs') { needsFilters = { ...needsFilters, q: text }; persistNeedsFilters(); } // the sidebar's box and the page's share the one search (#8604)
    if (group === 'activity') { const was = activityFilters.q; activityFilters = { ...activityFilters, q: text }; AF.saveFilters(activityFilters); if (was !== text) activityCal?.refresh(); } // the sidebar's box and the page's share the one search (#12070); the dots follow it (task #26023)
    if (group === 'goals') { goalFilters = { ...goalFilters, q: text }; GF.saveFilters(goalFilters); } // the sidebar's box and the page's share the one search (#8596)
    if (group === 'goals') noteWorkSearch(group, text);
    renderInboxNav(true);
}

// ── Saved message page ──────────────────────


/* Task #27058: an open saved message has a history entry of its own (the same address, marked in its state), so the browser's or a phone's Back closes it and lands on Saved, not on the
 * page before Saved. nav.js shows nothing for an entry whose address is the one on screen; this module answers it. Every way back (Esc, the arrows, Reopen, Remove) goes the same way, and
 * Saved shown again puts back the place noted when the row was opened: agents posting while the message is open draw the list again behind the page. */
const SAVED_ENTRY = 'coralSavedItem';
// Saved again, with the keyboard on the row's own button (a saved row takes focus too, and back_place.js gives it to a row that does)
function showSaved(id) { openInboxGroup('saved'); $('group-table-view')?.querySelector(`.sl-row[data-key="msg:${CSS.escape(id)}"] .ir-name, tr[data-key="msg:${CSS.escape(id)}"] .dt-primary`)?.focus({ preventScroll: true }); }
function backToSaved() { if (history.state?.[SAVED_ENTRY]) history.back(); else showSaved(page.id); }
// Back or Forward: only while the Inbox is shown, so a Back among a team's tabs leaves a saved message held behind them as it is (task #27100). Onto Saved's own entry the
// message closes; onto the message's entry it is shown again, after the router has drawn the folder (a tab round trip or Open had put it away, and that Back seemed to do nothing).
// The tab is read once nav.js has answered the entry (task #27171): from the board or a chat Open went to, the router draws the Inbox's Saved first, and only then is the message put back.
let savedPop = 0;
window.addEventListener('popstate', () => {
    const seq = ++savedPop, want = history.state?.[SAVED_ENTRY], at = location.pathname + location.search;
    const moved = () => location.pathname + location.search !== at; // the person went on from this entry (a tab, a link): this Back is done, whatever comes later is theirs
    const settle = () => {
        if (seq !== savedPop || moved() || document.body.getAttribute('data-nav-tab') !== 'hub-inbox') return;
        if (!want) { if (page?.kind === 'saved') showSaved(page.id); return; }
        requestAnimationFrame(() => {
            if (seq !== savedPop || moved() || document.body.getAttribute('data-nav-tab') !== 'hub-inbox' || history.state?.[SAVED_ENTRY] !== want) return;
            if ($('group-table-view')?.dataset.group !== 'hub-inbox:saved') { setGroup('saved'); openGroupTable('hub-inbox', 'saved'); } // the folder behind it is Saved again, not the Chats an agent message's Open drew (task #27171)
            if (!(page?.kind === 'saved' && page.id === want)) openSavedPage(want);
        });
    };
    // A turn later nav.js has read the entry: the same place is this module's alone (no route change comes). A new place is drawn before a 'coral:route-changed' (one can come
    // earlier, still on the old tab), and settling again then puts the message back over the folder the router drew (the check above makes a repeat do nothing)
    const drawn = () => { if (seq !== savedPop || moved()) { document.removeEventListener('coral:route-changed', drawn); return; } /* a tab tapped after Back to Agents is not this Back (UI Accessibility on 5340c46d42: it closed the held message) */ if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox') return; document.removeEventListener('coral:route-changed', drawn); settle(); };
    document.addEventListener('coral:route-changed', drawn); setTimeout(() => document.removeEventListener('coral:route-changed', drawn), 5000);
    setTimeout(settle);
});
function openSavedPage(id) {
    const it = saved.findSavedItem(id);
    if (!it) return;
    const f = saved.savedItemFacts(it);
    const table = $('group-table-view'), opener = table?.querySelector(`.sl-row[data-key="msg:${CSS.escape(id)}"], tr[data-key="msg:${CSS.escape(id)}"]`);
    if (opener && table.dataset.group === 'hub-inbox:saved') noteBack('group:hub-inbox:saved', opener); // the list's place, put back when Saved is shown again
    page = { kind: 'saved', id };
    const host = openPageShell('Saved', 'saved');
    host.dataset.saved = id;
    host.append(el('h2', 'wf-item-title', f.title));
    host.append(el('p', 'item-meta', [f.said ? `Said ${f.said}` : '', `Saved ${f.saved}`, f.state, f.serverName].filter(Boolean).join(' · ')));
    const snippetEl = el('p', 'inbox-saved-snippet', f.snippet || '(no text)'); // the snippet gives way to the whole text once it has come (#7660)
    host.append(snippetEl);
    if ((f.gone || f.noopen) && f.why) host.append(Object.assign(el('p', 'inbox-saved-why', f.why), {}));
    const bar = el('div', 'item-bar inbox-saved-actions');
    const x = f.gone ? null : savedExpandFor(it, f.which, { auto: true, onText: has => { snippetEl.hidden = has; } }); // the shared component, in its read-at-once mode: the whole text is in the page, no button
    if (x && !x.root.hidden) host.append(x.region);
    if (f.done && !f.gone && savedRouteOpen('done')) {
        const reopen = el('button', 'btn btn-small', 'Reopen'); reopen.type = 'button'; reopen.setAttribute('aria-label', `Reopen, move back to Open: ${f.which}`);
        reopen.addEventListener('click', async () => { const now = saved.findSavedItem(id); if (now && await saved.savedSetDone(now, false)) { sayLive('Moved back to Open'); backToSaved(); } });
        bar.append(reopen);
    }
    if (savedRouteOpen('remove')) {
        const wrap = moreMenu([{ label: 'Remove from saved', danger: true, run: async () => { if (await saved.savedRemove(it)) { sayLive('Removed from saved'); backToSaved(); } } }], f.which, { menu: true, look: 'dots' });
        wrap.classList.add('wf-more');
        const toggle = wrap.querySelector('button'), menu = wrap.querySelector('[role=menu]');
        toggle.classList.remove('btn-quiet');
        menu.classList.add('wf-more-menu'); menu.id = 'inbox-saved-more'; toggle.setAttribute('aria-controls', menu.id);
        bar.append(wrap);
    }
    const open = el('button', 'btn btn-small btn-primary', f.open.text);
    open.type = 'button'; open.setAttribute('aria-label', f.open.name);
    open.dataset.savedServer = it.server; open.dataset.savedRef = it.ref;
    if (f.gone || f.noopen) { open.disabled = true; open.title = f.why; } else open.addEventListener('click', () => saved.savedOpen(it));
    bar.append(open);
    host.append(bar);
    setGroup('saved');
    const here = location.pathname + location.search; // after setGroup: the address is Saved's by now (an Activity row opens a saved message too)
    if (history.state?.[SAVED_ENTRY]) history.replaceState({ ...history.state, [SAVED_ENTRY]: id }, '', here); else history.pushState({ ...history.state, prev: here, [SAVED_ENTRY]: id }, '', here);
    focusTitle(host);
}

/** A page was opened: the keyboard and a screen reader start at its heading, not on the body. */
function focusTitle(host) { foldWayBack(host, '.inbox-phone-back', '.wf-item-title'); const h = host.querySelector('.wf-item-title'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } }

/** Back from a page: the focus goes to the row it came from in the table (a phone's list is that table too), else to the table's title. */


function sayLive(text) { const live = $('inbox-live'); if (live) { const s = document.createElement('span'); s.textContent = text; live.replaceChildren(s); } }

/** Leave a page for its group's table (a phone's table has the folders' select on top). */
function closePage(openTable = true, focusBack = false) {
    const was = page, g = pageGroup();
    goalMount?.dispose(); goalMount = null;
    itemMount?.dispose(); itemMount = null;
    page = null;
    const host = $('inbox-page');
    if (host) { host.hidden = true; host.replaceChildren(); host.dataset.saved = ''; host.classList.remove('inbox-goal-page', 'inbox-item-page'); }
    $('inbox-view')?.removeAttribute('data-phone-item');
    renderInboxNav(true);
    if (openTable) openGroupTable('hub-inbox', g);
    if (focusBack) focusCameFrom(was);
}

// ── The tab ──────────────────────────────────────────────────────────────
let _mounted = false;
let _wasShown = false; // the Inbox tab is on screen: cleared when another tab is (below), so the next show is a reopen
let _asked = false; // a folder was named for the next show (rememberGroup): the reopen rule does not move it to Needs you
let _autoFrom = ''; // the folder that was open before Needs you was opened for the person (#10205): it is the remembered one, and comes back when nothing waits again
/** Mounts the Inbox's listeners and hooks, once. showInbox does it, and so does openInboxGroup: a caller that opens a folder without showing the tab first would otherwise get a table no live update redraws (#14452). */
function mountInbox() {
    if (_mounted) return;
    _mounted = true;
    window.addEventListener('kill', () => CH.chatsStopped(() => { renderInboxNav(true); if (group === 'chats-active') refreshGroupTable('hub-inbox'); }));
    new MutationObserver(() => { if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox') { dropBack('group:'); /* a folder opened later is a fresh open (task #27019) */ _wasShown = false; needsOrder = null; needsState.shown = null; if (needsFilters.kind) { needsFilters = { ...needsFilters, kind: '' }; persistNeedsFilters(); } } }).observe(document.body, { attributes: true, attributeFilter: ['data-nav-tab'] });
    $('inbox-view').addEventListener('click', () => quietFocus($('inbox-view')), true);
    document.addEventListener('click', e => { const t = e.target.closest?.('[data-task-id]'), table = $('group-table-view'); if (t && table?.contains(t) && t.closest('.ir-name, a[href]')) noteBack(`group:${table.dataset.group}`, t); }, true); // a task opened from a folder's row: Back or the arrow brings the reader to it, in place (task #26991)
    if (nativeInbox()) $('inbox-search')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (e.repeat) return; /* a held Enter is one search */ filterInbox(e.target.value); } }); // a chat search runs when it is asked for, not on each key (coral-hub's rate condition)
    onInboxHooks({ loading: needsCountLoading, extra: () => HJ.joinCount() + (liveAttention?.liveAttentionCount() || 0), goals: liveGoals, needs: () => { if ($('inbox-local')?.hidden) return; liveAttention?.refreshLiveAttentionOnRedraw(); renderInboxNav(); }, counts: () => { if (!$('inbox-local')?.hidden) renderInboxNav(); } });
    saved.onSavedRender(() => { if (!$('inbox-local')?.hidden) renderInboxNav(true); });
    saved.mountInboxSavedBar($('inbox-saved-bar'));
}
const pageMatchesRoute = () => {
    const r = currentRoute();
    return !!(page && r && r.view?.startsWith('inbox-') && r.id && r.id === page.project && (!r.item || String(r.item) === String(page.id)));
};
/** Called by switchNavTab('hub-inbox') (where the dashboard builds its own Inbox): the lists are read again and the group last on screen opens as a table (a phone shows the list). */
export async function showInbox({ folder = '', quiet = false, isCurrent = null } = {}) {
    if (isCurrent && !isCurrent()) return;
    if (folder !== keyOrNeeds(folder)) { if (currentRoute()?.item) quiet = true; folder = 'needs'; } // a task's own page (/inbox/tasks/<team>/<id>, from a goal or a pill) still opens over the Inbox; only the folder is gone (#22109)
    teamNeedsMount?.dispose();
    let auto = false; // Needs you was chosen for the person: it is not stored as the remembered folder
    mountInbox();
    $('inbox-local').hidden = false;
    if (folder && groupMeta(folder)) { if (!quiet || !pageMatchesRoute()) { closePage(false); page = null; $('inbox-page') && ($('inbox-page').hidden = true); } group = folder; } // a link to a folder: the folder, not the page that was open (quiet keeps an open item matching the current route, task #28448)
    else if (_asked) _autoFrom = ''; // the folder the person asked for stays
    else if (!_wasShown && !page && !nativeInbox()) { // a reopen: with something waiting for the person, Needs you first, not the folder last on screen (#10205); with nothing waiting again, the folder that was open before it
        if (countOf('needs') > 0) { if (group !== 'needs') { _autoFrom = group; group = 'needs'; auto = true; } else if (_autoFrom) auto = true; }
        else if (_autoFrom && group === 'needs') { group = _autoFrom; _autoFrom = ''; }
    }
    _wasShown = true; _asked = false;
    setGroup(group, { auto });
    renderInboxNav(true);
    const attentionFirst = isCloud() && group === 'needs';
    const secondaryCounts = () => {
        needsBootCountsReady = true;
        CH.loadChatCounts(() => renderInboxNav(true));
        liveGoals();
    };
    const counts = () => {
        IA.refreshArtifactCount(() => renderFolderCounts()); // independent artifact query: start beside attention reads, not after their answers (#21825)
        const attentionReads = [];
        if (!nativeInbox()) {
            refreshTasks(); refreshRuns(true);
            if (group === 'activity') { if (AC) AC.refresh(() => renderInboxNav(true)); else ensureActivity(); }
            if (!attentionFirst || group === 'saved') saved.loadSaved();
        }
        if (!nativeInbox() || nativeNeeds()) attentionReads.push(GR.refresh(true), refreshOperatorAsks(true), refreshReviews(true, { reuse: true }), refreshProposals(true));
        settleFirstCounts(attentionReads);
        holdFirstNeedsDraw(attentionReads.filter(Boolean));
        if (attentionFirst) {
            // Let attention rows paint before the remaining folder counts take the computer's six request lanes.
            Promise.allSettled(attentionReads).then(() => requestAnimationFrame(() => setTimeout(secondaryCounts, 0)));
        } else secondaryCounts();
    };
    // Opened on Artifacts (task #27259): its list paints first; the other folders' counts and Needs you's reads wait for its first rows (at most 1.5 s), as they took the main thread
    // and the request lanes for about a second before the list could draw.
    if (group === 'artifacts' && !page && !quiet) IA.whenListDrawn(1500).then(() => requestAnimationFrame(() => setTimeout(counts, 0)));
    else counts();
    if (quiet || (folder && state.currentSession && state.currentSession.type === 'history')) return; // a chat is on screen, or being opened (a saved message, a link to a chat): the Inbox is drawn under it, for the way back
    if (page) {
        if (isPhoneLayout()) $('inbox-view')?.setAttribute('data-phone-item', '');
        const route = routeForFolder(pageGroup());
        if (route && !currentRoute()?.view.startsWith('inbox-')) note({ ...route, id: page.project, ...(page.id ? { item: page.id } : {}) });
        if (page.kind === 'saved') { // a saved message held while another tab was used: Saved's address again, marked as the message's entry, so the first Back goes to that tab, not to an entry that looks the same (task #27171)
            const held = page.id; // read before noteFolder: its route change is heard at once, and a listener there may close the message
            noteFolder('saved');
            if (page?.kind === 'saved' && page.id === held && location.pathname === inboxFolderPath('saved') && history.state?.[SAVED_ENTRY] !== held) history.replaceState({ ...history.state, [SAVED_ENTRY]: held }, '', location.pathname + location.search);
        }
        return;
    } // the tab returns to its open item
    $('inbox-view')?.removeAttribute('data-phone-item');
    if (document.body.getAttribute('data-nav-tab') !== 'hub-inbox' || (isCurrent && !isCurrent())) return; // the module arrived after the person had moved on (a notification's click, a chosen agent, or an Inbox item route: task #28448): its table must not cover that
    noteFolder(group);
    openGroupTable('hub-inbox', group); // a phone too: the table has the folders' select on top
    putPlaceBack(`group:hub-inbox:${group}`, $('group-table-view')); // Back from a task opened in this folder: its place and the row's focus (task #26991)
    dropBack('group:'); // the other folders' places: the reader went on from those (task #27019)
    const came = folder && group === 'needs' && itemOpeners.get('needs'), tbl = $('group-table-view'); if (came && tbl) { itemOpeners.delete('needs'); putBack(tbl, came); } // Back from a goal opened off Needs you: the list's place and the row's focus (#11950, #11964); the note is spent once used, so a later fresh open of Needs you does not jump back to it (#12319)
    markReady('inboxListDrawn'); // window.__coralReady (#12124)
}

/** The group the Inbox opens on the next time it is shown, with nothing drawn (the Saved button names it before it switches to the tab, so the last group is not on screen first). */
export function rememberGroup(name) { if (groupMeta(name)) { group = name; _asked = true; browserLocal.set(GROUP_KEY, name); } } // a folder asked for by name (Saved, Back to Saved) is the one the next show opens on, with something waiting or not

// Direct folder opens on a legacy Hub bypass showInbox; share its initial-count barrier.
let firstCountsRead = null;
function settleFirstCounts(reads) {
    if (firstCountsReady || firstCountsRead) return;
    firstCountsRead = Promise.allSettled(reads).then(() => {
        firstCountsReady = true;
        updateInboxTab();
        if (group === 'needs') renderInboxNav();
        else renderFolderCounts();
    });
}
/** Open a named folder, including callers that bypass showInbox. `ifShown`: the caller switched to the Inbox in the same tap, so a module that arrives after the person has moved on (Agents, an agent's conversation, or a newer Inbox route) opens nothing over that, as showInbox does (tasks #27581, #28448). */
export async function openInboxGroup(name, ifShown) {
    if (ifShown && (document.body.getAttribute('data-nav-tab') !== 'hub-inbox' || (typeof ifShown === 'function' ? !ifShown() : state.inboxNavCurrent && !state.inboxNavCurrent()))) return false;
    name = keyOrNeeds(name);
    if (!groupMeta(name)) name = DEFAULT_GROUP;
    mountInbox(); // a caller that did not show the tab first still gets the live hooks (#14452)
    const firstReads = () => { if (!firstCountsReady && !firstCountsRead) settleFirstCounts(!nativeInbox() || nativeNeeds() ? [GR.refresh(true), refreshOperatorAsks(true), refreshReviews(true, { reuse: true }), refreshProposals(true)] : []); };
    if (name === 'artifacts') IA.whenListDrawn(1500).then(() => requestAnimationFrame(() => setTimeout(firstReads, 0))); else firstReads(); // Artifacts paints before Needs you's reads (task #27259)
    $('inbox-local') && ($('inbox-local').hidden = false);
    closePage(false);
    page = null;
    $('inbox-page') && ($('inbox-page').hidden = true);
    setGroup(name);
    _wasShown = true; // a folder is already open: a late first show must not replace the person's choice with Needs you (#21839)
    noteFolder(name);
    openGroupTable('hub-inbox', name);
    markReady('inboxListDrawn');
    const route = routeForFolder(name); if (route) note(route);
    if (name === 'goals') restoreGoalList();
    const opener = itemOpeners.get(name), table = $('group-table-view');
    if (opener && table) { itemOpeners.delete(name); putBack(table, opener); } // spent once used (#12319)
    else if (putPlaceBack(`group:hub-inbox:${name}`, table)) { /* Back from a task opened in this folder (task #26991) */ }
    else if (table) { table.scrollTop = 0; dropPlace(); } // A fresh folder starts at its top, not the previous folder's offset (#14532), nor a place keep_place.js would put back after (task #26848).
    dropBack('group:'); // the other folders' places: the reader went on from those (task #27019)
}

/** The list a person came back to is drawn (and redrawn) after the route, so its rows may not be there yet and a draw can put the scroll back to the top: for about a second keep its place and the row's focus where they were, until
 * the person scrolls, presses a key or clicks (#11964). */


function restoreGoalList() {
    const table = $('group-table-view');
    if (!table || !goalOpener) return;
    const tracker = table.querySelector('.goal-decision-tracker[aria-busy]');
    if (tracker) {
        const active = document.activeElement;
        tracker.addEventListener('coral:goals-built', () => { if (document.activeElement === active && tracker.isConnected) restoreGoalList(); }, { once: true });
        return;
    }
    table.querySelector(`.goal-decision-card[data-goal-key="${CSS.escape(JSON.stringify([goalOpener.team, goalOpener.id]))}"] .goal-decision-toggle`)?.focus({ preventScroll: true });
    table.scrollTop = goalScroll;
}

/** A link to a goal that looks done (#12172): the goals are read again, and the goal opens on its own page when it is still one item of Needs you; false when it is not (done since, hidden, no such goal). */
export async function openGoalDoneNeed(team, id) {
    await refreshGoals();
    const g = doneGoals(goals, goalTeamHere).find(x => goalTeamHere(x) === team && String(x.id) === String(id));
    if (!g) return false;
    openGoalDone(g);
    return true;
}

/** The Inbox owns its goal address and Back; the shared component owns the goal. */
let goalArtifactIntent = null;
export async function openInboxGoal(team, id) {
    closePage(false);
    await showInbox({ folder: 'goals', quiet: true });
    if (currentRoute()?.view !== 'inbox-goals' || currentRoute()?.id !== team || currentRoute()?.item !== id) return;
    page = { kind: 'goal', project: team, id };
    setGroup('goals');
    const host = $('inbox-page');
    host.hidden = false; host.classList.add('inbox-goal-page'); host.replaceChildren();
    showView('inbox-view');
    $('inbox-view')?.setAttribute('data-phone-item', '');
    host.append(VL.build({ id: 'inbox-goal-folders', label: 'Inbox views', sections: folderSections(), current: 'goals', onPick: pickFolder, drawer: true }));
    const view = el('div', 'goals-page goals-table-page goals-open');
    const body = el('div', 'goals-body'); view.append(body); host.append(view);
    const before = String(history.state?.prev || '');
    const intent = goalArtifactIntent?.team === team && goalArtifactIntent?.id === id ? goalArtifactIntent : null; goalArtifactIntent = null;
    goalMount = mountGoal(body, { team, id, status: sayLive, initialTab: intent?.tab, initialArtifact: intent?.item, initialFiles: intent?.files, initialComments: goals.find(g => g.board_id === team && g.id === id)?.comments_open,
        teamLink: build(keyRoute('team', team, 'goals', id)), focusOnOpen: false, backLabel: backLabelFor('goal', before, openedFrom()),
        onTask: (task, g) => go({ view: 'inbox-tasks', sub: 'tasks', id: team, item: task.id }, { from: g && g.title }), // a task of the goal opens in the Inbox, never on the team page (#8861); its Back says the goal
        back: () => { if (backIs(folderRoute) || cameFromInbox()) history.back(); else go(folderRoute); }, // to the Inbox screen it was opened from (a task's Goal line), else the folder
    });
    renderInboxNav(true);
    const want = closeAfterOpen; closeAfterOpen = null; // Close goal on a "looks done" item: the Close dialog, set to Done, on the goal's own page (#11825)
    const g = want && String(want.team) === String(team) && String(want.id) === String(id) ? goals.find(x => x.board_id === want.team && String(x.id) === String(want.id)) : null;
    if (g) goalMount.openClose(g, 'done');
}


/** The screen before this one in the history is an Inbox address (the goal a task was opened from): Back goes there. */
const cameFromInbox = () => /^\/inbox(\/|$)/.test(String(history.state?.prev || ''));

/** Task and Board details share their team renderers, with an Inbox-owned address and way back. */
export async function openInboxItem(kind, team, id) {
    closePage(false);
    const key = kind === 'tasks' ? 'tasks' : BOARDS_FOLDER, route = routeForFolder(key);
    await showInbox({ folder: key, quiet: true });
    if (currentRoute()?.view !== route.view || currentRoute()?.id !== team || (kind === 'tasks' && currentRoute()?.item !== id)) return;
    page = { kind, project: team, id };
    setGroup(key);
    const host = $('inbox-page'); host.hidden = false; host.classList.add('inbox-item-page'); host.replaceChildren();
    showView('inbox-view'); $('inbox-view')?.setAttribute('data-phone-item', '');
    host.append(VL.build({ id: 'inbox-item-folders', label: 'Inbox views', sections: folderSections(), current: navCurrent(), onPick: pickFolder, drawer: true }));
    const body = el('div', 'inbox-item-body'); host.append(body);
    const before = String(history.state?.prev || '');
    itemMount = mountInboxItem(body, { kind, team, id, onChanged: refreshTasks, backLabel: kind === 'tasks' ? backLabelFor('task', before, openedFrom()) : '', back: () => { if (backIs(route) || cameFromInbox()) history.back(); else go(route); } }); // Back returns to the Inbox screen it was opened from (a goal, another task), else to the folder
    renderInboxNav(true);
}


/** An empty result that filters made: the filters of the list, and the Agent state of Waiting on an agent, count (the mock: "Nothing waiting on an agent matches Agent state: Asleep + Team: coral-hub", and Show all (4)). */
const tabTotals = {}; // how many each tab held the last time nothing was filtered: a search reaches the review source, so the rows left are not the count Show all brings back
const showAllLabel = () => { const n = tabTotals[inbox.needsTab]; return n === 0 ? (setFilterNames().length ? 'Clear filters' : 'Clear search') : n === undefined ? 'Show all' : `Show all (${n})`; }; // 'Show all (0)' promised nothing (task #23300)
let agentMoreShown = false; // set where Needs you draws its empty state: Show more there (task #28205)
const emptyFiltered = () => NF.isFiltered(needsFilters) || (inbox.needsTab === 'agent' && !!inbox.agentState);
const setFilterNames = () => [...(inbox.needsTab === 'agent' && inbox.agentState ? [`Agent state: ${AW.STATE_WORD[inbox.agentState]}`] : []), ...NF.chips(needsFilters).filter(c => c.key !== 'q').map(c => c.label)];
const emptyFilterNames = () => [...(needsFilters.q ? [`\u201c${needsFilters.q}\u201d`] : []), ...setFilterNames()].join(' + ') || 'the search and filters'; // the search as typed, quoted, not its chip ("Filtered by: lamp"), then the filters that are set (task #23300)
/** The filtered result's hint: only the filters that are set, by name (task #23300: a search alone was told to clear Team, Goal or Kind filters that were not on). None for a search alone: where its words ARE is said under the line (addEmptyElsewhere). */
const emptyFilterHint = () => { const set = setFilterNames(); return set.length ? `Clearing ${set.join(' and ')} shows the remaining waiting items.` : undefined; };
function showAllNeeds() { if (inbox.agentState) { pickAgentState(''); } needsFilters = NF.clean({ ...NF.EMPTY }); persistNeedsFilters(); queries.needs = ''; const input = $('inbox-search'); if (input && group === 'needs') input.value = ''; renderInboxNav(true); } // the filters off: the hint under the list and an empty result's button

registerActions({
    'inbox-empty-agents': () => window.switchNavTab?.('agents'), // the second button of Waiting on you's empty result (the mock: View Waiting on an agent, then Go to Agents)
    'inbox-empty-go': () => group === 'goals' ? showGoalsAllStates() : inbox.needsTab === 'agent' && reviewErrors().length ? Promise.resolve(refreshReviews(true)).catch(() => {}).then(() => renderInboxNav(true)) /* Waiting on an agent's failed read: Retry reads again (task #28185) */ : inbox.needsTab === 'agent' && agentMoreShown && !reviewErrors().length ? Promise.all(reviewPages().filter(p => p.has_more && !p.ownerOnly).map(p => Promise.resolve(loadMoreReviews(p.server)).catch(() => {}))).then(() => renderInboxNav(true)) /* an empty Waiting on an agent whose computers have more: Show more reads their next pages, where a file sent back for changes may be (task #28205) */ : NF.isFiltered(needsFilters) ? showAllNeeds() : activeNeedsTeam && inbox.needsTab !== 'agent' ? window.switchNavTab?.('agents') : inbox.needsTab === 'agent' ? setGroup('activity') : allNeeds().some(isAgentRow) ? setNeedsTab('agent') : window.switchNavTab?.('agents'), // the one button of Needs you's empty result: Show all while a filter hides things, else Go to Agents
    'inbox-saved-chip': el => { const t = textOf(el.dataset.tab); if (t) { saved.setSavedTab(t); sayLive(t === 'done' ? 'Showing the messages marked done' : 'Showing the open messages'); } },
    'inbox-phone-back': () => page?.kind === 'saved' ? backToSaved() : closePage(true, true),
    'inbox-back': () => { if (page?.kind === 'saved') return backToSaved(); const was = page, g = was ? 'saved' : group; closePage(false); openGroupTable('hub-inbox', g); focusCameFrom(was); }, // the link back to the group's table (on a phone too, as the shared back link did), with the focus on the row it came from
});
document.addEventListener('coral:reviews-settled', () => renderInboxNav(true)); // a read that ended with nothing new: the "Loading" it showed goes (#14841); nothing is read (#14906)
document.addEventListener('coral:asked-dismissed', () => renderInboxNav(true)); // a question asked before Coral restarted leaves the Needs you list (#10368)

document.addEventListener('coral:join-requests-changed', () => { updateInboxTab(); renderInboxNav(true); });
document.addEventListener('coral:saved-changed', () => { if (!isCloud()) saved.loadSaved().then(() => renderInboxNav(true), () => {}); }); // a message saved or taken off elsewhere (a chat, a board): the folder's count reads the list's totals, so they are read again now, not when Saved is next opened (task #23300, beta walk 1)

document.addEventListener('coral:question-read', () => { updateInboxTab(); needsState.shown = null; renderInboxNav(true); redrawLiveList(); }); // the team rows count only what is unseen (task #27631)

// Deferred read-state changes become visible when the document closes.
document.addEventListener('coral:artifact-viewer-closed', () => {
    if (!openingReadRedrawHeld) return;
    openingReadRedrawHeld = false;
    // Artifacts owns its paginated list and post-edit refresh. Only its folder
    // counts need flushing here; rebuilding it would discard its scroll/pane.
    if (group === 'artifacts') { renderFolderCounts(); return; }
    const before = document.activeElement, key = before?.closest('.nl-row')?.dataset.needsKey;
    renderInboxNav(true);
    if (key && !before.isConnected) {
        const row = document.querySelector(`.nl-row[data-needs-key="${CSS.escape(key)}"]`), cls = before.classList[0];
        (cls && row?.querySelector(`.${CSS.escape(cls)}`) || row)?.focus({ preventScroll: true });
    }
});
