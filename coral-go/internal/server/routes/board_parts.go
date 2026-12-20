package routes

import (
	"context"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// boardHandlerSessions holds the BoardHandler fields that only the sessions area (sessions*, session_*, agent_*, chat, restart, wake and startup files) uses.
type boardHandlerSessions struct {
	// contextReset is the Context reset service's per-agent line (#15066).
	contextReset func(sessionName string) (ContextResetLine, bool)
}

// boardHandlerBoard holds the BoardHandler fields that only the board and messages area (board.go, board_*, message_*, notifications, saved, away, reminders) uses.
type boardHandlerBoard struct {
	setFieldImages func(ctx context.Context, project, kind, owner string, pictures map[string][]board.GoalImage) error // nil: the store; a test's seam (#20758)
	nameRule       func(w http.ResponseWriter, ctx context.Context, project, name, exceptSessionName string) bool      // names are unique in a team, archived agents included (#19673)
	moverRule      func(w http.ResponseWriter, r *http.Request, project, name, sessionName string) bool                // a merge mover's name is not a join's to claim (#25037)

	proposalNow func() time.Time // a test's clock for the proposal sweeps (expiry and stuck claims); nil is time.Now

	// artifactNudge reminds an agent whose own post links a claude.ai artifact (#6583); nil: never.
	artifactNudge *ClaudeArtifactNudger

	sleepPausedAt map[string]time.Time // when each sleep pause was made in this process (zero for one restored at startup): a lift on what an agent was seen doing earlier must not undo a later one (#11204)

	pauseMu      sync.Mutex                                                                 // one pause change at a time, its check, maps and stored row together (Security on #119)
	keepQuestion func(ctx context.Context, project string, old *board.RegisteredWait) error // keeps an operator question as an ask (#11919); nil: postKeptQuestion. A seam for tests

	autoAttach                    *AutoAttacher // #3515: an agent's linked images and Markdown
	writeTaskArtifact             func(context.Context, *board.Task, string) error
	reminderMu                    sync.Mutex
	reminders                     map[string]context.CancelFunc
	subscriberReminderIntervals   map[string]int
	subscriberReminderGenerations map[string]uint64
	// subscriberReminderFire holds one mutex per active subscriber reminder.
	// The firing goroutine holds it across its cancellation check and the
	// nudge, so stopping a reminder can wait for an in-flight nudge.
	subscriberReminderFire map[string]*sync.Mutex
	// subscriberReminderOps serializes durable-store plus timer changes for one
	// team/subscriber so concurrent replace and remove cannot interleave.
	subscriberReminderOps map[string]*sync.Mutex
	// reminderExited, when set, runs as a reminder goroutine ends, after its cleanup (tests:
	// a replaced reminder's old goroutine must not clear the new one, #3788).
	reminderExited atomic.Pointer[func()]
	// deleteSubscriberReminder is the durable delete; tests inject failures.
	deleteSubscriberReminder func(ctx context.Context, project, subscriber string) error

	// operatorWaker wakes a sleeping agent, whoever put it to sleep, for the Operator's own answer to its question (#19901); an archived agent is not woken. nil: nothing is woken.
	operatorWaker func(ctx context.Context, sessionID string) bool
	// assignWaker wakes a sleeping assignee when the board's Orchestrator seat assigns or reassigns a task to it (#28366). nil: nothing is woken.
	assignWaker func(r *http.Request, project, assignee string) (string, bool)
	// sessionThinking returns the thinking level a board session is set to, "" when it has none or is not known (#8915).
	sessionThinking func(ctx context.Context, sessionName string) string

	// clearBoardChatFlags removes the deleted board's mailbox flags from the separate sessions database.
	clearBoardChatFlags func(ctx context.Context, project string) error

	// memberNames maps a renamed member's board id to the display name the dashboard gave their agent (SetMemberNameLookup, #17421). Nil: none.
	memberNames func(ctx context.Context, project string) map[string]string

	// commentReadStamp is told which messages a member's coral-board read returned, to stamp the comments they delivered (#14130, SetCommentReadStamp). Nil: none.
	commentReadStamp func(ctx context.Context, project, readerSession string, messageIDs []int64)

	// waitingComments lists the Operator's comments sent to an agent that it has not answered, for GET /api/waiting-on-agent (SetWaitingComments, #19916). Nil: none.
	waitingComments func(ctx context.Context) ([]store.WaitingComment, error)

	// hubOperatorAllowed reports whether a tunnel request may act as the Operator
	// (#3404); nil means never.
	hubOperatorAllowed func(*http.Request) bool
	// background counts the fire-and-forget work a request starts after it answers
	// (notifications, wait resolution), all of which use the store,
	// so a shutdown or a test can wait for it before closing the store (#3486).
	background sync.WaitGroup
	// taskArtifactLocks serialises the after-the-reply writes of one task's changes.diff (task id -> *sync.Mutex), so two
	// completions of the same task close together (complete then cancel, or a retry) write one after the other, never
	// interleaved. Each write is atomic already (a rename into place); this keeps a slower, older diff from landing last.
	taskArtifactLocks sync.Map
}

// boardHandlerArtifacts holds the BoardHandler fields that only the artifacts area (artifact_*, artifacts*, edit_send, diff_comments, review_drafts) uses.
type boardHandlerArtifacts struct {
	listGate   listGate       // how many builds of the cross-team list run at once (#26161)
	countCache allCountCache  // the cross-team list's answers to a count-only read (#18623)
	itemsCache teamItemsCache // the built list of a team's artifacts, kept for a walk of its pages (#13522)

	reviewPost func(ctx context.Context, project, msg string) error // a test's replacement for posting the approval message (team_artifact_review.go)

	// goalThreads says, per goal subject key, how many open comment threads it has (#21989); a read that marks nothing; nil: none.
	// reviewNotes says, per artifact id, the latest Request-changes note the Operator left (#21989); a read that marks nothing; nil: none.
	reviewNotes func(ctx context.Context) (map[string]string, error)
	// agentReplies says, per artifact id, the newest agent reply in its send-back thread (task #22827); nil: none.
	agentReplies func(ctx context.Context) (map[string]store.AgentReplyNote, error)
	goalThreads  func(ctx context.Context) (map[string]int, error)
	// draftCounts says, per artifact id, how many draft comments the owner holds on that exact version (#21194, #21189); nil: none. Only the owner's own list carries it.
	draftCounts func(r *http.Request) (map[string]int, error)
	// reviewDrafts sends the owner's draft comments with a decision (#21195); nil: a decision takes none.
	reviewDrafts ReviewDraftSender
}

// boardHandlerCrossTeam holds the BoardHandler fields that only the cross-team area (cross_team*, received_*) uses.
type boardHandlerCrossTeam struct {
	alsoMu sync.Mutex // serialises adding a later receipt to a received row (#4449)

	// received limits the files other Corals push (cross-team artifacts).
	received receivedLimiter
	// allowlistFlag reads the global switch that puts the cross-team allowlist in force (#5508).
	allowlistFlag func(ctx context.Context) bool
	// chiefBoard reads the board the Operator recorded as Chief's team (chief_team, #11508); nil or "": none.
	chiefBoard func(ctx context.Context) string
	// chiefFronts reads the team the Operator named in Settings > Teams and Chief (chief_fronts: a board's id or its name); nil or "": none (#12411).
	chiefFronts func(ctx context.Context) string

	// listEdits limits how often one owner session edits a board's list (#5508).
	listEdits editLimiter
	// hubSwitches limits Coral Hub's requests to turn a team's cross-team switches on or off (#5572); hubCrossTeamLock reads the local lock.
	hubSwitches      hubSwitchLimiter
	hubCrossTeamLock func(ctx context.Context) (bool, error)
	// links is the cross-team link table Coral Hub's snapshots fill (#5572); linksSeenRead and linksSeenWrite keep the one-way "a hub advertised links" flag; ownServerID reads this computer's
	// Coral Hub server id; linkClock is the clock (tests inject one).
	links          linkTable
	linksSeenRead  func(ctx context.Context) (bool, error)
	linksSeenWrite func(ctx context.Context) error
	ownServerID    func(ctx context.Context) (string, error)
	linkClock      func() time.Time
	// relayCoarse are the coarse limits on what one source Coral can push (#5514).
	relayCoarse relayCoarseLimits
	// relay sends a cross-team message to another Coral through Coral Hub (#3489).
	relay RelaySender
	// relayArtifact sends a file to another Coral through Coral Hub (cross-team artifacts).
	relayArtifact RelayArtifactSender
}

// boardHandlerInbox holds the BoardHandler fields that only the inbox and Needs you area (needs_you*, inbox_*, operator_*, board_ask*) uses.
type boardHandlerInbox struct {
	goalDoneNow func() time.Time // the clock of the "Goal looks done" quiet period (#12161); nil is time.Now
	// goalDoneQuiet reads the quiet period (goal_done_quiet_minutes, #12161); nil: 15 minutes.
	goalDoneQuietFn func(ctx context.Context) time.Duration

	inboxSettings func(ctx context.Context) (map[string]string, error) // the settings the Needs you switches read (#12144); nil: every kind on, every team included

	// needsYouAgents lists the agents waiting on the Operator for GET /api/needs-you (SetNeedsYouAgents). Nil: none.
	needsYouAgents func(r *http.Request) ([]NeedsYouItem, error)
	// agentAsks lists the open questions of single agents (no team) for GET /api/operator-asks and Needs you (#18106). Nil: none.
	agentAsks func(r *http.Request) []operatorAskRow

	// needsYouRemotes: on a self-hosted Hub, how GET /api/needs-you reads its computers too (SetNeedsYouRemotes, #15380). Nil: this Coral's own answer alone.
	needsYouRemotes *NeedsYouRemotes
	// needsYouMemberFull lists the live Full grants of Hub people for GET /api/needs-you (SetNeedsYouMemberFull, #20581). Nil: none.
	needsYouMemberFull func(ctx context.Context) ([]NeedsYouItem, error)
	// needsYouSkills lists the skills waiting for approval for GET /api/needs-you (SetNeedsYouSkills). Nil: none.
	needsYouSkills func(ctx context.Context) ([]NeedsYouItem, error)
	// needsYouDeviceKeys lists the device keys a signed message added or raised in the last day (#20515 M4). Nil: none.
	needsYouDeviceKeys func(ctx context.Context) ([]NeedsYouItem, error)
	// needsYouTeamLaunches lists the linked teams a seat started in the last day (#27315). Nil: none.
	needsYouTeamLaunches func(ctx context.Context) ([]NeedsYouItem, error)
}

// boardHandlerTasks holds the BoardHandler fields that only the tasks area (tasks.go, task_*, board_task_*, sessions_tasks, agent_tasks, completion_review) uses.
type boardHandlerTasks struct {
	spendClaim SpendClaimFunc                                   // hold_new_work at a claim (task #24845); nil: no budget holds
	spendSlow  func(ctx context.Context, project, agent string) // cheaper_model after a claim (task #24847); nil: no budget switches models

	selfTaskMu sync.Mutex // makes the one-per-title check and the creation of a self task one step (#11247)

	// taskCounts keeps each board's artifact count per task for a few seconds (taskArtifactCounts, #8591).
	taskCounts taskCountCache
}

// boardHandlerChief holds the BoardHandler fields that only the chief and orchestrator area (chief_*, health_*, orchestrator_*) uses.
type boardHandlerChief struct {
	checkSnapDir string            // where the approved scripts' snapshots live (custom checks, #20176)
	checkTokens  CheckTokenRevoker // ends a check's live run tokens
	snapMu       sync.Mutex        // a snapshot is taken and its check stored, or the unused ones dropped, one at a time (#20220)
}

// boardHandlerGoals holds the BoardHandler fields that only the goals area (board_goal*, goal_*) uses.
type boardHandlerGoals struct {
	// goalReqWake is when each target board had its Orchestrators last woken for a goal request (#7361): one wake per few minutes, with the count, so a loop cannot make a paid turn per request.
	goalReqWake sync.Map
	// goalLinks limits the Hub service's reads of GET /api/goal-links per asker (#7411).
	goalLinks goalLinksLimiter
}

// boardHandlerAutomation holds the BoardHandler fields that only the automation area (schedule*, workflow*, reminders*) uses.
type boardHandlerAutomation struct {
	auto automationDeps // the workflows a team's Orchestrator proposes (#21505)
}

// boardHandlerHub holds the BoardHandler fields that only the hub area (hub_*, cloud_*) uses.
type boardHandlerHub struct {
	// hubNotices drops a repeated Coral Hub notice (#3489).
	hubNotices hubNoticeSeen
}
