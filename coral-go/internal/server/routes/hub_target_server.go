package routes

import (
	"context"
	"net/http"
	"strings"

	"github.com/subgentic/coral/internal/cloud"
	"github.com/subgentic/coral/pkg/tunnel"
)

// HubTargetGuard keeps a send, keys or answer-prompt that came through Coral Hub from being typed into an agent of the wrong computer (#16032, coral-hub Security). The hub routes by server id alone, so when two
// computers share an agent name a request under the wrong id would reach the other one's agent. The hub names the server it routed to in X-Coral-Hub-Server (the connector forwards it on these three routes only);
// this computer compares it with its own Coral Hub server id and refuses (409 hub_wrong_server) anything else: another id, a repeated or empty header, or an id it cannot compare because it does not know its own.
// A request without the header (a hub that does not send it yet) is let through, as is every request that did not come through the hub (the dashboard on this computer; a header it sent is not read).
func HubTargetGuard(own func(context.Context) (string, error)) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !cloud.Tunneled(r) {
				next.ServeHTTP(w, r)
				return
			}
			vals := r.Header.Values(tunnel.HubServerHeader)
			if len(vals) == 0 {
				next.ServeHTTP(w, r)
				return
			}
			named := ""
			if len(vals) == 1 {
				named = strings.TrimSpace(vals[0])
			}
			mine := ""
			if own != nil {
				mine, _ = own(r.Context())
			}
			if named == "" || mine == "" || !strings.EqualFold(named, mine) {
				writeError(w, http.StatusConflict, "hub_wrong_server", "this request was routed to another computer, so nothing was done")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// HubTargetByList applies HubTargetGuard to every request the connector forwards the routed-to server id on, which is every route in tunnel.HubTargetPatterns (task #28939 item 5.4). The guard is derived from the one list the connector forwards from, so a team kill or reset, a model switch, resume and Send now are refused when the hub names another computer, and a route added to the list is guarded without anyone remembering to wrap it. The decoded path is read, as the connector reads it.
func HubTargetByList(own func(context.Context) (string, error)) func(http.Handler) http.Handler {
	guard := HubTargetGuard(own)
	return func(next http.Handler) http.Handler {
		guarded := guard(next)
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if tunnel.ForwardsHubTarget(r.Method, r.URL.Path) {
				guarded.ServeHTTP(w, r)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
