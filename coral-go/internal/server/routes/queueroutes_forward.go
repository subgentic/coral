package routes

import (
	"context"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/queueroutes"
	"github.com/subgentic/coral/internal/store"
)

// The queues' routes live in queueroutes (task #25656); these keep the names the server, the board and the sessions use.
type (
	MergesHandler      = queueroutes.MergesHandler
	ResourcesHandler   = queueroutes.ResourcesHandler
	QueuesHandler      = queueroutes.QueuesHandler
	SpendQueuesHandler = queueroutes.SpendQueuesHandler
	SpendRefusal       = queueroutes.SpendRefusal
	GoalSpend          = queueroutes.GoalSpend
)

// NewMergesHandler is the merge queue's handler over the board and session stores.
func NewMergesHandler(bs *board.Store, ss *store.SessionStore) *MergesHandler {
	return queueroutes.NewMergesHandler(bs, ss)
}

// boardNotices gives the queue routes the board's notices: noticeText and postNotice, the notice census.
type boardNotices struct{ h *BoardHandler }

func (n boardNotices) NoticeText(ctx context.Context, project, text string) string {
	return n.h.noticeText(ctx, project, text)
}

func (n boardNotices) PostNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error) {
	return n.h.postNotice(ctx, project, content, from...)
}

func init() {
	queueroutes.Use(queueroutes.Hooks{
		AttributedTo:       attributedTo,
		RedactComment:      redactComment,
		FromLoopback:       fromLoopback,
		ValidateAgentModel: validateAgentModel,
		Notices:            func(bs *board.Store) queueroutes.Notices { return boardNotices{&BoardHandler{bs: bs}} },
	})
}
