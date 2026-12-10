// Package routes implements HTTP handlers for the Coral API.
package routes

import (
	"context"
	crand "crypto/rand"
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
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/jsonl"
	"github.com/subgentic/coral/internal/logparse"
	"github.com/subgentic/coral/internal/machinehealth"
	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/operatortouch"
	"github.com/subgentic/coral/internal/proxy"
	"github.com/subgentic/coral/internal/ptr"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/secrets"
	setreg "github.com/subgentic/coral/internal/settings"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/tmux"
)

// SessionsHandler handles all live session API endpoints.
type SessionsHandler struct {
	historyCap    int                                                  // the most matches one history search keeps; 0 is maxHistoryMatches (tests set it)
	historyBudget time.Duration                                        // how long one history search may read transcripts; 0 is historyBudgetNamed (tests set it, #25052)
	spendHeld     func(ctx context.Context, team, agent string) string // the words that refuse an agent's wake or launch of an agent whose budget is used up (task #24845); nil: none
	// the spend queues' priced commands (task #24846, pending_tool.go): whether any budget prices one, and its look at a command; nil: none
	spendActive func(ctx context.Context) bool
	spendMatch  func(ctx context.Context, team, agent, command string) (string, func())
	dialogs     dialogWatch    // the prompts seen on awake agents' screens (#11437)
	locks       agentLocks     // one lock per agent for whatever answers or closes a prompt on its screen (agent_lock.go)
	episodes    dialogEpisodes // the prompts the dialog timeout closed, each once (dialog_timeout.go)
	inputViews  inputViews     // the open terminal sockets of each session, told who sends input (human_input_views.go, task #25364)
	focus       terminalFocus  // when a dashboard terminal view of each agent last said it was focused (dialog_timeout.go)
	// noticeInStep runs a close's notice in step with the close (tests); in Coral it runs on a goroutine outside the agent's lock (dialog_timeout.go afterClose).
	noticeInStep bool
	branches     BranchesSource  // the worktrees of the repositories the live agents work in (branches.go); nil until the server wires it
	opencode     OpencodeRuntime // the opencode servers, one per agent; nil until the server wires it

	// templateReminders creates the reminders a template's role brings for the member just started (template_reminders.go); nil until the server wires it.
	templateReminders func(ctx context.Context, board, sessionID string, rs []templateReminder) (int, []string)

	resourceHook *resources.Hook // the resource queue's shell hook (#13645); nil when the queue is off

	// piModelCheck says a Pi model is not one Pi lists (#11105); nil until the server wires it.
	piModelCheck func(ctx context.Context, model string) string
	// searchRate is the per-member rate limit of the agent search, refusals counted (#11048).
	searchRate             searchGuard
	codexPermissionMu      sync.Mutex // orders Codex hook completion with deferred request promotion
	codexPermissionWatches sync.Map   // sanitized, unconfirmed Codex approval candidates (#8471)
	refreshRoots           sync.Map   // the folder a files refresh resolved for an agent, kept for refreshRootTTL (#13079)
	// artifactNudge reminds an agent that published a claude.ai artifact to make a Coral one (#6583); nil: never.
	artifactNudge *ClaudeArtifactNudger
	// indexKick asks the history indexer for a pass soon (set by SetIndexKick): an agent's reply has just been written to its transcript (#6198).
	indexKick func()
	// requireDevice says whether "Require a trusted device for Hub actions" is on, for a terminal frame through the Hub (require_device_terminal.go); nil: off.
	requireDevice func() bool
	// newUUID, when set, makes this handler's new session ids (a test that compares two handlers gives both the same ones without
	// touching the package variable, so such tests can run in parallel, #4982); nil is generateUUID.
	newUUID func() string
	// boardStatus shares one computation of a board's status among the requests that arrive
	// together (#3721); it keeps nothing, so a status is never stale.
	boardStatus *replyCache
	// Timings and seams of a restart, resume and team launch, per handler, so a test sets one without touching a process-wide variable and can run in parallel (#6991, as newUUID). nil: the default of sessions_lifecycle.go.
	afterTeamSlotFn func(d time.Duration, f func())
	// wsBuildHook, when set by a test before any connection, runs at the start of every shared local build of the websocket list (#6991).
	wsBuildHook func()
	paneSettle  *time.Duration
	killGrace   *time.Duration
	// sendGate lets a person's messages through to each agent one at a time (#4587, human_send.go).
	sendGate humanSendGate
	// holds are the person's chat messages held while their agent waits on a box (#6610, human_send_hold.go).
	holds personHolds
	// answers is each agent's last answered prompt, for the live row's last_answer: a second device that shows the card says who got there first (#10301).
	answers promptAnswers
	// sends is each agent's person-typed messages not yet in its transcript, for the live row's pending_sends: a second screen shows them as sent (#10467).
	sends pendingSends
	// modelSwitches tracks the live model and thinking-level switches in progress (#4969, model_switch.go).
	modelSwitches modelSwitchTracker
	// inOldTmux reports an agent session still running in Coral's private tmux server, for a
	// pty Coral's wake (#3634). Tests replace it.
	inOldTmux func(ctx context.Context, sessionName string) bool
	// autoWake is the start's wake of the agents running when a pty Coral stopped (#3636).
	autoWake autoWaker
	// exits is the notice and auto-resume for agents that died on their own (#3613).
	exits exitWatch
	// cliVersionOf finds a CLI's version (agent.CLIVersion; tests replace it), and
	// cliVersionTried the sessions a missing version was already looked up for (#3573).
	cliVersionOf      func(settings map[string]string, agentType string) string
	cliVersionTried   sync.Map
	roleRes           roleReservations                          // #3543: numbered names picked for launches not yet subscribed
	agentOperatorGate func(r *http.Request, action string) bool // #3536: Operator-only choices in a request body
	// healthOn is the last health state read of every team, for the rows when a read fails (#5119).
	healthOn healthOnMemo
	// waitsMemo is the last answer of what waits on the live rows, kept a few seconds (#11455).
	waitsMemo waitsOnMemo
	// commentOwner names the owner on new artifact comments (nil: this computer's user, #5176); commentLimit is the per-author write rate limit.
	commentOwner commentOwnerIdentity
	// editPost posts the message of Send to agent with the diff; nil is the board store's own post (a test sets it to make the post fail, #13802).
	editPost         func(ctx context.Context, project, content string) error
	commentLimit     commentLimiter
	changeLocks      sync.Map    // artifact id -> *sync.Mutex: the lock of one artifact's Request changes words (#13976)
	changeClaims     sync.Map    // comment id -> struct{}: the notice of a Request changes comment is being delivered (#13998)
	changeDelivering func()      // a test's hook: called after the notice is claimed and the lock released, before it is delivered (nil outside tests)
	sendLimit        sendLimiter // Send to agent: asks per owner per hour (#6443)
	// wsHeartbeat overrides wsHeartbeatInterval when set (nanoseconds; tests).
	wsHeartbeat  atomic.Int64
	remoteAgents background.RemoteAgentSource
	// remoteAfter is the timer of the feed's remote-change debounce (nil: time.After); a test supplies its own to fire the window itself, not by waiting for it (#5942).
	remoteAfter    func(time.Duration) <-chan time.Time
	db             *store.DB
	ss             *store.SessionStore
	ts             *store.TaskStore
	subagents      *store.SubagentStore
	gs             *store.GitStore
	bs             *board.Store
	touches        *operatortouch.Recorder // the Operator's touches of agents, counted for the Analytics tab (#11225); nil: not recorded
	claimReNotices claimReNotices          // the task each agent was last re-told about when its turn ended with it unclaimed (#19802)
	handoffs       handoffLimiter          // when each agent was last handed its board messages at its turn's end (#10996)
	cfg            *config.Config
	terminal       ptymanager.SessionTerminal
	jsonl          *jsonl.SessionReader
	currentDir     func(ctx context.Context, a background.AgentInfo) string // where an agent is now, when that is another worktree of its repository (#11704)
	backend        ptymanager.TerminalBackend                               // nil = use tmux directly

	boardHandler   *BoardHandler                                                      // for sleep/wake board pausing
	replyNudgeSend func(ctx context.Context, project, sessionName, text string) error // how a reminder to answer in a comment thread is typed (nil: through boardHandler); a test sets it (#11722)
	schedStore     *store.ScheduleStore                                               // for active runs in websocket
	notifications  *NotificationStore                                                 // for UI notifications via websocket
	teamStore      *store.TeamStore                                                   // for team persistence
	tokenStore     *store.TokenUsageStore                                             // for token usage tracking

	goals GoalRequester // nil until the goal generator starts

	machineHealth MachineHealthSource // nil until StartMachineHealth (#3444)

	pending   pendingTools  // tool calls started but not finished (PreToolUse hook)
	readiness taskReadiness // one "did this finish unblock others" check at a time per task (#4602, L5)
	hints     promptHints   // whether a prompt may be open on a session's terminal (its latest hook events), for the chat reply
	deepMiss  deepMissCache // screens whose deeper read found no opening rule, for a few seconds (prompt_answer.go, #14581)
	// loginScreens: whether a Claude agent with no transcript yet shows its login screen (#3830).
	loginScreens loginScreens
	// startupScreens: whether an agent that has sent no event yet waits on a prompt its CLI drew at launch (#4543).
	startupScreens loginScreens
	startupWarmWG  sync.WaitGroup // waits for them (tests)
	startupWarming sync.Map       // the ready-state screen reads under way in the background, by key (task #25616)
	// hermesSettle is how long a Hermes agent is given after its welcome line before its first message is typed (the tester: give it a few seconds, #11831); a field so a test need not wait.
	hermesSettle time.Duration
	// hermesFirstWait is how long a Hermes agent's first message waits for its welcome line before the agent gets a notice instead (#11852).
	hermesFirstWait time.Duration
	displayScreens  displayScreenCache  // presentation-only Codex activity evidence (#7974)
	approvalRefresh approvalFeedRefresh // bounded read-only push after a confirmed answer (#8040)
	// screens: captures the read-only pollers (the agent poll) share for a moment (#3887)
	screens screenSnaps
	// hooksRev is the hook set each session's agent loaded at its launch, from its events
	// (session id → revision, #3655 F3). In memory: until a session's next event after a
	// restart it is unknown, and the gate takes the screen rule (the safe side).
	hooksRev sync.Map
	// piLaunchedAt is when Coral started each Pi agent in this server run (session id → time.Time): the Pi extension's handshake is its first hook event, so a Pi agent with none a minute after its launch is listed as not active (hooks_status.go, #11107).
	piLaunchedAt sync.Map
	// liveModes is the permission mode each Claude session's CLI reported with its latest hook event (session id → one of the six words, live_permission_mode.go). In memory: until a session's
	// next event after a restart it is unknown and the dashboard reads the CLI's mode line instead.
	liveModes sync.Map
	// hooksNoRev: sessions that sent an event without a revision, for the "out of date" log.
	hooksNoRev sync.Map
	// hooksRefreshing: sessions with a refresh-hooks in progress, so a second request at once
	// gets 409 instead of a second sleep and wake (#3685). onRefreshHeld (tests only) runs while
	// a refresh holds its session.
	hooksRefreshing sync.Map
	onRefreshHeld   func(sessionID string)

	autoAccept    *AutoAcceptor    // answers approval prompts for auto-accept sessions (auto_accept.go)
	autoRecommend *AutoRecommender // answers a question with its Recommended option when the team has that on (auto_recommend.go)

	// autoAcceptOrder orders an enable's store write against a disable-all and a per-session Stop (auto_accept.go). autoAcceptStops counts both; an enable that began
	// before one must not turn the run on after it. The Cloud Hub sends a disable-all the moment an owner lowers a machine's access and does not wait for an enable that is still deciding.
	autoAcceptOrder sync.Mutex
	autoAcceptStops atomic.Uint64
	// onAutoEnableDeciding (tests only) runs after an enable passed its checks and before its write, the window the order closes.
	onAutoEnableDeciding func()

	wsList    wsTickCache // one /ws/coral build shared by all clients (ws_shared_list.go)
	wsKick    wsKicker    // prompt /ws/coral rebuilds after state changes (ws_kick.go)
	memoryIDs memoryIDs   // the ids the memory list issued (sessions_memory.go, #7454)

	// captureCache keeps each session's last poll capture with the backend's output stamp
	// (#3439): while the pane has printed nothing, the poll reuses it instead of capture-pane.
	captureMu    sync.Mutex
	captureCache map[string]cachedCapture

	// logStatusCache avoids rereading each agent's bounded log tail on every
	// sidebar poll. Entries are invalidated by size/mtime and capped so a
	// burst of short-lived sessions cannot grow memory without bound.
	logStatusMu       sync.Mutex
	logStatusCache    map[string]cachedLogStatus
	logWarmMu         sync.Mutex
	logWarm           map[string]bool
	logWarmSem        chan struct{}
	transcriptWarmMu  sync.Mutex
	transcriptWarm    map[string]bool
	transcriptPending map[string]bool
	transcriptWarmSem chan struct{}
	// resumeCache avoids repeating the authoritative live-session lookup on
	// every one-second chat poll. Session IDs are immutable; the cached value
	// is still loaded from the database and is never taken from the client.
	resumeMu    sync.Mutex
	resumeCache map[string]string
	// restarting: the sessions with a restart or resume running (beginRestart, #5213).
	restarting sync.Map
	// restartQueued: the sessions whose Orchestrator restart waits for their next idle (#15112).
	restartQueued sync.Map
	// chatMeta caches the live-session record a chat request needs (#3438).
	chatMeta    *chatMetaCache
	resumeKnown map[string]bool

	cachePrune sessionCachePruneState // session_cache_prune.go

	// person tracks a person's first messages and the turns they start, for the new-user funnel (#10004); in memory only.
	person personMarks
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
	if err := decodeJSON(r, &body); err != nil {
		errBadRequest(w, "invalid JSON")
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

// resolveModel returns the effective model for a launch. A non-empty
// requestModel always wins (after trimming whitespace). Otherwise it falls
// back to the user's default_model_<agentType> setting. Returns "" if
// neither is set. Terminal agents never receive a model.
func (h *SessionsHandler) resolveModel(ctx context.Context, agentType, requestModel string) string {
	return h.resolveModelFor(ctx, agentType, requestModel, false)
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

// defaultModelFromSettings looks up default_model_<agentType> in an already-loaded
// settings map. Used by LaunchTeam to avoid re-reading settings per agent.
// Terminal agents never receive a model.
func defaultModelFromSettings(settings map[string]string, agentType, requestModel string) string {
	return defaultModelForRole(settings, agentType, requestModel, false)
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
		currentDir:      background.NewCurrentDirFinder(reader.CurrentDirectory),
		autoWake:        autoWaker{sleep: background.SleepCtx, now: time.Now},
		exits:           exitWatch{after: defaultAfter},
		startupScreens:  loginScreens{stampDecides: true},
		hermesSettle:    3 * time.Second,
		hermesFirstWait: hermesFirstMessageWait,
		inOldTmux: func(ctx context.Context, name string) bool {
			return tmux.HasPrivateAgentSession(ctx, tmux.PrivateSocketPath(cfg.CoralDir()), name)
		},
		db:                db,
		ss:                store.NewSessionStore(db),
		ts:                store.NewTaskStore(db),
		subagents:         store.NewSubagentStore(db),
		gs:                store.NewGitStore(db),
		bs:                bs,
		cfg:               cfg,
		terminal:          terminal,
		jsonl:             reader,
		boardStatus:       newReplyCache(0),
		backend:           backend,
		logStatusCache:    make(map[string]cachedLogStatus),
		logWarm:           make(map[string]bool),
		logWarmSem:        make(chan struct{}, 4),
		transcriptWarm:    make(map[string]bool),
		transcriptPending: make(map[string]bool),
		transcriptWarmSem: make(chan struct{}, 4),
		resumeCache:       make(map[string]string),
		chatMeta:          newChatMetaCache(),
		resumeKnown:       make(map[string]bool),
	}
	if bs != nil { // a file another team just shared moves the Inbox count now, not at the feed's next 5 s tick (#15645)
		bs.OnArtifactsChanged(h.kickWS)
		bs.OnInboxChanged(h.kickWS) // a question, an Operator wait or a proposal: the feed carries the Inbox's new signatures now (task #24634)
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
	if cached, ok := h.logStatusCache[path]; ok && cached.info != nil && os.SameFile(cached.info, info) && cached.size == info.Size() && cached.modTime.Equal(info.ModTime()) {
		value := cloneLogStatus(cached.value)
		value["staleness_seconds"] = time.Since(info.ModTime()).Seconds()
		h.logStatusMu.Unlock()
		return value
	}
	var prev *logTail
	if cached, ok := h.logStatusCache[path]; ok {
		prev = cached.tail
	}
	h.logStatusMu.Unlock()
	value, tail := readLogTail(path, prev)
	if tail != nil {
		info = tail.info // the stat the status was read with
	}
	h.logStatusMu.Lock()
	if len(h.logStatusCache) >= 512 {
		for key := range h.logStatusCache {
			delete(h.logStatusCache, key)
			break
		}
	}
	h.logStatusCache[path] = cachedLogStatus{info: info, size: info.Size(), modTime: info.ModTime(), value: cloneLogStatus(value), tail: tail}
	h.logStatusMu.Unlock()
	return value
}

func (h *SessionsHandler) readyLogStatus(path string) (map[string]any, bool) {
	if path == "" {
		return nil, false
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, false
	}
	h.logStatusMu.Lock()
	defer h.logStatusMu.Unlock()
	cached, ok := h.logStatusCache[path]
	if !ok || cached.info == nil || !os.SameFile(cached.info, info) || cached.size != info.Size() || !cached.modTime.Equal(info.ModTime()) {
		return nil, false
	}
	value := cloneLogStatus(cached.value)
	value["staleness_seconds"] = time.Since(info.ModTime()).Seconds()
	return value, true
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

// writeJSON is a package-local alias for httputil.WriteJSON.
// Kept as a short name since it's called 220+ times across route handlers.
var writeJSON = httputil.WriteJSON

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
	if m == nil || m.Text == "" {
		return nil
	}
	text := m.Text
	if out, err := secrets.Redactor().Text([]byte(text)); err == nil {
		text = string(out)
	} else {
		return nil // a text that cannot be checked is not passed on
	}
	if r := []rune(text); len(r) > lastMessageMaxChars {
		text = string(r[:lastMessageMaxChars])
	}
	return map[string]any{"role": m.Role, "text": text, "at": m.At}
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
