package uiroutes

import (
	"context"
	"net/http"

	"github.com/subgentic/coral/internal/board"
)

// Hooks are what the settings and UI routes ask of routes: the local dashboard check (file_bounds.go: a loopback, same-origin browser fetch with no tunnel stamp and no Bearer
// credential) and the board's notices, for the glossary's question to a post's author. They stay in routes, the identity and trust layer; routes sets them once, in its init
// (uiroutes_forward.go).
type Hooks struct {
	LocalDashboard func(r *http.Request) bool
	Notices        func(bs *board.Store) Notices
}

// Notices are the board's notice helpers (BoardHandler.noticeText and postNotice in routes): text with its mentions defused, and a notice posted to a board.
type Notices interface {
	NoticeText(ctx context.Context, project, text string) string
	PostNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error)
}

var hooks Hooks

// Use sets the hooks; routes calls it once, before any route is served.
func Use(h Hooks) { hooks = h }
