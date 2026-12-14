package remoteroutes

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/config"
	"github.com/subgentic/coral/internal/httputil"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/hubowner"
	proxy "github.com/subgentic/coral/pkg/hubproxy"
)

// RemoteServersHandler implements the hub-local server registry API
// (/api/servers). These routes are never proxied and never return API keys.
type RemoteServersHandler struct {
	// statusListener, when set, hears the status an edit or a Test just found, so the hub's
	// worker shows it at once (#3649).
	statusListener func(id, status string)
	// onDelete, when set, hears the id of a server that was deleted, so what is kept for it in memory (an ssh stream target and its key) goes too (#11370).
	onDelete func(id string)
	// reconnector restarts the hub's workers for one server (Reconnect).
	reconnector func(id string)

	store         *store.RemoteServerStore
	healthTimeout time.Duration

	// A second Hub's join with a request key (#21220, hub_key_join.go): the joins waiting for their person, and how a key is made over SSH.
	joins  keyJoins
	sshKey SSHLinkKeyMaker

	// hubLinkID is this hub's link id (routes.HubLinkID), read at each use.
	hubLinkID func() string
}

// NewRemoteServersHandler creates the handler. The store holds the encrypted keys; hubLinkID gives this hub's link id.
func NewRemoteServersHandler(db *store.DB, cfg *config.Config, hubLinkID func() string) *RemoteServersHandler {
	return &RemoteServersHandler{
		store:         store.NewRemoteServerStore(db, cfg.CoralDir()),
		healthTimeout: 10 * time.Second,
		hubLinkID:     hubLinkID,
	}
}

// Store exposes the registry store (for the proxy and poller).
func (h *RemoteServersHandler) Store() *store.RemoteServerStore { return h.store }

type remoteServerRequest struct {
	ID           string  `json:"id"`
	Label        *string `json:"label"`
	URL          *string `json:"url"`
	APIKey       *string `json:"api_key"`
	AllowPrivate *bool   `json:"allow_private"`
}

// RemoteHealth is the outcome of probing a remote's /api/health.
type RemoteHealth struct {
	Status  string // store.RemoteStatus*
	Version string
	Err     string
	// OwnerLinks is the remote's hub_owner_links: 1 or more when it keeps one owner stamp secret per hub (#21213), 0 for an older Coral that holds one.
	OwnerLinks int
	// InstanceID is the instance id the remote's /api/health reports (a new one at each start of that Coral; "" from a Coral older than v2.0.9). Read by CheckTargetHealth only.
	InstanceID string
}

// normalizeRemoteURL reduces a URL to scheme://host[:port] and rejects
// credentials, paths, queries and fragments.
func normalizeRemoteURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return "", errors.New("invalid URL")
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", errors.New("URL scheme must be http or https")
	}
	if u.User != nil {
		return "", errors.New("URL must not contain credentials")
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("URL must be scheme://host[:port] with no path, query or fragment")
	}
	return u.Scheme + "://" + u.Host, nil
}

// validateRemoteURL normalizes the URL and applies the SSRF check unless the
// server was explicitly registered with allow_private.
func validateRemoteURL(raw string, allowPrivate bool) (string, error) {
	norm, err := normalizeRemoteURL(raw)
	if err != nil {
		return "", err
	}
	if !allowPrivate {
		if _, err := httputil.ResolveAndValidateURL(norm); err != nil {
			return "", err
		}
	}
	return norm, nil
}

// validateNewRemoteURL is validateRemoteURL for a URL being registered or changed (#4297): a server
// that is not registered as private must be https, since its API key crosses a network Coral
// can't vouch for. A private server may use http (a LAN box, a port forward); remoteURLWarning says
// when that is a risk. An already registered http row is not re-checked here, so it keeps working.
func validateNewRemoteURL(raw string, allowPrivate bool) (string, error) {
	norm, err := validateRemoteURL(raw, allowPrivate)
	if err != nil {
		return "", err
	}
	if !allowPrivate && strings.HasPrefix(norm, "http://") {
		return "", errors.New("URL must be https: the API key would cross the network unencrypted (another computer on a private network, or this one, can be registered with allow_private)")
	}
	return norm, nil
}

// remoteHTTPWarning is the warning for a server reached over plain http at an address that is
// not this computer: its API key crosses the network unencrypted.
const remoteHTTPWarning = "the key crosses the network unencrypted; use https or a tunnel"

// remoteURLWarning is remoteHTTPWarning for such a URL, and "" for a readable https URL and for plain http to a loopback host. It fails closed (#9688): a stored URL that does not parse (a legacy
// row), or whose scheme is neither https nor http, is not known to keep the key off the network, so it warns too.
func remoteURLWarning(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return remoteHTTPWarning
	}
	switch u.Scheme {
	case "https":
		if u.Hostname() == "" { // https with no host cannot be dialled: nothing says where the key goes
			return remoteHTTPWarning
		}
		return ""
	case "http":
	default:
		return remoteHTTPWarning
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return ""
	}
	return remoteHTTPWarning
}

// remoteServerView is a registered server as the API shows it, with the warning for its URL.
type remoteServerView struct {
	store.RemoteServer
	Warning string `json:"warning,omitempty"`
	// OfflineCause says why a computer reached over SSH does not answer (task #26560): "ssh" when SSH itself did not connect, "coral" when SSH did and nothing answered at Coral's port. Empty while it answers
	// and for a computer reached by its address, whose reasons are probeFailure's sentences.
	OfflineCause string `json:"offline_cause,omitempty"`
}

func viewRemote(s *store.RemoteServer) remoteServerView {
	if s == nil {
		return remoteServerView{}
	}
	warn := remoteURLWarning(s.URL)
	if s.Transport == store.RemoteTransportSSH { // reached over the owner's SSH session (ssh -W to the far loopback): the key never crosses a network unencrypted, and the ssh:// row has no URL to judge
		warn = ""
	}
	if renew := keyRenewWarning(s.KeyRenewSince); renew != "" {
		if warn != "" {
			warn += "; "
		}
		warn += renew
	}
	return remoteServerView{RemoteServer: *s, Warning: warn, OfflineCause: sshOfflineCause(s)}
}

// keyRenewWarning is the warning of a server marked by store.KeyRenewSince, until a different key is entered: the Computers tab
// shows it with the server, after the one-time notice of that start is gone.
func keyRenewWarning(since *string) string {
	if since == nil || *since == "" {
		return ""
	}
	day := *since
	if t, err := time.Parse(time.RFC3339Nano, *since); err == nil {
		day = t.Format("2006-01-02")
	} else if len(day) > 10 {
		day = day[:10]
	}
	return "other accounts on this computer could read this server's API key until " + day + ", when Coral found its data folder open: make a new key on that server and enter it here with Edit"
}

// addrRefusedError marks a dial the hub refused before connecting: the host did not resolve, or
// it resolves to a private or reserved address and "Allow private network" is off.
type addrRefusedError struct{ err error }

func (e *addrRefusedError) Error() string { return e.err.Error() }
func (e *addrRefusedError) Unwrap() error { return e.err }

// probeFailure says why a health probe did not connect, in a sentence that names the cause and
// what to do, never the URL, a header or the key (a transport error names the URL, so its text is
// not used). A cause that is not recognised stays "remote unreachable", the text the dashboard maps.
func probeFailure(err error) string {
	var ar *addrRefusedError
	var dns *net.DNSError
	var unknownCA x509.UnknownAuthorityError
	var hostErr x509.HostnameError
	var certInvalid x509.CertificateInvalidError
	var notTLS tls.RecordHeaderError
	switch {
	case errors.As(err, &ar) && strings.Contains(ar.Error(), "private or reserved"):
		return "remote address is private or reserved: tick Allow private network for this server if it is on your LAN or tailnet"
	case errors.As(err, &dns) || (ar != nil && strings.Contains(ar.Error(), "cannot resolve")):
		return "remote host name could not be resolved: check the URL's host name"
	case errors.As(err, &ar):
		return "remote URL is not valid: " + ar.Error()
	case errors.As(err, &unknownCA), errors.As(err, &hostErr), errors.As(err, &certInvalid):
		return "remote TLS certificate was not accepted: check the certificate and the host name in the URL"
	case errors.As(err, &notTLS), strings.Contains(err.Error(), "server gave HTTP response to HTTPS client"):
		return "remote does not speak TLS at that address (it looks like plain http): use an http:// URL"
	case probeRefused(err), strings.Contains(err.Error(), "actively refused it"): // Windows also says it in words (#18070); the errno check is rc4's per-OS probeRefused
		return "remote refused the connection: nothing is listening at that address and port (is Coral running there, and is a port forward or tunnel to it up?)"
	case probeNetUnreachable(err):
		return "remote network or host is unreachable from this hub: check the route, VPN or tailnet"
	case probeReset(err), errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "remote closed the connection: is the URL's scheme (http or https) and port right?"
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "remote timed out"
	}
	return "remote unreachable"
}

// CheckRemoteHealth calls GET {baseURL}/api/health with the key. Unless
// allowPrivate, the hostname is resolved, validated and then dialled by IP so
// DNS rebinding between check and connect cannot reach a private address.
// Redirects are never followed, so the key cannot be forwarded elsewhere.
func CheckRemoteHealth(ctx context.Context, baseURL, apiKey string, allowPrivate bool, timeout time.Duration) RemoteHealth {
	if proxy.IsLinkKey(apiKey) && !proxy.KeySafeURL(baseURL) { // a request key never crosses the network in clear (#21220, Security's MUST 6)
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: proxy.ErrLinkKeyPlainHTTP.Error()}
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if allowPrivate {
				return dialer.DialContext(ctx, network, addr)
			}
			_, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ip, err := httputil.ResolveAndValidateURL("http://" + addr)
			if err != nil {
				return nil, &addrRefusedError{err}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ip, port))
		},
		ResponseHeaderTimeout: timeout,
		DisableKeepAlives:     true,
	}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport:     transport,
		Timeout:       timeout,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/health", nil)
	if err != nil {
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: "invalid URL"}
	}
	proxy.SetCredential(req.Header, apiKey) // a request key in its own header (#21220), any other as Bearer
	req.Header.Set("Accept", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: probeFailure(err)}
	}
	defer resp.Body.Close()
	switch rerr := proxy.Refusal(resp); {
	case errors.Is(rerr, proxy.ErrRemoteRejected):
		return RemoteHealth{Status: store.RemoteStatusUnauthorized, Err: "remote rejected API key"}
	case errors.Is(rerr, proxy.ErrHostRefused):
		// Through a port forward under another name the remote's DNS-rebinding check refuses
		// the Host: say that, not "key rejected" (#3649).
		return RemoteHealth{Status: store.RemoteStatusHostRefused, Err: proxy.ErrHostRefused.Error() + ": register it as 127.0.0.1 or localhost (the address the forward listens on)"}
	case resp.StatusCode != http.StatusOK:
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: fmt.Sprintf("remote returned HTTP %d", resp.StatusCode)}
	}
	var body struct {
		Status     string `json:"status"`
		Version    string `json:"version"`
		OwnerLinks int    `json:"hub_owner_links"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&body); err != nil || body.Status != "ok" {
		return RemoteHealth{Status: store.RemoteStatusUnreachable, Err: "remote is not running Coral"}
	}
	return RemoteHealth{Status: store.RemoteStatusOnline, Version: body.Version, OwnerLinks: body.OwnerLinks}
}

func localServerEntry() map[string]any {
	return map[string]any{
		"id": store.LocalServerID, "label": "This computer", "url": "",
		"status": store.RemoteStatusOnline, "allow_private": false,
		"last_seen": nil, "last_error": nil, "local": true,
	}
}

func decodeRemoteReq(w http.ResponseWriter, r *http.Request) (remoteServerRequest, bool) {
	var req remoteServerRequest
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	if err := routekit.DecodeJSON(r, &req); err != nil {
		routekit.ErrBadRequest(w, "invalid request body")
		return req, false
	}
	return req, true
}

func RemoteErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrRemoteNotFound):
		routekit.ErrNotFound(w, "computer not found")
	case errors.Is(err, store.ErrRemoteExists):
		routekit.ErrConflict(w, "server id already exists")
	case errors.Is(err, store.ErrInvalidRemoteID):
		routekit.ErrBadRequest(w, err.Error())
	case errors.Is(err, store.ErrKeyUnreadable):
		routekit.WriteErrorWith(w, http.StatusConflict, "stored remote keys cannot be decrypted; re-enter the API key", map[string]any{
			"status": store.RemoteStatusKeyUnreadable})
	default:
		slog.Error("remote servers request failed", "error", err.Error())
		routekit.ErrInternalServer(w, "internal error")
	}
}

// List handles GET /api/servers.
func (h *RemoteServersHandler) List(w http.ResponseWriter, r *http.Request) {
	servers, err := h.store.List(r.Context())
	if err != nil {
		RemoteErr(w, err)
		return
	}
	out := make([]any, 0, len(servers)+1)
	out = append(out, localServerEntry())
	for i := range servers {
		out = append(out, viewRemote(&servers[i]))
	}
	routekit.WriteJSON(w, http.StatusOK, out)
}

// Add handles POST /api/servers.
func (h *RemoteServersHandler) Add(w http.ResponseWriter, r *http.Request) {
	req, ok := decodeRemoteReq(w, r)
	if !ok {
		return
	}
	if err := store.ValidateRemoteID(req.ID); err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if req.URL == nil || req.APIKey == nil || strings.TrimSpace(*req.APIKey) == "" {
		routekit.ErrBadRequest(w, "url and api_key are required")
		return
	}
	label := req.ID
	if req.Label != nil && strings.TrimSpace(*req.Label) != "" {
		label = strings.TrimSpace(*req.Label)
	}
	allowPrivate := req.AllowPrivate != nil && *req.AllowPrivate
	norm, err := validateNewRemoteURL(*req.URL, allowPrivate)
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if _, err := h.store.Get(r.Context(), req.ID); err == nil {
		RemoteErr(w, store.ErrRemoteExists)
		return
	}
	health := CheckRemoteHealth(r.Context(), norm, *req.APIKey, allowPrivate, h.healthTimeout)
	if health.Status != store.RemoteStatusOnline {
		routekit.WriteErrorWith(w, http.StatusBadGateway, health.Err, map[string]any{"status": health.Status})
		return
	}
	srv, err := h.store.Add(r.Context(), req.ID, label, norm, *req.APIKey, allowPrivate)
	if err != nil {
		RemoteErr(w, err)
		return
	}
	h.store.SetStatus(r.Context(), srv.ID, store.RemoteStatusOnline, "")
	srv, _ = h.store.Get(r.Context(), srv.ID)
	routekit.WriteJSON(w, http.StatusCreated, viewRemote(srv))
}

// Update handles PATCH /api/servers/{id}.
func (h *RemoteServersHandler) Update(w http.ResponseWriter, r *http.Request) {
	id := routekit.URLParam(r, "id")
	cur, err := h.store.Get(r.Context(), id)
	if err != nil {
		RemoteErr(w, err)
		return
	}
	req, ok := decodeRemoteReq(w, r)
	if !ok {
		return
	}
	if cur.Transport == store.RemoteTransportSSH {
		h.updateSSH(w, r, cur, req)
		return
	}
	upd := store.RemoteServerUpdate{AllowPrivate: req.AllowPrivate}
	if req.Label != nil {
		l := strings.TrimSpace(*req.Label)
		if l == "" {
			routekit.ErrBadRequest(w, "label must not be empty")
			return
		}
		upd.Label = &l
	}
	if req.APIKey != nil {
		if strings.TrimSpace(*req.APIKey) == "" {
			routekit.ErrBadRequest(w, "api_key must not be empty")
			return
		}
		upd.APIKey = req.APIKey
	}
	allowPrivate := cur.AllowPrivate
	if req.AllowPrivate != nil {
		allowPrivate = *req.AllowPrivate
	}
	newURL := cur.URL
	if req.URL != nil {
		newURL = *req.URL
	}
	// A new URL, or private switched off, is held to the https rule; a label or key edit of an
	// existing http row is not, so it keeps working (its warning shows in the list).
	validate := validateRemoteURL
	if req.URL != nil || (req.AllowPrivate != nil && !*req.AllowPrivate && cur.AllowPrivate) {
		validate = validateNewRemoteURL
	}
	norm, err := validate(newURL, allowPrivate)
	if err != nil {
		routekit.ErrBadRequest(w, err.Error())
		return
	}
	if req.URL != nil {
		upd.URL = &norm
	}
	// Re-verify connectivity and auth whenever the target or credential changes.
	if req.URL != nil || req.APIKey != nil || (req.AllowPrivate != nil && *req.AllowPrivate != cur.AllowPrivate) {
		key := ""
		if req.APIKey != nil {
			key = *req.APIKey
		} else if key, err = h.store.DecryptedKey(r.Context(), id); err != nil {
			RemoteErr(w, err)
			return
		}
		health := CheckRemoteHealth(r.Context(), norm, key, allowPrivate, h.healthTimeout)
		if health.Status != store.RemoteStatusOnline {
			routekit.WriteErrorWith(w, http.StatusBadGateway, health.Err, map[string]any{"status": health.Status})
			return
		}
	}
	srv, err := h.store.Update(r.Context(), id, upd)
	if err != nil {
		RemoteErr(w, err)
		return
	}
	if req.URL != nil || req.APIKey != nil {
		h.store.SetStatus(r.Context(), id, store.RemoteStatusOnline, "")
		h.tellStatus(id, store.RemoteStatusOnline)
		srv, _ = h.store.Get(r.Context(), id)
	}
	routekit.WriteJSON(w, http.StatusOK, viewRemote(srv))
}

// Delete handles DELETE /api/servers/{id}.
func (h *RemoteServersHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id := routekit.URLParam(r, "id")
	if err := h.store.Delete(r.Context(), id); err != nil {
		RemoteErr(w, err)
		return
	}
	if h.onDelete != nil {
		h.onDelete(id)
	}
	routekit.WriteJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// Test handles POST /api/servers/{id}/test and records the outcome.
func (h *RemoteServersHandler) Test(w http.ResponseWriter, r *http.Request) { h.probe(w, r, false) }

// Reconnect handles POST /api/servers/{id}/reconnect: a Test that also drops the hub's workers for
// the server (poll loop, feed, idle connections) and starts them again, so a server stuck on an old
// failure is dialled from scratch. Operator only.
func (h *RemoteServersHandler) Reconnect(w http.ResponseWriter, r *http.Request) { h.probe(w, r, true) }

func (h *RemoteServersHandler) probe(w http.ResponseWriter, r *http.Request, reconnect bool) {
	id := routekit.URLParam(r, "id")
	cur, err := h.store.Get(r.Context(), id)
	if err != nil {
		RemoteErr(w, err)
		return
	}
	key, err := h.store.DecryptedKey(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrKeyUnreadable) {
			h.store.SetStatus(r.Context(), id, store.RemoteStatusKeyUnreadable, "stored key cannot be decrypted")
			srv, _ := h.store.Get(r.Context(), id)
			routekit.WriteJSON(w, http.StatusOK, srv)
			return
		}
		RemoteErr(w, err)
		return
	}
	var health RemoteHealth
	if cur.Transport == store.RemoteTransportSSH {
		health = h.testSSH(r.Context(), cur, key)
	} else if _, verr := validateRemoteURL(cur.URL, cur.AllowPrivate); verr != nil {
		health = RemoteHealth{Status: store.RemoteStatusUnreachable, Err: verr.Error()}
	} else {
		health = CheckRemoteHealth(r.Context(), cur.URL, key, cur.AllowPrivate, h.healthTimeout)
	}
	h.store.SetStatus(r.Context(), id, health.Status, health.Err)
	if reconnect && h.reconnector != nil {
		h.reconnector(id)
	}
	h.tellStatus(id, health.Status)
	srv, _ := h.store.Get(r.Context(), id)
	routekit.WriteJSON(w, http.StatusOK, viewRemote(srv))
}

// SetOnDelete sets who hears a deleted server's id.
func (h *RemoteServersHandler) SetOnDelete(f func(id string)) { h.onDelete = f }

// SetStatusListener sets who hears the status an edit or a Test found (the hub's remote workers).
func (h *RemoteServersHandler) SetReconnector(f func(id string)) { h.reconnector = f }

// SetStatusListener sets who hears the status an edit or a Test found (the hub's remote workers).
func (h *RemoteServersHandler) SetStatusListener(f func(id, status string)) { h.statusListener = f }

func (h *RemoteServersHandler) tellStatus(id, status string) {
	if h.statusListener != nil {
		h.statusListener(id, status)
	}
}

// OwnerSecret handles POST /api/servers/{id}/owner-secret (#11378): the way a computer added by URL gets the owner stamp. The hub makes a new secret for it, seals its half, and shows the person the setup
// line ONCE; the person then runs `coral hub-owner-secret` at that computer and pastes it (a human act at the computer: no route there can do it, whatever key it is called with). It is the person's
// alone (humanInputCaller: not an API key, not an agent) and calling it again makes a new secret, which stops the old stamps until the computer has the new line. A computer set up over SSH gets its secret
// from the setup and has no use for this.
func (h *RemoteServersHandler) OwnerSecret(w http.ResponseWriter, r *http.Request) {
	if !routekit.HumanInputCaller(r) {
		routekit.WriteError(w, http.StatusForbidden, "operator_only", "only a person at the dashboard can set up Approve through this hub")
		return
	}
	id := routekit.URLParam(r, "id")
	cur, err := h.store.Get(r.Context(), id)
	if err != nil {
		RemoteErr(w, err)
		return
	}
	if cur.Transport != store.RemoteTransportHTTP {
		routekit.ErrConflict(w, "this computer was set up over SSH: its secret was installed by the setup")
		return
	}
	secret, err := hubowner.NewSecret()
	if err != nil {
		routekit.ErrInternalServer(w, "internal error")
		return
	}
	// The line names this hub too when the computer keeps one secret per hub (#21213), so this hub's never replaces another's there. An older Coral, or one this hub cannot ask now, takes the two-part
	// line it always did (a third part would be refused there).
	line := id + " " + secret
	if hub := h.hubLinkID(); hub != "" {
		if key, kerr := h.store.DecryptedKey(r.Context(), id); kerr == nil {
			if health := CheckRemoteHealth(r.Context(), cur.URL, key, cur.AllowPrivate, h.healthTimeout); health.OwnerLinks >= hubowner.LinksVersion {
				line += " " + hub
			}
		}
	}
	if err := h.store.SetOwnerSecret(r.Context(), id, secret); err != nil {
		RemoteErr(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	routekit.WriteJSON(w, http.StatusOK, map[string]string{
		"remote_id":  id,
		"setup_line": line,
		"command":    "coral hub-owner-secret",
		"notice":     "Shown once. Run the command at that computer and paste the line when it asks. Until then this hub's decisions for it are refused.",
	})
}

// Register mounts the hub-local server registry on r: the list and its edits, the owner secret, a second Hub's join (#21220) and Reconnect.
// The server sets the SSH key maker (SetSSHLinkKeyMaker) before the join is used.
func (h *RemoteServersHandler) Register(r chi.Router) {
	r.Get("/api/servers", h.List)
	r.Post("/api/servers", h.Add)
	r.Patch("/api/servers/{id}", h.Update)
	r.Delete("/api/servers/{id}", h.Delete)
	r.Post("/api/servers/{id}/test", h.Test)
	r.Post("/api/servers/{id}/owner-secret", h.OwnerSecret)
	r.Post("/api/servers/join", h.JoinStart)
	r.Get("/api/servers/join/{join}", h.JoinStatus)
	r.Post("/api/servers/join/{join}/code", h.JoinCode)
	r.Post("/api/servers/{id}/reconnect", h.Reconnect)
}
