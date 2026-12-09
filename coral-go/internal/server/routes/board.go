package routes

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"github.com/subgentic/coral/internal/operatortouch"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/ptymanager"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/store"
)

const taskNudge = "You have tasks available. Run 'coral-board task claim' to start."

// A task-specific notice must claim that task, not a different FIFO candidate.
// Generic availability notices continue to use taskNudge and normal queue order.
// It names the task's required outputs (task #25372), so the agent knows what completing it takes before it claims it.
func taskClaimNudge(taskID int64, outputs []string) string {
	return fmt.Sprintf("[Task #%d available] Run 'coral-board task claim %d' to claim it when your current task is done.", taskID, taskID) + board.TypedOutputs(taskID, outputs)
}

// BoardHandler handles message board HTTP endpoints.
type BoardHandler struct {
	spendClaim     SpendClaimFunc                                                                                      // hold_new_work at a claim (task #24845); nil: no budget holds
	spendSlow      func(ctx context.Context, project, agent string)                                                    // cheaper_model after a claim (task #24847); nil: no budget switches models
	spendButtons   SpendButtonFunc                                                                                     // the spend queues' question buttons (task #24845)
	setFieldImages func(ctx context.Context, project, kind, owner string, pictures map[string][]board.GoalImage) error // nil: the store; a test's seam (#20758)
	nameRule       func(w http.ResponseWriter, ctx context.Context, project, name, exceptSessionName string) bool      // names are unique in a team, archived agents included (#19673)
	moverRule      func(w http.ResponseWriter, r *http.Request, project, name, sessionName string) bool                // a merge mover's name is not a join's to claim (#25037)
	countCache     allCountCache                                                                                       // the cross-team list's answers to a count-only read (#18623)
	itemsCache     teamItemsCache                                                                                      // the built list of a team's artifacts, kept for a walk of its pages (#13522)
	goalDoneNow    func() time.Time                                                                                    // the clock of the "Goal looks done" quiet period (#12161); nil is time.Now
	// goalDoneQuiet reads the quiet period (goal_done_quiet_minutes, #12161); nil: 15 minutes.
	goalDoneQuietFn func(ctx context.Context) time.Duration
	proposalNow     func() time.Time // a test's clock for the proposal sweeps (expiry and stuck claims); nil is time.Now
	selfTaskMu      sync.Mutex       // makes the one-per-title check and the creation of a self task one step (#11247)
	// goalReqWake is when each target board had its Orchestrators last woken for a goal request (#7361): one wake per few minutes, with the count, so a loop cannot make a paid turn per request.
	goalReqWake sync.Map
	// goalLinks limits the Hub service's reads of GET /api/goal-links per asker (#7411).
	goalLinks goalLinksLimiter
	// artifactNudge reminds an agent whose own post links a claude.ai artifact (#6583); nil: never.
	artifactNudge                 *ClaudeArtifactNudger
	inboxSettings                 func(ctx context.Context) (map[string]string, error) // the settings the Needs you switches read (#12144); nil: every kind on, every team included
	bs                            *board.Store
	auto                          automationDeps // the workflows a team's Orchestrator proposes (#21505)
	terminal                      ptymanager.SessionTerminal
	mu                            sync.RWMutex
	paused                        map[string]bool                                                            // in-memory set of paused project names
	touches                       *operatortouch.Recorder                                                    // the Operator's touches, counted for the Analytics tab (#11225); nil: not recorded
	sleepPausedAt                 map[string]time.Time                                                       // when each sleep pause was made in this process (zero for one restored at startup): a lift on what an agent was seen doing earlier must not undo a later one (#11204)
	sleepPaused                   map[string]bool                                                            // the paused boards whose pause sleep or Coral's restart put there, which auto-wake lifts (#286)
	pauseMu                       sync.Mutex                                                                 // one pause change at a time, its check, maps and stored row together (Security on #119)
	keepQuestion                  func(ctx context.Context, project string, old *board.RegisteredWait) error // keeps an operator question as an ask (#11919); nil: postKeptQuestion. A seam for tests
	notifyFn                      func(project string)                                                       // triggers an immediate notification pass for project's board
	changeWords                   func(r *http.Request, project, hex, text string) (ChangeWords, error)      // the thread comment and the agent's notice of a Request changes with words (#13976)
	reviewPost                    func(ctx context.Context, project, msg string) error                       // a test's replacement for posting the approval message (team_artifact_review.go)
	coralDir                      string
	checkSnapDir                  string            // where the approved scripts' snapshots live (custom checks, #20176)
	checkTokens                   CheckTokenRevoker // ends a check's live run tokens
	snapMu                        sync.Mutex        // a snapshot is taken and its check stored, or the unused ones dropped, one at a time (#20220)
	alsoMu                        sync.Mutex        // serialises adding a later receipt to a received row (#4449)
	autoAttach                    *AutoAttacher     // #3515: an agent's linked images and Markdown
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
	// crossTeam rate-limits cross-team messages per sender and target.
	crossTeam crossTeamLimiter
	// received limits the files other Corals push (cross-team artifacts).
	received receivedLimiter
	// allowlistFlag reads the global switch that puts the cross-team allowlist in force (#5508).
	allowlistFlag func(ctx context.Context) bool
	// chiefBoard reads the board the Operator recorded as Chief's team (chief_team, #11508); nil or "": none.
	chiefBoard func(ctx context.Context) string
	// chiefFronts reads the team the Operator named in Settings > Teams and Chief (chief_fronts: a board's id or its name); nil or "": none (#12411).
	chiefFronts func(ctx context.Context) string
	// goalDoneHidden reads the goals hidden from Needs you (goal_done_hidden, #11825); nil: none.
	goalDoneHidden func(ctx context.Context) []string
	// goalDoneRead reads the goals the Operator opened in Needs you (goal_done_read, #11983); nil: none.
	goalDoneRead func(ctx context.Context) []string
	// goalDoneEdit edits one of the two saved lists atomically (#13834): the key, the cap and the edit.
	goalDoneEdit func(ctx context.Context, key string, max int, edit func([]string) []string) ([]string, error)
	// commentNews says, per artifact id, how many replies agents left in the Operator's comment threads that the Operator has not opened (#12026); nil: none.
	commentNews func(ctx context.Context) (map[string]int, error)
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
	// hubNotices drops a repeated Coral Hub notice (#3489).
	hubNotices hubNoticeSeen
	// isArchivedSession reports whether a board session (agentType-sessionID) is
	// an archived agent. Nil means no agent is ever treated as archived.
	isArchivedSession func(ctx context.Context, sessionName string) bool
	// idleWaker wakes an auto-asleep agent (sleep_reason idle) before Coral types something to it, and reports whether the agent is awake (#12111); nil: nothing is woken.
	idleWaker func(ctx context.Context, sessionID string) bool
	// operatorWaker wakes a sleeping agent, whoever put it to sleep, for the Operator's own answer to its question (#19901); an archived agent is not woken. nil: nothing is woken.
	operatorWaker func(ctx context.Context, sessionID string) bool
	// sessionThinking returns the thinking level a board session is set to, "" when it has none or is not known (#8915).
	sessionThinking func(ctx context.Context, sessionName string) string
	// liveSessionType is a live session's agent type by session id (ok false when it has none);
	// board notices are typed only into a live session of the type its name says (#3864).
	// Nil skips that check (a handler without the sessions database).
	liveSessionType func(ctx context.Context, sessionID string) (agentType string, ok bool, err error)
	// clearBoardChatFlags removes the deleted board's mailbox flags from the separate sessions database.
	clearBoardChatFlags func(ctx context.Context, project string) error
	// memberRest says why a member's agent will not read a message now: asleep, terminal gone, ended or archived (SetMemberRestLookup, #13189). Nil: not known.
	memberRest func(ctx context.Context, project, member string) string
	// memberNames maps a renamed member's board id to the display name the dashboard gave their agent (SetMemberNameLookup, #17421). Nil: none.
	memberNames func(ctx context.Context, project string) map[string]string
	// sessionAsleep reports whether a live session is asleep, ended or archived: an approval's message waits for it (SetSessionAsleepLookup). Nil: not known.
	sessionAsleep func(ctx context.Context, sessionID string) bool
	// commentReadStamp is told which messages a member's coral-board read returned, to stamp the comments they delivered (#14130, SetCommentReadStamp). Nil: none.
	commentReadStamp func(ctx context.Context, project, readerSession string, messageIDs []int64)
	// needsYouAgents lists the agents waiting on the Operator for GET /api/needs-you (SetNeedsYouAgents). Nil: none.
	needsYouAgents func(r *http.Request) ([]NeedsYouItem, error)
	// agentAsks lists the open questions of single agents (no team) for GET /api/operator-asks and Needs you (#18106). Nil: none.
	agentAsks func(r *http.Request) []operatorAskRow
	// waitingComments lists the Operator's comments sent to an agent that it has not answered, for GET /api/waiting-on-agent (SetWaitingComments, #19916). Nil: none.
	waitingComments func(ctx context.Context) ([]store.WaitingComment, error)
	// needsYouRemotes: on a self-hosted Hub, how GET /api/needs-you reads its computers too (SetNeedsYouRemotes, #15380). Nil: this Coral's own answer alone.
	needsYouRemotes *NeedsYouRemotes
	// needsYouMemberFull lists the live Full grants of Hub people for GET /api/needs-you (SetNeedsYouMemberFull, #20581). Nil: none.
	needsYouMemberFull func(ctx context.Context) ([]NeedsYouItem, error)
	// needsYouSkills lists the skills waiting for approval for GET /api/needs-you (SetNeedsYouSkills). Nil: none.
	needsYouSkills func(ctx context.Context) ([]NeedsYouItem, error)
	// needsYouDeviceKeys lists the device keys a signed message added or raised in the last day (#20515 M4). Nil: none.
	needsYouDeviceKeys func(ctx context.Context) ([]NeedsYouItem, error)
	// uploads caches per-session upload records for the artifact views.
	uploads uploadDirCache
	// taskCounts keeps each board's artifact count per task for a few seconds (taskArtifactCounts, #8591).
	taskCounts taskCountCache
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
	// contextReset is the Context reset service's per-agent line (#15066).
	contextReset func(sessionName string) (ContextResetLine, bool)
}

// SetHubOperatorAllowed tells the board whether a Coral Hub user may act as the
// Operator (CloudHandler.HubOperatorAllowed).
func (h *BoardHandler) SetHubOperatorAllowed(fn func(*http.Request) bool) {
	h.hubOperatorAllowed = fn
}

// SetOperatorWaker gives the board the way to wake a sleeping agent for the Operator's own answer to it (#19901).
func (h *BoardHandler) SetOperatorWaker(fn func(ctx context.Context, sessionID string) bool) {
	h.operatorWaker = fn
}

// SetIdleWaker gives the board the way to wake an auto-asleep agent for a delivery (#12111).
func (h *BoardHandler) SetIdleWaker(fn func(ctx context.Context, sessionID string) bool) {
	h.idleWaker = fn
}

// SetNameRule gives the board the team's name rule (#19673): it answers a refused join itself and returns true.
func (h *BoardHandler) SetNameRule(fn func(w http.ResponseWriter, ctx context.Context, project, name, exceptSessionName string) bool) {
	h.nameRule = fn
}

// SetMoverRule gives the board the merge queues' say on a join (#25037): it answers a refused join itself and returns true.
func (h *BoardHandler) SetMoverRule(fn func(w http.ResponseWriter, r *http.Request, project, name, sessionName string) bool) {
	h.moverRule = fn
}

// SetArchivedSessionLookup tells the board which sessions are archived agents:
// tasks are never assigned to them and task nudges skip them.
func (h *BoardHandler) SetArchivedSessionLookup(fn func(ctx context.Context, sessionName string) bool) {
	h.isArchivedSession = fn
}

// SetSessionThinkingLookup tells the board how to find the thinking level a board session (agentType-sessionID) is set to: a task claim records it (#8915).
func (h *BoardHandler) SetSessionThinkingLookup(fn func(ctx context.Context, sessionName string) string) {
	h.sessionThinking = fn
}

// SetLiveSessionLookup tells the board how to find a live session's agent type (#3864).
func (h *BoardHandler) SetLiveSessionLookup(fn func(ctx context.Context, sessionID string) (string, bool, error)) {
	h.liveSessionType = fn
}

// SetChangeWords wires the words' half of Request changes (#13976): the thread comment and the agent's notice.
func (h *BoardHandler) SetChangeWords(fn func(r *http.Request, project, hex, text string) (ChangeWords, error)) {
	h.changeWords = fn
}

// SetSessionAsleepLookup tells the board how to find whether a session is asleep, ended or archived (the approval of an artifact says so).
func (h *BoardHandler) SetSessionAsleepLookup(fn func(ctx context.Context, sessionID string) bool) {
	h.sessionAsleep = fn
}

// SetBoardChatFlagsClearer wires the sessions database's cleanup after a board is deleted.
func (h *BoardHandler) SetBoardChatFlagsClearer(fn func(context.Context, string) error) {
	h.clearBoardChatFlags = fn
}

// subscriberArchived reports whether subscriberID's session on project is an
// archived agent.
func (h *BoardHandler) subscriberArchived(ctx context.Context, project, subscriberID string) bool {
	if h.isArchivedSession == nil || subscriberID == "" {
		return false
	}
	sub, err := h.bs.GetProjectSubscription(ctx, project, subscriberID)
	if err != nil || sub == nil || sub.SessionName == "" {
		return false
	}
	return h.isArchivedSession(ctx, sub.SessionName)
}

// refuseArchivedAssignee answers 409 when assignee is an archived agent, or an ended one (killed: assignee_ended, #15293), and
// reports whether it did.
func (h *BoardHandler) refuseArchivedAssignee(w http.ResponseWriter, ctx context.Context, project, assignee string) bool {
	if h.memberRest != nil && assignee != "" && h.memberRest(ctx, project, assignee) == restStopped { // an ended agent never picks the task up and nothing says so (#15293, walk 17 H1)
		writeError(w, http.StatusConflict, "assignee_ended", fmt.Sprintf("%s has ended (it was stopped, not put to sleep) and will not pick up a task: resume it (Inbox > All chats > Continue this chat), or assign the task to an agent that is running", assignee))
		return true
	}
	if !h.subscriberArchived(ctx, project, assignee) {
		return false
	}
	writeError(w, http.StatusConflict,

		"assignee_archived", fmt.Sprintf("%s is archived; unarchive it before assigning it work", assignee),
	)
	return true
}

// SetArtifactNudger sets who reminds an agent that links a claude.ai artifact in its own post (#6583).
func (h *BoardHandler) SetArtifactNudger(n *ClaudeArtifactNudger) { h.artifactNudge = n }

// SetTaskArtifactWriter configures persistence of task patches under .coral.
// SetAutoAttacher turns on auto-attach for agents' own posts (#3515).
func (h *BoardHandler) SetAutoAttacher(a *AutoAttacher) { h.autoAttach = a }

func (h *BoardHandler) SetTaskArtifactWriter(coralDir string, fn func(context.Context, *board.Task, string) error) {
	bindArtifactRevisions(coralDir, h.bs)
	h.coralDir = coralDir
	h.writeTaskArtifact = fn
}

// taskArtifactPath is where a task's changes.diff is kept: by board and id, since ids start again after a restore from an older backup or a reset, and an older board's task of the same id must not be shown
// this one's diff (#6948). The board is a hash of its id, never the id itself, so no board name is a path.
func (h *BoardHandler) taskArtifactPath(boardID string, taskID int64) string {
	return filepath.Join(h.coralDir, "artifacts", "tasks", TaskBoardKey(boardID), strconv.FormatInt(taskID, 10), "changes.diff")
}

// TaskBoardKey is the folder name a board's task diffs are kept under: a "b" and a hash of the board id. The letter keeps a key that happens to be all decimal digits from being taken for an older task folder
// (those are named by their number alone) by the prune's walk (#6948, Security Reviewer Windows's LOW).
func TaskBoardKey(boardID string) string {
	sum := sha256.Sum256([]byte(boardID))
	return "b" + hex.EncodeToString(sum[:8])
}

// taskArtifactTimeout bounds the after-the-reply writing of a task's changes.diff: the agent's working tree is diffed (git diff,
// and one git diff --no-index per untracked file), which on a large tree takes many seconds.
const taskArtifactTimeout = 2 * time.Minute

// persistTaskArtifactAfterReply writes the task's changes.diff after the request has answered, on a context of its own (#217).
// It was written before the reply, on the request's context: on a large working tree that took longer than coral-board's
// 10-second client timeout, so the client reported a failure for a completion that had been committed, the closed connection
// cancelled the request's context, that killed the git it was running, and the artifact was never written ("context canceled").
// It stays best-effort, as before: a failure is logged, never returned.
func (h *BoardHandler) persistTaskArtifactAfterReply(task *board.Task) {
	if task == nil || task.SessionID == nil || *task.SessionID == "" || h.coralDir == "" || h.writeTaskArtifact == nil {
		return
	}
	lock, _ := h.taskArtifactLocks.LoadOrStore(task.ID, &sync.Mutex{})
	h.goBG(func() {
		lock.(*sync.Mutex).Lock() // one write at a time for this task
		defer lock.(*sync.Mutex).Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), taskArtifactTimeout)
		defer cancel()
		h.persistTaskArtifact(ctx, task)
	})
}

func (h *BoardHandler) persistTaskArtifact(ctx context.Context, task *board.Task) {
	if task == nil || h.coralDir == "" || h.writeTaskArtifact == nil {
		return
	}
	// A task completed by the API key, the command line or the dashboard has no agent session,
	// so no working tree to take the changes from: nothing to persist, which is normal (#4098:
	// the soak logged this as a warning for every such task).
	if task.SessionID == nil || *task.SessionID == "" {
		slog.Debug("task changes not persisted: the task has no agent session", "task_id", task.ID, "board", task.BoardID)
		return
	}
	if err := h.writeTaskArtifact(ctx, task, h.taskArtifactPath(task.BoardID, task.ID)); err != nil {
		if errors.Is(err, errNotGitRepo) {
			slog.Debug("task changes not persisted: the agent's folder is not a git repository", "task_id", task.ID, "board", task.BoardID)
			return
		}
		slog.Warn("persist task changes artifact failed", "task_id", task.ID, "board", task.BoardID, "error", err)
	} else if h.bs != nil {
		h.bs.NoteArtifactsChanged(task.BoardID)
	}
}

func NewBoardHandler(bs *board.Store) *BoardHandler {
	h := &BoardHandler{
		bs:                            bs,
		paused:                        make(map[string]bool),
		sleepPaused:                   make(map[string]bool),
		sleepPausedAt:                 make(map[string]time.Time),
		reminders:                     make(map[string]context.CancelFunc),
		subscriberReminderIntervals:   make(map[string]int),
		subscriberReminderGenerations: make(map[string]uint64),
	}
	if bs != nil {
		bs.SetTaskArtifactCounter(h.taskArtifactCounts) // the lists say the number the task page's section lists (#8591)
	}
	return h
}

// SetTerminal sets the terminal backend for peek functionality.
func (h *BoardHandler) SetTerminal(t ptymanager.SessionTerminal) {
	h.terminal = t
}

// SetNotifyFn sets a callback that triggers an immediate notification pass for a board.
func (h *BoardHandler) SetNotifyFn(fn func(project string)) {
	h.notifyFn = fn
}

// NotifyProject runs the board's notification pass now (no callback set: nothing).
func (h *BoardHandler) NotifyProject(project string) {
	if h.notifyFn != nil {
		h.notifyFn(project)
	}
}

// ── Group endpoints ──────────────────────────────────────────────────

// ── Task endpoints ───────────────────────────────────────────────────

// goBG runs f after the request, counted in h.background (#3486).
func (h *BoardHandler) goBG(f func()) {
	h.background.Add(1)
	go func() {
		defer safego.Recover("server/routes/board:2544")
		defer h.background.Done()
		f()
	}()
}

// WaitBackground waits for the work requests started after answering (#3486):
// call it before closing the store, or that work can still open the database.
// Call it only once the server takes no more requests (after its Close or
// Shutdown): a request starting work while the wait is at zero is a WaitGroup
// misuse.
func (h *BoardHandler) WaitBackground() {
	h.background.Wait()
}

// relayCoarseLimits are the per-source-and-target and per-source limiters of relayed messages, built on first use so that they share the handler's test clock.
type relayCoarseLimits struct {
	once      sync.Once
	perTarget crossTeamLimiter
	perSource crossTeamLimiter
}

// SetTouches gives the handler the recorder of the Operator's touches (#11225).
func (h *BoardHandler) SetTouches(t *operatortouch.Recorder) { h.touches = t }
