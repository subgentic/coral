package routes

import (
	"context"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/subgentic/coral/internal/board"
)

// The Activity folder's filters as the browser applies them to its rows (operator_activity_filters.js, matches), so the Calendar's dots and the "N of M" count follow every filter the list shows,
// not only team and action (task #26023: the Operator saw the month's dots and the count ignore the folder's filters). The browser sends them on a calendar=YYYY-MM or count=1 read; the server reads
// the rows of the window, puts on the titles the list shows (goal and task, as now) and keeps the rows the browser would. TestActivityMatchWordsAreTheBrowsers holds the words to the JS file's.

// activityActionLabel is ACTION_LABEL of operator_activity_filters.js: the search covers the words a row's action is shown with.
var activityActionLabel = map[string]string{
	"auth_approve": "Approved a worker request", "auth_deny": "Denied a worker request",
	"auth_consume": "Reported using an authorization", "auth_notify": "Sent a worker an authorization notice",
	"proposal": "Answered a proposal", "goal_review": "Reviewed a goal",
	"skill_approve": "Approved a skill", "skill_reject": "Rejected a skill", "skill_remove": "Removed a skill", "skill_import": "Imported a skill", "skill_scripts_ack": "Acknowledged skill scripts", "skill_secret_ack": "Acknowledged a skill secret",
	"approve": "Approved", "changes": "Asked for changes", "deny": "Denied", "ignore": "Dismissed", "supersede": "Superseded older version", "unignore": "Put back", "save": "Saved for later", "unsave": "Moved back to Needs you",
	"undone": "Undone (the agent could not be told)", "answer": "Answered", "dismiss": "Dismissed", "goal_close": "Closed a goal", "mark_read": "Marked read",
	"send_review": "Sent for review", "unsend_review": "Taken out of review",
	"message": "Sent a message", "task_create": "Created a task", "task_complete": "Completed a task", "task_cancel": "Cancelled a task", "task_publish": "Published a task", "task_edit": "Changed a task", "task_remind": "Reminded about a task",
	"task_park": "Parked or released a task", "task_reply": "Replied on a task", "prompt_answer": "Answered an agent's question", "prompt_allow": "Allowed what an agent asked", "prompt_reject": "Refused what an agent asked", "wait_dismiss": "Dismissed a waiting agent", "wait_send": "Sent held words to an agent",
	"mark_unread": "Marked unread", "file_tags": "Changed the tags of a file", "file_comment": "Commented on a file", "file_reply": "An agent replied on a file", "file_review": "An agent asked for a review of a file", "file_version": "An agent saved a new version of a file", "file_star": "Starred a file", "file_unstar": "Unstarred a file", "file_keep": "Kept a file", "file_release": "Released a file", "file_delete": "Deleted a file", "file_share": "Shared a file with an agent", "file_edit": "Saved a new version of a file", "file_edit_send": "Sent an edit of a file to agents",
	"saved_add": "Saved a message", "saved_update": "Changed a saved message", "saved_remove": "Removed a saved message", "chat_flag": "Starred or archived a chat", "chat_send": "Sent words to an agent", "run_seen": "Opened or dismissed a failed run",
	"agents_record": "Recorded for all agents", "keep_full_access": "Changed Full access on restart", "goal_create": "Created a goal", "goal_edit": "Changed a goal", "goal_driver": "Changed the driver of a goal", "goal_move": "Moved a goal to another team", "goal_request_accept": "Accepted a goal request",
	"goal_request_decline": "Declined a goal request", "inbox_hide": "Dismissed a row in Needs you", "agent_sleep": "Put an agent to sleep", "agent_wake": "Woke an agent", "worktree_kept": "Kept a worktree", "setting_change": "Changed settings", "link_key_make": "Made a request key for a Hub", "link_key_revoke": "Revoked a request key for a Hub", "preview_trust": "Trusted a file to run scripts in its preview", "preview_untrust": "Turned scripts off in a file preview",
	"collab_action": "A collaborator launched, ended or deleted something", "hub_update_check": "Coral Hub checked for an update", "hub_update_relaunch": "Coral Hub relaunched into an update",
}

// activityDecisionLabel is DECISION_LABEL, and activityDecisionOf decisionOf: the decision a row records, in the Decision filter's terms.
var activityDecisionLabel = map[string]string{"approve": "Approved", "changes": "Asked for changes", "deny": "Denied", "answer": "Answered", "dismiss": "Dismissed"}
var activityDecisionAlias = map[string]string{"ignore": "dismiss", "wait_dismiss": "dismiss", "inbox_hide": "dismiss", "prompt_answer": "answer", "prompt_allow": "approve", "prompt_reject": "deny", "skill_approve": "approve", "skill_reject": "deny", "auth_approve": "approve", "auth_deny": "deny"}

func activityDecisionOf(action string) string {
	if d, ok := activityDecisionAlias[action]; ok {
		return d
	}
	if _, ok := activityDecisionLabel[action]; ok {
		return action
	}
	return ""
}

// activityNoise is NOISE_ACTIONS: delivery bookkeeping the Important view leaves out. activityHidden is the one action the folder never draws as a row (chat_send, #18466).
var activityNoise = map[string]bool{"wait_send": true, "hub_update_check": true, "mark_read": true, "mark_unread": true, "agents_record": true}

const activityHidden = "chat_send"

var trustWordRe = regexp.MustCompile(`(?i)\btrust`)

func activityTrustAnswer(r board.OperatorAction) bool {
	return r.Action == "prompt_answer" && (r.Title == "Trust dialog" || trustWordRe.MatchString(r.Note))
}

// activityKinds is KINDS with KIND_TEST: the chips' kinds of action.
var activityKinds = map[string]func(board.OperatorAction) bool{
	"decisions": func(r board.OperatorAction) bool {
		_, d := activityDecisionLabel[activityDecisionOf(r.Action)]
		return d || r.Action == "goal_close" || r.Action == "task_complete" || r.Action == "task_cancel" || r.Action == "goal_review"
	},
	"answers": func(r board.OperatorAction) bool {
		return r.Action == "answer" || r.Action == "proposal" || r.Action == "prompt_answer"
	},
	"permissions": func(r board.OperatorAction) bool {
		return r.Action == "prompt_allow" || r.Action == "prompt_reject" || activityTrustAnswer(r)
	},
	"files": func(r board.OperatorAction) bool {
		return r.ItemKind == "file" || r.ItemKind == "task" || r.ItemKind == "goal"
	},
	"words": func(r board.OperatorAction) bool { return r.Action == "message" || r.Action == "task_reply" },
}

// activityAgentOf is agentOf: the agent a row is about, or "".
func activityAgentOf(r board.OperatorAction) string {
	if r.Asker != "" {
		return strings.TrimSpace(r.Asker)
	}
	if r.ItemKind == "agent" || strings.HasPrefix(r.Action, "prompt_") || strings.HasPrefix(r.Action, "wait_") || (r.Action == "answer" && r.ItemKind == "question") {
		v := r.Title
		if r.Action == "prompt_answer" {
			v = r.ItemID
		}
		if v == "" && r.ItemKind == "agent" {
			v = r.ItemID
		}
		return strings.TrimSpace(v)
	}
	return ""
}

// activityNoGoal is NO_GOAL; activityGoalOf is goalOf: the goal's title as now, else its number, else no goal.
const activityNoGoal = "No goal"

func activityGoalOf(r board.OperatorAction, goalTitle string) string {
	if t := strings.TrimSpace(goalTitle); t != "" {
		return t
	}
	if r.GoalID != nil && *r.GoalID > 0 {
		return "Goal #" + strconv.FormatInt(*r.GoalID, 10)
	}
	return activityNoGoal
}

// activityMatch is the browser's filters of one read: the search, agent, goal (goal_name: its title, as the Goal filter says it; goal= is the id), decision, kinds and the Important view. Shown is true when any was sent, or shown=1: the rows are then counted as the
// folder draws them (chat_send left out). Team and action stay in the SQL filter.
type activityMatch struct {
	q, agent, goal, decision string
	kinds                    []string
	important, action        bool
	shown                    bool
}

func activityMatchOf(q url.Values) activityMatch {
	m := activityMatch{q: strings.ToLower(strings.TrimSpace(q.Get("q"))), agent: strings.TrimSpace(q.Get("agent")), goal: strings.TrimSpace(q.Get("goal_name")), decision: q.Get("decision"),
		important: q.Get("important") == "1", action: q.Get("action") != ""}
	for _, k := range strings.Split(q.Get("kind"), ",") {
		if _, ok := activityKinds[k]; ok {
			m.kinds = append(m.kinds, k)
		}
	}
	m.shown = q.Get("shown") == "1" || m.q != "" || m.agent != "" || m.goal != "" || m.decision != "" || len(m.kinds) > 0 || m.important
	return m
}

// needsRows is whether the browser's filters ask more than SQL can say: a search, an agent, a goal by its title or a kind. The rows are then read and matched one by one, and
// only in a window of at most activityRowWindow (task #26037). The Decision filter, the Important view and the rows the folder never draws are SQL (inSQL).
func (m activityMatch) needsRows() bool {
	return m.q != "" || m.agent != "" || m.goal != "" || len(m.kinds) > 0
}

// inSQL puts on f what the browser's filters say about the action alone: chat_send never (shown), the Important view's noise (unless an action is picked, as the browser does) and
// the actions that record the decision asked for. keep still checks them on a row read one by one; the SQL only reads fewer rows.
func (m activityMatch) inSQL(f *board.ActivityFilter) {
	if m.shown {
		f.NotActions = append(f.NotActions, activityHidden)
	}
	if m.important && !m.action {
		for a := range activityNoise {
			f.NotActions = append(f.NotActions, a)
		}
		sort.Strings(f.NotActions)
	}
	if m.decision != "" {
		f.Actions = []string{}
		for a := range activityActionLabel {
			if activityDecisionOf(a) == m.decision {
				f.Actions = append(f.Actions, a)
			}
		}
		for a := range activityDecisionAlias {
			if _, listed := activityActionLabel[a]; !listed && activityDecisionOf(a) == m.decision {
				f.Actions = append(f.Actions, a)
			}
		}
		sort.Strings(f.Actions)
	}
}

// activityRowWindow is the widest window a row-by-row read covers: a month of the calendar, a day either side for the zones (task #26037: no read of the whole record row by row).
const activityRowWindow = 33 * 24 * time.Hour

// activityRowScans counts the row-by-row reads, for the test that holds a count with no search to SQL.
var activityRowScans atomic.Int64

// keep is matches() of operator_activity_filters.js for one row, with the goal and task titles the list shows.
func (m activityMatch) keep(r board.OperatorAction, goalTitle, taskTitle string) bool {
	if m.shown && r.Action == activityHidden {
		return false
	}
	if m.q != "" {
		label := activityActionLabel[r.Action]
		if label == "" {
			label = r.Action
		}
		hay := strings.ToLower(strings.Join([]string{r.Title, r.Note, r.Asker, goalTitle, taskTitle, activityDecisionLabel[activityDecisionOf(r.Action)], r.Team, label, r.ItemKind}, " "))
		if !strings.Contains(hay, m.q) {
			return false
		}
	}
	if m.important && !m.action && activityNoise[r.Action] {
		return false
	}
	if len(m.kinds) > 0 {
		any := false
		for _, k := range m.kinds {
			if activityKinds[k](r) {
				any = true
				break
			}
		}
		if !any {
			return false
		}
	}
	if m.decision != "" && activityDecisionOf(r.Action) != m.decision {
		return false
	}
	if m.agent != "" && activityAgentOf(r) != m.agent {
		return false
	}
	if m.goal != "" && activityGoalOf(r, goalTitle) != m.goal {
		return false
	}
	return true
}

// activityMatchedRows reads every row of f (its window, team and action), a page at a time, and calls each one the browser's filters keep. The goal and task titles are looked up as the list does,
// once per team and id.
func (h *BoardHandler) activityMatchedRows(ctx context.Context, f board.ActivityFilter, m activityMatch, each func(board.OperatorAction)) error {
	activityRowScans.Add(1)
	links := map[string]*askSubjectLinks{}
	f.Limit, f.BeforeID, f.BeforeAt = board.ActivityMaxLimit, 0, ""
	for {
		rows, more, err := h.bs.ActivityPage(ctx, f)
		if err != nil {
			return err
		}
		for _, r := range rows {
			var goalTitle, taskTitle string
			if (r.GoalID != nil || r.TaskID != nil) && r.Team != "" && (m.q != "" || m.goal != "") {
				l := links[r.Team]
				if l == nil {
					l = &askSubjectLinks{h: h, project: r.Team, goals: map[int64]string{}, tasks: map[int64]string{}}
					links[r.Team] = l
				}
				if r.GoalID != nil {
					goalTitle = needsYouLine(l.goalTitle(ctx, *r.GoalID))
				}
				if r.TaskID != nil {
					taskTitle = needsYouLine(l.taskTitle(ctx, *r.TaskID))
				}
			}
			if m.keep(r, goalTitle, taskTitle) {
				each(r)
			}
		}
		if !more || len(rows) == 0 {
			return nil
		}
		last := rows[len(rows)-1]
		f.BeforeID, f.BeforeAt = last.ID, last.At
	}
}
