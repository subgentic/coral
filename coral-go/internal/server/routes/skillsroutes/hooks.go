package skillsroutes

import (
	"net/http"
	"time"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/server/routes/routekit"
)

// Hooks are what the skills routes ask of routes: its identity layer (the activity record's actor, the comment redactor), the Inbox's numbers and the key-only read notice. They
// stay in routes (Security's note on #25654: no identity setter outside it); routes sets them once, in its init (skillsroutes_forward.go).
type Hooks struct {
	ActivityMetaFor func(r *http.Request, title, note string) board.ActivityMeta
	RedactComment   func(text string) (string, bool)
	NoteKeyOnlyRead func(w http.ResponseWriter, r *http.Request, kind string)
	InboxActioned   func(r *http.Request, kind, subKind, action string, created time.Time)
	InboxTime       func(s string) time.Time
}

var hooks Hooks

// Use sets the hooks; routes calls it once, before any route is served.
func Use(h Hooks) { hooks = h }

// callerSession is routekit.CallerSession. It keeps that name because the identity route bindings census (routes/identity_route_bindings_test.go) reads a call of callerSession as a route bound to
// its token.
func callerSession(w http.ResponseWriter, r *http.Request, claimed string, operatorOK bool, tokenless func(sessionID string) bool) (string, bool) {
	return routekit.CallerSession(w, r, claimed, operatorOK, tokenless)
}
