package board

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"regexp"
	"strings"

	"github.com/jmoiron/sqlx"
)

// Playbook task rules (goal #382, task #24681). A playbook can ask for rules on the tasks of the goals it started: how many distinct reviewers approved the head, and what evidence the task carries. At level
// "warn" (the only level that checks anything in this version) a task that does not meet a rule is still approved and completed: the miss is recorded as a rule warning on the task and counted on the goal.
//
// What it reuses, and what is new:
//   - the rules a goal's tasks answer to are kept on the intake row that started the goal (board_intakes.rules, as the file said when the ask came), found by the task's goal_id: no second link between a
//     task and a playbook;
//   - the reviewers are the review rounds the submit-review flow already keeps on the task (ReviewRound, ReviewerState): nothing new is asked of a reviewer;
//   - the evidence is what the task already carries: its completion review and completed artifacts (patch and landed-commit rows, links), the candidate revision and the message;
//   - the check runs where the task moves: when the last reviewer approves a round (reviewVerdictAt) and when the task completes (completeTaskWithArtifacts), after their transaction, so a check can never
//     refuse or undo either move.
//
// New: board_rule_warnings, one row per (task, rule), open while the rule is not met and met again once it is.

// PlaybookRules are the task rules of a playbook, as kept on the intake. The JSON is playbook.Rules'.
type PlaybookRules struct {
	Reviewers      int      `json:"reviewers,omitempty"`
	Evidence       []string `json:"evidence,omitempty"`
	Level          string   `json:"level,omitempty"`
	ReviewersLevel string   `json:"reviewers_level,omitempty"`
	EvidenceLevel  string   `json:"evidence_level,omitempty"`
	// EvidenceLevels: one evidence kind's own level (pull_request, commit), else EvidenceLevel.
	EvidenceLevels map[string]string `json:"evidence_levels,omitempty"`
	// Needs are the field checks of a workflow: step (#25146). The rule's name is the field (task.body, task.acceptance, task.worktree).
	Needs []NeedRule `json:"needs,omitempty"`
	// ReviewersFrom: only approvals from these members or roles count (#25147). By: who may submit a task for review or complete it.
	ReviewersFrom []string `json:"reviewers_from,omitempty"`
	By            []ByRule `json:"by,omitempty"`
	// AskOperator: the Operator signs a task off before it completes; CloseOnDone: the goal closes when all its tasks are complete (#25148).
	AskOperator *AskOperatorRule `json:"ask_operator,omitempty"`
	CloseOnDone bool             `json:"close_on_done,omitempty"`
	// Workflow is the playbook's workflow: list as YAML and WorkflowOpen whether the team's Orchestrator may add and remove its steps (coral-board playbook step, #25149). They are kept so a team's steps can be
	// edited and read again whole; the rules above are what the steps enforce.
	Workflow     string `json:"workflow,omitempty"`
	WorkflowOpen bool   `json:"workflow_open,omitempty"`
	// AddedSteps are the steps (one-line YAML, as coral-board playbook step list shows them) an Orchestrator added. An agent may remove only these: a step the playbook's author wrote, such as the Operator's
	// approval gate, stays unless the Operator removes it.
	AddedSteps []string `json:"added_steps,omitempty"`
}

// ByRule limits who may do one move: On is task.submit_review or task.complete; the Operator always may.
type ByRule struct {
	On    string   `json:"on"`
	Who   []string `json:"who"`
	Level string   `json:"level,omitempty"`
}

// RuleBy names the by rule in a refusal.
const RuleBy = "by"

// byMiss says why actor may not do move ("submit-review" or "complete"), "" when it may. Only a by rule at level require refuses.
func (r PlaybookRules) byMiss(move, actor string, roles map[string]string) string {
	event := "task.complete"
	switch move {
	case "submit-review":
		event = "task.submit_review"
	case "complete":
	default:
		return "" // a reviewer's approve is not the step: it is how a reviewed task gets to complete, and refusing it would lock the review
	}
	for _, b := range r.By {
		if b.On != event || firstNonEmptyLevel(b.Level, firstNonEmptyLevel(r.Level, RuleLevelWarn)) != RuleLevelRequire {
			continue
		}
		if WorkerKey(actor) == "operator" || nameOrRole(b.Who, actor, roles) {
			continue
		}
		return fmt.Sprintf("by: only %s may do %s, not %s", strings.Join(b.Who, " or "), event, actor)
	}
	return ""
}

// nameOrRole: name is one of who, or was launched from a role that is.
func nameOrRole(who []string, name string, roles map[string]string) bool {
	for _, w := range who {
		if WorkerKey(w) == WorkerKey(name) || (roles[WorkerKey(name)] != "" && WorkerKey(w) == roles[WorkerKey(name)]) {
			return true
		}
	}
	return false
}

// NeedRule is one field check: Field task.body (non_empty, "min_chars: N"), task.acceptance (present) or task.worktree (recorded); On is the event it guards, Level its own level ("" for the playbook's).
type NeedRule struct {
	Field string `json:"field"`
	Check string `json:"check"`
	On    string `json:"on"`
	Level string `json:"level,omitempty"`
}

// The fields a need can name; each is also the name of its rule on a warning, a waiver and in task detail.
const (
	RuleTaskBody       = "task.body"
	RuleTaskAcceptance = "task.acceptance"
	RuleTaskWorktree   = "task.worktree"
)

// need is the NeedRule of a rule name, if there is one.
func (r PlaybookRules) need(rule string) (NeedRule, bool) {
	for _, n := range r.Needs {
		if n.Field == rule {
			return n, true
		}
	}
	return NeedRule{}, false
}

// atCreate: the rule is a field check on task.create, which is checked when the task is made and not at a later move.
func (r PlaybookRules) atCreate(rule string) bool {
	n, ok := r.need(rule)
	return ok && n.On == "task.create"
}

// needsOn: some field check of the rules is not off.
func byOn(r PlaybookRules) bool {
	for _, b := range r.By {
		if firstNonEmptyLevel(b.Level, firstNonEmptyLevel(r.Level, RuleLevelWarn)) != RuleLevelOff {
			return true
		}
	}
	return false
}

func needsOn(r PlaybookRules) bool {
	for _, n := range r.Needs {
		if r.LevelOf(n.Field) != RuleLevelOff {
			return true
		}
	}
	return false
}

// TaskFacts are what the field checks read about a task besides its workflow: its body and whether a worktree was recorded for it.
type TaskFacts struct {
	Body     string
	Worktree bool
	// Roles maps an agent's name (lower case) to the role it was launched from (lower case): what task.approvals from and by compare a role with.
	Roles map[string]string
	// OperatorAnswer is where the Operator's sign-off stands: "" (not asked yet), waiting, approved or denied.
	OperatorAnswer string
}

var acceptanceRe = regexp.MustCompile(`(?mi)^\s{0,3}(?:#{1,6}\s*)?\**acceptance\b|^\s*[-*]\s*\[[ xX]\]`)

// needFinding is "" when the task meets the check and the error words when it does not (design #25133 section 7).
func needFinding(n NeedRule, f TaskFacts) string {
	switch n.Field {
	case RuleTaskBody:
		body := strings.TrimSpace(f.Body)
		if strings.HasPrefix(n.Check, "min_chars:") {
			var want int
			_, _ = fmt.Sscanf(n.Check, "min_chars: %d", &want)
			if len([]rune(body)) < want {
				return fmt.Sprintf("needs_failed: task.body must be min_chars: %d (it has %d)", want, len([]rune(body)))
			}
			return ""
		}
		if body == "" {
			return "needs_failed: task.body must be non_empty"
		}
	case RuleTaskAcceptance:
		if !acceptanceRe.MatchString(f.Body) {
			return "needs_failed: task.acceptance must be present (an Acceptance heading or a checklist line in the body)"
		}
	case RuleTaskWorktree:
		if !f.Worktree {
			return "needs_failed: task.worktree must be recorded (coral-board worker launch NAME --task N --worktree)"
		}
	}
	return ""
}

// Levels of a rule (#24790): warn records a miss, require refuses the move until it is met (or the Operator waives it for the task), off checks nothing.
const (
	RuleLevelWarn    = "warn"
	RuleLevelRequire = "require"
	RuleLevelOff     = "off"
)

// LevelOf is the level of one rule: its own (reviewers_level, evidence_level), else the playbook's, else warn.
func (r PlaybookRules) LevelOf(rule string) string {
	own := r.EvidenceLevel
	if n, ok := r.need(rule); ok {
		return firstNonEmptyLevel(n.Level, firstNonEmptyLevel(r.Level, RuleLevelWarn))
	}
	switch rule {
	case RuleAskOperator:
		if r.AskOperator != nil {
			own = r.AskOperator.Level
		}
	case RuleReviewers:
		own = r.ReviewersLevel
	case RuleEvidencePR:
		own = firstNonEmptyLevel(r.EvidenceLevels["pull_request"], own)
	case RuleEvidenceCommit:
		own = firstNonEmptyLevel(r.EvidenceLevels["commit"], own)
	}
	switch {
	case own != "":
		return own
	case r.Level != "":
		return r.Level
	}
	return RuleLevelWarn
}

func firstNonEmptyLevel(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// Rule names on a warning.
const (
	RuleReviewers      = "reviewers"
	RuleEvidencePR     = "evidence:pull_request"
	RuleEvidenceCommit = "evidence:commit"
)

// RuleWarning is one rule a task did not meet (or met since).
type RuleWarning struct {
	TaskID    int64  `db:"task_id" json:"task_id"`
	GoalID    int64  `db:"goal_id" json:"goal_id"`
	Rule      string `db:"rule" json:"rule"`
	Missing   string `db:"missing" json:"missing"`
	State     string `db:"state" json:"state"` // open or met
	Event     string `db:"event" json:"event"` // approve or complete: the move it was last checked at
	CreatedAt string `db:"created_at" json:"created_at"`
	UpdatedAt string `db:"updated_at" json:"updated_at"`
}

func (s *Store) initRuleWarnings(ctx context.Context) error {
	for _, q := range []string{
		`CREATE TABLE IF NOT EXISTS board_rule_warnings (
			task_id INTEGER NOT NULL, board_id TEXT NOT NULL, goal_id INTEGER NOT NULL DEFAULT 0, rule TEXT NOT NULL, missing TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open', event TEXT NOT NULL DEFAULT '',
			created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (task_id, rule))`,
		`CREATE INDEX IF NOT EXISTS idx_board_rule_warnings_goal ON board_rule_warnings (board_id, goal_id, state)`,
		`CREATE TABLE IF NOT EXISTS board_rule_waivers (
			task_id INTEGER NOT NULL, board_id TEXT NOT NULL, goal_id INTEGER NOT NULL DEFAULT 0, intake_id TEXT NOT NULL DEFAULT '', rule TEXT NOT NULL, reason TEXT NOT NULL, waived_by TEXT NOT NULL,
			created_at TEXT NOT NULL, PRIMARY KEY (task_id, rule))`,
		`CREATE INDEX IF NOT EXISTS idx_board_rule_waivers_goal ON board_rule_waivers (board_id, goal_id)`,
	} {
		if _, err := s.db.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

var (
	prLinkRe  = regexp.MustCompile(`(?i)https?://[^\s"'<>)]+/(?:pull|pulls|merge_requests|pull-requests)/\d+`)
	commitRe  = regexp.MustCompile(`^[0-9a-f]{7,40}$`)
	linkInTxt = regexp.MustCompile(`https?://[^\s"'<>)]+`)
)

// ruleFindings is what is missing for each rule of rules on a task: the map has an entry per rule checked, "" when it is met.
func ruleFindings(rules PlaybookRules, w TaskWorkflow, message string, facts TaskFacts) map[string]string {
	out := map[string]string{}
	for _, n := range rules.Needs {
		out[n.Field] = needFinding(n, facts)
	}
	if rules.Reviewers > 0 {
		n := approvingReviewersOnHead(w, rules.ReviewersFrom, facts.Roles)
		from := ""
		if len(rules.ReviewersFrom) > 0 {
			from = " from " + strings.Join(rules.ReviewersFrom, " or ")
		}
		if n >= rules.Reviewers {
			out[RuleReviewers] = ""
		} else {
			out[RuleReviewers] = fmt.Sprintf("%d distinct approving reviewers%s on the head were asked for, %d found", rules.Reviewers, from, n)
		}
	}
	if rules.askOn() {
		out[RuleAskOperator] = askOperatorFinding(facts.OperatorAnswer)
	}
	rows := evidenceRows(w)
	for _, e := range rules.Evidence {
		switch e {
		case "pull_request":
			if hasPRLink(rows, w, message) {
				out[RuleEvidencePR] = ""
			} else {
				out[RuleEvidencePR] = "no pull request link is recorded on the task"
			}
		case "commit":
			if hasCommit(rows, w) {
				out[RuleEvidenceCommit] = ""
			} else {
				out[RuleEvidenceCommit] = "no commit is recorded on the task"
			}
		}
	}
	return out
}

// evidenceRows are the files and links the task carries: its completed rows and, while it is in review, its completion review's.
func evidenceRows(w TaskWorkflow) []TaskArtifact {
	rows := append([]TaskArtifact(nil), w.Artifacts...)
	if w.CompletionReview != nil {
		rows = append(rows, w.CompletionReview.Artifacts...)
	}
	return rows
}

func hasPRLink(rows []TaskArtifact, w TaskWorkflow, message string) bool {
	for _, r := range rows {
		if r.Kind == "pull_request" || prLinkRe.MatchString(r.URI) || prLinkRe.MatchString(r.Content) {
			return true
		}
	}
	texts := []string{message}
	if w.CompletionReview != nil {
		texts = append(texts, w.CompletionReview.Message)
	}
	for _, t := range texts {
		for _, l := range linkInTxt.FindAllString(t, -1) {
			if prLinkRe.MatchString(l) {
				return true
			}
		}
	}
	return false
}

func hasCommit(rows []TaskArtifact, w TaskWorkflow) bool {
	if commitRe.MatchString(strings.ToLower(strings.TrimSpace(w.CandidateRevision))) || commitRe.MatchString(strings.ToLower(strings.TrimSpace(w.SubmittedHead))) {
		return true
	}
	if w.CompletionReview != nil && commitRe.MatchString(strings.ToLower(strings.TrimSpace(w.CompletionReview.CandidateRevision))) {
		return true
	}
	for _, r := range rows {
		if (r.Kind == PatchKind || r.Kind == landedCommitKind) && commitRe.MatchString(strings.ToLower(strings.TrimSpace(r.Revision))) {
			return true
		}
	}
	return false
}

// approvingReviewersOnHead counts the distinct reviewers (the author never counts) who approved the newest round that ended approved, when that approval covers the head: a patch attached after the approval
// (its digest is not among the round's ApprovedDigests) means the approvals were of other bytes, so none count.
func approvingReviewersOnHead(w TaskWorkflow, from []string, roles map[string]string) int {
	var round *ReviewRound
	for i := len(w.ReviewRounds) - 1; i >= 0; i-- {
		if w.ReviewRounds[i].Result == "approved" {
			round = &w.ReviewRounds[i]
			break
		}
	}
	if round == nil {
		return 0
	}
	if w.CompletionReview != nil {
		have := patchDigests(w.CompletionReview)
		if len(have) > 0 && !sameDigestSets(have, round.ApprovedDigests) {
			return 0
		}
	}
	seen := map[string]bool{}
	author := strings.ToLower(w.OriginalAuthor)
	for _, r := range round.Reviewers {
		name := strings.ToLower(strings.TrimSpace(r.Reviewer))
		if r.State == "approved" && name != "" && name != author && (len(from) == 0 || nameOrRole(from, name, roles)) {
			seen[name] = true
		}
	}
	return len(seen)
}

func sameDigestSets(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	m := map[string]bool{}
	for _, d := range a {
		m[d] = true
	}
	for _, d := range b {
		if !m[d] {
			return false
		}
	}
	return true
}

// goalRules are the rules of the playbook that started the goal; ok is false for a goal no playbook started, or one whose playbook asked for none.
func (s *Store) goalRules(ctx context.Context, board string, goalID int64) (rules PlaybookRules, ok bool) {
	return goalRulesOf(ctx, s.reader(), board, goalID)
}

func goalRulesOf(ctx context.Context, q sqlx.QueryerContext, board string, goalID int64) (rules PlaybookRules, ok bool) {
	var raw string
	if err := sqlx.GetContext(ctx, q, &raw, `SELECT rules FROM board_intakes WHERE board_id = ? AND goal_id = ? AND state = ? AND rules != ''`, board, goalID, IntakeStarted); err != nil {
		return PlaybookRules{}, false
	}
	if err := json.Unmarshal([]byte(raw), &rules); err != nil {
		return PlaybookRules{}, false
	}
	if (rules.Reviewers == 0 || rules.LevelOf(RuleReviewers) == RuleLevelOff) && !evidenceOn(rules) && !needsOn(rules) && !byOn(rules) && !rules.askOn() && !rules.CloseOnDone {
		return PlaybookRules{}, false
	}
	return rules, true
}

// applyPlaybookRules checks a task that is moving (event "approve" or "complete") against the rules of the playbook that started its goal and records what is missing. It never refuses a move and never returns
// an error (a rule at level require is refused before the move, by requireRules): a check that cannot be made is logged and the move stands. A task outside a playbook's goal, and a review task, are not touched.
func (s *Store) applyPlaybookRules(ctx context.Context, project string, taskID int64, w TaskWorkflow, message, event string) {
	if w.ReviewOf > 0 || (event == "complete" && w.Outcome == "failed") {
		return
	}
	var goal *int64
	if err := s.db.GetContext(ctx, &goal, `SELECT goal_id FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil || goal == nil || *goal == 0 {
		return
	}
	rules, ok := s.goalRules(ctx, project, *goal)
	if !ok {
		return
	}
	if event == "approve" && rules.askOn() && rules.LevelOf(RuleAskOperator) == RuleLevelRequire {
		s.ensureOperatorAsk(ctx, project, taskID) // the step is reached: the last reviewer approved
	}
	if event == "complete" {
		defer s.closeGoalWhenAllDone(ctx, project, *goal, rules)
	}
	now := nowUTC()
	waived := s.waivedRules(ctx, s.db, taskID)
	for rule, missing := range ruleFindings(rules, w, message, s.taskFacts(ctx, s.db, project, taskID)) {
		if rules.LevelOf(rule) == RuleLevelOff || waived[rule] || (rules.atCreate(rule) && missing != "") { // a check on task.create is raised when the task is made; here it only closes once the body meets it
			continue
		}
		var err error
		if missing == "" { // met: an earlier warning of this task is closed, one that was never raised stays absent
			_, err = s.db.ExecContext(ctx, `UPDATE board_rule_warnings SET state = 'met', missing = '', event = ?, updated_at = ? WHERE task_id = ? AND rule = ?`, event, now, taskID, rule)
		} else {
			_, err = s.db.ExecContext(ctx, `INSERT INTO board_rule_warnings (task_id, board_id, goal_id, rule, missing, state, event, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)
				ON CONFLICT(task_id, rule) DO UPDATE SET missing = excluded.missing, state = 'open', event = excluded.event, updated_at = excluded.updated_at`, taskID, project, *goal, rule, missing, event, now, now)
		}
		if err != nil {
			slog.Warn("[playbook] a rule warning could not be recorded", "task", taskID, "rule", rule, "error", err)
		}
	}
}

// TaskRuleWarnings are the rules the task has missed, open first.
func (s *Store) TaskRuleWarnings(ctx context.Context, project string, taskID int64) ([]RuleWarning, error) {
	var out []RuleWarning
	err := s.reader().SelectContext(ctx, &out, `SELECT task_id, goal_id, rule, missing, state, event, created_at, updated_at FROM board_rule_warnings WHERE task_id = ? AND board_id = ? ORDER BY state, rule`, taskID, project)
	return out, err
}

// GoalRuleWarnings are the open rule warnings of a goal's tasks, and how many there are.
func (s *Store) GoalRuleWarnings(ctx context.Context, project string, goalID int64) ([]RuleWarning, error) {
	var out []RuleWarning
	err := s.reader().SelectContext(ctx, &out, `SELECT task_id, goal_id, rule, missing, state, event, created_at, updated_at FROM board_rule_warnings WHERE board_id = ? AND goal_id = ? AND state = 'open' ORDER BY task_id, rule`, project, goalID)
	return out, err
}

// evidenceOn: some evidence kind of the rules is not off.
func evidenceOn(r PlaybookRules) bool {
	for _, e := range r.Evidence {
		rule := RuleEvidencePR
		if e == "commit" {
			rule = RuleEvidenceCommit
		}
		if r.LevelOf(rule) != RuleLevelOff {
			return true
		}
	}
	return false
}

// askGoal is the goal of the ask that started this board, while it is open: where a new task with no goal goes (#24815). Nil for a board no ask started, and once the goal is closed: the board's
// require-a-goal rule then asks for a goal as it does anywhere.
func (s *Store) askGoal(ctx context.Context, project string) *int64 {
	var id int64
	err := s.db.GetContext(ctx, &id, `SELECT i.goal_id FROM board_intakes i JOIN board_goals g ON g.id = i.goal_id AND g.board_id = i.board_id
		WHERE i.board_id = ? AND i.state = ? AND i.goal_id > 0 AND g.state NOT IN ('done', 'dropped') ORDER BY i.created_at, i.id LIMIT 1`, project, IntakeStarted)
	if err != nil {
		return nil
	}
	return &id
}
