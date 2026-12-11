package analyticsroutes

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/tracking"
)

// TrackingHandler exposes the small set of funnel events that can only be
// observed in the browser (the dashboard loading, failing, a prompt submitted). Everything else is emitted server-side.
type TrackingHandler struct {
	// coralDir is this instance's data directory, used to read its existing
	// install ID and display where its telemetry state lives. Passed in rather than read
	// from package state so the paths shown always belong to this instance.
	coralDir string
	// inboxCounts is what is waiting for the person who opened the Inbox, by kind (BoardHandler.InboxOpenedCounts): counts only (#7512).
	inboxCounts func(*http.Request) map[string]int
}

// SetInboxCounts gives the handler the server's own count of what waits in the Inbox, for inbox_opened.
func (h *TrackingHandler) SetInboxCounts(f func(*http.Request) map[string]int) { h.inboxCounts = f }

func NewTrackingHandler(coralDir string) *TrackingHandler {
	return &TrackingHandler{coralDir: coralDir}
}

// allowedTrackingEvents is a strict allowlist: the dashboard-observed events
// only. The endpoint is reachable by anything running in the page, so it must
// never become a general-purpose event pipe, and server lifecycle events
// (launches, tasks, first_* milestones) are rejected here.
var allowedTrackingEvents = tracking.BrowserEvents

// TrackEvent records a browser-observed funnel event.
// POST /api/tracking/event
func (h *TrackingHandler) TrackEvent(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Event string            `json:"event"`
		Props map[string]string `json:"props"`
	}
	if !routekit.ReadJSON(w, r, &body) {
		return
	}
	if !allowedTrackingEvents[body.Event] {
		routekit.ErrBadRequest(w, "unknown event")
		return
	}

	if len(body.Props) > 8 {
		routekit.ErrBadRequest(w, "too many properties")
		return
	}
	// inbox_opened (#7512): the page names the event and nothing else. What waits is the server's own count, read as this person sees it, and only a
	// person's own opening counts (humanInputCaller): an agent or a script posting the name sends nothing.
	if body.Event == tracking.EventInboxOpened {
		if routekit.HumanInputCaller(r) && h.inboxCounts != nil {
			tracking.TrackInboxOpened(h.inboxCounts(r))
		}
		routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	// Typed validation, per-event server-side dedupe and caps live in the
	// tracking package; unknown properties and invalid values are dropped there.
	tracking.TrackBrowserEvent(body.Event, body.Props)
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// ── Telemetry disclosure ─────────────────────────────────────────────────

// TelemetryDisclosure returns everything the first-run disclosure needs to
// render, generated from the tracking package's own event list so the UI can
// never describe a different set of events than the one Coral sends.
// GET /api/system/telemetry
func (h *TrackingHandler) TelemetryDisclosure(w http.ResponseWriter, r *http.Request) {
	installIDPath := telemetryDisplayPath(filepath.Join(h.coralDir, ".install_id"))
	failureLogPath := telemetryDisplayPath(filepath.Join(h.coralDir, "tracking-failures.log"))
	// The identifier is for the Operator's deletion request, not for agents or
	// unauthenticated callers of the general disclosure.
	installID, installIDStatus := "", "unavailable"
	if routekit.CallerActor(r).IsOperator() {
		installID, installIDStatus = telemetryInstallID(h.coralDir)
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{
		// enabled is false for builds compiled from source, which carry no
		// analytics key and send nothing. The disclosure is not shown then:
		// warning users about collection that is not happening is misleading.
		"enabled":           tracking.Enabled(),
		"acknowledged":      tracking.DisclosureAcknowledged(),
		"events":            tracking.AllEvents,
		"properties":        tracking.StandardProperties,
		"never_collected":   tracking.NeverCollected,
		"install_id_path":   installIDPath,
		"install_id":        installID,
		"install_id_status": installIDStatus,
		"service_location":  "The analytics service derives an approximate location from the IP address of incoming events.",
		"failure_log":       failureLogPath,
	})
}

// telemetryDisplayPath keeps the disclosure useful without embedding the local
// account name in text that may be copied into screenshots or bug reports.
func telemetryDisplayPath(path string) string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return path
	}
	if path == home {
		return "~"
	}
	prefix := home + string(filepath.Separator)
	if strings.HasPrefix(path, prefix) {
		return filepath.Join("~", strings.TrimPrefix(path, prefix))
	}
	return path
}

// AcknowledgeTelemetryDisclosure records that the user has seen the
// disclosure, so it does not appear again.
// POST /api/system/telemetry/acknowledge
func (h *TrackingHandler) AcknowledgeTelemetryDisclosure(w http.ResponseWriter, r *http.Request) {
	if err := tracking.AcknowledgeDisclosure(); err != nil {
		routekit.ErrInternalServer(w, err.Error())
		return
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "acknowledged": true})
}

// Register mounts the tracking and telemetry disclosure routes.
func (h *TrackingHandler) Register(r chi.Router) {
	r.Post("/api/tracking/event", h.TrackEvent)
	r.Get("/api/system/telemetry", h.TelemetryDisclosure)
	r.Post("/api/system/telemetry/acknowledge", h.AcknowledgeTelemetryDisclosure)
}
