package routes

// The share providers (task #25474, internal/share): where a file can be shared from, with each provider's own sign-in. These routes are keyed by a provider id
// and know nothing of any one service: the list the share dialog draws, and Connect and Disconnect for one provider. The Operator's, from this computer's
// dashboard only (refuseCloud with allowDashboard: never through the tunnel, never an agent's token), like the Dropbox sign-in they sit beside. The sign-in
// itself finishes on the provider's own one-shot callback on 127.0.0.1; the dialog reads the list until the provider says it is connected.

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/share"
	"github.com/subgentic/coral/internal/share/dropboxshare"
)

// defaultShareProvider is the provider a share request names when it names none: the only one Coral has built in so far.
const defaultShareProvider = dropboxshare.ProviderID

// SetShareConnections attaches the share providers' token store (the server calls it with the real one; a test with its own). Providers are registered
// when the backup is made (NewDropboxBackup), because the first one uploads through the backup's own connection.
func (h *CloudHandler) SetShareConnections(t dropboxshare.Tokens) { h.shareTokens = t }

// shareAppKey is the Dropbox share app's key: CORAL_DROPBOX_SHARE_APP_KEY for a dev build, else the one the release stamped, else none (the provider is hidden).
func shareAppKey() string {
	if k := os.Getenv("CORAL_DROPBOX_SHARE_APP_KEY"); validAppKey(k) {
		return k
	}
	return config.DropboxShareAppKey
}

// registerShareProviders makes the registry with every provider this build has. Called once, by NewDropboxBackup, after the sign-in store is set.
func (h *CloudHandler) registerShareProviders(b *DropboxBackup) {
	h.shares = share.NewRegistry()
	b.shares = h.shares
	if h.shareTokens == nil || h.dbx == nil {
		return
	}
	_ = h.shares.Register(dropboxshare.New(h.shareKey(), h.dbx.client, h.shareTokens, dropboxSync{b: b}, h.dbx.port))
}

// shareKey is the key function the Dropbox share provider reads each time (a test replaces shareKeyFunc).
func (h *CloudHandler) shareKey() func() string {
	return func() string {
		if h.shareKeyFunc != nil {
			return h.shareKeyFunc()
		}
		return shareAppKey()
	}
}

// shareProvider is the provider with the id, or false (and the answer written).
func (h *CloudHandler) shareProvider(w http.ResponseWriter, id string) (share.Provider, bool) {
	if h.shares != nil {
		if p, ok := h.shares.Get(id); ok {
			return p, true
		}
	}
	writeError(w, http.StatusNotFound, "not_available", "That way of sharing is not available in this build")
	return nil, false
}

// ShareProviders answers GET /api/share/providers: the providers built into this build, each with what it can do and whether it is connected. Never a token.
func (h *CloudHandler) ShareProviders(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) {
		return
	}
	views := []share.View{}
	if h.shares != nil {
		views = h.shares.Views(r.Context())
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"providers": views})
}

// ShareProviderConnect answers POST /api/share/providers/{id}/connect: starts that provider's sign-in for this browser and returns the page to open.
func (h *CloudHandler) ShareProviderConnect(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) || !requireJSON(w, r) {
		return
	}
	p, ok := h.shareProvider(w, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	// The sign-in returns to a one-shot listener on 127.0.0.1 and is bound to this browser by a cookie the browser sends only to that host: the dashboard
	// must be open there (the same rule as the Dropbox sign-in, Security's note 4 on #14638).
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil || host != "127.0.0.1" {
		if port == "" {
			port = "8420"
		}
		writeError(w, http.StatusConflict, "open_on_127", "Open Coral at http://127.0.0.1:"+port+" to connect "+p.Label())
		return
	}
	binding, err := randomBinding()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not start the sign-in")
		return
	}
	authorize, cookie, err := p.Connect(r.Context(), binding)
	switch {
	case errors.Is(err, share.ErrUnavailable):
		writeError(w, http.StatusNotFound, "not_available", "That way of sharing is not available in this build")
		return
	case errors.Is(err, share.ErrBusy):
		writeError(w, http.StatusConflict, "signin_busy", "Another sign-in is already waiting; finish or wait five minutes")
		return
	case err != nil:
		writeError(w, http.StatusInternalServerError, "", "could not start the sign-in")
		return
	}
	if cookie != nil {
		http.SetCookie(w, cookie)
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]string{"authorize_url": authorize})
}

// ShareProviderDisconnect answers POST /api/share/providers/{id}/disconnect: ends that provider's sign-in. Nothing else is touched: not the backup's
// sign-in, not another provider's, not what was already shared.
func (h *CloudHandler) ShareProviderDisconnect(w http.ResponseWriter, r *http.Request) {
	if h.refuseCloud(w, r, allowDashboard) || !requireJSON(w, r) {
		return
	}
	p, ok := h.shareProvider(w, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if err := p.Disconnect(r.Context()); err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not disconnect")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connected": false})
}

// shareProviderFor is the provider a share request uses: the one it names, else the default; false with a refusal when it is missing, hidden or cannot do
// what the request needs (people by email, or a link).
func (h *CloudHandler) shareProviderFor(ctx context.Context, id string, needEmail bool) (share.Provider, share.Status, *shareRefusalError) {
	if id == "" {
		id = defaultShareProvider
	}
	if !share.ValidID(id) || h.shares == nil {
		return nil, share.Status{}, &shareRefusalError{http.StatusBadRequest, shareRefusal("provider", "That way of sharing is not available")}
	}
	p, ok := h.shares.Get(id)
	if !ok {
		return nil, share.Status{}, &shareRefusalError{http.StatusBadRequest, shareRefusal("provider", "That way of sharing is not available")}
	}
	st, err := p.Status(ctx)
	if err != nil {
		return nil, st, &shareRefusalError{http.StatusInternalServerError, shareRefusal("", "could not read the sharing connection")}
	}
	caps := p.Capabilities()
	if needEmail && !caps.Email {
		return nil, st, &shareRefusalError{http.StatusConflict, shareRefusal("provider_unavailable", "Sharing with people by email is not available here; share a link instead")}
	}
	if needEmail && !st.Connected {
		r := shareRefusal("provider_not_connected", "Connect "+p.Label()+" for sharing with people first")
		r["provider"] = p.ID()
		r["reconnect"] = st.Reconnect
		return nil, st, &shareRefusalError{http.StatusConflict, r}
	}
	if !needEmail && !caps.Link {
		return nil, st, &shareRefusalError{http.StatusBadRequest, shareRefusal("provider", "That way of sharing makes no links")}
	}
	return p, st, nil
}

// shareRefusalError is a refusal with its status, for the helpers that decide before anything is made.
type shareRefusalError struct {
	code int
	body map[string]any
}
