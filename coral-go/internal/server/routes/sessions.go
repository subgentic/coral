// Package routes implements HTTP handlers for the Coral API.
package routes

import (
	"context"
	crand "crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/logparse"
	"github.com/subgentic/coral/internal/machinehealth"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/operatortouch"
	"github.com/subgentic/coral/internal/proxy"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/secrets"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tmux"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// SessionsHandler handles all live session API endpoints.
type SessionsHandler struct {
	spendHeld  func(ctx context.Context, team, agent string) string // the words that refuse an agent's wake or launch of an agent whose budget is used up (task #24845); nil: none
	dialogs    dialogWatch                                          // the prompts seen on awake agents' screens (#11437)
	inputViews inputViews                                           // the open terminal sockets of each session, told who sends input (human_input_views.go, task #25364)
	focus      terminalFocus                                        // when a dashboard terminal view of each agent last said it was focused (dialog_timeout.go)
	bgRoots    func() []string                                      // the folders the background-output route serves Claude files from; nil: Coral's own claude-<uid> folders (a test sets it)
	opencode   OpencodeRuntime                                      // the opencode servers, one per agent; nil until the server wires it
	promptLate []time.Duration                                      // the watcher of a pending tool's looks after the first ones (promptWatchLateDefault; a test sets its own, or none, task #29271)

	codexPermissionMu sync.Mutex // orders Codex hook completion with deferred request promotion
	// artifactNudge reminds an agent that published a claude.ai artifact to make a Coral one (#6583); nil: never.
	artifactNudge *ClaudeArtifactNudger
	// indexKick asks the history indexer for a pass soon (set by SetIndexKick): an agent's reply has just been written to its transcript (#6198).
	indexKick func()
	// requireDevice says whether "Require a trusted device for Hub actions" is on, for a terminal frame through the Hub (require_device_terminal.go); nil: off.
	requireDevice func() bool
	// boardStatus shares one computation of a board's status among the requests that arrive
	// together (#3721); it keeps nothing, so a status is never stale.
	boardStatus *replyCache
	// modelSwitches tracks the live model and thinking-level switches in progress (#4969, model_switch.go).
	modelSwitches     modelSwitchTracker
	agentOperatorGate func(r *http.Request, action string) bool // #3536: Operator-only choices in a request body
	commentDeliveryMu sync.Mutex                                // serializes edits with the held-message snapshot and post
	sendLimit         sendLimiter                               // Send to agent: asks per owner per hour (#6443)
	remoteAgents      background.RemoteAgentSource
	db                *store.DB
	ss                *store.SessionStore
	ts                *store.TaskStore
	gs                *store.GitStore
	bs                *board.Store
	touches           *operatortouch.Recorder // the Operator's touches of agents, counted for the Analytics tab (#11225); nil: not recorded
	cfg               *config.Config
	pendingKey        atomic.Pointer[[]byte] // the secret of the pending review keys, once read (pending_reviews_feed.go)
	terminal          ptymanager.SessionTerminal
	jsonl             *jsonl.SessionReader
	backend           ptymanager.TerminalBackend // nil = use tmux directly

	boardHandler  *BoardHandler                 // for sleep/wake board pausing
	schedStore    *store.ScheduleStore          // for active runs in websocket and scheduled waits
	resourceQueue func() []resourcequeue.Status // for live resource holds and queue waits in board status (#28383)
	notifications *NotificationStore            // for UI notifications via websocket
	teamStore     *store.TeamStore              // for team persistence
	tokenStore    *store.TokenUsageStore        // for token usage tracking

	machineHealth MachineHealthSource // nil until StartMachineHealth (#3444)

	pending pendingTools // tool calls started but not finished (PreToolUse hook)
	hints   promptHints  // whether a prompt may be open on a session's terminal (its latest hook events), for the chat reply
	// startupScreens: whether an agent that has sent no event yet waits on a prompt its CLI drew at launch (#4543).
	startupScreens loginScreens
	// hermesSettle is how long a Hermes agent is given after its welcome line before its first message is typed (the tester: give it a few seconds, #11831); a field so a test need not wait.
	hermesSettle time.Duration
	// hermesFirstWait is how long a Hermes agent's first message waits for its welcome line before the agent gets a notice instead (#11852).
	hermesFirstWait time.Duration
	// hooksRev is the hook set each session's agent loaded at its launch, from its events
	// (session id → revision, #3655 F3). In memory: until a session's next event after a
	// restart it is unknown, and the gate takes the screen rule (the safe side).
	hooksRev sync.Map
	// liveModes is the permission mode each Claude session's CLI reported with its latest hook event (session id → one of the six words, live_permission_mode.go). In memory: until a session's
	// next event after a restart it is unknown and the dashboard reads the CLI's mode line instead.
	liveModes sync.Map
	// hooksNoRev: sessions that sent an event without a revision, for the "out of date" log.
	hooksNoRev sync.Map

	autoAccept *AutoAcceptor // answers approval prompts for auto-accept sessions (auto_accept.go)

	// chatMeta caches the live-session record a chat request needs (#3438).
	chatMeta *chatMetaCache

	// person tracks a person's first messages and the turns they start, for the new-user funnel (#10004); in memory only.
	person personMarks

	// The fields only one area uses, one part per area (sessions_parts.go).
	sessionsHandlerSessions
	sessionsHandlerPrompts
	sessionsHandlerArtifacts
	sessionsHandlerWebSocket
	sessionsHandlerLaunch
	sessionsHandlerTasks
	sessionsHandlerHistory
	sessionsHandlerSystem
	sessionsHandlerChief
	sessionsHandlerFiles
}

type cachedLogStatus struct {
	info    os.FileInfo
	size    int64
	modTime time.Time
	value   map[string]any
	tail    *logTail // the log's end as last read: a grown log reads only its new bytes (#3711)
}

// GoalRequester asks the goal generator for a fresh goal for one session.
type GoalRequester interface {
	RequestGoal(sessionID string)
}

// SetGoalRequester wires the goal generator used by the RequestGoal endpoint.
func (h *SessionsHandler) SetGoalRequester(g GoalRequester) {
	h.goals = g
}

// RequestGoal asks the goal generator to regenerate a session's goal line.
// The result arrives on the normal session updates.
// POST /api/sessions/live/{name}/goal  body: {"agent_type", "session_id"}
func (h *SessionsHandler) RequestGoal(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	var body struct {
		AgentType string `json:"agent_type"`
		SessionID string `json:"session_id"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	if body.SessionID == "" {
		errBadRequest(w, "session_id required")
		return
	}
	if _, status, message := h.validateExactLiveTarget(r.Context(), name, body.AgentType, body.SessionID, false); status != 0 {
		writeExactTargetError(w, status, message)
		return
	}
	if h.goals == nil {
		errConflict(w, "goal generation is not running")
		return
	}
	if settings, err := h.ss.GetSettings(r.Context()); err == nil && background.GoalsDisabled(settings) {
		errConflict(w, "goal generation is turned off")
		return
	}
	h.goals.RequestGoal(body.SessionID)
	writeJSON(w, http.StatusAccepted, map[string]any{"goal_pending": true})
}

// SetBoardHandler sets the board handler reference for sleep/wake operations.
func (h *SessionsHandler) SetBoardHandler(bh *BoardHandler) {
	h.boardHandler = bh
}

// MachineHealthSource is the latest machine health sample (#3444); machinehealth.Sampler.
type MachineHealthSource interface {
	Current() (machinehealth.Health, bool)
}

// SetMachineHealth gives the feeds (/ws/coral, the dashboard's and a hub's) the machine's health.
func (h *SessionsHandler) SetMachineHealth(src MachineHealthSource) {
	h.machineHealth = src
}

// SetNotificationStore sets the notification store for WebSocket delivery.
func (h *SessionsHandler) SetNotificationStore(ns *NotificationStore) {
	h.notifications = ns
}

// SetScheduleStore sets the schedule store for active runs in websocket.
func (h *SessionsHandler) SetScheduleStore(ss *store.ScheduleStore) {
	h.schedStore = ss
}

// SetResourceQueue sets the resource queue snapshot source for board status visibility (#28383).
func (h *SessionsHandler) SetResourceQueue(q *resourcequeue.Queue) {
	if q == nil {
		h.resourceQueue = nil
		return
	}
	h.resourceQueue = q.All
}

// SetAgentOperatorGate sets the check for Operator-only choices an agent's token may not
// make (IdentityObserver.AgentOperatorAction): true means refuse.
func (h *SessionsHandler) SetAgentOperatorGate(fn func(r *http.Request, action string) bool) {
	h.agentOperatorGate = fn
}

// SetTeamStore sets the team store for team persistence.
func (h *SessionsHandler) SetTeamStore(ts *store.TeamStore) {
	h.teamStore = ts
}

// SetTokenStore sets the token usage store for tracking.
func (h *SessionsHandler) SetTokenStore(ts *store.TokenUsageStore) {
	h.tokenStore = ts
}

// getDiffMode reads the git_diff_mode from global user settings.
// Returns "" (default branch_point), "previous_commit", or "main_head".
func (h *SessionsHandler) getDiffMode(ctx context.Context) string {
	settings, err := h.ss.GetSettings(ctx)
	if err != nil {
		return ""
	}
	return setreg.Enum(settings, setreg.GitDiffMode)
}

// resolveModelFor is resolveModel for a launch whose role is known (#13899): the Orchestrator of a team falls back to default_orchestrator_model_<type> before the workers' default_model_<type>.
func (h *SessionsHandler) resolveModelFor(ctx context.Context, agentType, requestModel string, orchestrator bool) string {
	if agentType == at.Terminal {
		return ""
	}
	if m := strings.TrimSpace(requestModel); m != "" {
		return m
	}
	if agentType == "" {
		return ""
	}
	settings, err := h.ss.GetSettings(ctx)
	if err != nil {
		return ""
	}
	return defaultModelForRole(settings, agentType, requestModel, orchestrator)
}

// teamSeatIndex is the member of a team launch that is the team's Orchestrator seat: the first whose name claims the role, the rule the grant seed uses (#13891). -1 when none does. Only this member starts on
// the Orchestrator's own default model and thinking level (#13964): a name with "orchestrator" in it is no longer enough, and a later member that has one is a worker.
func teamSeatIndex(agents []launchTeamAgent) int {
	for i, a := range agents {
		if a.Name != "" && board.ClaimsOrchestrator(a.Name, "") {
			return i
		}
	}
	return -1
}

// launchTakesTheSeat says a single launch is its team's Orchestrator for the defaults (#13964): the Operator's own launch (never an agent's: it always starts workers' defaults), named as the role, on a team
// that has no Orchestrator held by anyone else. A launch on no team, or on another computer's board the check cannot see, has no holder to stand in its way.
func (h *SessionsHandler) launchTakesTheSeat(ctx context.Context, r *http.Request, displayName, agentType, boardName, boardServer string) bool {
	subscriber := naming.SubscriberID(displayName, agentType)
	if agentCaller(r) || displayName == "" || !board.ClaimsOrchestrator(subscriber, "") {
		return false
	}
	if h.bs == nil || boardName == "" || (boardServer != "" && boardServer != "local") {
		return true
	}
	holder, err := h.bs.OrchestratorSeatHeldBy(ctx, boardName, subscriber)
	return err == nil && holder == ""
}

// defaultModelForRole is the model a launch starts on, first that is set winning: the one named in the launch, for an Orchestrator its type's default_orchestrator_model_<type>, the type's default_model_<type>
// (the workers'), none (#13899). Terminal agents never receive a model.
func defaultModelForRole(settings map[string]string, agentType, requestModel string, orchestrator bool) string {
	if agentType == at.Terminal {
		return ""
	}
	if m := strings.TrimSpace(requestModel); m != "" {
		return m
	}
	if agentType == "" || settings == nil {
		return ""
	}
	if orchestrator {
		if m := setreg.TextFamily(settings, setreg.DefaultOrchestratorModelPrefix+agentType); m != "" {
			return m
		}
	}
	model := setreg.TextFamily(settings, setreg.DefaultModelPrefix+agentType)
	if model == "" {
		if agentType == at.Agy || agentType == at.Antigravity {
			model = setreg.TextFamily(settings, setreg.DefaultModelPrefix+at.Gemini)
		} else if agentType == at.Gemini {
			model = setreg.TextFamily(settings, setreg.DefaultModelPrefix+at.Agy)
		}
	}
	return model
}

// NewSessionsHandler creates a SessionsHandler with the given dependencies.
func NewSessionsHandler(db *store.DB, cfg *config.Config, backend ptymanager.TerminalBackend, terminal ptymanager.SessionTerminal, bs *board.Store) *SessionsHandler {
	bindArtifactRevisions(cfg.CoralDir(), bs)
	reader := jsonl.NewSessionReader()
	h := &SessionsHandler{
		startupScreens:  loginScreens{stampDecides: true},
		hermesSettle:    3 * time.Second,
		promptLate:      promptWatchLateDefault,
		hermesFirstWait: hermesFirstMessageWait,
		db:              db,
		ss:              store.NewSessionStore(db),
		ts:              store.NewTaskStore(db),
		gs:              store.NewGitStore(db),
		bs:              bs,
		cfg:             cfg,
		terminal:        terminal,
		jsonl:           reader,
		boardStatus:     newReplyCache(0),
		backend:         backend,
		chatMeta:        newChatMetaCache(),
		sessionsHandlerSessions: sessionsHandlerSessions{
			currentDir: background.NewCurrentDirFinder(reader.CurrentDirectory),
			autoWake:   autoWaker{sleep: background.SleepCtx, now: time.Now},
			exits:      exitWatch{after: defaultAfter},
			inOldTmux: func(ctx context.Context, name string) bool {
				return tmux.HasPrivateAgentSession(ctx, tmux.PrivateSocketPath(cfg.CoralDir()), name)
			},
			subagents:         store.NewSubagentStore(db),
			logWarm:           make(map[string]bool),
			logWarmSem:        make(chan struct{}, 4),
			transcriptWarm:    make(map[string]bool),
			transcriptPending: make(map[string]bool),
			transcriptWarmSem: make(chan struct{}, 4),
			resumeCache:       make(map[string]string),
			resumeKnown:       make(map[string]bool),
		},
	}
	if bs != nil { // a file another team just shared moves the Inbox count now, not at the feed's next 5 s tick (#15645)
		bs.OnArtifactsChanged(h.kickWSPaced) // an ordinary change: it may wait for the gap after a rebuild (#29007)
		bs.OnInboxChanged(h.kickWS)          // a question, an Operator wait or a proposal: the feed carries the Inbox's new signatures now (task #24634)
		// A post or a delete: an open Board panel reads its board within 100 ms (the counters), and the agent rows' board_unread follows in the same small frame, from one read
		// of the unread counts: no row is rebuilt, so an urgent kick never waits behind a rebuild a post started (tasks #25540, #29007, #29230, #29265).
		bs.OnMessagesChanged(h.kickWSBadges)
	}
	return h
}

func cloneLogStatus(value map[string]any) map[string]any {
	clone := make(map[string]any, len(value))
	for key, item := range value {
		if lines, ok := item.([]string); ok {
			clone[key] = append([]string(nil), lines...)
		} else {
			clone[key] = item
		}
	}
	return clone
}

func (h *SessionsHandler) cachedLogStatus(path string) map[string]any {
	if path == "" {
		return getLogStatus(path)
	}
	info, err := os.Stat(path)
	if err != nil {
		return getLogStatus(path)
	}
	h.logStatusMu.Lock()
	h.logStatusCache.Configure(cacheFloor(logStatusCacheMax, &h.cacheFloorTest), 1)
	if cached, ok := h.logStatusCache.Get(path); ok && cached.info != nil && os.SameFile(cached.info, info) && cached.size == info.Size() && cached.modTime.Equal(info.ModTime()) {
		value := cloneLogStatus(cached.value)
		value["staleness_seconds"] = time.Since(info.ModTime()).Seconds()
		h.logStatusMu.Unlock()
		return value
	}
	var prev *logTail
	if cached, ok := h.logStatusCache.Peek(path); ok {
		prev = cached.tail
	}
	h.logStatusMu.Unlock()
	value, tail := readLogTail(path, prev)
	if tail != nil {
		info = tail.info // the stat the status was read with
	}
	h.logStatusMu.Lock()
	h.logStatusCache.Put(path, cachedLogStatus{info: info, size: info.Size(), modTime: info.ModTime(), value: cloneLogStatus(value), tail: tail})
	h.logStatusMu.Unlock()
	return value
}

// readyLogStatus is the cached status of a log without reading it: ready when there is one for this file, fresh when the file has not changed since it was read. A file that
// grew keeps its last status (its staleness from the new write) while it is read again in the background, so a working agent's row does not fall back to enrichment_pending
// and an empty status at each output (task #26922).
func (h *SessionsHandler) readyLogStatus(path string) (value map[string]any, ready, fresh bool) {
	if path == "" {
		return nil, false, false
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, false, false
	}
	h.logStatusMu.Lock()
	defer h.logStatusMu.Unlock()
	cached, ok := h.logStatusCache.Get(path)
	if !ok || cached.info == nil || !os.SameFile(cached.info, info) {
		return nil, false, false
	}
	value = cloneLogStatus(cached.value)
	value["staleness_seconds"] = time.Since(info.ModTime()).Seconds()
	return value, true, cached.size == info.Size() && cached.modTime.Equal(info.ModTime())
}

func (h *SessionsHandler) warmLogStatus(path string) {
	if path == "" {
		return
	}
	h.logWarmMu.Lock()
	if h.logWarm[path] {
		h.logWarmMu.Unlock()
		return
	}
	h.logWarm[path] = true
	h.logWarmMu.Unlock()
	go func() {
		defer safego.Recover("server/routes/sessions:387")
		defer func() {
			h.logWarmMu.Lock()
			delete(h.logWarm, path)
			h.logWarmMu.Unlock()
			h.kickIfWarm()
		}()
		h.logWarmSem <- struct{}{}
		_ = h.cachedLogStatus(path)
		<-h.logWarmSem
	}()
}

func (h *SessionsHandler) warmTranscript(agent AgentInfo) {
	if agent.SessionID == "" {
		return
	}
	h.transcriptWarmMu.Lock()
	if h.transcriptWarm[agent.SessionID] || h.transcriptPending[agent.SessionID] {
		h.transcriptWarmMu.Unlock()
		return
	}
	h.transcriptPending[agent.SessionID] = true
	h.transcriptWarmMu.Unlock()
	go func() {
		defer safego.Recover("server/routes/sessions:410")
		defer func() {
			h.transcriptWarmMu.Lock()
			delete(h.transcriptPending, agent.SessionID)
			h.transcriptWarm[agent.SessionID] = true
			h.transcriptWarmMu.Unlock()
			h.kickIfWarm()
		}()
		h.transcriptWarmSem <- struct{}{}
		switch agent.AgentType {
		case at.Codex:
			h.jsonl.ReadCodexTurnEvent(agent.SessionID, agent.WorkingDir)
		case at.Agy, at.Antigravity, at.Gemini:
			h.jsonl.ReadAgyTurnEvent(agent.SessionID, agent.WorkingDir)
		case at.Pi:
			h.jsonl.ReadPiTurn(agent.SessionID, agent.WorkingDir)
		}
		h.jsonl.FirstUserPrompt(agent.SessionID, agent.WorkingDir, agent.AgentType)
		<-h.transcriptWarmSem
	}()
}

// kickIfWarm kicks the feed once no log or transcript warm-up is left, if the feed's fast first build asked for it (warmKick, task #26922).
func (h *SessionsHandler) kickIfWarm() {
	if !h.warmKick.Load() {
		return
	}
	h.logWarmMu.Lock()
	logs := len(h.logWarm)
	h.logWarmMu.Unlock()
	h.transcriptWarmMu.Lock()
	transcripts := len(h.transcriptPending)
	h.transcriptWarmMu.Unlock()
	if logs == 0 && transcripts == 0 && h.warmKick.CompareAndSwap(true, false) {
		h.kickWS()
	}
}

func (h *SessionsHandler) transcriptReady(sessionID string) bool {
	h.transcriptWarmMu.Lock()
	defer h.transcriptWarmMu.Unlock()
	return h.transcriptWarm[sessionID]
}

// ── Agent Discovery ─────────────────────────────────────────────────────

// AgentInfo represents a discovered live agent.
type AgentInfo struct {
	AgentType   string `json:"agent_type"`
	AgentName   string `json:"agent_name"`
	SessionID   string `json:"session_id"`
	TmuxSession string `json:"tmux_session"`
	LogPath     string `json:"log_path"`
	WorkingDir  string `json:"working_directory"`
}

func (h *SessionsHandler) discoverAgents(ctx *http.Request) ([]AgentInfo, error) {
	h.maybePruneSessionCaches() // every list path discovers agents first
	// The list paths only show agents (the session list, the team view): the shared pane list
	// may be a few seconds old (#4346); a launch or a kill from Coral still shows at once.
	panes, err := h.terminal.ListSessions(tmux.WithPaneListMaxAge(ctx.Context(), tmux.DisplayPaneListAge))
	if err != nil {
		return nil, err
	}

	seen := make(map[string]bool)
	var agents []AgentInfo

	for _, pane := range panes {
		agentType, sessionID := logparse.ParseSessionName(pane.SessionName)
		if agentType == "" || sessionID == "" {
			continue
		}
		if seen[sessionID] {
			continue
		}
		seen[sessionID] = true

		agentName := filepath.Base(strings.TrimRight(pane.CurrentPath, "/"))
		if agentName == "" {
			agentName = sessionID[:8]
		}

		logPath := naming.LogFile(h.cfg.LogDir, agentType, sessionID)

		agents = append(agents, AgentInfo{
			AgentType:   agentType,
			AgentName:   agentName,
			SessionID:   sessionID,
			TmuxSession: pane.SessionName,
			LogPath:     logPath,
			WorkingDir:  pane.CurrentPath,
		})
	}

	return h.dropStoppedAgents(ctx.Context(), agents), nil
}

// dropStoppedAgents removes runtime sessions that Coral has already marked as
// stopped in the DB. Such a session is an orphan (a kill that missed, or a
// process that outlived a server restart) and must not appear in the sidebar
// as if it were a live team member. The session reconciler cleans them up.
func (h *SessionsHandler) dropStoppedAgents(ctx context.Context, agents []AgentInfo) []AgentInfo {
	if h.ss == nil || len(agents) == 0 {
		return agents
	}
	ids := make([]string, 0, len(agents))
	for _, a := range agents {
		ids = append(ids, a.SessionID)
	}
	stopped, err := h.ss.GetStoppedSessions(ctx, ids)
	if err != nil || len(stopped) == 0 {
		return agents
	}
	kept := make([]AgentInfo, 0, len(agents))
	for _, a := range agents {
		if _, isStopped := stopped[a.SessionID]; isStopped {
			slog.Debug("hiding orphaned runtime session marked stopped in DB",
				"session", a.TmuxSession)
			continue
		}
		kept = append(kept, a)
	}
	return kept
}

// getLogStatus reads a log file tail and reports its staleness and recent
// lines. "status" and "summary" stay in the result, always nil, so clients that
// read them keep working; live state comes from provider session events and
// goals from goal events.
func getLogStatus(logPath string) map[string]any {
	status, _ := readLogTail(logPath, nil)
	return status
}

// cachedResumeFromID performs the authoritative lookup once per live session
// ID. The client never supplies or overrides this value; it only supplies the
// session ID used to select the cache entry. Session IDs are unique and a
// replacement session receives a new ID, so retaining an empty value is safe.
func (h *SessionsHandler) cachedResumeFromID(ctx context.Context, sessionID string) string {
	if sessionID == "" || h.ss == nil {
		return ""
	}
	h.resumeMu.Lock()
	if h.resumeKnown[sessionID] {
		value := h.resumeCache[sessionID]
		h.resumeMu.Unlock()
		return value
	}
	h.resumeMu.Unlock()

	ls, err := h.ss.GetLiveSession(ctx, sessionID)
	if err != nil || ls == nil {
		return ""
	}
	value := ptr.Value(ls.ResumeFromID)
	h.rememberResumeFromID(sessionID, value)
	return value
}

func (h *SessionsHandler) rememberResumeFromID(sessionID, value string) {
	if sessionID == "" {
		return
	}
	h.resumeMu.Lock()
	defer h.resumeMu.Unlock()
	if len(h.resumeKnown) >= 1024 && !h.resumeKnown[sessionID] {
		for key := range h.resumeKnown {
			delete(h.resumeKnown, key)
			delete(h.resumeCache, key)
			break
		}
	}
	h.resumeKnown[sessionID] = true
	h.resumeCache[sessionID] = value
}

// ── List / Detail ───────────────────────────────────────────────────────

// Sleeping sessions use existing display metadata without transcript discovery.
func (h *SessionsHandler) sleepingFirstPrompt(session store.LiveSession) string {
	if prompt := h.jsonl.CachedFirstUserPrompt(session.SessionID); prompt != "" {
		return prompt
	}
	return ptr.Value(session.Prompt)
}

// WebSocket handlers are in websocket.go

// ── Helpers ─────────────────────────────────────────────────────────────

func (h *SessionsHandler) findLogPath(agentType, sessionID string) string {
	if sessionID == "" {
		return ""
	}
	if agentType == "" {
		agentType = at.Claude
	}
	return naming.LogFile(h.cfg.LogDir, agentType, sessionID)
}

// generateUUID is a new session's id (random; tests that compare two runs give both the same ids).
func (h *SessionsHandler) uuid() string {
	if h.newUUID != nil {
		return h.newUUID()
	}
	return generateUUID()
}

var generateUUID = func() string {
	b := make([]byte, 16)
	crand.Read(b)
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// plainFileName reports whether name can be part of one file name on every platform: not empty,
// not "." or "..", and no '/', '\\' or ':' (the session name in a board state file's name comes
// from the URL on kill; coral-board and the hooks look it up as it is, so it isn't rewritten).
func plainFileName(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, "/\\:")
}

func (h *SessionsHandler) protocolPath() string {
	// The copy next to the executable. CoralRoot only when CORAL_ROOT names it explicitly, or in
	// a dev build: it defaults to the home folder, and ~/PROTOCOL.md, which any agent running as
	// this user can write, would otherwise become every later agent's system prompt (#3601,
	// weak site W16, Backend's third site).
	var candidates []string
	if ex, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(ex), "PROTOCOL.md"))
	}
	if h.cfg.CoralRoot != "" && (os.Getenv("CORAL_ROOT") != "" || config.TierName == "dev") {
		candidates = append(candidates,
			filepath.Join(h.cfg.CoralRoot, "internal", "protocol", "PROTOCOL.md"),
			filepath.Join(h.cfg.CoralRoot, "PROTOCOL.md"),
			filepath.Join(h.cfg.CoralRoot, "src", "coral", "PROTOCOL.md"))
	}
	for _, p := range candidates {
		if _, err := os.Stat(p); err == nil {
			return p
		}
	}
	return ""
}

func isDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// knownContextWindow returns zero when model metadata is absent or unrecognized,
// preventing payload builders from publishing a percentage against stale data.
func knownContextWindow(model *string) int {
	if model == nil {
		return 0
	}
	return proxy.LookupContextWindow(*model)
}

func addContextUsage(entry map[string]any, model *string, turnContext int) {
	entry["context_window"] = nil
	entry["context_pct"] = nil
	window := knownContextWindow(model)
	if window == 0 {
		return
	}
	entry["context_window"] = window
	if turnContext <= 0 {
		return
	}
	pct := int(float64(turnContext) / float64(window) * 100)
	if pct > 100 {
		pct = 100
	}
	entry["context_pct"] = pct
}

// ErrStillInOldTmux is a wake on a pty Coral of an agent still running in Coral's old tmux
// server (#3634): ending it first (Settings, or the Agents tab's banner) avoids a second copy.
var ErrStillInOldTmux = errors.New("this agent is still running in Coral's old tmux server; end the agents left there first, then wake it")

// lastMessageSource is a session's newest message as the jsonl reader has it.
type lastMessageSource = jsonl.LastMessage

// lastMessageEnabled is a test seam (the load measurement of #11123 compares the list with and without last_message); always true in the server.
var lastMessageEnabled = true

// lastMessageMaxChars is the text a row carries of its last message: the first 140 characters.
const lastMessageMaxChars = 140

// lastMessageField is a live row's last_message (#11097): {role, text, at}, with the text redacted as an excerpt is and cut at the first 140 characters, or nil when there is no message. The Hub's own
// redaction still applies on the way out of the tunnel, as it does to first_prompt.
func lastMessageField(m *lastMessageSource, _ bool) map[string]any {
	return lastMessageCleaned.field(m)
}

// field is lastMessageField under this cleaner.
func (c *lastMessageCleaner) field(m *lastMessageSource) map[string]any {
	if m == nil || m.Text == "" {
		return nil
	}
	text, ok := c.clean(m.Text)
	if !ok {
		return nil // a text that cannot be checked is not passed on
	}
	return map[string]any{"role": m.Role, "text": text, "at": m.At}
}

// lastMessageCleanCap bounds the cache: when it is full it starts over (the live agents' last messages are re-read at once, a few hundred microseconds each).
const lastMessageCleanCap = 8192

// lastMessageCleaner keeps the redacted text of last messages. rulesID names the redaction rules an entry was made under: an entry made under other rules is never used (task #29005); rules are fixed for a
// process today, and the key keeps it so if they ever are not. scan is the redaction of one text. The server has one (lastMessageCleaned); a test builds its own with its own rulesID and scan, so no test
// writes a package variable (task #29271).
type lastMessageCleaner struct {
	mu      sync.Mutex
	m       map[[sha256.Size]byte]string
	rulesID func() string
	scan    func(text string) ([]byte, error)
}

func newLastMessageCleaner() *lastMessageCleaner {
	return &lastMessageCleaner{
		m:       map[[sha256.Size]byte]string{},
		rulesID: func() string { return secrets.RulesVersion },
		scan:    func(text string) ([]byte, error) { return secrets.Redactor().Text([]byte(text)) },
	}
}

var lastMessageCleaned = newLastMessageCleaner()

// clean is a last message's text as a row carries it: redacted, then cut at the first lastMessageMaxChars characters. The secret scan is the cost of a live list rebuild at many agents (#29005),
// and an agent's last message rarely changes between rebuilds, so the result is kept by a hash of the rules' id and the raw text: an unchanged message is not scanned again, and a change of text or of rules
// is a different key. A failed scan is not kept (it is tried again, and the text stays out of the row meanwhile).
func (c *lastMessageCleaner) clean(raw string) (string, bool) {
	h := sha256.New()
	h.Write([]byte(c.rulesID()))
	h.Write([]byte{0})
	h.Write([]byte(raw))
	var key [sha256.Size]byte
	h.Sum(key[:0])
	c.mu.Lock()
	text, hit := c.m[key]
	c.mu.Unlock()
	if hit {
		return text, true
	}
	out, err := c.scan(raw)
	if err != nil {
		return "", false
	}
	text = string(out)
	if r := []rune(text); len(r) > lastMessageMaxChars {
		text = string(r[:lastMessageMaxChars])
	}
	c.mu.Lock()
	if len(c.m) >= lastMessageCleanCap {
		clear(c.m)
	}
	c.m[key] = text
	c.mu.Unlock()
	return text, true
}

// lastMessageOf reads a session's last message (cached by its file, see jsonl.LastMessage); nil when it has none.
func (h *SessionsHandler) lastMessageOf(sessionID, workingDir, agentType string, started bool) map[string]any {
	if agentType == at.Opencode && lastMessageEnabled && sessionID != "" { // no transcript: the server's last turn
		if m, ok := h.opencodeLastMessage(sessionID); ok {
			return lastMessageField(&m, false)
		}
		return nil
	}
	if agentType == at.Hermes && lastMessageEnabled && sessionID != "" { // no transcript file: its state.db
		if m, ok := h.hermesLastMessage(sessionID); ok {
			return lastMessageField(&m, false)
		}
		return nil
	}
	if !lastMessageEnabled || h.jsonl == nil || sessionID == "" {
		return nil
	}
	m, ok := h.jsonl.LastMessageOf(sessionID, workingDir, agentType, started)
	if !ok {
		return nil
	}
	return lastMessageField(&m, false)
}

// lastMessageRow is lastMessageOf for a live row: on a first paint that skips the expensive reads (skipExpensive) only what an earlier read cached is used, so the list answers without opening a file.
func lastMessageRow(h *SessionsHandler, sessionID, workingDir, agentType string, skipExpensive, started bool) map[string]any {
	if !skipExpensive {
		return h.lastMessageOf(sessionID, workingDir, agentType, started)
	}
	if agentType == at.Opencode {
		return h.lastMessageOf(sessionID, workingDir, agentType, started) // already only what the manager kept: it reads no file
	}
	if agentType == at.Hermes {
		return h.lastMessageOf(sessionID, workingDir, agentType, started) // two stat calls when nothing changed; it opens the database only when Hermes wrote to it
	}
	if !lastMessageEnabled || h.jsonl == nil {
		return nil
	}
	if m, ok := h.jsonl.CachedLastMessage(sessionID); ok {
		return lastMessageField(&m, false)
	}
	return nil
}

// noteEventForLastMessage is what an agent's hook event means for its row's last_message (#11354): the CLI is running, so a transcript it has not written yet is looked for at the next read, not after the
// remembered miss; and the end of a turn (stop) of a session whose row has no last message yet sends the list at once, once for the session, so the first reply is on the row within a build, not at the next tick.
func (h *SessionsHandler) noteEventForLastMessage(sessionID, eventType string) {
	if h.jsonl == nil || sessionID == "" {
		return
	}
	h.jsonl.ForgetLastMessageMiss(sessionID)
	if eventType == "stop" {
		if _, has := h.jsonl.CachedLastMessage(sessionID); !has && firstStopKicked.add(sessionID) { // once for a session: an agent with no transcript at all does not send the list at every turn
			h.kickWS()
		}
	}
}

// firstStopKicked remembers the sessions whose first stop has sent the list (bounded, as refusedEventSenders is: after 10,000 sessions in one server run the kick no longer fires and a first reply waits for the list's next tick, which is the behaviour before it).
var firstStopKicked = &onceSet{max: 10000}

// SessionReader is the transcript reader this handler uses: other handlers that read the same session files (the spend read) share it, so a file is parsed once.
func (h *SessionsHandler) SessionReader() *jsonl.SessionReader { return h.jsonl }

// SetTouches gives the handler the recorder of the Operator's touches (#11225).
func (h *SessionsHandler) SetTouches(t *operatortouch.Recorder) { h.touches = t }

// touchSource says where a person's request came from: Coral Hub (a grantee, or the owner on another device) or the person at this computer.
func touchSource(r *http.Request) string {
	if kind, _ := r.Context().Value(callerKindKey{}).(string); kind == callerHub {
		return board.TouchHub
	}
	return board.TouchLocal
}

// touch records that the Operator touched the session by hand: a person's request only, never an agent's or Coral's own (#11225). Counts only: the kind, which session and where it came from.
func (h *SessionsHandler) touch(r *http.Request, sessionID, kind string) {
	if h.touches != nil && humanInputCaller(r) {
		h.touches.TouchOn(r.Context(), sessionID, kind, touchSource(r), surfaceOf(r))
	}
}

// noteTouchSource tells the recorder where the typing that this request is about to write came from, so the keystrokes (written deep in the terminal path, which knows no request) are recorded as the
// person's at this computer or as a Hub caller's.
func (h *SessionsHandler) noteTouchSource(r *http.Request, sessionID string) {
	if h.touches != nil && humanInputCaller(r) {
		h.touches.NoteSource(sessionID, touchSource(r))
	}
}

// SetSpendHeld sets the spend queues' hold_new_work check of an agent's wake or launch (task #24845).
func (h *SessionsHandler) SetSpendHeld(f func(ctx context.Context, team, agent string) string) {
	h.spendHeld = f
}

// spendHeldWords are the words that refuse an agent's wake of the session ("" when it may wake): only an agent's wake is checked, never the person's.
func (h *SessionsHandler) spendHeldWords(r *http.Request, sess *store.LiveSession) string {
	if h.spendHeld == nil || sess == nil || !agentCaller(r) || sess.BoardName == nil || *sess.BoardName == "" {
		return ""
	}
	name := sess.AgentName
	if sess.DisplayName != nil && *sess.DisplayName != "" {
		name = *sess.DisplayName
	}
	return h.spendHeld(r.Context(), *sess.BoardName, name)
}
