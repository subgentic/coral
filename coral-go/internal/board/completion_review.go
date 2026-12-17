package board

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/jmoiron/sqlx"
)

// CompletionReview preserves an unaccepted candidate independently of the final
// workflow result. Recording or releasing it never resolves dependencies.
type CompletionReview struct {
	SubmittedBy       string         `json:"submitted_by"`
	SubmittedAt       string         `json:"submitted_at"`
	Message           string         `json:"message"`
	ProposedOutcome   string         `json:"proposed_outcome"`
	Artifacts         []TaskArtifact `json:"artifacts,omitempty"`
	Reason            string         `json:"reason"`
	CandidateRevision string         `json:"candidate_revision,omitempty"`
	// PriorHead is the commit the task had when this evidence was recorded: the one the last round rejected, when this is a resubmit. A retry of a submit that was never handed on (#27363) is checked against it,
	// not against its own head, so the retry of the same new commit passes and the rejected one is still refused.
	PriorHead     string                 `json:"prior_head,omitempty"`
	GateResults   []CompletionGateResult `json:"gate_results,omitempty"`
	ReleasedBy    string                 `json:"released_by,omitempty"`
	ReleasedAt    string                 `json:"released_at,omitempty"`
	ReleaseReason string                 `json:"release_reason,omitempty"`
}

// RequireTaskReviewer uses the board's registered privilege, never an arbitrary
// caller-supplied name containing "orchestrator". Like the existing local board
// API, callers identify themselves with subscriber_id.
func (s *Store) RequireTaskReviewer(ctx context.Context, project, actor string) error {
	sub, err := s.GetProjectSubscription(ctx, project, actor)
	if err != nil {
		return err
	}
	// GetProjectSubscription selects only is_active = 1 rows, so IsActive == 0 cannot be true here today: the check mirrors that SQL filter
	// and keeps the rule if the lookup ever returns inactive rows.
	if sub == nil || sub.IsActive == 0 || (sub.CanPeek == 0 && !strings.EqualFold(strings.TrimSpace(sub.JobTitle), "Orchestrator")) {
		return fmt.Errorf("an active registered orchestrator is required")
	}
	return nil
}

// SubmitCompletionReview records evidence that actually reached Coral. It does
// not infer that a safety reviewer rejected an earlier command, and does not
// free the worker slot. The immutable candidate can be submitted before a
// completion attempt, or separately after an externally rejected attempt.
func (s *Store) SubmitCompletionReview(ctx context.Context, project string, id int64, actor, message, outcome, reason string, artifacts []TaskArtifact) (*Task, error) {
	return s.SubmitCompletionReviewAtRevisionAndCandidate(ctx, project, id, actor, message, outcome, reason, artifacts, nil, "")
}

// SubmitCompletionReviewAtRevisionAndCandidate is SubmitCompletionReview against an expected
// task revision (nil: any) and a submitted candidate revision ("" for none).
func (s *Store) SubmitCompletionReviewAtRevisionAndCandidate(ctx context.Context, project string, id int64, actor, message, outcome, reason string, artifacts []TaskArtifact, expectedRevision *int, candidateRevision string) (*Task, error) {
	return s.SubmitCompletionReviewAtHead(ctx, project, id, actor, message, outcome, reason, artifacts, expectedRevision, candidateRevision, "")
}

// SubmitCompletionReviewAtHead is that with the commit the author submits ("" for none), kept on the task: a resubmit after a
// rejection must not name the commit that was rejected (#18135).
func (s *Store) SubmitCompletionReviewAtHead(ctx context.Context, project string, id int64, actor, message, outcome, reason string, artifacts []TaskArtifact, expectedRevision *int, candidateRevision, head string) (*Task, error) {
	head = strings.TrimSpace(head)
	if head != "" && !commitHead.MatchString(head) {
		return nil, fmt.Errorf("head must be a commit id: 7 to 64 hex characters (got %q)", clipHead(head)) // a folder that is not the task's repo stores a word, not a commit, and a later unchanged resubmit is then wrongly refused (#18457)
	}
	if strings.TrimSpace(reason) == "" || len(reason) > 4096 || len(message) > 65536 {
		return nil, fmt.Errorf("a review reason is required (maximum 4096 characters); message maximum is 65536")
	}
	if outcome == "" {
		outcome = "success"
	}
	if outcome != "success" && outcome != "failed" {
		return nil, fmt.Errorf("proposed outcome must be success or failed")
	}
	artifacts = copyArtifacts(artifacts) // the caller's rows are never written to (data race under concurrent submits of one slice)
	if _, err := validateTaskArtifacts(artifacts); err != nil {
		return nil, err
	}
	clearStamps(artifacts) // the server's fields: only attach sets them (#5689)
	reviewerErr := s.RequireTaskReviewer(ctx, project, actor)
	// Run twice: before the gates (read transaction, closed before slow
	// registered checks run) and inside the write transaction. See
	// completion_snapshot.go.
	validate := func(q sqlx.QueryerContext) (TaskWorkflow, error) {
		var row struct {
			Status     string  `db:"status"`
			AssignedTo *string `db:"assigned_to"`
			Revision   int     `db:"revision"`
		}
		if err := sqlx.GetContext(ctx, q, &row, "SELECT status,assigned_to,revision FROM board_tasks WHERE id=? AND board_id=?", id, project); err != nil {
			return TaskWorkflow{}, err
		}
		if row.Revision > 1 && (expectedRevision == nil || *expectedRevision != row.Revision) {
			return TaskWorkflow{}, fmt.Errorf("task #%d has revision %d; reread task detail before submitting review", id, row.Revision)
		}
		w, err := loadWorkflow(ctx, q, id)
		if err != nil {
			return w, err
		}
		// A task a reviewer rejected is back with its author, pending: the author resubmits it
		// without claiming it again, so another task in progress doesn't stand in the way (#3889).
		resubmit := row.Status == "pending" && row.AssignedTo != nil && *row.AssignedTo == actor && lastRoundRejected(w)
		if row.Status != "in_progress" && !resubmit {
			return TaskWorkflow{}, fmt.Errorf("only an in-progress task can submit completion evidence")
		}
		if (row.AssignedTo == nil || *row.AssignedTo != actor) && reviewerErr != nil {
			return TaskWorkflow{}, reviewerErr
		}
		// Submitting again over the author's own un-handed evidence (#27363): it names a commit, or it is the very same submission. Anything else stays immutable, so of concurrent submits one records the candidate.
		retry := unhandedOwnSubmission(w, actor) && (head != "" || sameSubmission(w.CompletionReview, message, outcome, reason, candidateRevision, artifacts))
		if w.CompletionReview != nil && !retry {
			return w, fmt.Errorf("completion review evidence is already recorded and immutable")
		}
		if resubmit {
			rejected := w.SubmittedHead
			if retry {
				rejected = w.CompletionReview.PriorHead // the commit the last round rejected, kept by the submit that is being retried
			}
			if err := checkResubmitHead(rejected, head); err != nil {
				return w, err
			}
		}
		if outcome == "success" { // a playbook rule at require: the evidence the submission carries (#24790)
			after := w
			after.CompletionReview = &CompletionReview{Artifacts: artifacts, CandidateRevision: candidateRevision, Message: message}
			if head != "" {
				after.SubmittedHead = head
			}
			if err := s.requireRules(ctx, q, project, id, after, message, "submit-review", actor); err != nil {
				return w, err
			}
		}
		return w, nil
	}
	w, snapshot, err := readForGates(ctx, s.db, project, id, validate)
	if err != nil {
		return nil, err
	}
	gateResults, gateErr := checkCompletionGatesWithPolicy(w.CompletionGates, artifacts, candidateRevision, s.completionCheckRunner, s.completionChecksEnabled)
	if gateErr != nil && outcome == "success" {
		return nil, gateErr
	}

	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if w, err = validate(tx); err != nil {
		return nil, err
	}
	if err := requireUnchanged(ctx, tx, project, id, snapshot); err != nil {
		return nil, err
	}
	priorHead := w.SubmittedHead
	if unhandedOwnSubmission(w, actor) {
		priorHead = w.CompletionReview.PriorHead
	}
	if head != "" {
		w.SubmittedHead = head
	}
	w.CompletionReview = &CompletionReview{SubmittedBy: actor, SubmittedAt: nowUTC(), Message: message, ProposedOutcome: outcome, Reason: reason, Artifacts: artifacts, CandidateRevision: candidateRevision, PriorHead: priorHead, GateResults: gateResults}
	if err := saveWorkflow(ctx, tx, id, w); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.NoteArtifactsChanged(project) // what the team's artifact list shows of this task changed (#13522: the kept list is built again when the revision moves)
	return s.GetTask(ctx, project, id)
}

// unhandedOwnSubmission: the evidence on the task is actor's own and was never handed to the orchestrator (no release is recorded). That is the state a submit leaves when the request ended between recording the
// evidence and handing the task on (#27363: a client timeout). The author may submit again: the same commit is a retry and a new one replaces it. Evidence a reviewer recorded, or any that was handed on, stays immutable.
func unhandedOwnSubmission(w TaskWorkflow, actor string) bool {
	cr := w.CompletionReview
	return cr != nil && cr.ReleasedAt == "" && cr.SubmittedBy != "" && SameIdentity(cr.SubmittedBy, actor)
}

// sameSubmission: the recorded evidence says exactly what this submit says.
func sameSubmission(cr *CompletionReview, message, outcome, reason, candidateRevision string, artifacts []TaskArtifact) bool {
	if cr.Message != message || cr.ProposedOutcome != outcome || cr.Reason != reason || cr.CandidateRevision != candidateRevision || len(cr.Artifacts) != len(artifacts) {
		return false
	}
	a, aerr := json.Marshal(cr.Artifacts)
	b, berr := json.Marshal(artifacts)
	return aerr == nil && berr == nil && bytes.Equal(a, b)
}

// notHandedOnHint says, for a task whose evidence was recorded and never handed on, the one thing that release and delegate also say of it: it is not in review, and submitting again finishes it (#27363).
const notHandedOnHint = "its review submission was recorded but never reached the orchestrator, so it is not in review: the author runs submit-review again, naming the commit with --head"

func (s *Store) submissionNotHandedOn(ctx context.Context, id int64) bool {
	var status string
	if s.db.GetContext(ctx, &status, "SELECT status FROM board_tasks WHERE id = ?", id) != nil || (status != "in_progress" && status != "pending") {
		return false // a finished or blocked task is not waiting on a submit
	}
	w, err := loadWorkflow(ctx, s.db, id)
	return err == nil && w.CompletionReview != nil && w.CompletionReview.ReleasedAt == ""
}

// ReleaseCompletionReview releases capacity without accepting the candidate,
// recording a successful/failed outcome, or firing completion waits.
func (s *Store) ReleaseCompletionReview(ctx context.Context, project string, id int64, actor, reason string) (*Task, error) {
	if err := s.RequireTaskReviewer(ctx, project, actor); err != nil {
		return nil, err
	}
	if strings.TrimSpace(reason) == "" || len(reason) > 4096 {
		return nil, fmt.Errorf("a release reason is required (maximum 4096 characters)")
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	w, err := loadWorkflow(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if w.CompletionReview == nil {
		return nil, fmt.Errorf("submit candidate evidence before releasing the slot")
	}
	res, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status='review_pending', edited_at=? WHERE id=? AND board_id=? AND status='in_progress'", nowUTC(), id, project)
	if err != nil {
		return nil, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if n != 1 {
		return nil, fmt.Errorf("task is not in progress on this board")
	}
	w.CompletionReview.ReleasedBy = actor
	w.CompletionReview.ReleasedAt = nowUTC()
	w.CompletionReview.ReleaseReason = reason
	if err := saveWorkflow(ctx, tx, id, w); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.NoteArtifactsChanged(project) // what the team's artifact list shows of this task changed (#13522: the kept list is built again when the revision moves)
	return s.GetTask(ctx, project, id)
}

// checkResubmitHead refuses a resubmit that names the commit the last round rejected, or none when that commit is known: a reviewer
// otherwise spends a round finding that nothing changed (#18135). A task whose first submit named no head is not checked.
func checkResubmitHead(rejected, head string) error {
	if rejected == "" {
		return nil
	}
	if head == "" {
		return fmt.Errorf("this task was rejected at %s: name the commit you are submitting (--head SHA, or submit from your worktree)", shortHead(rejected))
	}
	if len(head) >= 7 && len(rejected) >= 7 && (strings.HasPrefix(rejected, head) || strings.HasPrefix(head, rejected)) {
		return fmt.Errorf("this is the commit that was rejected (%s): push the fix first", shortHead(rejected))
	}
	return nil
}

func shortHead(h string) string {
	if len(h) > 10 {
		return h[:10]
	}
	return h
}

var commitHead = regexp.MustCompile(`^[0-9a-fA-F]{7,64}$`)

func clipHead(h string) string {
	if len(h) > 20 {
		return h[:20] + "..."
	}
	return h
}
