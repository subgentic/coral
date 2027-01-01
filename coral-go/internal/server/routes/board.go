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
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/devicekey"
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
	spendButtons SpendButtonFunc // the spend queues' question buttons (task #24845)
	bs           *board.Store
	relayObserve func(ctx context.Context, in devicekey.RelayIn) error // the shadow check of a relayed message's computer signature (#21890); nil: none
	relayEnforce func(ctx context.Context) bool                        // whether relayed messages must carry a valid computer signature right now (#21890 slice 6b); nil: never
	terminal     ptymanager.SessionTerminal
	mu           sync.RWMutex
	paused       map[string]bool                                                       // in-memory set of paused project names
	touches      *operatortouch.Recorder                                               // the Operator's touches, counted for the Analytics tab (#11225); nil: not recorded
	sleepPaused  map[string]bool                                                       // the paused boards whose pause sleep or Coral's restart put there, which auto-wake lifts (#286)
	notifyFn     func(project string)                                                  // triggers an immediate notification pass for project's board
	changeWords  func(r *http.Request, project, hex, text string) (ChangeWords, error) // the thread comment and the agent's notice of a Request changes with words (#13976)
	coralDir     string
	// crossTeam rate-limits cross-team messages per sender and target.
	crossTeam crossTeamLimiter
	// goalDoneHidden reads the goals hidden from Needs you (goal_done_hidden, #11825); nil: none.
	goalDoneHidden func(ctx context.Context) []string
	// goalDoneRead reads the goals the Operator opened in Needs you (goal_done_read, #11983); nil: none.
	goalDoneRead func(ctx context.Context) []string
	// goalDoneEdit edits one of the two saved lists atomically (#13834): the key, the cap and the edit.
	goalDoneEdit func(ctx context.Context, key string, max int, edit func([]string) []string) ([]string, error)
	// commentNews says, per artifact id, how many replies agents left in the Operator's comment threads that the Operator has not opened (#12026); nil: none.
	commentNews func(ctx context.Context) (map[string]int, error)
	// isArchivedSession reports whether a board session (agentType-sessionID) is
	// an archived agent. Nil means no agent is ever treated as archived.
	isArchivedSession func(ctx context.Context, sessionName string) bool
	// idleWaker wakes an auto-asleep agent (sleep_reason idle) before Coral types something to it, and reports whether the agent is awake (#12111); nil: nothing is woken.
	idleWaker func(ctx context.Context, sessionID string) bool
	// liveSessionType is a live session's agent type by session id (ok false when it has none);
	// board notices are typed only into a live session of the type its name says (#3864).
	// Nil skips that check (a handler without the sessions database).
	liveSessionType func(ctx context.Context, sessionID string) (agentType string, ok bool, err error)
	// liveSession reads a live session row: who is the launching team's Orchestrator seat is decided from it (task #30721). Nil: no one is, and only the Operator manages another team.
	liveSession liveSessionFn
	// memberRest says why a member's agent will not read a message now: asleep, terminal gone, ended or archived (SetMemberRestLookup, #13189). Nil: not known.
	memberRest func(ctx context.Context, project, member string) string
	// sessionAsleep reports whether a live session is asleep, ended or archived: an approval's message waits for it (SetSessionAsleepLookup). Nil: not known.
	sessionAsleep func(ctx context.Context, sessionID string) bool
	// poolBusy reports whether a live session waits at a person's prompt: it is not free for a pool's task (SetPoolBusyLookup). Nil: not known.
	poolBusy func(ctx context.Context, sessionID string) bool
	// poolFleet wakes a sleeping member and starts a worker for a task that waits in a pool with a template (SetPoolFleet, Pools 4); poolEscalateMu keeps those passes one at a time.
	poolFleet      PoolFleet
	poolEscalateMu sync.Mutex
	// uploads caches per-session upload records for the artifact views.
	uploads uploadDirCache

	// The fields only one area uses, one part per area (board_parts.go).
	boardHandlerSessions
	boardHandlerBoard
	boardHandlerArtifacts
	boardHandlerCrossTeam
	boardHandlerInbox
	boardHandlerTasks
	boardHandlerChief
	boardHandlerGoals
	boardHandlerAutomation
	boardHandlerHub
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

// SetAssignWaker gives the board the way to auto-wake a sleeping assignee when the Orchestrator seat assigns a task (#28366).
func (h *BoardHandler) SetAssignWaker(fn func(r *http.Request, project, assignee string) (string, bool)) {
	h.assignWaker = fn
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
// SetLiveSessionRowLookup wires the sessions database's live session read for the launching team's Orchestrator check (task #30721).
func (h *BoardHandler) SetLiveSessionRowLookup(fn func(ctx context.Context, sessionID string) (*store.LiveSession, error)) {
	h.liveSession = fn
}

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
		bs:          bs,
		paused:      make(map[string]bool),
		sleepPaused: make(map[string]bool),
		boardHandlerBoard: boardHandlerBoard{
			sleepPausedAt:                 make(map[string]time.Time),
			reminders:                     make(map[string]context.CancelFunc),
			subscriberReminderIntervals:   make(map[string]int),
			subscriberReminderGenerations: make(map[string]uint64),
		},
	}
	if bs != nil {
		bs.SetTaskArtifactPrep(h.prepTaskArtifactScans)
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
