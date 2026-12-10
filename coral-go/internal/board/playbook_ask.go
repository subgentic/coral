package board

import (
	"context"
	"database/sql"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/safego"
	"github.com/subgentic/coral/internal/sqlmarks"
)

// #25148 (design #25133 section 7): ask: operator.approve on task.complete, and on goal.all_tasks_done do goal.close.
//
// The Operator's sign-off is a question in Needs you (Yes / No buttons, as post --ask --yes-no makes) about the task, posted once when the task is ready to complete. The task's completion is refused (at level
// require) until the Operator's own reply, "Yes" or "No" on that question, is there: only the person can post as the Operator, so no agent can answer it. A later reply replaces an earlier one, and the Operator
// can waive the rule (ask.operator) for one task like any other.

// RuleAskOperator is the Operator's sign-off as a rule: the name on a warning, a waiver and in task detail.
const RuleAskOperator = "ask.operator"

// AskOperatorRule is the playbook's ask: operator.approve; Level is its own, "" for the playbook's.
type AskOperatorRule struct {
	Level string `json:"level,omitempty"`
}

// Operator answers to the sign-off question.
const (
	operatorWaiting  = "waiting"
	operatorApproved = "approved"
	operatorDenied   = "denied"
)

func (r PlaybookRules) askOn() bool {
	return r.AskOperator != nil && r.LevelOf(RuleAskOperator) != RuleLevelOff
}

func askOperatorOn(r PlaybookRules) bool { return r.askOn() }

// operatorAnswerOf reads a reply's first word: yes, approve(d) or ok are an approval, no, deny or denied a refusal, anything else is no answer.
func operatorAnswerOf(text string) string {
	f := strings.Fields(strings.ToLower(text))
	if len(f) == 0 {
		return ""
	}
	switch strings.Trim(f[0], ".,!:;") {
	case "yes", "approve", "approved", "ok", "okay":
		return operatorApproved
	case "no", "deny", "denied", "reject", "rejected":
		return operatorDenied
	}
	return ""
}

// operatorAnswer is where the task's sign-off stands: "" when no question was asked yet, else waiting, approved or denied by the newest answer the person gave (RecordOperatorAnswer).
func (s *Store) operatorAnswer(ctx context.Context, q sqlx.QueryerContext, project string, taskID int64) string {
	var row struct {
		MessageID int64  `db:"message_id"`
		Answer    string `db:"answer"`
	}
	if err := sqlx.GetContext(ctx, q, &row, `SELECT message_id, answer FROM task_operator_asks WHERE board_id = ? AND task_id = ? AND message_id > 0`, project, taskID); err != nil {
		return ""
	}
	if row.Answer == "" {
		return operatorWaiting
	}
	return row.Answer
}

// RecordOperatorAnswer keeps the person's reply (replyTo is the question's message id) as the answer to a task's sign-off question. The caller has checked that a person sent it (the dashboard, the Operator's
// signed command line, the Hub owner): an agent posting as the Operator never reaches this, so the sign-off cannot be answered by one. A reply that says neither yes nor no changes nothing.
func (s *Store) RecordOperatorAnswer(ctx context.Context, project string, replyTo int64, content string) {
	a := operatorAnswerOf(content)
	if a == "" || replyTo <= 0 {
		return
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE task_operator_asks SET answer = ?, answered_at = ? WHERE board_id = ? AND message_id = ?`, a, nowUTC(), project, replyTo); err != nil {
		slog.Warn("[playbook] the Operator's answer could not be kept", "message", replyTo, "error", err)
	}
}

// askOperatorFinding is the sign-off as a rule's finding: "" when the Operator approved.
func askOperatorFinding(answer string) string {
	switch answer {
	case operatorApproved:
		return ""
	case operatorDenied:
		return "ask: the Operator did not approve this task: ask them again, or the Operator waives the rule"
	}
	return "ask: the task is waiting for the Operator's approval (a question in Needs you)"
}

// ensureOperatorAsk puts the sign-off question in Needs you, once per task. It runs after the move that reached the step (never inside its transaction).
func (s *Store) ensureOperatorAsk(ctx context.Context, project string, taskID int64) {
	res, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO task_operator_asks (board_id, task_id, message_id, asked_at) VALUES (?, ?, 0, ?)`, project, taskID, nowUTC())
	if err != nil {
		slog.Warn("[playbook] the Operator's sign-off could not be asked", "task", taskID, "error", err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return // asked already
	}
	var title string
	var goal sql.NullInt64
	_ = s.db.QueryRowContext(ctx, `SELECT title, goal_id FROM board_tasks WHERE id = ? AND board_id = ?`, taskID, project).Scan(&title, &goal)
	names := s.BoardMentionNames(ctx, project)
	text := fmt.Sprintf("[Coral] Task #%d is ready to complete, and this team's playbook asks for your approval first: %s. Yes lets it complete; No holds it.", taskID, DefuseMentions(clitext.Clean(title), names))
	msg, err := s.PostSystemDefusedMessage(ctx, project, "Coral", text, nil)
	if err == nil {
		err = s.RecordAsk(ctx, project, msg, []string{OperatorName})
	}
	if err == nil {
		_ = s.RecordAskSubject(ctx, project, msg.ID, goal.Int64, taskID, true)
		err = s.RecordAskButtons(ctx, project, msg.ID, []AskButton{{Label: "Yes", Action: ActionReply}, {Label: "No", Action: ActionReply}}, time.Now())
	}
	if err != nil {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM task_operator_asks WHERE board_id = ? AND task_id = ? AND message_id = 0`, project, taskID) // asked again at the next move
		slog.Warn("[playbook] the Operator's sign-off could not be asked", "task", taskID, "error", err)
		return
	}
	_, _ = s.db.ExecContext(ctx, `UPDATE task_operator_asks SET message_id = ? WHERE board_id = ? AND task_id = ?`, msg.ID, project, taskID)
}

// AskOperatorSignOff asks the sign-off question now (the routes tests use it; the playbook asks through askOperatorLater), and OperatorSignOffAnswer reads the answer: "" not asked, "waiting", "approved" or "denied".
func (s *Store) AskOperatorSignOff(ctx context.Context, project string, taskID int64) {
	s.ensureOperatorAsk(ctx, project, taskID)
}

func (s *Store) OperatorSignOffAnswer(ctx context.Context, project string, taskID int64) string {
	return s.operatorAnswer(ctx, s.db, project, taskID)
}

// askOperatorLater asks without waiting: a refused move may run inside a transaction, where posting would wait on itself.
func (s *Store) askOperatorLater(project string, taskID int64) {
	safego.Go("board/ask-operator", func() { s.ensureOperatorAsk(context.Background(), project, taskID) })
}

// closeGoalWhenAllDone closes the goal of a task that just completed when its playbook says on goal.all_tasks_done do goal.close and every task of the goal is complete: personal tasks never count (they have no
// goal). The close is the ordinary one, so a rule still required and unmet refuses it (and the goal stays open for its owner).
func (s *Store) closeGoalWhenAllDone(ctx context.Context, project string, goalID int64, rules PlaybookRules) {
	if !rules.CloseOnDone {
		return
	}
	marks := sqlmarks.Marks(len(openTaskStatuses))
	args := []any{project, goalID}
	for _, st := range openTaskStatuses {
		args = append(args, st)
	}
	var open, total int
	if err := s.db.GetContext(ctx, &open, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND goal_id = ? AND status IN (`+marks+`)`, args...); err != nil || open > 0 {
		return
	}
	if err := s.db.GetContext(ctx, &total, `SELECT COUNT(*) FROM board_tasks WHERE board_id = ? AND goal_id = ? AND status = 'completed'`, project, goalID); err != nil || total == 0 {
		return
	}
	if _, _, err := s.CloseGoalBy(ctx, project, goalID, "every task of the goal is complete (the playbook's goal.all_tasks_done step)", GoalDone, "Coral"); err != nil {
		slog.Info("[playbook] the goal was not closed when its tasks were all done", "goal", goalID, "reason", err.Error())
	}
}
