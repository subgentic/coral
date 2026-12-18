package board

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"

	"github.com/subgentic/coral/internal/ptr"
)

// The review flow (#3725, settled with the operator):
//  1. submit-review gives the task to the team's orchestrator (status review_pending) and records
//     its original author; with no orchestrator on the team it completes the task.
//  2. The orchestrator completes it, or delegates it: one review task per reviewer, an ordinary
//     task in the reviewer's queue, claimed like any other (it takes their one slot).
//  3. Each reviewer approves or rejects it, any time it is in review, on their review task. When
//     every reviewer of the round has approved, the task completes itself. A rejection sends it
//     back to its author (pending, with the note); the reviewers stay on it (#3787).
//  4. When the author submits it again (after a rejection, re-claimed or not), the same reviewers'
//     review tasks reopen for the new round, with no orchestrator step: every reviewer, the
//     rejecter and earlier approvers too, reviews the new revision. The orchestrator can still
//     add or drop reviewers with task review. A verdict naming an earlier round is refused.

// ReviewRound is one delegation of a task to reviewers.
type ReviewRound struct {
	Round       int             `json:"round"`
	DelegatedBy string          `json:"delegated_by"`
	DelegatedAt string          `json:"delegated_at"`
	Reviewers   []ReviewerState `json:"reviewers"`
	Result      string          `json:"result,omitempty"` // "", approved, rejected or superseded (a patch was attached after an approval, #5689)
	// ConcludedAt: when the last reviewer approved the round (the merge queue lands oldest first by it, #5689).
	ConcludedAt string `json:"concluded_at,omitempty"`
	// ApprovedDigests: when the round was approved, the digest of the newest row of every patch the task had (#5689). The merge
	// queue lands a patch only if its digest is here, so bytes attached after an approval are never landed on its strength.
	ApprovedDigests []string `json:"approved_digests,omitempty"`
	// SentBackBy and SentBackNote: an approved task returned to its author by task send-back (#5689); Result is then "rejected",
	// so the resubmission path is the one a rejection uses.
	SentBackBy   string `json:"sent_back_by,omitempty"`
	SentBackNote string `json:"sent_back_note,omitempty"`
	// Continued: the round was approved and the task, made to continue after review, went back to its author in progress instead of completing (#25916).
	Continued bool `json:"continued,omitempty"`
	// Revision counts the patches that joined this round after it opened (the burst rule, #5689): an approval must name the revision the
	// reviewer read, so a join never lets an approval cover a row the approver did not read.
	Revision int `json:"revision,omitempty"`
	// SupersededBy: who attached the patch that opened this round (#5689): the burst rule lets their next attach join it.
	SupersededBy string `json:"superseded_by,omitempty"`
	// SentBackDigests: the patches that were approved and sent back, kept for the history (the queue never reads it).
	SentBackDigests []string `json:"sent_back_digests,omitempty"`
	// Dropped: reviewers an Orchestrator took off this open round (their review task is skipped) before they gave a verdict (#17613). One of them who then gives a verdict is put back on the round with their review task
	// reopened, rather than refused: they may have read the work already.
	Dropped []ReviewerState `json:"dropped,omitempty"`
}

type TaskTextApproval struct {
	Version int    `json:"version"`
	Note    string `json:"note,omitempty"`
	At      string `json:"at"`
}

// ReviewerState is one reviewer's part in a round.
type ReviewerState struct {
	Reviewer              string             `json:"reviewer"`
	TaskVersion           int                `json:"task_version,omitempty"`
	PreviousTextApprovals []TaskTextApproval `json:"previous_text_approvals,omitempty"`
	ReviewTaskID          int64              `json:"review_task_id"`
	State                 string             `json:"state"` // pending, approved or rejected
	Note                  string             `json:"note,omitempty"`
	At                    string             `json:"at,omitempty"`
}

// ErrNoOrchestrator: the team has no active orchestrator to review the task.
var ErrNoOrchestrator = errors.New("the team has no active orchestrator")

// TeamOrchestrator is the board's active orchestrator subscriber: the one Coral launched with the Orchestrator role (its subscription carries can_peek, set only by the launch) before any other that
// holds the title, so a member that took the title in a later join is never the one chosen while the launched one is there (#11759).
func (s *Store) TeamOrchestrator(ctx context.Context, project string) (string, error) {
	subs, err := s.ListSubscribers(ctx, project)
	if err != nil {
		return "", err
	}
	title := func(sub Subscriber) bool {
		return sub.IsActive != 0 && strings.EqualFold(strings.TrimSpace(sub.JobTitle), "Orchestrator")
	}
	for _, sub := range subs {
		if title(sub) && sub.CanPeek != 0 {
			return sub.SubscriberID, nil
		}
	}
	for _, sub := range subs {
		if title(sub) {
			return sub.SubscriberID, nil
		}
	}
	return "", ErrNoOrchestrator
}

// ErrOrchestratorTaken refuses a join that claims the Orchestrator's name or title on a team that already has one.
var ErrOrchestratorTaken = errors.New("this team already has an Orchestrator")

// ClaimsOrchestrator reports whether a join's name or title says Orchestrator (the words the rest of Coral reads as the role).
func ClaimsOrchestrator(subscriberID, jobTitle string) bool {
	return strings.Contains(strings.ToLower(subscriberID), "orchestrator") || strings.Contains(strings.ToLower(jobTitle), "orchestrator")
}

// OrchestratorSeatHeldBy is the subscriber, other than except, that stands in the way of except's claim on the Orchestrator's name or title: "" when nobody does. A holder counts whether it is active or away (an
// Orchestrator that is away still holds the seat), so a member cannot take the role by joining with the title (#11759). The launched Orchestrator (its subscription carries can_peek, set only by the launch) may
// always join again, and a holder that is already on the team (an older team's title-holder) may join again unless a launched one is there; a claim by anyone else is refused while any holder exists.
func (s *Store) OrchestratorSeatHeldBy(ctx context.Context, project, except string) (string, error) {
	var rows []struct {
		ID   string `db:"subscriber_id"`
		Peek int    `db:"can_peek"`
	}
	if err := s.db.SelectContext(ctx, &rows, `SELECT subscriber_id, can_peek FROM board_subscribers WHERE project = ?
		AND (LOWER(job_title) LIKE '%orchestrator%' OR LOWER(subscriber_id) LIKE '%orchestrator%') ORDER BY can_peek DESC, is_active DESC, id`, project); err != nil {
		return "", err
	}
	own, ownLaunched, otherLaunched, other := false, false, "", ""
	for _, r := range rows {
		if r.ID == except {
			own, ownLaunched = true, r.Peek != 0
			continue
		}
		if other == "" {
			other = r.ID
		}
		if r.Peek != 0 && otherLaunched == "" {
			otherLaunched = r.ID
		}
	}
	switch {
	case own && ownLaunched:
		return "", nil
	case own:
		return otherLaunched, nil
	}
	return other, nil
}

// HandToOrchestrator moves a task whose candidate was just recorded (submit-review) to the
// orchestrator: status review_pending, assigned to it, the author recorded. The author's slot is
// free at once. ErrNoOrchestrator when the team has none (the caller then completes the task).
// When the task was already reviewed and sent back (a rejection), its reviewers' review tasks
// reopen for a new round (#3787): reopened is that round, nil on a first submission.
func (s *Store) HandToOrchestrator(ctx context.Context, project string, id int64, author string) (orch string, reopened *ReviewRound, err error) {
	orch, err = s.TeamOrchestrator(ctx, project)
	if err != nil {
		return "", nil, err
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return "", nil, err
	}
	defer tx.Rollback()
	w, err := loadWorkflow(ctx, tx, id)
	if err != nil {
		return "", nil, err
	}
	// In progress, or pending with its author after a rejection (resubmitted unclaimed, #3889).
	res, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status='review_pending', assigned_to=?, edited_at=? WHERE id=? AND board_id=? AND (status='in_progress' OR (? AND status='pending' AND assigned_to=?))",
		orch, nowUTC(), id, project, lastRoundRejected(w), author)
	if err != nil {
		return "", nil, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return "", nil, fmt.Errorf("task #%d is not in progress on this board", id)
	}
	if err := noteStep(ctx, tx, project, id, StepSubmitted, author, "", ""); err != nil { // (#25366)
		return "", nil, err
	}
	w.OriginalAuthor = author
	if w.CompletionReview != nil {
		w.CompletionReview.ReleasedBy, w.CompletionReview.ReleasedAt, w.CompletionReview.ReleaseReason = "Coral", nowUTC(), "submitted for review: given to the orchestrator"
	}
	if lastRoundRejected(w) {
		if reopened, err = reopenReviews(ctx, tx, project, id, &w); err != nil {
			return "", nil, err
		}
	}
	if err := saveWorkflow(ctx, tx, id, w); err != nil {
		return "", nil, err
	}
	if err = tx.Commit(); err != nil {
		return orch, reopened, err
	}
	s.NoteArtifactsChanged(project) // the completion review is released: its files leave the list's rows (#13522)
	return orch, reopened, nil
}

// reopenReviews starts the next round with the last round's reviewers (#3787): each one's review
// task is reopened for it (pending, or left open as it is), its text names the new round, and
// every reviewer's state is pending again. Called with the task resubmitted after a rejection.
func reopenReviews(ctx context.Context, tx *sqlx.Tx, project string, id int64, w *TaskWorkflow) (*ReviewRound, error) {
	last := w.ReviewRounds[len(w.ReviewRounds)-1]
	var title string
	if err := tx.GetContext(ctx, &title, "SELECT title FROM board_tasks WHERE id=? AND board_id=?", id, project); err != nil {
		return nil, err
	}
	round := ReviewRound{Round: last.Round + 1, DelegatedBy: "resubmitted", DelegatedAt: nowUTC()}
	var priority string
	if err := tx.GetContext(ctx, &priority, "SELECT priority FROM board_tasks WHERE id=? AND board_id=?", id, project); err != nil {
		return nil, err
	}
	taken := map[string]bool{}
	for _, r := range last.Reviewers {
		taken[normalizeName(r.Reviewer)] = true
	}
	for _, r := range last.Reviewers {
		if to, why := idleSeatFor(ctx, tx, project, w.OriginalAuthor, priority, r, taken); to != "" {
			if _, err := tx.ExecContext(ctx, "UPDATE board_tasks SET assigned_to=? WHERE id=? AND board_id=?", to, r.ReviewTaskID, project); err != nil {
				return nil, err
			}
			taken[normalizeName(to)] = true
			round.DelegatedBy += "; " + why
			r.Reviewer = to
		}
		body := reviewTaskBody(id, title, w.OriginalAuthor, round.Round)
		if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET status=CASE WHEN status IN ('pending','in_progress') THEN status ELSE 'pending' END,
			completed_by=NULL, completion_message=NULL, completed_at=NULL, body=?, edited_at=? WHERE id=? AND board_id=?`, body, nowUTC(), r.ReviewTaskID, project); err != nil {
			return nil, err
		}
		rw, err := loadWorkflow(ctx, tx, r.ReviewTaskID)
		if err != nil {
			return nil, err
		}
		rw.Outcome, rw.ReviewRound = "", round.Round
		if err := saveWorkflow(ctx, tx, r.ReviewTaskID, rw); err != nil {
			return nil, err
		}
		round.Reviewers = append(round.Reviewers, ReviewerState{Reviewer: r.Reviewer, ReviewTaskID: r.ReviewTaskID, State: "pending"})
	}
	w.ReviewRounds = append(w.ReviewRounds, round)
	return &w.ReviewRounds[len(w.ReviewRounds)-1], nil
}

// idleSeatFor moves a high or critical round's seat off a reviewer who is busy on lower-priority work (#18089): a round offered "when their task ends" waited 15 minutes behind a medium
// task while a member of the same role sat idle. It returns the idle member (same job title, active, not the author, not already in the round, no task in progress) and the line for the
// round notice, or "" when the seat stays: a medium or low task, a reviewer who is not busy, or on equal or higher work, or nobody idle.
func idleSeatFor(ctx context.Context, tx *sqlx.Tx, project, author, priority string, r ReviewerState, taken map[string]bool) (string, string) {
	if priorityRank(priority) > 1 {
		return "", ""
	}
	var own string
	if err := tx.GetContext(ctx, &own, "SELECT status FROM board_tasks WHERE id=? AND board_id=?", r.ReviewTaskID, project); err != nil || own == "in_progress" {
		return "", "" // the reviewer has started this review: it stays
	}
	var busy []struct {
		ID       int64  `db:"id"`
		Priority string `db:"priority"`
	}
	if err := tx.SelectContext(ctx, &busy, "SELECT id, priority FROM board_tasks WHERE board_id=? AND status='in_progress' AND assigned_to=? AND id<>?", project, r.Reviewer, r.ReviewTaskID); err != nil || len(busy) == 0 {
		return "", ""
	}
	for _, b := range busy {
		if priorityRank(b.Priority) <= priorityRank(priority) {
			return "", "" // busy on work as urgent as this: it stays
		}
	}
	var role string
	if err := tx.GetContext(ctx, &role, "SELECT job_title FROM board_subscribers WHERE project=? AND subscriber_id=? AND is_active=1", project, r.Reviewer); err != nil || strings.TrimSpace(role) == "" {
		return "", ""
	}
	var peers []string
	if err := tx.SelectContext(ctx, &peers, `SELECT subscriber_id FROM board_subscribers WHERE project=? AND is_active=1 AND LOWER(TRIM(job_title))=LOWER(TRIM(?))
		AND subscriber_id NOT IN (SELECT assigned_to FROM board_tasks WHERE board_id=? AND status='in_progress' AND assigned_to IS NOT NULL) ORDER BY subscribed_at, id`, project, role, project); err != nil {
		return "", ""
	}
	for _, p := range peers {
		if taken[normalizeName(p)] || SameIdentity(p, author) {
			continue
		}
		return p, fmt.Sprintf("the review moved from %s (busy on #%d, a lower-priority task) to %s (idle)", r.Reviewer, busy[0].ID, p)
	}
	return "", ""
}

// reviewTaskBody is a review task's text for a round.
func reviewTaskBody(id int64, title, author string, round int) string {
	return fmt.Sprintf("Review task #%d, %q, for %s (round %d).\nRead it: coral-board task detail %d\nThen: coral-board task approve %d --round %d [--note \"...\"], or coral-board task reject %d --round %d --note \"why\".",
		id, title, author, round, id, id, round, id, round)
}

// DelegateReview assigns a task in review to reviewers (only the team's orchestrator, only a
// task in review): one review task each, in their queue. With a round open it changes that
// round's reviewers instead (#3787): a reviewer no longer named has their review task skipped, a
// new one gets a review task, the rest keep theirs and their verdicts. It refuses a reviewer who
// isn't an active subscriber, and the task's own author.
func (s *Store) DelegateReview(ctx context.Context, project string, id int64, actor string, reviewers []string) (*Task, []*Task, error) {
	if err := s.RequireTaskReviewer(ctx, project, actor); err != nil {
		return nil, nil, err
	}
	var clean []string
	seen := map[string]bool{}
	for _, r := range reviewers {
		if r = strings.TrimSpace(r); r != "" && !seen[r] {
			seen[r] = true
			clean = append(clean, r)
		}
	}
	if len(clean) == 0 {
		return nil, nil, fmt.Errorf("name at least one reviewer")
	}
	task, err := s.GetTask(ctx, project, id)
	if err != nil {
		return nil, nil, err
	}
	if task.Status != "review_pending" {
		if s.submissionNotHandedOn(ctx, id) {
			return nil, nil, fmt.Errorf("task #%d is not in review: %s", id, notHandedOnHint)
		}
		return nil, nil, fmt.Errorf("task #%d is not in review", id)
	}
	w, err := loadWorkflow(ctx, s.db, id)
	if err != nil {
		return nil, nil, err
	}
	for _, r := range clean {
		if strings.EqualFold(r, w.OriginalAuthor) {
			return nil, nil, fmt.Errorf("%s did the work and can't review it", r)
		}
		sub, err := s.GetProjectSubscription(ctx, project, r)
		if err != nil {
			return nil, nil, err
		}
		// GetProjectSubscription selects only is_active = 1 rows, so IsActive == 0 cannot be true here today: the check mirrors that SQL filter
		// and keeps the rule if the lookup ever returns inactive rows.
		if sub == nil || sub.IsActive == 0 {
			return nil, nil, fmt.Errorf("%s is not on this board", r)
		}
	}
	open := len(w.ReviewRounds) > 0 && w.ReviewRounds[len(w.ReviewRounds)-1].Result == ""
	round := ReviewRound{Round: len(w.ReviewRounds) + 1, DelegatedBy: actor, DelegatedAt: nowUTC()}
	have := map[string]ReviewerState{}
	if open {
		round = w.ReviewRounds[len(w.ReviewRounds)-1]
		for _, r := range round.Reviewers {
			have[r.Reviewer] = r
		}
		round.Reviewers = nil
		for _, r := range have {
			if !seen[r.Reviewer] { // dropped: their review ends
				if r.State == "pending" || r.State == "stale" {
					round.Dropped = append(round.Dropped, r) // kept so a verdict from them is heard (#17613)
				}
				if _, err := s.db.ExecContext(ctx, "UPDATE board_tasks SET status='skipped', completed_by=?, completion_message=?, completed_at=? WHERE id=? AND board_id=? AND status IN ('pending','in_progress')",
					actor, fmt.Sprintf("%s took %s off the review of #%d", actor, r.Reviewer, id), nowUTC(), r.ReviewTaskID, project); err != nil {
					return nil, nil, err
				}
			}
		}
	}
	if open { // a reviewer named again is on the round, not dropped from it
		kept := round.Dropped[:0]
		for _, d := range round.Dropped {
			if !seen[d.Reviewer] {
				kept = append(kept, d)
			}
		}
		round.Dropped = kept
	}
	// A closed goal is not reopened by a review of one of its old tasks (#18160 reopens a goal when work is linked to it): that review is made without the goal. A goal that is not there is still an error, from the create.
	reviewGoal := task.GoalID
	if reviewGoal != nil {
		if g, gerr := s.GetGoal(ctx, project, *reviewGoal); gerr == nil && g.Closed() {
			reviewGoal = nil
		}
	}
	var created []*Task
	for _, r := range clean {
		if prev, ok := have[r]; ok {
			round.Reviewers = append(round.Reviewers, prev) // kept, with any verdict given
			if prev.State == "pending" || prev.State == "stale" {
				// #21173: a reviewer with no verdict yet whose review task was closed by hand (or skipped) on an earlier notice cannot give one: the task is opened again, and the answer lists it like a new one so they are told
				if rt, rerr := s.reopenClosedReviewTask(ctx, project, id, prev.ReviewTaskID, r, round.Round, task.Title, w.OriginalAuthor); rerr != nil {
					return nil, nil, rerr
				} else if rt != nil {
					created = append(created, rt)
				}
			}
			continue
		}
		title, body := fmt.Sprintf("Review #%d: %s", id, task.Title), reviewTaskBody(id, task.Title, w.OriginalAuthor, round.Round)
		rt, err := s.CreateTaskWithOpts(ctx, project, title, body, task.Priority, actor,
			&CreateTaskOpts{Workflow: TaskWorkflow{ReviewOf: id, ReviewRound: round.Round}, reviewTask: true, GoalID: reviewGoal}, r) // a review serves the goal of the task it reviews (#17612)
		if err != nil {
			return nil, nil, err
		}
		created = append(created, rt)
		round.Reviewers = append(round.Reviewers, ReviewerState{Reviewer: r, ReviewTaskID: rt.ID, State: "pending"})
	}
	if open {
		w.ReviewRounds[len(w.ReviewRounds)-1] = round
	} else {
		w.ReviewRounds = append(w.ReviewRounds, round)
	}
	w.ReviewInPool = false // reviewers were named: the pool has nothing left to give
	// #13566: not a writer of what the team's artifact list reads (lst_art_refs: the task's artifacts and the completion review's submitter, time and artifacts, and the columns of a task that has artifacts): it records the round and opens the reviewers' own tasks, never the reviewed task's artifacts or completion review
	if err := saveWorkflow(ctx, s.db, id, w); err != nil {
		return nil, nil, err
	}
	task, err = s.GetTask(ctx, project, id)
	return task, created, err
}

// OpenRoundReviewers names the reviewers of the task's open review round, in the order they were named (nil when no round is open). `task review --to X` adds X to them instead of replacing them (#21747): a
// second `--to` for the other reviewer used to take the first off the round, whose review task was then skipped, and the task completed on the one approval that was left.
func (s *Store) OpenRoundReviewers(ctx context.Context, project string, id int64) ([]string, error) {
	if _, err := s.GetTask(ctx, project, id); err != nil {
		return nil, err
	}
	w, err := loadWorkflow(ctx, s.db, id)
	if err != nil {
		return nil, err
	}
	n := len(w.ReviewRounds)
	if n == 0 || w.ReviewRounds[n-1].Result != "" {
		return nil, nil
	}
	var names []string
	for _, r := range w.ReviewRounds[n-1].Reviewers {
		names = append(names, r.Reviewer)
	}
	return names, nil
}

// reopenClosedReviewTask opens reviewer's review task again when it is closed (completed by hand, skipped, cancelled) and the reviewer has given no verdict. It returns the task, or nil when it was open already.
func (s *Store) reopenClosedReviewTask(ctx context.Context, project string, id, reviewTaskID int64, reviewer string, round int, title, author string) (*Task, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE board_tasks SET status='pending', assigned_to=?, claimed_at=NULL, completed_by=NULL, completion_message=NULL, completed_at=NULL, body=?, edited_at=?
		WHERE id=? AND board_id=? AND status NOT IN ('pending','in_progress')`, reviewer, reviewTaskBody(id, title, author, round), nowUTC(), reviewTaskID, project)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, nil
	}
	return s.GetTask(ctx, project, reviewTaskID)
}

// ReviewVerdict is what ApproveReview or RejectReview did.
type ReviewVerdict struct {
	Task         *Task  // the task under review
	ReviewTask   *Task  // the reviewer's review task, now completed
	Complete     bool   // every reviewer approved: complete Task (as the orchestrator)
	Continued    bool   // every reviewer approved and the task continues after review (AfterReviewContinue): it is back with Author, in progress, not completed
	Rejected     bool   // sent back to its author
	Author       string // the original author
	Orchestrator string
	Approvers    []string // when Complete: the round's reviewers, in the order they were named
}

// ApproveReview records actor's approval on their review task (id may name the task under review
// or the review task). round, when not 0, is the round the reviewer reviewed: a verdict on an
// earlier round (the task was resubmitted since) is refused (#3787).
func (s *Store) ApproveReview(ctx context.Context, project string, id int64, actor, note string, round int) (*ReviewVerdict, error) {
	return s.reviewVerdict(ctx, project, id, actor, note, true, round)
}

// RejectReview records actor's rejection (a note is required): the task goes back to its author.
func (s *Store) RejectReview(ctx context.Context, project string, id int64, actor, note string, round int) (*ReviewVerdict, error) {
	if strings.TrimSpace(note) == "" {
		return nil, fmt.Errorf("say why: a rejection needs --note")
	}
	return s.reviewVerdict(ctx, project, id, actor, note, false, round)
}

func (s *Store) reviewVerdict(ctx context.Context, project string, id int64, actor, note string, approve bool, reviewed int) (*ReviewVerdict, error) {
	return s.reviewVerdictAt(ctx, project, id, actor, note, approve, reviewed, NoRevisionStated)
}

// NoRevisionStated is the revision of a verdict that does not name one (a caller that cannot): refused for an approval of a round a
// patch joined, accepted anywhere else.
const NoRevisionStated = -1

// ApproveReviewAt is ApproveReview naming the revision of the round the reviewer read.
func (s *Store) ApproveReviewAt(ctx context.Context, project string, id int64, actor, note string, round, revision int) (*ReviewVerdict, error) {
	return s.reviewVerdictAt(ctx, project, id, actor, note, true, round, revision)
}

func (s *Store) reviewVerdictAt(ctx context.Context, project string, id int64, actor, note string, approve bool, reviewed, revision int, textVersions ...int) (*ReviewVerdict, error) {
	if len(note) > 4096 {
		return nil, fmt.Errorf("the note is too long (4096 characters at most)")
	}
	// id may be the review task: go to its parent.
	if w, err := loadWorkflow(ctx, s.db, id); err == nil && w.ReviewOf > 0 {
		id = w.ReviewOf
	}
	tx, err := s.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var status string
	if err := tx.GetContext(ctx, &status, "SELECT status FROM board_tasks WHERE id=? AND board_id=?", id, project); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("task #%d is not on this board", id)
		}
		return nil, err
	}
	w, err := loadWorkflow(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if err := checkOpenReview(id, status, w); err != nil {
		return nil, err
	}
	round := &w.ReviewRounds[len(w.ReviewRounds)-1]
	reopened, err := reopenDroppedReviewer(ctx, tx, project, id, round, actor, reviewed)
	if err != nil {
		return nil, err
	}
	me, err := roundReviewer(id, round, actor, reviewed)
	if err != nil {
		return nil, err
	}
	if approve {
		if err := checkOwnPatchApproval(id, &w, round, actor); err != nil {
			return nil, err
		}
	}
	if approve && round.Revision > 0 && revision != round.Revision {
		return nil, fmt.Errorf("round %d of task #%d changed since you read it (a patch joined it, now revision %d): read it again (coral-board task detail %d) and approve with --revision %d", round.Round, id, round.Revision, id, round.Revision)
	}
	if err := checkReviewTaskOpen(ctx, tx, project, id, me.ReviewTaskID, actor); err != nil {
		return nil, err
	}
	now := nowUTC()
	outcome, verdict := "success", "approved"
	if !approve {
		outcome, verdict = "failed", "rejected"
	}
	var currentVersion int
	if err := tx.GetContext(ctx, &currentVersion, "SELECT COALESCE(MAX(version),1) FROM task_versions WHERE task_id=?", id); err != nil {
		return nil, err
	}
	if approve && currentVersion > 1 && (len(textVersions) == 0 || textVersions[0] != currentVersion) {
		return nil, fmt.Errorf("task #%d changed to v%d; read task detail and approve with --task-version %d", id, currentVersion, currentVersion)
	}
	if len(textVersions) > 0 && textVersions[0] > currentVersion {
		return nil, fmt.Errorf("task version %d does not exist", textVersions[0])
	}
	me.TaskVersion = currentVersion
	if !approve && len(textVersions) > 0 && textVersions[0] > 0 {
		me.TaskVersion = textVersions[0]
	}
	me.State, me.Note, me.At = verdict, note, now
	msg := fmt.Sprintf("%s task #%d", strings.ToUpper(verdict[:1])+verdict[1:], id)
	if note != "" {
		msg += ": " + note
	}
	if err := finishReviewTask(ctx, tx, project, me.ReviewTaskID, actor, msg, outcome, now); err != nil {
		return nil, err
	}
	v := &ReviewVerdict{Author: w.OriginalAuthor}
	orchAssignee := ""
	_ = tx.GetContext(ctx, &orchAssignee, "SELECT COALESCE(assigned_to,'') FROM board_tasks WHERE id=?", id)
	v.Orchestrator = orchAssignee
	if err := concludeRound(ctx, tx, project, id, &w, round, approve, v); err != nil {
		return nil, err
	}
	verdictWord := "reject"
	if approve {
		verdictWord = "approve"
	}
	if err := noteActor(ctx, tx, project, ActorTaskVerdict, strconv.FormatInt(id, 10), verdictWord, actor); err != nil { // who gave the verdict (#25364)
		return nil, err
	}
	stepKind := StepRejected
	if approve {
		stepKind = StepApproved
	}
	if err := noteStep(ctx, tx, project, id, stepKind, actor, "", note); err != nil { // the verdict as a step of the task's history (#25366)
		return nil, err
	}
	if approve && v.Complete && w.AfterReview == AfterReviewContinue && w.OriginalAuthor != "" { // approval means continue, not done (#25916)
		if err := continueAfterApproval(ctx, tx, project, id, &w, round); err != nil {
			return nil, err
		}
		v.Complete, v.Continued = false, true
	}
	if approve && v.Complete { // a playbook rule at require: an approval that would complete the task with too few reviewers is refused (#24790)
		if err := s.requireRules(ctx, tx, project, id, w, "", "approve", actor); err != nil {
			return nil, err
		}
	}
	if !approve {
		if err := skipOtherReviewTasks(ctx, tx, project, id, round, me.ReviewTaskID, actor); err != nil {
			return nil, err
		}
	}
	if err := saveWorkflow(ctx, tx, id, w); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if reopened { // the verdict is stored: the board says why their review task was open again (#17613)
		s.PostSystemMessage(ctx, project, "Coral", fmt.Sprintf("[Coral] %s was taken off the review of #%d and gave a verdict anyway: their review task is open again and the verdict counts.", actor, id), nil)
	}
	if approve && v.Complete {
		s.applyPlaybookRules(ctx, project, id, w, "", "approve") // warn only: a playbook's rules never refuse an approval (#24681)
	}
	s.NoteArtifactsChanged(project) // a rejection clears the completion review the list shows, an approval completes the task (its time is the files' time) (#13566)
	if v.Task, err = s.GetTask(ctx, project, id); err != nil {
		return nil, err
	}
	v.ReviewTask, err = s.GetTask(ctx, project, me.ReviewTaskID)
	return v, err
}

// checkOpenReview: a verdict needs the task in review, with an open round. A task whose last round was rejected
// and is back with its author says so: the verdict waits for the resubmission, and the review task reopens then.
func checkOpenReview(id int64, status string, w TaskWorkflow) error {
	n := len(w.ReviewRounds)
	switch {
	case n > 0 && w.ReviewRounds[n-1].Result == "rejected" && status != "review_pending" && status != "completed":
		return fmt.Errorf("task #%d is back with %s (rejected in round %d): give your verdict when it is resubmitted, and your review task reopens", id, w.OriginalAuthor, w.ReviewRounds[n-1].Round)
	case status == "review_pending" && n == 0:
		return fmt.Errorf("task #%d has no open review: it is waiting in review and nobody has been asked to review it yet, so there is nothing to approve or reject. The orchestrator names reviewers with: coral-board task review %d --to \"Name\", or completes it with: coral-board task complete %d", id, id, id)
	case status == "review_pending" && w.ReviewRounds[n-1].Result != "":
		return fmt.Errorf("task #%d has no open review: round %d already ended (%s) and it is still waiting in review. The orchestrator opens a new round with: coral-board task review %d --to \"Name\", or completes it with: coral-board task complete %d", id, w.ReviewRounds[n-1].Round, w.ReviewRounds[n-1].Result, id, id)
	case status != "review_pending" || n == 0 || w.ReviewRounds[n-1].Result != "":
		return fmt.Errorf("task #%d has no open review", id)
	}
	return nil
}

// roundReviewer is actor's place among the round's reviewers. A verdict on an earlier round (reviewed, when not 0:
// the task was resubmitted since) is refused (#3787), and so is one from someone the task was not given to, or a
// second verdict in the round.
func roundReviewer(id int64, round *ReviewRound, actor string, reviewed int) (*ReviewerState, error) {
	if reviewed != 0 && reviewed != round.Round {
		if reviewed > round.Round { // a number ahead of the task, a typo, not a resubmission (#18203)
			return nil, fmt.Errorf("you reviewed round %d of task #%d, but the task is only at round %d: give your verdict with --round %d (or leave --round out; coral-board task detail %d shows the round)", reviewed, id, round.Round, round.Round, id)
		}
		return nil, fmt.Errorf("you reviewed round %d of task #%d, but it was resubmitted and is at round %d: read it again (coral-board task detail %d) and give your verdict with --round %d", reviewed, id, round.Round, id, round.Round)
	}
	var me *ReviewerState
	for i := range round.Reviewers {
		if round.Reviewers[i].Reviewer == actor {
			me = &round.Reviewers[i]
		}
	}
	if me == nil {
		return nil, fmt.Errorf("only the reviewers task #%d was given to can approve or reject it", id)
	}
	if me.State != "pending" && me.State != "stale" {
		return nil, fmt.Errorf("you already %s task #%d in round %d", me.State, id, round.Round)
	}
	return me, nil
}

// checkReviewTaskOpen: the verdict goes on the reviewer's own open review task, claimed or not (#3787: any time the
// task is in review).
func checkReviewTaskOpen(ctx context.Context, tx *sqlx.Tx, project string, id, reviewTaskID int64, actor string) error {
	var rtStatus string
	var rtAssignee sql.NullString
	if err := tx.QueryRowxContext(ctx, "SELECT status, assigned_to FROM board_tasks WHERE id=? AND board_id=?", reviewTaskID, project).Scan(&rtStatus, &rtAssignee); err != nil {
		return err
	}
	if (rtStatus != "in_progress" && rtStatus != "pending") || rtAssignee.String != actor {
		return fmt.Errorf("your review task #%d for #%d is not open", reviewTaskID, id)
	}
	return nil
}

// concludeRound records what the verdict does to the round. A rejection ends it: the task goes back to its author,
// pending, with a fresh candidate to come, and the other reviewers stay on it (#3787: their review tasks stay open
// and reopen for the next round). An approval completes the round when every reviewer has approved: v.Complete,
// with the approvers in the order they were named.
func concludeRound(ctx context.Context, tx *sqlx.Tx, project string, id int64, w *TaskWorkflow, round *ReviewRound, approve bool, v *ReviewVerdict) error {
	if !approve {
		w.ReviewInPool = false // the pool's open place (a second reviewer) goes with the round: a resubmission goes back to the same reviewers
		round.Result = "rejected"
		if _, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status='pending', assigned_to=?, "+keepWorkBeforeSQL+", claimed_at=NULL, edited_at=? WHERE id=? AND board_id=?", append(append([]any{ptr.NullIfEmpty(w.OriginalAuthor)}, keepWorkArgs(submittedAtOf(w.CompletionReview))...), nowUTC(), id, project)...); err != nil {
			return err
		}
		w.CompletionReview = nil
		v.Rejected = true
		return nil
	}
	for _, r := range round.Reviewers {
		if r.State != "approved" {
			return nil
		}
	}
	if w.ReviewInPool && len(round.Reviewers) < max(1, w.ReviewersWanted) {
		return nil // a pooled review that asked for two reviewers is approved when both have approved, not when the first has
	}
	w.ReviewInPool = false
	round.Result = "approved"
	round.ConcludedAt = nowUTC()
	round.ApprovedDigests = patchDigests(w.CompletionReview)
	v.Complete = true
	for _, r := range round.Reviewers {
		v.Approvers = append(v.Approvers, r.Reviewer)
	}
	return nil
}

// AfterReviewContinue is TaskWorkflow.AfterReview for a task whose approval gives it back to its author instead of completing it (#25916).
const AfterReviewContinue = "continue"

// NormalizeAfterReview checks an --after-review value: "continue", or "done" (and "") for the default, completing on approval, stored as "".
func NormalizeAfterReview(v string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "", "done":
		return "", nil
	case AfterReviewContinue:
		return AfterReviewContinue, nil
	}
	return "", fmt.Errorf("after_review must be continue or done (got %q)", clipHead(v))
}

// continueAfterApproval gives an approved task back to its author, in progress, instead of completing it (#25916: a task planned as work, review, then push). The round stays approved
// (its approvers and the patches they approved are kept, so the merge queue still lands only those), the candidate is cleared so the author can complete the task or submit again,
// and AfterReview is used up: a later approval completes it.
func continueAfterApproval(ctx context.Context, tx *sqlx.Tx, project string, id int64, w *TaskWorkflow, round *ReviewRound) error {
	now := nowUTC()
	res, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status='in_progress', assigned_to=?, "+keepWorkBeforeSQL+", claimed_at=?, edited_at=? WHERE id=? AND board_id=? AND status='review_pending'",
		append(append([]any{w.OriginalAuthor}, keepWorkArgs(submittedAtOf(w.CompletionReview))...), now, now, id, project)...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return fmt.Errorf("task #%d is no longer in review", id)
	}
	if err := noteStep(ctx, tx, project, id, StepReopened, "Coral", "", "approved: it continues after review, back with "+w.OriginalAuthor); err != nil {
		return err
	}
	round.Continued = true
	w.CompletionReview, w.AfterReview = nil, ""
	return nil
}

// skipOtherReviewTasks (#17948): a rejection ends the round, so the other reviewers' review tasks for it, still open, are skipped with the reason instead of being offered: a second reviewer claimed a review of a
// piece the first had already rejected (#17937). A resubmission reopens every reviewer's task for the next round (reopenReviews), so nothing is lost. A task already done (a verdict given) is left as it is.
func skipOtherReviewTasks(ctx context.Context, tx *sqlx.Tx, project string, id int64, round *ReviewRound, mine int64, actor string) error {
	note := fmt.Sprintf("#%d round %d was rejected by %s: this review is no longer needed (it is offered again if #%d is resubmitted)", id, round.Round, actor, id)
	for _, r := range round.Reviewers {
		if r.ReviewTaskID == 0 || r.ReviewTaskID == mine || r.State != "pending" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET status='skipped', completed_by=?, completion_message=?, completed_at=?
			WHERE id=? AND board_id=? AND status IN ('pending','in_progress')`, actor, note, nowUTC(), r.ReviewTaskID, project); err != nil {
			return err
		}
	}
	return nil
}

// finishReviewTask completes a review task (the reviewer's verdict), freeing their slot.
func finishReviewTask(ctx context.Context, tx *sqlx.Tx, project string, reviewTaskID int64, actor, msg, outcome, now string) error {
	if _, err := tx.ExecContext(ctx, "UPDATE board_tasks SET status='completed', completed_by=?, completion_message=?, completed_at=? WHERE id=? AND board_id=? AND status IN ('pending','in_progress')",
		actor, msg, now, reviewTaskID, project); err != nil {
		return err
	}
	rw, err := loadWorkflow(ctx, tx, reviewTaskID)
	if err != nil {
		return err
	}
	rw.Outcome = outcome
	// #13566: not a writer of what the team's artifact list reads (lst_art_refs: the task's artifacts and the completion review's submitter, time and artifacts): it finishes the reviewer's OWN task, which has none; the verdict that calls it notes the revision.
	return saveWorkflow(ctx, tx, reviewTaskID, rw)
}

// lastRoundRejected: the task's latest review round ended in a rejection, so it is back with its
// author for a new candidate.
func lastRoundRejected(w TaskWorkflow) bool {
	n := len(w.ReviewRounds)
	return n > 0 && w.ReviewRounds[n-1].Result == "rejected"
}

// ApproveReviewTextVersion names both the patch revision and the task text read.
func (s *Store) ApproveReviewTextVersion(ctx context.Context, project string, id int64, actor, note string, round, revision, version int) (*ReviewVerdict, error) {
	return s.reviewVerdictAt(ctx, project, id, actor, note, true, round, revision, version)
}

// RejectReviewTextVersion keeps the version actually read, including an older rejection.
func (s *Store) RejectReviewTextVersion(ctx context.Context, project string, id int64, actor, note string, round, taskVersion int) (*ReviewVerdict, error) {
	if strings.TrimSpace(note) == "" {
		return nil, fmt.Errorf("say why: a rejection needs --note")
	}
	return s.reviewVerdictAt(ctx, project, id, actor, note, false, round, NoRevisionStated, taskVersion)
}

// reopenDroppedReviewer puts actor back on the open round when an Orchestrator took them off it (round.Dropped) and they give a verdict now (#17613): their review task, skipped by the drop, is open again in their queue and
// they are a reviewer of the round once more. A verdict on an earlier round is not reopened, and neither is anyone who was never on the round. It says whether it reopened.
func reopenDroppedReviewer(ctx context.Context, tx *sqlx.Tx, project string, id int64, round *ReviewRound, actor string, reviewed int) (bool, error) {
	if reviewed != 0 && reviewed != round.Round {
		return false, nil
	}
	for _, r := range round.Reviewers {
		if r.Reviewer == actor {
			return false, nil
		}
	}
	for i, d := range round.Dropped {
		if d.Reviewer != actor {
			continue
		}
		if _, err := tx.ExecContext(ctx, `UPDATE board_tasks SET status='pending', completed_by=NULL, completion_message=NULL, completed_at=NULL, claimed_at=NULL WHERE id=? AND board_id=? AND status='skipped' AND assigned_to=?`, d.ReviewTaskID, project, actor); err != nil {
			return false, err
		}
		d.State = "pending"
		round.Reviewers = append(round.Reviewers, d)
		round.Dropped = append(round.Dropped[:i], round.Dropped[i+1:]...)
		return true, nil
	}
	return false, nil
}
