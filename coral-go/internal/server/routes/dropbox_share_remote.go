package routes

// Share another computer's file with your own Dropbox (task #27545, design #27151/#27212 approved by the Operator, Security's MUSTs 1-8). The
// person's own Coral, which holds the Dropbox connection, pulls the file from a registered computer through the Hub's proxy (the reads that
// computer already answers: no new remote route) and shares those bytes with its own token. Two steps, so what is shared is what was shown:
//
//	POST /api/dropbox/share-remote {step: "pull", server, kind: "artifact", digest} or {step: "pull", server, kind: "file", session, session_id?, path}
//	    -> {pull, name, size, secret, server, label}
//	POST /api/dropbox/share-remote {step: "share", pull, name, audience, emails, expire, confirm, secret_ok, provider} -> what a local share answers
//	POST /api/dropbox/share-remote {step: "cancel", pull}
//
// The MUSTs, by number:
//  1. shareGate (this computer's Operator only: never an agent, a guide, a Hub reader or a tunnel) and requireJSON; local only, in no tunnel table.
//  2. The pulled bytes are not an artifact: they wait in a private staging folder under the data folder (0700, files 0600), never listed,
//     indexed or backed up, deleted after the share, on cancel, ten minutes after the pull, and at start-up.
//  3. A file the other computer marks private is refused, and so is one whose mark cannot be read (fail closed), like a local share.
//  4. The share step shares exactly the staged bytes the pull showed (same SHA-256), with confirm and secret_ok as a local share.
//  5. The remote request is built from checked parts only: a registered computer, a 64-hex digest, the session as one escaped path segment,
//     the file's path as a query value; no URL from the page, and a redirect is an answer, never followed.
//  6. The answer is untrusted: at most remotePullMax bytes are read (Content-Length is never trusted), an artifact's SHA-256 is checked, no
//     content type is taken from it, and the name goes through cleanShareName.
//  7. The pull goes through the proxy handler with the caller's own proxyContext, as the merged Needs you does; no stamp is made by hand.
//  8. The share's row and audit row name the computer and the file (remote_server, remote_ref); every pull counts in the hourly bound.

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/subgentic/coral/internal/store"
)

const (
	remotePullMax     = 65 << 20 // the backup's size cap (MaxArtifactBytes): a larger answer is refused, not cut
	remotePullTimeout = 60 * time.Second
	remoteStagingDir  = "dropbox-share-staging"
	remotePathMax     = 4096
	remoteSessionMax  = 200
)

// remotePullTTL: a pull not shared by then is deleted. Each staging keeps its own copy (remoteStaging.ttl), so a test shortens
// it on its own handler, never for the package (task #27611).
const remotePullTTL = 10 * time.Minute

var (
	remoteSessionIDRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
	remotePullIDRe    = regexp.MustCompile(`^[0-9a-f]{32}$`)
)

// RemotePull is what a Hub gives the share route to read its computers: their list and the Hub's proxy handler (its allowlist, signing and
// address guards), the same pair the merged Needs you reads through.
type RemotePull struct {
	List  func(ctx context.Context) ([]store.RemoteServer, error)
	Proxy http.Handler
}

// SetRemotePull gives the share route the Hub's computers (Hub mode only; nil: sharing another computer's file is not offered).
func (h *CloudHandler) SetRemotePull(p *RemotePull) { h.remotePull = p }

// stagedPull is one pulled file waiting for its share.
type stagedPull struct {
	id, server, label, ref string
	name, ext, sum         string
	size                   int
	secret                 bool
	file                   string
	timer                  *time.Timer
}

// remoteStaging keeps the pulled files: one folder, one pull at a time.
type remoteStaging struct {
	mu    sync.Mutex
	dir   string
	pulls map[string]*stagedPull
	busy  bool          // a pull is under way (MUST 6: one at a time)
	ttl   time.Duration // a pull not shared by then is deleted (remotePullTTL; read under mu)
}

func (h *CloudHandler) staging(coralDir string) *remoteStaging {
	h.stagingOnce.Do(func() {
		h.stage = &remoteStaging{dir: filepath.Join(coralDir, remoteStagingDir), pulls: map[string]*stagedPull{}, ttl: remotePullTTL}
	})
	return h.stage
}

// CleanRemoteShareStaging deletes what a pull left in the staging folder (at start-up: a pull does not outlive its process).
func CleanRemoteShareStaging(coralDir string) {
	if coralDir == "" {
		return
	}
	if err := os.RemoveAll(filepath.Join(coralDir, remoteStagingDir)); err != nil {
		slog.Warn("[dropbox] the share staging folder could not be emptied", "error", err.Error())
	}
}

// begin takes the one pull slot; false when a pull is under way.
func (s *remoteStaging) begin() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.busy {
		return false
	}
	s.busy = true
	return true
}

func (s *remoteStaging) end() {
	s.mu.Lock()
	s.busy = false
	s.mu.Unlock()
}

// put writes the bytes to a new private file and keeps the pull for s.ttl.
func (s *remoteStaging) put(p *stagedPull, data []byte) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(s.dir, 0o700); err != nil { // a folder made before with a wider mode is narrowed
		return err
	}
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return err
	}
	p.id = hex.EncodeToString(raw[:])
	p.file = filepath.Join(s.dir, p.id)
	f, err := os.OpenFile(p.file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		_ = os.Remove(p.file)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(p.file)
		return err
	}
	s.mu.Lock()
	s.pulls[p.id] = p
	p.timer = time.AfterFunc(s.ttl, func() { s.drop(p.id) })
	s.mu.Unlock()
	return nil
}

// keepFor is how long a pull waits for its share.
func (s *remoteStaging) keepFor() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ttl
}

// get is a kept pull, or nil when it is unknown or expired.
func (s *remoteStaging) get(id string) *stagedPull {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pulls[id]
}

// drop deletes a pull and its file.
func (s *remoteStaging) drop(id string) {
	s.mu.Lock()
	p := s.pulls[id]
	delete(s.pulls, id)
	s.mu.Unlock()
	if p == nil {
		return
	}
	if p.timer != nil {
		p.timer.Stop()
	}
	if err := os.Remove(p.file); err != nil && !errors.Is(err, os.ErrNotExist) {
		slog.Warn("[dropbox] a staged share copy could not be deleted", "error", err.Error())
	}
}

// read is the staged bytes, checked against the sum the pull showed (MUST 4).
func (s *remoteStaging) read(p *stagedPull) ([]byte, bool) {
	data, err := os.ReadFile(p.file)
	if err != nil || len(data) != p.size {
		return nil, false
	}
	sum := sha256.Sum256(data)
	return data, hex.EncodeToString(sum[:]) == p.sum
}

type remoteShareRequest struct {
	Step string `json:"step"` // pull, share or cancel
	// pull
	Server    string `json:"server"`
	Kind      string `json:"kind"` // artifact or file
	Digest    string `json:"digest"`
	Session   string `json:"session"`
	SessionID string `json:"session_id"`
	Path      string `json:"path"`
	// share and cancel
	Pull string `json:"pull"`
	shareRequest
}

// DropboxShareRemote answers POST /api/dropbox/share-remote (see the top of this file).
func (h *CloudHandler) DropboxShareRemote(w http.ResponseWriter, r *http.Request) {
	b, ok := h.shareGate(w, r)
	if !ok || !requireJSON(w, r) {
		return
	}
	var in remoteShareRequest
	r.Body = http.MaxBytesReader(w, r.Body, 32<<10)
	if err := decodeJSONStrict(r, &in); err != nil {
		errBadRequest(w, "not a share request")
		return
	}
	st := h.staging(b.coralDir)
	switch in.Step {
	case "pull":
		h.remotePullStep(w, r, b, st, in)
	case "share":
		h.remoteShareStep(w, r, b, st, in)
	case "cancel":
		if remotePullIDRe.MatchString(in.Pull) {
			st.drop(in.Pull)
		}
		writeJSON(w, http.StatusOK, map[string]any{"cancelled": true})
	default:
		errBadRequest(w, "step is pull, share or cancel")
	}
}

// remoteTarget is the checked request a pull makes: the remote path (and query) under the proxy, and the ref its rows name.
type remoteTarget struct {
	path, query, ref, name, ext string
	digest                      string // an artifact's: the bytes must have it
}

// remoteTargetOf builds the request from checked parts only (MUST 5).
func remoteTargetOf(in remoteShareRequest) (remoteTarget, string) {
	switch in.Kind {
	case "artifact":
		if !dropboxDigestRe.MatchString(in.Digest) || in.Session != "" || in.SessionID != "" || in.Path != "" {
			return remoteTarget{}, "not an artifact id"
		}
		return remoteTarget{path: "/api/artifacts/" + in.Digest, ref: "artifact:" + in.Digest, digest: in.Digest}, ""
	case "file":
		if in.Digest != "" {
			return remoteTarget{}, "a file is named by its session and path"
		}
		s := in.Session
		if s == "" || len(s) > remoteSessionMax || s == "." || s == ".." || strings.ContainsAny(s, "/\\") || strings.ContainsFunc(s, func(c rune) bool { return c < 0x20 || c == 0x7f }) {
			return remoteTarget{}, "not a session name"
		}
		if in.SessionID != "" && !remoteSessionIDRe.MatchString(in.SessionID) {
			return remoteTarget{}, "not a session id"
		}
		p := in.Path
		if p == "" || len(p) > remotePathMax || strings.ContainsFunc(p, func(c rune) bool { return c < 0x20 || c == 0x7f }) {
			return remoteTarget{}, "not a file path"
		}
		q := url.Values{"filepath": {p}, "download": {"1"}}
		if in.SessionID != "" {
			q.Set("session_id", in.SessionID)
		}
		base := path.Base(strings.ReplaceAll(p, "\\", "/"))
		return remoteTarget{path: "/api/sessions/live/" + url.PathEscape(s) + "/file-content", query: q.Encode(), ref: "file:" + s + ":" + p,
			name: base, ext: path.Ext(base)}, ""
	}
	return remoteTarget{}, "kind is artifact or file"
}

// remoteGet asks one computer for path?query through the proxy as the caller (MUST 7), keeping at most max bytes of its answer.
func (h *CloudHandler) remoteGet(r *http.Request, ctx context.Context, server, p, query string, max int) *capWriter {
	u, err := url.Parse("/api/remote/" + url.PathEscape(server) + p) // p's parts are escaped already: Path is the decoded form, RawPath the sent one
	if err != nil {
		return &capWriter{h: http.Header{}, code: http.StatusBadRequest}
	}
	u.RawQuery = query
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), http.NoBody)
	if err != nil {
		return &capWriter{h: http.Header{}, code: http.StatusBadRequest}
	}
	rc := chi.NewRouteContext()
	rc.URLParams.Add("server", server)
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rc))
	req = proxyContext(r.WithContext(req.Context()))
	// Nothing of the person's own request goes on: no cookie, no body, no header of the page (the proxy signs as the caller from the context).
	req.Method, req.Body, req.ContentLength, req.GetBody = http.MethodGet, http.NoBody, 0, nil
	req.URL = u
	req.RequestURI = ""
	req.Header = http.Header{"Accept": {"*/*"}, "X-Coral-Purpose": {"dropbox-share"}}
	cw := &capWriter{h: http.Header{}, max: max}
	h.remotePull.Proxy.ServeHTTP(cw, req)
	if cw.code == 0 {
		cw.code = http.StatusOK
	}
	return cw
}

// remotePullStep copies the file from the computer into staging and says what it is.
func (h *CloudHandler) remotePullStep(w http.ResponseWriter, r *http.Request, b *DropboxBackup, st *remoteStaging, in remoteShareRequest) {
	if h.remotePull == nil || h.remotePull.Proxy == nil || h.remotePull.List == nil {
		writeError(w, http.StatusNotFound, "not_available", "Sharing a file of another computer works on a Hub that has computers")
		return
	}
	if in.Pull != "" || in.Confirm || in.Name != "" || in.Audience != "" || len(in.Emails) > 0 {
		errBadRequest(w, "a pull takes the computer and the file only")
		return
	}
	tgt, bad := remoteTargetOf(in)
	if bad != "" {
		errBadRequest(w, bad)
		return
	}
	ctx := r.Context()
	list, err := h.remotePull.List(ctx)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "", "could not read the computers")
		return
	}
	var srv *store.RemoteServer
	for i := range list {
		if list[i].ID == in.Server {
			srv = &list[i]
			break
		}
	}
	if srv == nil || in.Server == "" {
		errBadRequest(w, "not a computer of this Hub")
		return
	}
	label := needsYouTitle(srv.Label)
	if label == "" {
		label = srv.ID
	}
	if srv.Status != "online" {
		writeError(w, http.StatusBadGateway, "remote_offline", label+" is not online; nothing was copied")
		return
	}
	cl, access, account, err := b.dropboxAccess(ctx)
	if err != nil {
		writeError(w, http.StatusConflict, "not_connected", "Connect your Dropbox first")
		return
	}
	// The connected account says what the dialog may offer, as GET /api/dropbox/share/{digest} does for a local file (task #27604):
	// its team (the team audience) and whether its plan can expire a link. Read before anything is copied.
	acct, err := cl.CurrentAccount(ctx, access)
	if err != nil || acct.AccountID != account {
		writeError(w, http.StatusBadGateway, "dropbox", "Could not read your Dropbox account; try again")
		return
	}
	if !st.begin() {
		writeError(w, http.StatusConflict, "busy", "Another file is being copied; try again in a moment")
		return
	}
	defer st.end()
	if err := b.outbox.CountSharePull(ctx, b.clock()); err != nil { // MUST 8: every pull counts
		if errors.Is(err, store.ErrShareLimit) {
			writeShareRefusal(w, http.StatusTooManyRequests, shareRefusal("limit", err.Error()))
			return
		}
		writeError(w, http.StatusInternalServerError, "", "could not count the copy")
		return
	}
	pctx, cancel := context.WithTimeout(ctx, remotePullTimeout)
	defer cancel()
	if tgt.digest != "" { // MUST 3: the computer's own private mark, and a mark it cannot say fails closed
		cw := h.remoteGet(r, pctx, srv.ID, tgt.path+"/private", "", 4<<10)
		var mark struct {
			Private *bool `json:"private"`
		}
		if cw.over || cw.code != http.StatusOK || json.Unmarshal(cw.buf, &mark) != nil || mark.Private == nil {
			writeError(w, http.StatusForbidden, "private_unknown", "Could not check on "+label+" whether the file is private, so it is not shared")
			return
		}
		if *mark.Private {
			writeError(w, http.StatusForbidden, "private", "A private file is not shared")
			return
		}
	}
	cw := h.remoteGet(r, pctx, srv.ID, tgt.path, tgt.query, remotePullMax)
	switch {
	case cw.over:
		writeErrorWith(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("The file is over %d MiB; nothing was copied", remotePullMax>>20), map[string]any{"code": "too_large", "max": remotePullMax})
		return
	case pctx.Err() != nil:
		writeError(w, http.StatusGatewayTimeout, "remote_offline", label+" did not send the file in time; nothing was copied")
		return
	case cw.code == http.StatusNotFound:
		writeError(w, http.StatusNotFound, "not_found", label+" does not have this file")
		return
	case cw.code == http.StatusForbidden:
		writeError(w, http.StatusForbidden, "remote_refused", label+" refused to send this file")
		return
	case cw.code >= 500 || cw.code == http.StatusTooManyRequests:
		writeError(w, http.StatusBadGateway, "remote_offline", label+" could not send the file now; try again")
		return
	case cw.code != http.StatusOK: // a redirect included: never followed
		writeError(w, http.StatusBadGateway, "remote_failed", label+" did not send the file; nothing was copied")
		return
	}
	data := cw.buf
	sum := sha256.Sum256(data)
	hexSum := hex.EncodeToString(sum[:])
	if tgt.digest != "" && hexSum != tgt.digest { // MUST 6
		writeError(w, http.StatusBadGateway, "changed", label+" sent other bytes than the file asked for; nothing was copied")
		return
	}
	name, ext := tgt.name, tgt.ext
	if tgt.digest != "" { // the name the computer gives its artifact (its Content-Disposition), cleaned below like any name
		if _, params, err := mime.ParseMediaType(cw.h.Get("Content-Disposition")); err == nil {
			name = path.Base(strings.ReplaceAll(params["filename"], "\\", "/")) // a name, never a path
			ext = path.Ext(name)
		}
	}
	shown := cleanShareName(name, ext)
	if shown == "" {
		shown = cleanShareName("shared file", ext)
	}
	p := &stagedPull{server: srv.ID, label: label, ref: tgt.ref, name: shown, ext: path.Ext(shown), sum: hexSum, size: len(data),
		secret: b.secret != nil && b.secret(data)}
	if err := st.put(p, data); err != nil {
		slog.Warn("[dropbox] a pulled file could not be staged", "error", err.Error())
		writeError(w, http.StatusInternalServerError, "", "could not keep the copy for the share")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"pull": p.id, "name": p.name, "size": p.size, "secret": p.secret, "server": p.server, "label": p.label,
		"folder": shareRoot + "/" + shareFolder(""), "expires_in": int(st.keepFor().Seconds()),
		"can_expire": !acct.Basic, "team": acct.TeamName})
}

// remoteShareStep shares the staged bytes the pull showed, as a local share does (MUST 4).
func (h *CloudHandler) remoteShareStep(w http.ResponseWriter, r *http.Request, b *DropboxBackup, st *remoteStaging, in remoteShareRequest) {
	if in.Server != "" || in.Kind != "" || in.Digest != "" || in.Session != "" || in.SessionID != "" || in.Path != "" {
		errBadRequest(w, "a share takes the pull, not the file again")
		return
	}
	if !remotePullIDRe.MatchString(in.Pull) {
		errBadRequest(w, "not a pull")
		return
	}
	p := st.get(in.Pull)
	if p == nil {
		writeError(w, http.StatusGone, "expired", "The copy was not shared within 10 minutes and is gone; copy it again")
		return
	}
	if !in.Confirm {
		writeError(w, http.StatusBadRequest, "confirm_required", "Sharing needs your press in the dialog")
		return
	}
	var emails []string
	switch in.Audience {
	case store.DropboxSharePeople:
		var err error
		if emails, err = shareEmails(in.Emails); err != nil {
			writeError(w, http.StatusBadRequest, "emails", err.Error())
			return
		}
	case store.DropboxShareTeam, store.DropboxSharePublic:
		if len(in.Emails) > 0 {
			errBadRequest(w, "a link is not shared with people by email")
			return
		}
	default:
		errBadRequest(w, "share with people, your team or anyone with the link")
		return
	}
	ctx := r.Context()
	prov, _, rerr := h.shareProviderFor(ctx, in.Provider, in.Audience == store.DropboxSharePeople)
	if rerr != nil {
		writeShareRefusal(w, rerr.code, rerr.body)
		return
	}
	data, same := st.read(p)
	if !same {
		st.drop(p.id)
		writeError(w, http.StatusConflict, "changed", "The copy is not the file that was shown; nothing was shared. Copy it again")
		return
	}
	name := cleanShareName(in.Name, p.ext)
	if name == "" {
		writeError(w, http.StatusBadRequest, "name", "Give the file a name recipients will see")
		return
	}
	if in.Audience != store.DropboxSharePeople && p.secret && !in.SecretOK {
		writeError(w, http.StatusConflict, "secret_confirm", "This file looks like it contains a key or token")
		return
	}
	cl, access, account, err := b.dropboxAccess(ctx)
	if err != nil {
		writeError(w, http.StatusConflict, "not_connected", "Connect your Dropbox first")
		return
	}
	acct, err := cl.CurrentAccount(ctx, access)
	if err != nil || acct.AccountID != account {
		writeError(w, http.StatusBadGateway, "dropbox", "Could not read your Dropbox account; try again")
		return
	}
	if in.Audience == store.DropboxShareTeam && acct.TeamName == "" {
		writeError(w, http.StatusBadRequest, "no_team", "This Dropbox account is not in a team")
		return
	}
	var expires time.Time
	if in.Expire && !acct.Basic && in.Audience != store.DropboxSharePeople {
		expires = b.clock().Add(shareExpiry).UTC().Truncate(time.Second)
	}
	// From here the upload is tried: the staged copy goes whatever the answer (a failed share is copied again).
	defer st.drop(p.id)
	src := shareSource{data: data, name: name, ext: p.ext, version: 1, remoteServer: p.server, remoteRef: p.ref}
	res, code, refusal := b.share(ctx, prov, cl, access, account, store.DropboxShareRemote, p.sum, src, name, in.Audience, emails, expires)
	if refusal != nil {
		writeShareRefusal(w, code, refusal)
		return
	}
	if in.Expire && acct.Basic && in.Audience != store.DropboxSharePeople {
		res["expiry"] = "Expiry is not available on this Dropbox plan: the link does not expire until you stop sharing"
	}
	res["server"], res["label"] = p.server, p.label
	writeJSON(w, http.StatusOK, res)
}
