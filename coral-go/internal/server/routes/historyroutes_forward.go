package routes

import (
	"net/http"

	"github.com/subgentic/coral/internal/server/routes/historyroutes"
	"github.com/subgentic/coral/internal/store"
)

// History lives in routes/historyroutes (task #25656); these keep its names here for the server and the routes tests.
type (
	HistoryHandler   = historyroutes.HistoryHandler
	ChatSearchHit    = historyroutes.ChatSearchHit
	ChatLocator      = historyroutes.ChatLocator
	ChatSearchResult = historyroutes.ChatSearchResult
)

var NewHistoryHandler = historyroutes.NewHistoryHandler

func init() {
	historyroutes.Use(historyroutes.Hooks{
		EventsQuery: func(w http.ResponseWriter, r *http.Request, ts *store.TaskStore, sessionID *string, vals map[string][]string) {
			queryAgentEvents(w, r, ts, "", sessionID, vals, historyEventQueryParamNames)
		},
		HubVisibleFiles: hubVisibleFiles,
		CurrentTaskFor:  currentTaskFor,
	})
}
