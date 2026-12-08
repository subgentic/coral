package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/jmoiron/sqlx"
)

// Playbook rules at level require (goal #382, slice 2, task #24790). A rule at require refuses the move until it is met: submit-review (the evidence rules: what the submission carries), complete, the
// last approval of a review (the reviewers rule: an approval that would complete the task with too few distinct reviewers is refused, and says who to ask), and the close of the goal (a task with an
// unmet require rule that nobody waived). The refusal says exactly what is missing and the one next step. The Operator, and only the Operator, can waive one rule on one task with a reason; the waiver is
// kept with the task and the ask. A rule at warn is unchanged (slice 1b), and a task outside a playbook's goal, a review task and a failed completion are never refused.

// RuleRequiredError is the refusal of a move by a rule at level require.
type RuleRequiredError struct {
	TaskID  int64
	Move    string   // submit-review, complete, approve or close
	Missing []string // one line per unmet rule: "<rule>: <what is missing>"
	Next    string   // the one next step
}

func (e *RuleRequiredError) Error() string {
	return fmt.Sprintf("this task's playbook requires what is missing, so Coral will not %s task #%d. Missing: %s. Next: %s. The Operator can waive a rule for this one task with a reason (coral-board task waive %d --rule NAME --reason \"...\").",
		e.verb(), e.TaskID, strings.Join(e.Missing, "; "), e.Next, e.TaskID)
}

func (e *RuleRequiredError) verb() string {
	switch e.Move {
	case "submit-review":
		return "take the review of"
	case "approve":
		return "complete, on this approval,"
	case "close":
		return "close the goal of"
	}
	return "complete"
}

// ruleNextStep is the one thing to do about an unmet rule.
func ruleNextStep(rule string, rules PlaybookRules) string {
	switch rule {
	case RuleReviewers:
		return fmt.Sprintf("get %d distinct reviewers (not the author) to approve the head: ask the Orchestrator to add one with task review --to NAME, then approve again", rules.Reviewers)
	case RuleEvidencePR:
		return "attach the pull request link: a link row in --artifacts, or the link in the message"
	case RuleAskOperator:
		return "wait for the Operator's Yes on the question in Needs you, then complete the task again"
	case RuleTaskBody:
		return "give the task a body: the Orchestrator adds it with coral-board task update ID"
	case RuleTaskAcceptance:
		return "add an Acceptance section or a checklist to the task's body"
	case RuleTaskWorktree:
		return "start the worker with its own worktree: coral-board worker launch NAME --task ID --worktree"
	case RuleEvidenceCommit:
		return "name the commit: submit-review --head SHA (or --candidate-revision), or a patch or landed-commit row with its revision"
	}
	return "meet the rule"
}

// waivedRules are the rules the Operator waived on the task.
func (s *Store) waivedRules(ctx context.Context, q sqlx.QueryerContext, taskID int64) map[string]bool {
	var rules []string
	if err := sqlx.SelectContext(ctx, q, &rules, `SELECT rule FROM board_rule_waivers WHERE task_id = ?`, taskID); err != nil {
		return nil
	}
	out := map[string]bool{}
	for _, r := range rules {
		out[r] = true
	}
	return out
}

// requireMissing is the unmet rules at level require, not waived, of the task as it would be after the move: w is that state. move is submit-review (the reviewers rule cannot be met before a review, so it is
// not asked), complete or approve.
func (s *Store) requireMissing(ctx context.Context, q sqlx.QueryerContext, project string, taskID int64, w TaskWorkflow, message, move, actor string) (miss []string, next string, ok bool) {
	if w.ReviewOf > 0 || w.Outcome == "failed" {
		return nil, "", false
	}
	var goal sql.NullInt64
	if err := sqlx.GetContext(ctx, q, &goal, `SELECT goal_id FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil || !goal.Valid || goal.Int64 == 0 {
		return nil, "", false
	}
	rules, ok := goalRulesOf(ctx, q, project, goal.Int64)
	if !ok {
		return nil, "", false
	}
	waived := s.waivedRules(ctx, q, taskID)
	facts := s.taskFacts(ctx, q, project, taskID)
	findings := ruleFindings(rules, w, message, facts)
	if by := rules.byMiss(move, actor, facts.Roles); by != "" && !waived[RuleBy] {
		miss, next = append(miss, by), "ask "+actorWho(rules, move)+" to do this move, or the Operator"
	}
	names := make([]string, 0, len(findings))
	for rule := range findings {
		names = append(names, rule)
	}
	sort.Strings(names)
	for _, rule := range names {
		missing := findings[rule]
		if missing == "" || rules.LevelOf(rule) != RuleLevelRequire || waived[rule] || rules.atCreate(rule) || (move == "submit-review" && rule == RuleReviewers) || (rule == RuleAskOperator && move != "complete") {
			continue // the Operator's sign-off holds only the move that completes: never a reviewer's approval, which is how a reviewed task gets there
		}
		if rule == RuleAskOperator && facts.OperatorAnswer == "" {
			s.askOperatorLater(project, taskID) // refused before anyone asked
		}
		if _, need := rules.need(rule); need {
			miss = append(miss, missing) // already says "needs_failed: <field> must be <check>"
		} else {
			miss = append(miss, rule+": "+missing)
		}
		if next == "" {
			next = ruleNextStep(rule, rules)
		}
	}
	return miss, next, len(miss) > 0
}

// actorWho names who the by rule of the move allows.
func actorWho(rules PlaybookRules, move string) string {
	event := "task.complete"
	if move == "submit-review" {
		event = "task.submit_review"
	}
	for _, b := range rules.By {
		if b.On == event {
			return strings.Join(b.Who, " or ")
		}
	}
	return "the named member"
}

// requireRules refuses a move that leaves a require rule unmet.
func (s *Store) requireRules(ctx context.Context, q sqlx.QueryerContext, project string, taskID int64, w TaskWorkflow, message, move, actor string) error {
	if miss, next, bad := s.requireMissing(ctx, q, project, taskID, w, message, move, actor); bad {
		return &RuleRequiredError{TaskID: taskID, Move: move, Missing: miss, Next: next}
	}
	return nil
}

// RuleWaiver is one rule the Operator waived on one task.
type RuleWaiver struct {
	TaskID    int64  `db:"task_id" json:"task_id"`
	GoalID    int64  `db:"goal_id" json:"goal_id"`
	IntakeID  string `db:"intake_id" json:"intake_id,omitempty"`
	Rule      string `db:"rule" json:"rule"`
	Reason    string `db:"reason" json:"reason"`
	WaivedBy  string `db:"waived_by" json:"waived_by"`
	CreatedAt string `db:"created_at" json:"created_at"`
}

// MaxWaiverReason is the longest reason for a waiver.
const MaxWaiverReason = 500

// ErrNoSuchRule is a waiver for a rule the task's playbook does not ask for.
var ErrNoSuchRule = errors.New("that rule is not one this task's playbook asks for")

// WaiveRule records the Operator's waiver of one rule on one task: kept with the task and the ask (the intake that started its goal), the open warning for it closed (waived), and the board told. The caller
// has checked that the person is the Operator: this does not (an agent never reaches it). Waiving a rule again changes nothing.
func (s *Store) WaiveRule(ctx context.Context, project string, taskID int64, rule, reason, by string) (*RuleWaiver, error) {
	reason, err := goalLine("waiver reason", reason, MaxWaiverReason)
	if err != nil {
		return nil, err
	}
	if reason == "" {
		return nil, fmt.Errorf("a waiver needs a reason")
	}
	var goal sql.NullInt64
	if err := s.db.GetContext(ctx, &goal, `SELECT goal_id FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("task #%d is not on this board", taskID)
		}
		return nil, err
	}
	var rules PlaybookRules
	var intake string
	ok := false
	if goal.Valid && goal.Int64 != 0 {
		if rules, ok = goalRulesOf(ctx, s.db, project, goal.Int64); ok {
			_ = s.db.GetContext(ctx, &intake, `SELECT id FROM board_intakes WHERE board_id = ? AND goal_id = ? AND state = ?`, project, goal.Int64, IntakeStarted)
		}
	}
	if !ok || !ruleAsked(rules, rule) {
		return nil, ErrNoSuchRule
	}
	now := nowUTC()
	res, err := s.db.ExecContext(ctx, `INSERT INTO board_rule_waivers (task_id, board_id, goal_id, intake_id, rule, reason, waived_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(task_id, rule) DO NOTHING`, taskID, project, goal.Int64, intake, rule, reason, by, now)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		_, _ = s.db.ExecContext(ctx, `UPDATE board_rule_warnings SET state = 'waived', updated_at = ? WHERE task_id = ? AND rule = ? AND state = 'open'`, now, taskID, rule)
		s.PostSystemMessage(ctx, project, "Coral", fmt.Sprintf("[Coral] %s waived the rule %s on task #%d: %s", by, rule, taskID, reason), nil)
	}
	var out RuleWaiver
	err = s.db.GetContext(ctx, &out, `SELECT task_id, goal_id, intake_id, rule, reason, waived_by, created_at FROM board_rule_waivers WHERE task_id = ? AND rule = ?`, taskID, rule)
	return &out, err
}

func ruleAsked(rules PlaybookRules, rule string) bool {
	switch rule {
	case RuleAskOperator:
		return rules.AskOperator != nil
	case RuleReviewers:
		return rules.Reviewers > 0
	case RuleTaskBody, RuleTaskAcceptance, RuleTaskWorktree:
		_, ok := rules.need(rule)
		return ok
	case RuleEvidencePR, RuleEvidenceCommit:
		for _, e := range rules.Evidence {
			if rule == "evidence:"+e {
				return true
			}
		}
	}
	return false
}

// TaskRuleWaivers are the waivers on a task, oldest first.
func (s *Store) TaskRuleWaivers(ctx context.Context, project string, taskID int64) ([]RuleWaiver, error) {
	var out []RuleWaiver
	err := s.reader().SelectContext(ctx, &out, `SELECT task_id, goal_id, intake_id, rule, reason, waived_by, created_at FROM board_rule_waivers WHERE task_id = ? AND board_id = ? ORDER BY created_at, rule, rowid`, taskID, project)
	return out, err
}

// GoalRuleWaivers are the waivers on a goal's tasks, the ask's record of its overrides.
func (s *Store) GoalRuleWaivers(ctx context.Context, project string, goalID int64) ([]RuleWaiver, error) {
	var out []RuleWaiver
	err := s.reader().SelectContext(ctx, &out, `SELECT task_id, goal_id, intake_id, rule, reason, waived_by, created_at FROM board_rule_waivers WHERE board_id = ? AND goal_id = ? ORDER BY created_at, task_id, rule, rowid`, project, goalID)
	return out, err
}

// TaskRule is one rule of a task's playbook as the task stands: its level, whether it is met, waived or missing, and what to do.
type TaskRule struct {
	Rule    string `json:"rule"`
	Level   string `json:"level"`
	State   string `json:"state"` // met, missing, waived
	Missing string `json:"missing,omitempty"`
	Next    string `json:"next,omitempty"` // the one next step, for a missing rule
}

// TaskRules is the rules a task answers to and how it stands against each now, for task detail and task current; nil for a task outside a playbook's goal. Rules at off are not listed.
func (s *Store) TaskRules(ctx context.Context, project string, taskID int64, w TaskWorkflow, goalID int64) []TaskRule {
	if w.ReviewOf > 0 || goalID == 0 {
		return nil
	}
	rules, ok := s.goalRules(ctx, project, goalID)
	if !ok {
		return nil
	}
	waived := s.waivedRules(ctx, s.reader(), taskID)
	findings := ruleFindings(rules, w, "", s.taskFacts(ctx, s.reader(), project, taskID))
	names := make([]string, 0, len(findings))
	for r := range findings {
		names = append(names, r)
	}
	sort.Strings(names)
	var out []TaskRule
	for _, rule := range names {
		level := rules.LevelOf(rule)
		if level == RuleLevelOff {
			continue
		}
		tr := TaskRule{Rule: rule, Level: level, State: "met"}
		switch {
		case waived[rule]:
			tr.State = "waived"
		case findings[rule] != "":
			tr.State, tr.Missing, tr.Next = "missing", findings[rule], ruleNextStep(rule, rules)
		}
		out = append(out, tr)
	}
	return out
}

// requireOpenOnGoal is the close of a goal under a require rule: the goal's tasks that finished (or are in review) with a require rule unmet and not waived. A goal no playbook started has none.
func (s *Store) requireOpenOnGoal(ctx context.Context, q sqlx.QueryerContext, project string, goalID int64) []string {
	rules, ok := goalRulesOf(ctx, q, project, goalID)
	if !ok {
		return nil
	}
	var rows []RuleWarning
	if err := sqlx.SelectContext(ctx, q, &rows, `SELECT w.task_id, w.goal_id, w.rule, w.missing, w.state, w.event, w.created_at, w.updated_at FROM board_rule_warnings w
		WHERE w.board_id = ? AND w.goal_id = ? AND w.state = 'open' AND NOT EXISTS (SELECT 1 FROM board_rule_waivers v WHERE v.task_id = w.task_id AND v.rule = w.rule) ORDER BY w.task_id, w.rule`, project, goalID); err != nil {
		return nil
	}
	var out []string
	for _, r := range rows {
		if rules.LevelOf(r.Rule) == RuleLevelRequire {
			out = append(out, fmt.Sprintf("task #%d %s: %s", r.TaskID, r.Rule, r.Missing))
		}
	}
	return out
}
