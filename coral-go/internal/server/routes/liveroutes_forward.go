package routes

import "github.com/subgentic/coral/internal/server/routes/liveroutes"

// Coral Live's routes live in liveroutes (task #25656); these keep the names the server and the sessions handler use.
type (
	LiveHandler = liveroutes.LiveHandler
	HubLinkInfo = liveroutes.HubLinkInfo
)

// NewLiveHandler makes the handler over the board's store and data folder (read when Coral Live first needs it).
func NewLiveHandler(h *BoardHandler) *LiveHandler {
	return liveroutes.New(h.bs, func() string { return h.coralDir })
}
