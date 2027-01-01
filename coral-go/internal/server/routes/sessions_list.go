package routes

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/sessionstate"
	"github.com/subgentic/coral/internal/store"
)

// List returns all live agent sessions with enriched metadata.
// GET /api/sessions/live
func (h *SessionsHandler) List(w http.ResponseWriter, r *http.Request) {
	trace := newPhaseTrace("live-list")
	defer trace.finish()
	sessions, err := h.liveSessionRows(r, trace, false)
	var unavailable *listUnavailable
	switch {
	case errors.As(err, &unavailable):
		writeError(w, http.StatusServiceUnavailable, "agent_metadata_unavailable", unavailable.msg)
		return
	case err != nil:
		errInternalServer(w, err.Error())
		return
	}
	h.orderLiveRows(r.Context(), sessions)
	// An agent's token sees the roster of other boards' sessions, not what they work on (#5041), and nothing of the registered remote servers.
	owner, isAgent := VerifiedSession(r.Context())
	if isAgent {
		sessions = scopeRowsForAgent(sessions, owner.SessionID)
	}
	// The dashboard's own load asks for the compact shape (#13186); everyone else, Coral Hub included, gets every key as before.
	if r.URL.Query().Get("compact") == "1" {
		dropNullKeys(sessions)
	}
	// Polled by every open dashboard: an unchanged list is a 304 with no body (#3439).
	if snap := h.remoteSnapshot(); snap.Configured() {
		if isAgent {
			httputil.WriteJSONValidated(w, r, http.StatusOK, map[string]any{"sessions": mergeRemote(sessions, background.RemoteSnapshot{}), "servers": []any{}})
			return
		}
		httputil.WriteJSONValidated(w, r, http.StatusOK, map[string]any{
			"sessions": mergeRemote(sessions, snap), // each remote sorts its own rows
			"servers":  snap.Servers,
		})
		return
	}
	httputil.WriteJSONValidated(w, r, http.StatusOK, emptyIfNil(sessions))
}

// orderLiveRows puts the live list's rows in a stable order and gives each the time its place in the list was taken, "list_at"
// (#4943). The terminals list their sessions in no order that lasts (the pty backend's are a map's), and the dashboard shows the
// list in the order it is given, so an agent's place, and its team's (the earliest of its agents'), came from where discovery
// happened to put it, and a feed diff adds a new session last. The order is list_at, then the id; a restarted or resumed agent keeps
// the list_at of the session it replaces (store.ReplaceLiveSession), so it stays where it was, and a new agent or team comes last.
// Awake agents come first, then sleeping, then archived ones, as before. A row with no live record goes last in its kind. If the times cannot be read the rows stay as they were.
func (h *SessionsHandler) orderLiveRows(ctx context.Context, rows []map[string]any) {
	if h.ss == nil || len(rows) == 0 {
		return
	}
	at, err := h.ss.LiveListAt(ctx)
	if err != nil {
		return
	}
	id := func(row map[string]any) string { s, _ := row["session_id"].(string); return s }
	for _, row := range rows {
		if t, ok := at[id(row)]; ok {
			row["list_at"] = t
		}
	}
	// Awake agents first, then sleeping ones, then archived ones, as the list always had them; each kind by place.
	kind := func(row map[string]any) int {
		if archived, _ := row["archived"].(bool); archived {
			return 2
		}
		if sleeping, _ := row["sleeping"].(bool); sleeping {
			return 1
		}
		return 0
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if ki, kj := kind(rows[i]), kind(rows[j]); ki != kj {
			return ki < kj
		}
		ai, aok := at[id(rows[i])]
		aj, bok := at[id(rows[j])]
		if aok != bok {
			return aok
		}
		if ai != aj {
			return ai < aj
		}
		return id(rows[i]) < id(rows[j])
	})
	numberUnnamedDuplicates(rows, h.cfg.CoralRoot)
}

// addTeamHealth gives each row of a team its team's health check state, "team_health_on" (#4962): the on/off icon beside the team's
// info button reads it. The check's settings are the local dashboard's, so a request through Coral Hub gets no field (as the board
// settings GET leaves "health" out, #4176 rule 17) and the dashboard draws no icon there.
//
// The state must not flip with a failed read (#5119: the icon blinked): when the settings cannot be read for a tick (a busy database, a
// request that ended), the last state that was read stands, and with none yet the rows carry no field (the dashboard keeps what it has).
func (h *SessionsHandler) addTeamHealth(r *http.Request, rows []map[string]any) {
	if h.bs == nil || cloud.Tunneled(r) {
		return
	}
	var on map[string]bool
	for _, row := range rows {
		project, _ := row["board_project"].(string)
		if project == "" {
			continue
		}
		if on == nil {
			var err error
			if on, err = h.bs.HealthOnByProject(r.Context()); err != nil {
				var known bool
				if on, known = h.healthOn.last(); !known {
					return
				}
			} else {
				h.healthOn.set(on)
			}
		}
		v, stored := on[project]
		if !stored {
			v = board.DefaultHealthSettings().On
		}
		row["team_health_on"] = v
	}
}

// addTeamArchived marks each row of an archived team "team_archived": true (#21850), and every other row of a team false: the sidebar leaves an archived team and its agents out
// entirely (no team row, no agent rows, no Archived caption for them). A failed read marks nothing, so a team never disappears for a tick.
func (h *SessionsHandler) addTeamArchived(r *http.Request, rows []map[string]any) {
	if h.bs == nil {
		return
	}
	var archived map[string]string
	for _, row := range rows {
		project, _ := row["board_project"].(string)
		if project == "" {
			continue
		}
		if archived == nil {
			var err error
			if archived, err = h.bs.ArchivedBoards(r.Context()); err != nil {
				return
			}
		}
		_, ok := archived[project]
		row["team_archived"] = ok
	}
}

// healthOnMemo is the last health state read of every team (addTeamHealth).
type healthOnMemo struct {
	mu sync.Mutex
	m  map[string]bool // read only once stored: set replaces it
}

func (c *healthOnMemo) set(m map[string]bool) {
	c.mu.Lock()
	c.m = m
	c.mu.Unlock()
}

func (c *healthOnMemo) last() (map[string]bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.m, c.m != nil
}

// listUnavailable is a live list that can't be built right now: the agents' metadata could not be read.
type listUnavailable struct{ msg string }

func (e *listUnavailable) Error() string { return e.msg }

var (
	errListMetadata      = &listUnavailable{"Agent metadata is temporarily unavailable; try again."}
	errListSubscriptions = &listUnavailable{"Agent subscriptions are temporarily unavailable; try again."}
)

// liveSessionRows is the live list's rows, archived last: what /api/sessions/live and the /ws/coral feed both send
// (#4599: the feed had its own copy of this, which had drifted from the list's). A metadata read that fails is a
// listUnavailable; the list answers it 503, and the feed skips that tick. full enriches every row now (the feed:
// a tick's rows are compared with the last tick's, #4308, so they must not depend on background warming); without
// it a list of more than 8 agents leaves cold rows' log and transcript work to the background and marks them
// enrichment_pending (the HTTP list).
func (h *SessionsHandler) liveSessionRows(r *http.Request, trace *phaseTrace, full bool) ([]map[string]any, error) {
	trace.begin("terminal_discovery")
	agents, err := h.discoverAgents(r)
	if err != nil {
		return nil, err
	}
	trace.end("terminal_discovery", "agents", len(agents))

	ctx := r.Context()
	allLive, err := h.ss.GetAllLiveSessions(ctx)
	if err != nil {
		slog.Warn("failed to list live session metadata", "error", err)
		return nil, errListMetadata
	}
	h.sizeSessionCaches(len(allLive)) // room in the per-agent caches for the agents there are (task #29009)
	autoAcceptStates, err := h.ss.GetAutoAcceptStates(ctx)
	if err != nil {
		slog.Warn("failed to read auto-accept states", "error", err)
	}
	lv := newLiveIndex(allLive)
	if keep, kerr := h.ss.KeepFullAccessSessions(ctx); kerr != nil {
		slog.Warn("failed to read keep-full-access choices", "error", kerr)
	} else {
		for sid := range keep {
			if ex, ok := lv.extras[sid]; ok {
				ex.KeepFull = true
				lv.extras[sid] = ex
			}
		}
	}
	// A sleeping row can briefly outlive its terminal during shutdown. Use
	// the stored placeholder below instead of scanning that terminal's files.
	awakeAgents := agents[:0]
	for _, agent := range agents {
		if !lv.sleeping[agent.SessionID] {
			awakeAgents = append(awakeAgents, agent)
		}
	}
	agents = awakeAgents

	d, err := h.readListData(ctx, trace, agents, lv)
	if err != nil {
		return nil, err
	}
	trace.begin("db_live_session_extras")
	trace.endPool("db_live_session_extras", h.db)

	var sessions []map[string]any
	liveSIDs := make(map[string]bool) // track session IDs already in results
	// Keep the response path bounded for large teams: cold log enrichment is
	// warmed asynchronously and appears on the next sidebar refresh.
	largeList := !full && len(agents) > 8
	trace.begin("state_transcript_enrichment")
	for _, agent := range agents {
		entry := h.agentRow(trace, agent, lv, d, autoAcceptStates, largeList)
		if agent.SessionID != "" {
			liveSIDs[agent.SessionID] = true
		}
		sessions = append(sessions, entry)
	}
	trace.end("state_transcript_enrichment", "rows", len(sessions), "large_list", largeList)

	sessions = append(sessions, h.sleepingRows(allLive, liveSIDs, d.boardSubs, d)...)
	h.addBoardLabels(r.Context(), sessions)
	h.addSessionGoals(r.Context(), sessions)
	h.addWaitsOnThis(r, sessions)
	addPermissionFields(sessions, lv.extras) // the Operator's keep-Full-access choice and the effective mode (#14061, #14085), for Claude, Codex and agy, awake or asleep
	dropOwnerOnlyCodexFields(r, sessions)
	h.addTeamHealth(r, sessions)
	h.addTeamArchived(r, sessions)
	if off, err := h.ss.AutoSleepOffSessions(r.Context()); err == nil && len(off) > 0 { // the Operator's per-agent opt-out (#12111), for the menu's wording
		for _, row := range sessions {
			if sid, _ := row["session_id"].(string); off[sid] {
				row["auto_sleep_off"] = true
			}
		}
	}
	for _, row := range sessions { // a woken agent whose Coral token was not accepted says so on its card (#12291)
		if sid, _ := row["session_id"].(string); sid != "" {
			if s := tokenProblemOf(sid); s != "" {
				row["coral_token_problem"] = s
			}
		}
	}
	return archivedLast(sessions), nil
}

// liveExtra is what a live session's row adds from its stored metadata.
type liveExtra struct {
	Prompt         *string
	Model          *string
	Thinking       *string
	Observed       *string
	Capabilities   *string
	ContextWindow  int
	PermissionMode *string // the launch's effective permission mode as stored (#10253): the empty chat says how the agent acts from it
	Flags          *string // the stored launch flags: with the capabilities and the mode, what a relaunch would run with (#14051)
	KeepFull       bool    // the Operator's "keep Full access when this agent restarts" choice (#14061): a relaunch runs with Full access whatever the rest says
}

// liveIndex is the stored live sessions by session id: asleep, archived, launched when, the board (fallback for
// agents not yet subscribed: board name and display name) and the extra fields.
type liveIndex struct {
	sleeping, archived map[string]bool
	afterRestart       map[string]bool // asleep because Coral stopped (sleep reason coral_stopped, #10368)
	createdAt          map[string]string
	boardNames         map[string][2]string
	extras             map[string]liveExtra
	names              map[string]string // the stored agent name of each session: the name a send, an action or a chat read is checked against (#10813)
	launchPath         map[string]string // the stored launch path of each session ("pty": through the terminal backend; "tmux": the legacy direct tmux path)
}

// newLiveIndex indexes the authoritative snapshot of the live sessions (a second, ignored query failure used to
// erase team names and other identity metadata).
func newLiveIndex(allLive []store.LiveSession) liveIndex {
	lv := liveIndex{sleeping: map[string]bool{}, archived: map[string]bool{}, afterRestart: map[string]bool{}, createdAt: map[string]string{},
		boardNames: map[string][2]string{}, extras: map[string]liveExtra{}, launchPath: map[string]string{}, names: map[string]string{}}
	for _, session := range allLive {
		lv.sleeping[session.SessionID] = session.IsSleeping == 1
		lv.archived[session.SessionID] = session.IsArchived == 1
		lv.afterRestart[session.SessionID] = sleepReason(session) == store.SleepReasonCoralStopped
		lv.launchPath[session.SessionID] = ptr.Value(session.Backend)
		lv.names[session.SessionID] = session.AgentName
		// Launch times, used to bound how long after launch a stalled start is
		// reported. See agentNeverStarted.
		lv.createdAt[session.SessionID] = session.CreatedAt
		if session.BoardName != nil {
			lv.boardNames[session.SessionID] = [2]string{*session.BoardName, ptr.Value(session.DisplayName)}
		}
		lv.extras[session.SessionID] = liveExtra{
			Prompt: session.Prompt, Model: session.Model, Thinking: session.Thinking, Observed: session.ObservedModel, Capabilities: session.Capabilities, ContextWindow: session.ContextWindow, PermissionMode: session.PermissionMode, Flags: session.Flags,
		}
	}
	return lv
}

// listedName is the name a row carries: the stored agent name, which is what the target checks of a send and of every
// per-session action compare against. The terminal's own name is only the fallback for a session with no stored row: a
// terminal recovered after a restart is named from its folder (the home folder, not the team's), and a row that said so
// was refused as "session target mismatch" (#10813).
func listedName(stored, terminal string) string {
	if stored != "" {
		return stored
	}
	return terminal
}

// listData is the batch-read enrichment for the awake agents' rows (never nil maps).
type listData struct {
	displayNames, icons, nameColors, latestGoals map[string]string
	taskWorktrees                                map[string]string // a worker's own worktree's name by session (#21468)
	waitIgnored                                  map[string]string // {session id: the request the Operator hid from Needs you} (#11946)
	waitRemoved                                  map[string]string // {session id: the request the Operator removed from Needs you after hiding it} (#14266)
	goalAt                                       map[string]string // when each row's goal was written (#10123)
	gitState                                     map[string]*store.GitSnapshot
	fileCounts                                   map[string]int
	latestEvents                                 map[string][2]string
	started                                      map[string]bool // sessions whose CLI has reported any event, or whose scheduled run has finished: not "starting" (#6745)
	stateEvents                                  map[string][]store.AgentEvent
	tokenUsage                                   map[string]*store.TokenUsage
	latestTurnCtx                                map[string]int
	boardSubs                                    map[string]*board.Subscriber
	currentTasks                                 map[string]board.CurrentTask // the task each assignee is on, by board and assignee (#21685)
	waitingResource                              map[string]string            // lower-cased agent name -> the resource it waits in line for (#30712)
	unread                                       map[string]int
	settingsStamps                               map[string]time.Time // when each session's model or level was last set and taken, read once for the list (#28935); nil when it could not be read
}

// readListData runs the enrichment reads for agents. They don't depend on each other: they run concurrently, a few
// at a time, on the read pools (#3461). Run one after another they summed every connection wait, and under write
// load the live list's p95 reached ~1 s. Identities or subscriptions that can't be read are a listUnavailable; the
// rest are left empty.
func (h *SessionsHandler) readListData(ctx context.Context, trace *phaseTrace, agents []AgentInfo, lv liveIndex) (*listData, error) {
	sessionIDs := make([]string, 0, len(agents))
	sessionNames := make([]string, 0, len(agents))
	sessionAgents := make(map[string]string, len(agents))
	allSessionIDs := make([]string, 0, len(agents)) // every row's, sleeping ones too: each row's model chip reads its stamp
	for _, a := range agents {
		if a.SessionID != "" {
			allSessionIDs = append(allSessionIDs, a.SessionID)
		}
		if a.SessionID != "" && !lv.sleeping[a.SessionID] {
			sessionIDs = append(sessionIDs, a.SessionID)
			sessionNames = append(sessionNames, a.TmuxSession)
			sessionAgents[a.SessionID] = a.AgentName
		}
	}
	trace.begin("db_reads")
	var d listData
	var displayErr, subsErr, goalsErr, unreadErr error
	reads := []func(){
		func() { d.displayNames, displayErr = h.ss.GetDisplayNames(ctx, sessionIDs) },
		func() { d.icons, _ = h.ss.GetIcons(ctx, sessionIDs) },
		func() { d.nameColors, _ = h.ss.GetNameColors(ctx, sessionIDs) },
		func() { d.taskWorktrees, _ = h.ss.TaskWorktreeNames(ctx) },
		func() { d.waitIgnored, _ = h.ss.WaitIgnoredKeys(ctx) },
		func() { d.waitRemoved, _ = h.ss.WaitRemovedKeys(ctx) },
		func() { d.gitState, _ = h.gs.GetLiveGitState(ctx, sessionAgents) },
		func() { d.fileCounts, _ = h.ts.GetEditedFileCounts(ctx, sessionIDs) },
		func() { d.latestEvents, _ = h.ts.GetLatestEventTypes(ctx, sessionIDs) },
		func() {
			d.started, _ = h.ts.SessionsWithAnyEvent(ctx, sessionIDs)
			d.started = orEmpty(d.started)
			if h.schedStore != nil {
				if done, err := h.schedStore.SessionsOfFinishedRuns(ctx, sessionIDs); err == nil {
					for id := range done {
						d.started[id] = true
					}
				}
			}
		},
		func() { d.stateEvents, _ = h.ts.GetSessionStateEvents(ctx, sessionIDs) },
		func() {
			if st, err := h.ss.SessionSettingsStamps(ctx, allSessionIDs); err == nil {
				d.settingsStamps = st
			}
		},
		func() {
			var rows map[string]store.LatestGoal
			rows, goalsErr = h.ts.GetLatestGoalRows(ctx, sessionIDs)
			d.latestGoals, d.goalAt = make(map[string]string, len(rows)), make(map[string]string, len(rows))
			for id, g := range rows {
				d.latestGoals[id], d.goalAt[id] = g.Summary, g.At
			}
		},
	}
	if h.tokenStore != nil && len(sessionIDs) > 0 {
		reads = append(reads,
			func() { d.tokenUsage, _ = h.tokenStore.GetLatestUsageBySessionIDs(ctx, sessionIDs) },
			func() { d.latestTurnCtx, _ = h.tokenStore.GetLatestTurnContextBySessionIDs(ctx, sessionIDs) })
	}
	if h.bs != nil {
		reads = append(reads,
			func() { d.boardSubs, subsErr = h.bs.GetAllSubscriptions(ctx) },
			func() { d.unread, unreadErr = h.bs.GetUnreadCountsForSessions(ctx, sessionNames) },
			func() { d.currentTasks, _ = h.bs.CurrentTasks(ctx) }) // unreadable: no row says it is on a task
	}
	runBounded(listReadConcurrency, reads)
	trace.endPool("db_reads", h.db, "reads", len(reads))
	if displayErr != nil {
		slog.Warn("failed to read live session identities", "error", displayErr)
		return nil, errListMetadata
	}
	if subsErr != nil {
		slog.Warn("failed to get board subscriptions", "error", subsErr)
		return nil, errListSubscriptions
	}
	if goalsErr != nil {
		slog.Warn("failed to get latest goals", "error", goalsErr)
	}
	if unreadErr != nil {
		slog.Warn("failed to get board unread counts", "error", unreadErr)
	}
	d.icons = orEmpty(d.icons)
	d.gitState = orEmpty(d.gitState)
	d.fileCounts = orEmpty(d.fileCounts)
	d.latestEvents = orEmpty(d.latestEvents)
	d.started = orEmpty(d.started)
	d.stateEvents = orEmpty(d.stateEvents)
	d.tokenUsage = orEmpty(d.tokenUsage)
	d.latestTurnCtx = orEmpty(d.latestTurnCtx)
	d.latestGoals = orEmpty(d.latestGoals)
	d.goalAt = orEmpty(d.goalAt)
	d.boardSubs = orEmpty(d.boardSubs)
	d.unread = orEmpty(d.unread)
	d.currentTasks = orEmpty(d.currentTasks)
	d.waitingResource = h.waitingResources()
	return &d, nil
}

// orEmpty is m, or an empty map for nil.
func orEmpty[K comparable, V any](m map[K]V) map[K]V {
	if m == nil {
		return map[K]V{}
	}
	return m
}

// agentRow is one awake agent's row: its log status (left to the background for a cold row of a large list), its
// state from events and transcript, git, board, goal, identity, model, tokens and context.
func (h *SessionsHandler) agentRow(trace *phaseTrace, agent AgentInfo, lv liveIndex, d *listData, autoAcceptStates map[string]store.AutoAcceptState, largeList bool) map[string]any {
	agentStarted := time.Now()
	var logInfo map[string]any
	sleeping := lv.sleeping[agent.SessionID]
	logReady := true
	if sleeping {
		logInfo = getLogStatus("")
	} else if largeList {
		var ready, fresh bool
		logInfo, ready, fresh = h.readyLogStatus(agent.LogPath)
		if !fresh {
			h.warmLogStatus(agent.LogPath)
		}
		if !ready {
			logReady = false
			logInfo = getLogStatus("")
		}
	} else {
		logInfo = h.cachedLogStatus(agent.LogPath)
	}
	trace.agentDetail("log_status", agent.SessionID, time.Since(agentStarted))
	if largeList && !sleeping {
		h.warmTranscript(agent)
	}
	skipExpensive := sleeping || largeList && (!logReady || !h.transcriptReady(agent.SessionID))

	staleness := logInfo["staleness_seconds"]

	sid := agent.SessionID

	git := lookupGitState(d.gitState, sid, agent.AgentName)

	// Resolve changed file count (from Write/Edit tool events)
	fc := 0
	if sid != "" {
		if c, ok := d.fileCounts[sid]; ok {
			fc = c
		}
	}

	// Resolve latest event type for waiting/working detection
	var latestEv string
	if sid != "" {
		if ev, ok := d.latestEvents[sid]; ok {
			latestEv = ev[0]
		}
	}
	staleF, _ := staleness.(float64)
	notStarted := agentNeverStarted(agent.AgentType, latestEv, staleF, sessionAgeSeconds(lv.createdAt[sid]))
	// An agent with no first event that sits at its own input box is ready, not starting and not unstarted: the screen says so (#15952). Read only while one of the two notices would be on.
	startupReady := false
	if sid != "" && !lv.sleeping[sid] && !lv.archived[sid] && (notStarted || agentStarting(agent.AgentType, startedEv(latestEv, d.started[sid]), sessionAgeSeconds(lv.createdAt[sid]), false, false, false)) {
		if startupReady = h.startupReadyState(agent.TmuxSession, agent.AgentType, sid, largeList); startupReady {
			notStarted = false
		}
	}
	stateInput := SessionStateInput{StalenessSeconds: staleF, NotStarted: notStarted, Sleeping: lv.sleeping[sid], Archived: lv.archived[sid]}
	for _, ev := range d.stateEvents[sid] {
		stateInput.Events = append(stateInput.Events, ev.StateEvent())
	}
	transcriptStarted := time.Now()
	if !skipExpensive {
		h.applyTranscriptState(&stateInput, d.stateEvents[sid], agent.AgentType, agent.TmuxSession, sid, agent.WorkingDir)
	}
	trace.agentDetail("transcript_state", sid, time.Since(transcriptStarted))
	state := h.holdForAutoMode(sid, DeriveSessionState(stateInput), autoAcceptStates[sid], time.Now()) // a permission request that Claude's auto mode or Coral's Auto-accept may still decide is not yet something that waits for the Operator (#12694)
	// the funnel's agent steps (#7455): read only when the startup screen and sign-in were read too
	if !skipExpensive {
		funnelAgentStep(agent.AgentType, lv.createdAt[sid], staleness != nil, staleF, latestEv, stateInput, state)
	}

	// The goal line is the newest goal event (the goal generator or an
	// operator edit).
	summary := d.latestGoals[sid]

	// Board unread
	tmuxName := agent.TmuxSession
	boardSub := d.boardSubs[tmuxName]
	boardUnread := 0
	if boardSub != nil {
		boardUnread = d.unread[tmuxName]
	}

	branchVal, repoNameVal, worktreeVal := gitListFields(git)

	statusVal, summaryVal, displayVal, iconVal := listTextFields(logInfo, summary, d.displayNames, d.icons, sid)

	firstPrompt := h.jsonl.CachedFirstUserPrompt(sid)
	if !skipExpensive {
		promptStarted := time.Now()
		firstPrompt = h.jsonl.FirstUserPrompt(sid, agent.WorkingDir, agent.AgentType)
		trace.agentDetail("first_prompt", sid, time.Since(promptStarted))
	}
	var displayHint, displayHintAt any
	if !skipExpensive {
		displayHint, displayHintAt = h.displayActivityHint(agent.AgentType, agent.TmuxSession, sid, state, d.stateEvents[sid], time.Now())
	}
	// what a sleeping agent had open when it went away: {text, kind, at}, nil for any other (#10368)
	noticesPaused, noticesUntil, noticesWaiting, noticesHolding := noticeFields(agent.SessionID) // the hold on Coral's notices (#11387)
	askedBefore := askedBeforeRestart(d.stateEvents[sid], lv.sleeping[sid], lv.archived[sid], lv.afterRestart[sid])
	entry := map[string]any{
		"name":                  listedName(lv.names[sid], agent.AgentName),
		"agent_type":            agent.AgentType,
		"session_id":            sid,
		"tmux_session":          agent.TmuxSession,
		"terminal":              h.terminalOfAgent(lv.launchPath[sid]), // where it really runs: tmux agents survive a quit, pty agents end with Coral
		"status":                statusVal,
		"summary":               summaryVal,
		"summary_at":            ptr.NullIfEmpty(d.goalAt[sid]), // when the goal line was written: it is refreshed at most every 30 minutes (#10123)
		"staleness_seconds":     listStaleness(staleness),
		"created_at":            lv.createdAt[sid], // when this agent was started (a fixed time, so a row does not change between lists): the empty chat's "Waiting for the CLI to start" counts from it (#6058)
		"working_directory":     agent.WorkingDir,
		"current_directory":     h.currentDirectoryOf(agent.AgentType, sid, agent.WorkingDir), // where the agent is now, when that is another worktree of its repository (#11704)
		"display_name":          displayVal,
		"icon":                  iconVal,
		"name_color":            ptr.NullIfEmpty(d.nameColors[sid]),
		"branch":                branchVal,
		"repo_name":             repoNameVal,
		"git_state":             worktreeVal,
		"own_worktree":          ptr.NullIfEmpty(d.taskWorktrees[sid]), // task-N: the worker was started in its own worktree (#21468)
		"commit_short":          detachedCommit(git),
		"waiting_for_input":     state.NeedsInput,
		"notices_paused":        noticesPaused,
		"paused_until":          noticesUntil,
		"notices_waiting":       noticesWaiting,
		"notices_holding":       noticesHolding,
		"needs_login":           state.NeedsLogin,
		"awaiting_user":         state.AwaitingUser,
		"last_turn_failed":      state.LastTurnFailed,                                                             // its latest turn ended on an error, not with an answer (task #26727): false is said, so a row that heals never keeps an old true
		"last_error_words":      nilIf(!state.LastTurnFailed, sessionstate.ErrorClassWords(state.LastErrorClass)), // which error in plain words (task #26727), never the provider's text
		"last_turn_failed_at":   timeIf(state.LastTurnFailed, state.LastStop),
		"compacting":            state.Compacting, // Claude's PreCompact until the compaction is over (#19090)
		"not_started":           state.NotStarted,
		"starting":              agentStarting(agent.AgentType, startedEv(latestEv, d.started[sid]), sessionAgeSeconds(lv.createdAt[sid]), lv.sleeping[sid], lv.archived[sid], state.NotStarted || startupReady),
		"done":                  state.Done,
		"waiting_reason":        nilIf(!state.NeedsInput, state.WaitingReason),
		"waiting_summary":       waitingLineIf(state.NeedsInput, waitingSource(state.WaitingWants, state.WaitingSummary)),
		"waiting_since":         waitingSince(state), // when the request began, for "waiting 4 min" (#6981)
		"waiting_kind":          nilIf(!state.NeedsInput || state.WaitingKind == "", state.WaitingKind),
		"wait_ignored":          state.NeedsInput && d.waitIgnored[sid] != "" && d.waitIgnored[sid] == waitRequestKey(state), // the Operator hid this request (#11946)
		"wait_removed":          state.NeedsInput && d.waitRemoved[sid] != "" && d.waitRemoved[sid] == waitRequestKey(state), // and removed it from Needs you and its count: the agent still waits (#14266)
		"asked_before_restart":  askedBefore,
		"last_answer":           h.lastAnswerOf(agent.SessionID),                                                         // the prompt answered last, for a second screen's note (#10301)
		"pending_sends":         h.pendingSendsOf(agent.SessionID),                                                       // a person's messages typed into the agent that its transcript does not have yet, for a second screen (#10467)
		"held_messages":         h.heldMessagesOf(agent.SessionID, naming.SessionName(agent.AgentType, agent.SessionID)), // a person's chat messages queued behind the agent's question (#6627)
		"live_permission_mode":  h.liveMode(sid),
		"working":               state.Working,
		"stuck":                 state.Stuck,
		"changed_file_count":    fc,
		"commands":              map[string]string{"compress": "/compact", "clear": "/clear"},
		"board_project":         boardProject(d.boardSubs, lv.boardNames, tmuxName, sid),
		"board_job_title":       boardJobTitle(d.boardSubs, lv.boardNames, tmuxName, sid),
		"board_unread":          boardUnread,
		"skipped_send":          skippedSendField(tmuxName, boardUnread),         // the last automated send Coral did not type and why ({why, what, at, since}), null at none (#7727)
		"at_dialog":             h.dismissedDialogField(sid, d.waitIgnored[sid]), // {since, after_min, notify} while the same prompt has been on the agent's screen for two passes (#11437), null otherwise
		"board_is_orchestrator": boardSubscriberFlag(boardSub),
		"board_subscriber_id":   boardSubscriberID(boardSub),
		"board_task":            d.currentTaskOf(boardSub),
		"log_path":              agent.LogPath,
		"sleeping":              lv.sleeping[sid],
		"archived":              lv.archived[sid],
		"first_prompt":          firstPrompt,
		"last_message":          lastMessageRow(h, sid, agent.WorkingDir, agent.AgentType, skipExpensive, startedEv(latestEv, d.started[sid]) != ""), // {role, text, at} of the newest message, null at none (#11097)
		"enrichment_pending":    skipExpensive && !sleeping,
	}
	if !skipExpensive { // the rollout read is the expensive part: a first paint leaves the keys out, so a later row fills them and an earlier answer is not blanked (#14051)
		entry["codex_live_mode"], entry["codex_relaunch_narrows"] = h.codexModeFields(agent.AgentType, sid, agent.WorkingDir, lv.extras[sid])
	}
	if b := blockedField(sid, agent.AgentType, sleeping); b != nil {
		entry["blocked"] = b // only a row that is blocked has the key (#13486)
	} else if b := h.usageLimitBlocked(sid, agent.WorkingDir, agent.AgentType, sleeping, skipExpensive); b != nil {
		entry["blocked"] = b // a usage limit, with its vendor and when it resets (#20692)
	}
	if at, ok := ptymanager.LimitResumeAt(sid); ok && !sleeping {
		entry["limit_resume_at"] = at.UTC().Format(time.RFC3339) // only a row Coral will resume at its limit's reset has the key (#20691)
	}
	withDisplayActivityHint(entry, displayHint, displayHintAt)
	// Always present (false/""/null too): the dashboard merges entries, so
	// an omitted false would leave the AUTO chip on after it was turned off.
	for k, v := range autoAcceptFields(agent.AgentType, autoAcceptStates[sid]) {
		entry[k] = v
	}
	// Include prompt, model, and capabilities from live_sessions DB
	var observedModel *string
	if extra, ok := lv.extras[sid]; ok {
		observedModel = extra.Observed
		if extra.Prompt != nil {
			entry["prompt"] = *extra.Prompt
		}
		if extra.Model != nil && *extra.Model != "" {
			entry["model"] = *extra.Model
		}
		if extra.Thinking != nil && *extra.Thinking != "" {
			entry["thinking"] = *extra.Thinking // the level it was started with (#4969)
		}
		if extra.PermissionMode != nil && *extra.PermissionMode != "" {
			entry["permission_mode"] = *extra.PermissionMode // what the launch was given: never guessed, so a row with none says none (#10253)
		}
		addCapabilities(entry, extra.Capabilities)
	}
	h.addTranscriptModel(entry, sid, observedModel, d.settingsStamps)

	// Include token usage data if available
	if usage, ok := d.tokenUsage[sid]; ok {
		entry["token_input"] = usage.InputTokens
		entry["token_output"] = usage.OutputTokens
		entry["token_cache_read"] = usage.CacheReadTokens
		entry["token_cache_write"] = usage.CacheWriteTokens
		entry["token_cost_usd"] = usage.CostUSD
	}

	// Context window usage: latest turn's input_tokens / context_window.
	// Explicit nulls clear stale values in clients that spread-merge updates.
	var contextModel *string
	if extra, ok := lv.extras[sid]; ok {
		contextModel = extra.Model
	}
	turnContext := d.latestTurnCtx[sid]
	if turnContext > 0 && !skipExpensive && h.jsonl != nil {
		// A /compact or /clear after the newest model turn writes no usage of its own: the old number is not the context any more (#15055).
		if reset := h.jsonl.ContextReset(sid, agent.WorkingDir, agent.AgentType); reset.Reset {
			turnContext = reset.PostTokens // 0: unknown until the next turn
		}
	}
	addContextUsage(entry, contextModel, turnContext)
	return entry
}

// sleepingRows are placeholder rows for sleeping sessions without an active terminal (not already in liveSIDs).
func (h *SessionsHandler) sleepingRows(allLive []store.LiveSession, liveSIDs map[string]bool, boardSubs map[string]*board.Subscriber, d *listData) []map[string]any {
	var sessions []map[string]any
	var asleepIDs []string // the events of the ones that may have asked something when they went away (#10368)
	for _, ls := range allLive {
		if ls.IsSleeping == 1 && ls.IsArchived != 1 && !liveSIDs[ls.SessionID] {
			asleepIDs = append(asleepIDs, ls.SessionID)
		}
	}
	var asleepEvents map[string][]store.AgentEvent
	if len(asleepIDs) > 0 && h.ts != nil {
		asleepEvents, _ = h.ts.GetSessionStateEvents(context.Background(), asleepIDs)
	}
	// A rename is saved in the session's meta, not in the live row, which keeps the name the agent was launched with: an asleep or archived
	// row is named by the meta first, as an awake row is, or a renamed agent showed its old name until it woke (#10784).
	var sleepingIDs []string
	for _, ls := range allLive {
		if ls.IsSleeping == 1 && !liveSIDs[ls.SessionID] {
			sleepingIDs = append(sleepingIDs, ls.SessionID)
		}
	}
	renamed := map[string]string{}
	if len(sleepingIDs) > 0 {
		renamed, _ = h.ss.GetDisplayNames(context.Background(), sleepingIDs)
	}
	for _, ls := range allLive {
		if ls.IsSleeping != 1 || liveSIDs[ls.SessionID] {
			continue
		}
		bp, dn := "", ""
		if ls.BoardName != nil {
			bp = *ls.BoardName
		}
		if ls.DisplayName != nil {
			dn = *ls.DisplayName
		}
		if n := renamed[ls.SessionID]; n != "" {
			dn = n
		}
		boardSub := boardSubs[naming.SessionName(ls.AgentType, ls.SessionID)]
		if boardSub != nil {
			bp = boardSub.Project
		}
		entry := map[string]any{
			"name":                  ls.AgentName,
			"agent_type":            ls.AgentType,
			"session_id":            ls.SessionID,
			"tmux_session":          nil,
			"terminal":              h.terminalOfAgent(ptr.Value(ls.Backend)),
			"status":                "Sleeping",
			"summary":               nil,
			"summary_at":            nil,
			"staleness_seconds":     nil,
			"working_directory":     ls.WorkingDir,
			"display_name":          dn,
			"icon":                  ls.Icon,
			"name_color":            ls.NameColor,
			"branch":                nil,
			"waiting_for_input":     false,
			"awaiting_user":         false,
			"not_started":           false,
			"starting":              false,
			"done":                  false,
			"waiting_reason":        nil,
			"waiting_summary":       nil,
			"waiting_since":         nil,
			"waiting_kind":          nil,
			"asked_before_restart":  askedBeforeRestart(asleepEvents[ls.SessionID], true, ls.IsArchived == 1, sleepReason(ls) == store.SleepReasonCoralStopped),
			"working":               false,
			"stuck":                 false,
			"changed_file_count":    0,
			"commands":              map[string]string{"compress": "/compact", "clear": "/clear"},
			"board_project":         bp,
			"board_job_title":       dn,
			"board_unread":          0,
			"board_is_orchestrator": boardSubscriberFlag(boardSub),
			"board_subscriber_id":   boardSubscriberID(boardSub),
			"board_task":            d.currentTaskOf(boardSub),
			"log_path":              "",
			"sleeping":              true,
			"archived":              ls.IsArchived == 1,
			"sleep_reason":          sleepReason(ls),
			"auto_asleep":           sleepReason(ls) == store.SleepReasonIdle, // put to sleep for being idle (#12111): available, and any delivery wakes it
			"start_failure":         ptr.Value(ls.StartFailure),               // why the last start was refused (a store.StartFailure code), apart from sleep_reason (#353)
			"start_failure_text":    startFailureSentence(ls.AgentType, ptr.Value(ls.StartFailure)),
			"first_prompt":          h.sleepingFirstPrompt(ls),
			"last_message":          h.lastMessageOf(ls.SessionID, ls.WorkingDir, ls.AgentType, false),
		}
		withDisplayActivityHint(entry, nil, nil)
		// Include prompt, model, and capabilities for sleeping sessions too
		addContextUsage(entry, nil, 0)
		if ls.Prompt != nil {
			entry["prompt"] = *ls.Prompt
		}
		if ls.Model != nil && *ls.Model != "" {
			entry["model"] = *ls.Model
		}
		if ls.Thinking != nil && *ls.Thinking != "" {
			entry["thinking"] = *ls.Thinking
		}
		if o := ptr.Value(ls.ObservedModel); o != "" {
			entry["model"], entry["model_source"] = o, "hook"
		}
		addCapabilities(entry, ls.Capabilities)
		for k, v := range autoAcceptFields(ls.AgentType, store.AutoAcceptState{}) {
			entry[k] = v // asleep: always off
		}
		sessions = append(sessions, entry)
	}
	return sessions
}

// listReadConcurrency bounds the live list's concurrent reads: the size of the read
// pools (#3441), so one list doesn't queue more than they serve at once (#3461).
const listReadConcurrency = 4

// runBounded runs fns at most limit at a time and waits for all of them. Each fn
// writes only its own results.
func runBounded(limit int, fns []func()) {
	sem := make(chan struct{}, limit)
	var wg sync.WaitGroup
	for _, fn := range fns {
		wg.Add(1)
		sem <- struct{}{}
		go func(fn func()) {
			defer safego.Recover("server/routes/sessions_list:749")
			defer func() { <-sem; wg.Done() }()
			fn()
		}(fn)
	}
	wg.Wait()
}

// terminalOfAgent is the terminal an agent really runs on, "tmux" or "pty": the kind this Coral runs, except that on a pty Coral an agent that was started the legacy tmux way (its stored launch path is
// "tmux") is in tmux. A live row carries it (#6146's follow-up): the hub shows which agents survive a quit. The stored launch path alone cannot say: on a tmux Coral every agent's reads "pty".
func (h *SessionsHandler) terminalOfAgent(launchPath string) string {
	if _, onPTY := h.backend.(*ptymanager.PTYBackend); onPTY && launchPath == "tmux" {
		return "tmux"
	}
	return terminalKind(h.backend)
}

// skippedSendField is the live row's skipped_send: the last automated send Coral did not type into the agent and why, or nil when none is pending (#7727). The unread board messages that
// wait for it are board_unread; the page lists them (GET .../waiting). With no unread board message nothing waits, so no skip is shown: a notice next to "no unread messages" contradicts itself.
func skippedSendField(name string, unread int) any {
	if unread <= 0 {
		return nil
	}
	if s, ok := ptymanager.SkippedOf(name); ok {
		return skippedRow{Why: s.Why, What: s.What, At: s.At.UTC().Format(time.RFC3339), Since: s.Since.UTC().Format(time.RFC3339)}
	}
	return nil
}

// startedEv is the latest event type, or a marker when the agent has started in a way the latest-event read does not show (any event of a left-out kind, a finished scheduled run), so agentStarting is false.
func startedEv(latestEv string, started bool) string {
	if latestEv == "" && started {
		return "started"
	}
	return latestEv
}

// currentDirectoryOf is the folder an agent has moved to, when it is an existing git working tree of the same repository as the folder it was launched in; "" otherwise (the row's working_directory is where it was
// launched, and is what a restart or a resume uses; this is only where the person sees it to be). The branch, commit and changed files of the row are read from this folder (the git poller follows the same rule).
func (h *SessionsHandler) currentDirectoryOf(agentType, sessionID, launchDir string) string {
	if h.currentDir == nil || sessionID == "" {
		return ""
	}
	return h.currentDir(context.Background(), background.AgentInfo{AgentType: agentType, SessionID: sessionID, WorkingDirectory: launchDir})
}

// keepNullKeys are the keys whose null says something a missing key does not: held_messages null is the server's "none held" (a cancel or a send on another screen emptied the list) and a missing one is "not said, keep what
// you have" (held_sends.js syncQueuedFromRow), so a compact row must keep it or a message that was cancelled or sent stays "Queued" (QA Reviewer 2's MUST on #13186). Every other key was read through the page's strict
// null, undefined, in and typeof checks: they treat null and missing alike (context_pct guards both).
var keepNullKeys = map[string]bool{"held_messages": true}

// dropNullKeys leaves out of each row the keys whose value is null, except keepNullKeys (#13186: 43% of the list's bytes at QA's seed). Only null: false and 0 mean something (awaiting_user false is not "unknown"). The page
// replaces its list with this answer rather than merging it into the last one (a merge keeps a key the update omits, which would keep a stale value).
func dropNullKeys(rows []map[string]any) {
	for _, row := range rows {
		for k, v := range row {
			if marshalsToNull(v) && !keepNullKeys[k] {
				delete(row, k)
			}
		}
	}
}

// marshalsToNull reports whether v is written as JSON null: nil, or a nil pointer, map, slice or interface (a *string field that is unset).
func marshalsToNull(v any) bool {
	if v == nil {
		return true
	}
	switch rv := reflect.ValueOf(v); rv.Kind() {
	case reflect.Pointer, reflect.Map, reflect.Slice, reflect.Interface:
		return rv.IsNil()
	}
	return false
}

// currentTaskOf is {id, title, status} of the task the agent is on (in progress, else the oldest queued), or nil: always present, so a task that was finished clears the key on the dashboard (#21685). The task's assignee
// is the agent's job title (the name a task is assigned by), or its subscriber name.
func (d *listData) currentTaskOf(sub *board.Subscriber) any {
	return currentTaskWith(d.currentTasks, sub, d.waitingResource)
}

// currentTaskFor is currentTaskOf over any set of current tasks: the live list's, and a history row's (#24621).
func currentTaskFor(tasks map[string]board.CurrentTask, sub *board.Subscriber) any {
	return currentTaskWith(tasks, sub, nil)
}

// currentTaskWith is currentTaskFor that also says, for a queued task, the resource its agent waits in line for (#30712): waiting maps a lower-cased agent name to it.
func currentTaskWith(tasks map[string]board.CurrentTask, sub *board.Subscriber, waiting map[string]string) any {
	if sub == nil {
		return nil
	}
	for _, who := range []string{sub.JobTitle, sub.SessionName, sub.SubscriberID} {
		if who == "" {
			continue
		}
		if t, ok := tasks[board.CurrentTaskKey(sub.Project, who)]; ok {
			m := map[string]any{"id": t.ID, "title": t.Title, "status": t.Status}
			if t.GoalID > 0 { // additive (#22093): the goal the task belongs to, for Needs you
				m["goal_id"], m["goal_title"] = t.GoalID, t.GoalTitle
			}
			if t.Status == "pending" { // additive (#30712): what a queued task waits on, each key only when there is something to say
				if len(t.BlockedBy) > 0 {
					m["blocked_by"] = t.BlockedBy
				}
				if t.StartAfter != "" {
					m["start_after"] = t.StartAfter
				}
				if t.QueuedCount > 1 {
					m["queued_count"] = t.QueuedCount
				}
				for _, n := range []string{sub.SessionName, sub.SubscriberID, sub.JobTitle} {
					if r := waiting[strings.ToLower(strings.TrimSpace(n))]; n != "" && r != "" {
						m["waiting_resource"] = r
						break
					}
				}
			}
			return m
		}
	}
	return nil
}

// waitingResources maps each agent that is in line for a resource (a waiting entry, not a hold) to that resource's name, for the queued task's hover (#30712); nil when the queue is off or nobody waits. One snapshot of the queue per list.
func (h *SessionsHandler) waitingResources() map[string]string {
	if h.resourceQueue == nil {
		return nil
	}
	var out map[string]string
	for _, st := range h.resourceQueue() {
		for _, e := range st.Queue {
			if e.Granted.IsZero() && e.Agent != "" {
				if out == nil {
					out = map[string]string{}
				}
				if _, seen := out[strings.ToLower(e.Agent)]; !seen {
					out[strings.ToLower(e.Agent)] = st.Resource.Key
				}
			}
		}
	}
	return out
}
