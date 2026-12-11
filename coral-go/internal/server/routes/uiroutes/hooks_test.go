package uiroutes

import (
	"context"
	"net/http"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
)

// The tests here run without routes, whose init gives these routes their hooks (uiroutes_forward.go). The notices are the board's, as routes posts them; the
// local dashboard check is never passed here, so a test of the custom views' writes (views_write_test.go) stays in routes, where the real check is.
func init() {
	Use(Hooks{
		LocalDashboard: func(*http.Request) bool { return false },
		Notices:        func(bs *board.Store) Notices { return testNotices{bs} },
	})
}

type testNotices struct{ bs *board.Store }

func (n testNotices) NoticeText(ctx context.Context, project, text string) string {
	return board.DefuseMentions(clitext.Clean(text), n.bs.BoardMentionNames(ctx, project))
}

func (n testNotices) PostNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error) {
	sender := "Coral Task Queue"
	if len(from) > 0 && from[0] != "" {
		sender = from[0]
	}
	return n.bs.PostSystemDefusedMessage(ctx, project, sender, content, nil)
}
