package board

import "context"

// The buttons Coral itself puts on a spend queue's two questions (task #24845, queues spec slice 10). Like the check buttons they are not in the agent grammar (ParseAskButton refuses each), so an agent
// can never offer one; the Operator's click runs on the server.
//   - ask_operator: "Add 500K for today" (spend-add, the asked record's id and the amount) and "Let it wait" (spend-wait, the record's id).
//   - The approval of an Orchestrator's queue that holds new work (open question 5): Approve and Deny, against the exact definition hash the question names.
const (
	ActionSpendAdd     = "spend-add"
	ActionSpendWait    = "spend-wait"
	ActionApproveSpend = "approve-spend"
	ActionDenySpend    = "deny-spend"
)

// IsSpendAction says whether a stored button belongs to a spend queue's question.
func IsSpendAction(action string) bool {
	switch action {
	case ActionSpendAdd, ActionSpendWait, ActionApproveSpend, ActionDenySpend:
		return true
	}
	return false
}

// OpenSpendApprovalAsks lists the still-open approval questions filed for the spend queue on the board, newest last. The argument is the queue's name and its definition hash, as for a check.
func (s *Store) OpenSpendApprovalAsks(ctx context.Context, project, name string) ([]int64, error) {
	var rows []struct {
		MessageID int64  `db:"message_id"`
		Arg       string `db:"arg"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT DISTINCT message_id, arg FROM board_ask_buttons WHERE project = ? AND action = ? ORDER BY message_id`, project, ActionApproveSpend); err != nil {
		return nil, err
	}
	var ids []int64
	for _, r := range rows {
		if n, _, ok := SplitCheckButtonArg(r.Arg); !ok || n != name {
			continue
		}
		if closed, _ := s.AskIsClosed(ctx, project, r.MessageID); !closed {
			ids = append(ids, r.MessageID)
		}
	}
	return ids, nil
}

// ClaimCandidates is the tasks a claim by the subscriber would try, best first, without claiming any: a spend budget names the task that waits, and passes over a goal whose budget is used up.
func (s *Store) ClaimCandidates(ctx context.Context, project, subscriberID string, requestedID int64) ([]int64, error) {
	var req []int64
	if requestedID > 0 {
		req = []int64{requestedID}
	}
	return s.claimCandidates(ctx, project, subscriberID, req)
}
