package historyroutes

import (
	"net/http"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Hooks are what History uses from the routes package, set once by routes (Use, in an init) before any request.
type Hooks struct {
	// EventsQuery answers a past chat's events search: routes' agent events query with the history route's parameter names.
	EventsQuery func(w http.ResponseWriter, r *http.Request, ts *store.TaskStore, sessionID *string, vals map[string][]string)
	// HubVisibleFiles is the changed files the caller may see: through Coral Hub, only the paths the Hub may show.
	HubVisibleFiles func(r *http.Request, files []store.ChangedFile) []store.ChangedFile
	// CurrentTaskFor is the task a history row's agent is working on, as the live list shows it.
	CurrentTaskFor func(tasks map[string]board.CurrentTask, sub *board.Subscriber) any
}

var hooks Hooks

// Use sets the hooks; routes calls it in an init.
func Use(h Hooks) { hooks = h }
