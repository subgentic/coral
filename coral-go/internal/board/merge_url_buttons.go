package board

import (
	"context"
	"strconv"
	"strings"
)

// The two buttons Coral itself puts on the question that asks the Operator to approve an address a Deploys stage reads (Queues slice 13, task #24843). Like a check's, they are not in the agent grammar
// (ParseAskButton refuses both), and the Operator's click runs on the server against the address the question was filed for, named by its hash.
const (
	ActionApproveQueueURL = "approve-queue-address"
	ActionDenyQueueURL    = "deny-queue-address"
)

// IsQueueURLAction says whether a stored button belongs to an address's approval question.
func IsQueueURLAction(action string) bool {
	return action == ActionApproveQueueURL || action == ActionDenyQueueURL
}

// QueueURLButtonArg is the stored argument of an address button: the queue's id and the address's hash.
func QueueURLButtonArg(queueID int64, u string) string {
	return strconv.FormatInt(queueID, 10) + ":" + URLHash(u)
}

// SplitQueueURLButtonArg is the reverse of QueueURLButtonArg.
func SplitQueueURLButtonArg(arg string) (queueID int64, hash string, ok bool) {
	id, h, found := strings.Cut(arg, ":")
	n, err := strconv.ParseInt(id, 10, 64)
	if !found || err != nil || n < 1 || len(h) != 16 {
		return 0, "", false
	}
	return n, h, true
}

// OpenQueueURLAsks lists the still-open address questions filed on the board for the queue, oldest first.
func (s *Store) OpenQueueURLAsks(ctx context.Context, project string, queueID int64) ([]int64, error) {
	open, err := s.openQueueURLAsks(ctx, project, queueID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for _, a := range open {
		ids = append(ids, a.id)
	}
	return ids, nil
}

type queueURLAsk struct {
	id   int64
	hash string
}

func (s *Store) openQueueURLAsks(ctx context.Context, project string, queueID int64) ([]queueURLAsk, error) {
	var rows []struct {
		MessageID int64  `db:"message_id"`
		Arg       string `db:"arg"`
	}
	if err := s.reader().SelectContext(ctx, &rows, `SELECT DISTINCT message_id, arg FROM board_ask_buttons WHERE project = ? AND action = ? ORDER BY message_id`, project, ActionApproveQueueURL); err != nil {
		return nil, err
	}
	var out []queueURLAsk
	for _, r := range rows {
		if n, h, ok := SplitQueueURLButtonArg(r.Arg); !ok || n != queueID {
			continue
		} else if closed, _ := s.AskIsClosed(ctx, project, r.MessageID); !closed {
			out = append(out, queueURLAsk{id: r.MessageID, hash: h})
		}
	}
	return out, nil
}

// OpenQueueURLAskHashes maps each open address question of the queue on the board to the hash of the address it asks about.
func (s *Store) OpenQueueURLAskHashes(ctx context.Context, project string, queueID int64) (map[int64]string, error) {
	open, err := s.openQueueURLAsks(ctx, project, queueID)
	if err != nil {
		return nil, err
	}
	out := map[int64]string{}
	for _, a := range open {
		out[a.id] = a.hash
	}
	return out, nil
}
