package queueroutes

import (
	"context"
	"net/http"

	"github.com/subgentic/coral/internal/board"
)

// Hooks are what the queue routes ask of routes: its identity layer (attributedTo, the comment redactor and its test seam), the loopback check, a model's check and the board's notices
// (the notice census). They stay in routes (Security's note on #25654: no identity setter outside it); routes sets them once, in its init (queueroutes_forward.go).
type Hooks struct {
	AttributedTo       func(w http.ResponseWriter, r *http.Request, claim string) (string, bool)
	RedactComment      func(text string) (string, bool)
	FromLoopback       func(r *http.Request) bool
	ValidateAgentModel func(agentType, model string) error
	Notices            func(bs *board.Store) Notices
}

// Notices posts Coral's own notices on a board: routes' BoardHandler, the one place that posts defused text.
type Notices interface {
	NoticeText(ctx context.Context, project, text string) string
	PostNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error)
}

var hooks Hooks

// Use sets the hooks. routes calls it once, from its init.
func Use(h Hooks) { hooks = h }
