package routes

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/background"
	"github.com/subgentic/coral/internal/lrucache"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/store"
)

// sessionsHandlerSessions holds the SessionsHandler fields that only the sessions area (sessions*, session_*, agent_*, chat, restart, wake and startup files) uses.
type sessionsHandlerSessions struct {
	locks agentLocks // one lock per agent for whatever answers or closes a prompt on its screen (agent_lock.go)

	refreshRoots sync.Map // the folder a files refresh resolved for an agent, kept for refreshRootTTL (#13079)

	// newUUID, when set, makes this handler's new session ids (a test that compares two handlers gives both the same ones without
	// touching the package variable, so such tests can run in parallel, #4982); nil is generateUUID.
	newUUID func() string

	// Timings and seams of a restart, resume and team launch, per handler, so a test sets one without touching a process-wide variable and can run in parallel (#6991, as newUUID). nil: the default of sessions_lifecycle.go.
	afterTeamSlotFn func(d time.Duration, f func())

	paneSettle *time.Duration
	killGrace  *time.Duration

	// inOldTmux reports an agent session still running in Coral's private tmux server, for a
	// pty Coral's wake (#3634). Tests replace it.
	inOldTmux func(ctx context.Context, sessionName string) bool
	// autoWake is the start's wake of the agents running when a pty Coral stopped (#3636).
	autoWake autoWaker
	// exits is the notice and auto-resume for agents that died on their own (#3613).
	exits exitWatch
	// cliVersionOf finds a CLI's version (agent.CLIVersion; tests replace it), and
	// cliVersionTried the sessions a missing version was already looked up for (#3573).
	cliVersionOf    func(settings map[string]string, agentType string) string
	cliVersionTried sync.Map

	// healthOn is the last health state read of every team, for the rows when a read fails (#5119).
	healthOn healthOnMemo

	subagents *store.SubagentStore

	handoffs handoffLimiter // when each agent was last handed its board messages at its turn's end (#10996)

	currentDir func(ctx context.Context, a background.AgentInfo) string // where an agent is now, when that is another worktree of its repository (#11704)

	goals GoalRequester // nil until the goal generator starts

	// loginScreens: whether a Claude agent with no transcript yet shows its login screen (#3830).
	loginScreens loginScreens

	startupWarmWG  sync.WaitGroup // waits for them (tests)
	startupWarming sync.Map       // the ready-state screen reads under way in the background, by key (task #25616)

	displayScreens  displayScreenCache  // presentation-only Codex activity evidence (#7974)
	approvalRefresh approvalFeedRefresh // bounded read-only push after a confirmed answer (#8040)
	// screens: captures the read-only pollers (the agent poll) share for a moment (#3887)
	screens screenSnaps

	memoryIDs memoryIDs // the ids the memory list issued (sessions_memory.go, #7454)

	// captureCache keeps each session's last poll capture with the backend's output stamp
	// (#3439): while the pane has printed nothing, the poll reuses it instead of capture-pane.
	captureMu    sync.Mutex
	captureCache lrucache.Cache[string, cachedCapture] // sized for the agents there are (sizeSessionCaches); the capture used longest ago goes when it is full, never all of them (task #29009)

	// logStatusCache avoids rereading each agent's bounded log tail on every
	// sidebar poll. Entries are invalidated by size/mtime and capped so a
	// burst of short-lived sessions cannot grow memory without bound: the cap follows the number of
	// agents (sizeSessionCaches) and the entry used longest ago goes first (task #29009).
	logStatusMu       sync.Mutex
	logStatusCache    lrucache.Cache[string, cachedLogStatus]
	cacheFloorTest    atomic.Int64 // when above zero, the floor of the per-agent caches in place of their own (a test only; cacheFloor)
	cacheAgents       atomic.Int64 // the agent count the per-agent caches were last sized for, plus one (sizeSessionCaches)
	logWarmMu         sync.Mutex
	logWarm           map[string]bool
	logWarmSem        chan struct{}
	transcriptWarmMu  sync.Mutex
	transcriptWarm    map[string]bool
	transcriptPending map[string]bool
	transcriptWarmSem chan struct{}
	// warmKick: the feed's first build took the fast path and left rows enrichment_pending; when the last log and transcript warm-up ends the feed is kicked, so the
	// full rows follow as a coral_diff instead of at the next poll (task #26922).
	warmKick atomic.Bool
	// resumeCache avoids repeating the authoritative live-session lookup on
	// every one-second chat poll. Session IDs are immutable; the cached value
	// is still loaded from the database and is never taken from the client.
	resumeMu    sync.Mutex
	resumeCache map[string]string
	// restarting: the sessions with a restart or resume running (beginRestart, #5213).
	restarting sync.Map

	resumeKnown map[string]bool

	cachePrune sessionCachePruneState // session_cache_prune.go
}

// sessionsHandlerPrompts holds the SessionsHandler fields that only the prompts and permissions area (prompt_*, dialog_*, auto_accept*, human_send*, codex_*) uses.
type sessionsHandlerPrompts struct {
	// the spend queues' priced commands (task #24846, pending_tool.go): whether any budget prices one, and its look at a command; nil: none
	spendActive func(ctx context.Context) bool
	spendMatch  func(ctx context.Context, team, agent, command string) (string, func())

	episodes dialogEpisodes // the prompts the dialog timeout closed, each once (dialog_timeout.go)

	// noticeInStep runs a close's notice in step with the close (tests); in Coral it runs on a goroutine outside the agent's lock (dialog_timeout.go afterClose).
	noticeInStep bool

	resourceHook   *resources.Hook        // the resource queue's shell hook (#13645); nil when the queue is off
	resourcePolicy *resources.PolicyStore // which agent types the hook holds, and the veto floors (design-14170 Areas 8, 9); nil: the default policy

	codexPermissionWatches sync.Map // sanitized, unconfirmed Codex approval candidates (#8471)

	// sendGate lets a person's messages through to each agent one at a time (#4587, human_send.go).
	sendGate humanSendGate
	// holds are the person's chat messages held while their agent waits on a box (#6610, human_send_hold.go).
	holds personHolds
	// answers is each agent's last answered prompt, for the live row's last_answer: a second device that shows the card says who got there first (#10301).
	answers promptAnswers
	// sends is each agent's person-typed messages not yet in its transcript, for the live row's pending_sends: a second screen shows them as sent (#10467).
	sends pendingSends

	deepMiss deepMissCache // screens whose deeper read found no opening rule, for a few seconds (prompt_answer.go, #14581)

	autoRecommend *AutoRecommender // answers a question with its Recommended option when the team has that on (auto_recommend.go)

	// autoAcceptOrder orders an enable's store write against a disable-all and a per-session Stop (auto_accept.go). autoAcceptStops counts both; an enable that began
	// before one must not turn the run on after it. The Cloud Hub sends a disable-all the moment an owner lowers a machine's access and does not wait for an enable that is still deciding.
	autoAcceptOrder sync.Mutex
	autoAcceptStops atomic.Uint64
	// onAutoEnableDeciding (tests only) runs after an enable passed its checks and before its write, the window the order closes.
	onAutoEnableDeciding func()
}

// sessionsHandlerArtifacts holds the SessionsHandler fields that only the artifacts area (artifact_*, artifacts*, edit_send, diff_comments, review_drafts) uses.
type sessionsHandlerArtifacts struct {
	// commentOwner names the owner on new artifact comments (nil: this computer's user, #5176); commentLimit is the per-author write rate limit.
	commentOwner commentOwnerIdentity
	// editPost posts the message of Send to agent with the diff; nil is the board store's own post (a test sets it to make the post fail, #13802).
	editPost         func(ctx context.Context, project, content string) error
	commentLimit     commentLimiter
	changeLocks      sync.Map // artifact id -> *sync.Mutex: the lock of one artifact's Request changes words (#13976)
	changeClaims     sync.Map // comment id -> struct{}: the notice of a Request changes comment is being delivered (#13998)
	changeDelivering func()   // a test's hook: called after the notice is claimed and the lock released, before it is delivered (nil outside tests)

	replyNudgeSend func(ctx context.Context, project, sessionName, text string) error // how a reminder to answer in a comment thread is typed (nil: through boardHandler); a test sets it (#11722)
}

// sessionsHandlerWebSocket holds the SessionsHandler fields that only the websocket area (websocket*, ws_*) uses.
type sessionsHandlerWebSocket struct {
	// wsBuildHook, when set by a test before any connection, runs at the start of every shared local build of the websocket list (#6991).
	wsBuildHook func()

	// statusReadsAsleepTranscripts, set by a test, makes team status read a sleeping or archived agent's transcript as it did before goal #501's N2: the differential test compares the two (task #29006).
	statusReadsAsleepTranscripts bool

	// wsHeartbeat overrides wsHeartbeatInterval when set (nanoseconds; tests).
	wsHeartbeat atomic.Int64

	// remoteAfter is the timer of the feed's remote-change debounce (nil: time.After); a test supplies its own to fire the window itself, not by waiting for it (#5942).
	remoteAfter func(time.Duration) <-chan time.Time

	wsList wsTickCache // one /ws/coral build shared by all clients (ws_shared_list.go)
	wsKick wsKicker    // prompt /ws/coral rebuilds after state changes (ws_kick.go)
}

// sessionsHandlerLaunch holds the SessionsHandler fields that only the launch area (sessions_launch*, launch_*, agent_launch*) uses.
type sessionsHandlerLaunch struct {
	// templateReminders creates the reminders a template's role brings for the member just started (template_reminders.go); nil until the server wires it.
	templateReminders func(ctx context.Context, board, sessionID string, rs []templateReminder) (int, []string)

	// piModelCheck says a Pi model is not one Pi lists (#11105); nil until the server wires it.
	piModelCheck func(ctx context.Context, model string) string

	// modelValues is the model picker's list for an agent type, which the Orchestrator's restart onto a model is checked against (task #28310); nil until the server wires it.
	modelValues func(ctx context.Context, agentType string) []string

	roleRes roleReservations // #3543: numbered names picked for launches not yet subscribed

	// waitsMemo is the last answer of what waits on the live rows, kept a few seconds (#11455).
	waitsMemo waitsOnMemo
}

// sessionsHandlerTasks holds the SessionsHandler fields that only the tasks area (tasks.go, task_*, board_task_*, sessions_tasks, agent_tasks, completion_review) uses.
type sessionsHandlerTasks struct {
	claimReNotices claimReNotices // the task each agent was last re-told about when its turn ended with it unclaimed (#19802)

	readiness taskReadiness // one "did this finish unblock others" check at a time per task (#4602, L5)
}

// sessionsHandlerHistory holds the SessionsHandler fields that only the agent history area (agent_history, agent_board_search) uses.
type sessionsHandlerHistory struct {
	historyCap    int              // the most matches one history search keeps; 0 is maxHistoryMatches (tests set it)
	historyBudget time.Duration    // how long one history search may read transcripts; 0 is historyBudgetNamed (tests set it, #25052)
	historyNow    func() time.Time // the clock the budget reads; nil is time.Now (a test's clock moves by steps: Windows' clock is too coarse for a 1 ns budget, task #26970)

	// searchRate is the per-member rate limit of the agent search, refusals counted (#11048).
	searchRate searchGuard
}

// sessionsHandlerSystem holds the SessionsHandler fields that only the system area (system*, hooks_status) uses.
type sessionsHandlerSystem struct {
	// piLaunchedAt is when Coral started each Pi agent in this server run (session id → time.Time): the Pi extension's handshake is its first hook event, so a Pi agent with none a minute after its launch is listed as not active (hooks_status.go, #11107).
	piLaunchedAt sync.Map

	// hooksRefreshing: sessions with a refresh-hooks in progress, so a second request at once
	// gets 409 instead of a second sleep and wake (#3685). onRefreshHeld (tests only) runs while
	// a refresh holds its session.
	hooksRefreshing sync.Map
	onRefreshHeld   func(sessionID string)
}

// sessionsHandlerChief holds the SessionsHandler fields that only the chief and orchestrator area (chief_*, health_*, orchestrator_*) uses.
type sessionsHandlerChief struct {
	// restartQueued: the sessions whose Orchestrator restart waits for their next idle (#15112).
	restartQueued sync.Map
}

// sessionsHandlerFiles holds the SessionsHandler fields that only the files area (branches, file_*) uses.
type sessionsHandlerFiles struct {
	branches BranchesSource // the worktrees of the repositories the live agents work in (branches.go); nil until the server wires it
}
