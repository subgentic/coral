package routes

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/internal/timefmt"
)

// Share another computer's file with your own Dropbox (task #27545), against the fake Dropbox and a fake computer behind the proxy handler.
// Each test names the mutants it fails against.

// fakeShareRemote is a computer as the Hub's proxy reaches it: it answers the reads a pull makes and records each request.
type fakeShareRemote struct {
	mu       sync.Mutex
	files    map[string][]byte // an artifact's digest, or "file:<session>:<filepath>", to its bytes
	names    map[string]string // an artifact's name (its Content-Disposition)
	private  map[string]bool
	privCode int    // the private read's status when not 0
	privBody string // the private read's body when not ""
	swap     []byte // when set, an artifact read answers these bytes instead
	length   string // when set, the Content-Length the answer claims
	redirect bool
	calls    []*http.Request
}

func (f *fakeShareRemote) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, r)
	p := strings.TrimPrefix(r.URL.Path, "/api/remote/r1")
	if f.redirect {
		w.Header().Set("Location", "https://example.com/elsewhere")
		w.WriteHeader(http.StatusFound)
		return
	}
	switch {
	case strings.HasPrefix(p, "/api/artifacts/") && strings.HasSuffix(p, "/private"):
		d := strings.TrimSuffix(strings.TrimPrefix(p, "/api/artifacts/"), "/private")
		if f.privCode != 0 {
			w.WriteHeader(f.privCode)
		}
		if f.privBody != "" {
			w.Write([]byte(f.privBody))
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"id": d, "private": f.private[d]})
	case strings.HasPrefix(p, "/api/artifacts/"):
		d := strings.TrimPrefix(p, "/api/artifacts/")
		b, ok := f.files[d]
		if !ok {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		if f.swap != nil {
			b = f.swap
		}
		w.Header().Set("Content-Type", "text/html")                                                       // never taken
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(f.names[d])) // as the Hub proxy writes it (Disposition)
		if f.length != "" {
			w.Header().Set("Content-Length", f.length)
		}
		w.Write(b)
	case strings.HasPrefix(p, "/api/sessions/live/") && strings.HasSuffix(p, "/file-content"):
		s := strings.TrimSuffix(strings.TrimPrefix(p, "/api/sessions/live/"), "/file-content")
		b, ok := f.files["file:"+s+":"+r.URL.Query().Get("filepath")]
		if !ok || r.URL.Query().Get("download") != "1" {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		w.Write(b)
	default:
		http.Error(w, "no route", http.StatusNotFound)
	}
}

func (f *fakeShareRemote) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.calls)
}

type shareRemoteEnv struct {
	*backupEnv
	remote *fakeShareRemote
	data   []byte
	digest string
}

func newShareRemoteEnv(t *testing.T) *shareRemoteEnv {
	t.Helper()
	be := newBackupEnv(t)
	be.b.retainPoll, be.b.retainWait = time.Millisecond, 50*time.Millisecond
	data := []byte("# Lab notes\nfrom the other computer\n")
	sum := sha256.Sum256(data)
	d := hex.EncodeToString(sum[:])
	f := &fakeShareRemote{files: map[string][]byte{d: data}, names: map[string]string{d: "lab-notes.md"}, private: map[string]bool{}}
	be.h.SetRemotePull(&RemotePull{
		List: func(context.Context) ([]store.RemoteServer, error) {
			return []store.RemoteServer{{ID: "r1", Label: "Lab box", Status: "online"}, {ID: "r2", Label: "Old box", Status: "offline"}}, nil
		},
		Proxy: f,
	})
	return &shareRemoteEnv{backupEnv: be, remote: f, data: data, digest: d}
}

// remoteCall posts to the route as the Operator's dashboard (or as kind), with a cookie the pull must not pass on.
func (re *shareRemoteEnv) remoteCall(body, kind string, edit ...func(*http.Request)) (int, map[string]any) {
	re.t.Helper()
	r := chi.NewRouter()
	r.Post("/api/dropbox/share-remote", re.h.DropboxShareRemote)
	req := httptest.NewRequest(http.MethodPost, "/api/dropbox/share-remote", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Cookie", "coral_session=secret-cookie")
	dashboardRequest(req)
	req.Host = re.host
	req = req.WithContext(context.WithValue(req.Context(), callerKindKey{}, kind))
	for _, e := range edit {
		e(req)
	}
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return rec.Code, m
}

func (re *shareRemoteEnv) pull(body string) (int, map[string]any) {
	return re.remoteCall(body, callerDashCookie)
}

func (re *shareRemoteEnv) pullArtifact() (int, map[string]any) {
	return re.pull(`{"step":"pull","server":"r1","kind":"artifact","digest":"` + re.digest + `"}`)
}

func (re *shareRemoteEnv) stagingDir() string { return filepath.Join(re.b.coralDir, remoteStagingDir) }

func (re *shareRemoteEnv) staged() []string {
	es, _ := os.ReadDir(re.stagingDir())
	var out []string
	for _, e := range es {
		out = append(out, e.Name())
	}
	return out
}

func (re *shareRemoteEnv) shareLog() int {
	var n int
	require.NoError(re.t, re.db.GetContext(context.Background(), &n, "SELECT COUNT(*) FROM dropbox_share_log"))
	return n
}

// MUST 1. Mutants: the route admits a Hub reader, the Hub's owner, an agent, an API key, a local script or a session token; a refused caller
// still reaches the other computer.
func TestRemoteShareIsTheOperatorsOnly(t *testing.T) {
	re := newShareRemoteEnv(t)
	body := `{"step":"pull","server":"r1","kind":"artifact","digest":"` + re.digest + `"}`
	for _, kind := range []string{"", callerHub, callerHubOwner, callerAgentToken, callerAPIKey, callerLocalOther} {
		code, _ := re.remoteCall(body, kind)
		assert.Equal(t, http.StatusForbidden, code, "caller %q", kind)
	}
	code, _ := re.remoteCall(body, callerDashCookie, func(r *http.Request) { r.Header.Set(store.SessionTokenHeader, "agent-token") })
	assert.Equal(t, http.StatusForbidden, code, "an agent's session token")
	code, _ = re.remoteCall(body, callerDashCookie, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") })
	assert.NotEqual(t, http.StatusOK, code, "JSON only")
	assert.Zero(t, re.remote.callCount(), "a refused caller never reaches the computer")
	assert.Empty(t, re.staged())
}

// MUSTs 2, 4, 6, 7, 8. Mutants: the pulled bytes become an artifact or are kept after the share; the share uploads other bytes than were shown;
// the remote's content type or raw name is used; the person's cookie goes to the computer; the rows do not name the computer and the file.
func TestRemoteShareSharesTheBytesItShowed(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.remote.names[re.digest] = "../Lab\u202e notes.md"
	code, out := re.pullArtifact()
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "Lab notes.md", out["name"], "the computer's name, cleaned")
	assert.EqualValues(t, len(re.data), out["size"])
	assert.Equal(t, "Lab box", out["label"])
	assert.Equal(t, false, out["secret"])
	pull, _ := out["pull"].(string)
	require.Regexp(t, `^[0-9a-f]{32}$`, pull)

	// The staged copy: private, and not an artifact (not listed, not readable as one, not backed up by a pass).
	fi, err := os.Stat(re.stagingDir())
	require.NoError(t, err)
	if runtime.GOOS != "windows" { // Windows has no mode bits to read back (its files report 0777/0666)
		assert.Equal(t, os.FileMode(0o700), fi.Mode().Perm())
	}
	require.Equal(t, []string{pull}, re.staged())
	fi, err = os.Stat(filepath.Join(re.stagingDir(), pull))
	require.NoError(t, err)
	if runtime.GOOS != "windows" {
		assert.Equal(t, os.FileMode(0o600), fi.Mode().Perm())
	}
	assert.Empty(t, recordsOfDigest(re.b.coralDir, re.digest), "not an artifact")
	_, err = re.b.readObject(re.digest)
	assert.Error(t, err, "not in the artifact store")
	re.pass()
	re.dbx.mu.Lock()
	for p, b := range re.dbx.files {
		assert.False(t, bytes.Equal(b, re.data), "backed up before any share: %s", p)
	}
	re.dbx.mu.Unlock()

	// What went to the computer: the checked reads, through the proxy, as the caller, with nothing of the page's request.
	re.remote.mu.Lock()
	require.Len(t, re.remote.calls, 2)
	assert.Equal(t, "/api/remote/r1/api/artifacts/"+re.digest+"/private", re.remote.calls[0].URL.Path)
	assert.Equal(t, "/api/remote/r1/api/artifacts/"+re.digest, re.remote.calls[1].URL.Path)
	for _, c := range re.remote.calls {
		assert.Equal(t, http.MethodGet, c.Method)
		assert.Empty(t, c.Header.Get("Cookie"), "the person's cookie stays here")
		assert.Empty(t, c.Header.Get("Content-Type"))
		assert.Equal(t, "dropbox-share", c.Header.Get("X-Coral-Purpose"))
		assert.Equal(t, callerDashCookie, c.Context().Value(callerKindKey{}), "the caller's own request, for proxyContext")
		assert.Equal(t, "r1", chi.URLParamFromCtx(c.Context(), "server"))
	}
	re.remote.mu.Unlock()

	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"Lab notes.md","audience":"public","confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	link, _ := out["link"].(string)
	assert.True(t, dropbox.ValidLink(link), link)
	assert.Equal(t, "r1", out["server"])
	paths := re.sharedPaths()
	require.Len(t, paths, 1)
	assert.True(t, strings.HasSuffix(paths[0], "/Lab notes.md"), paths[0])
	re.dbx.mu.Lock()
	assert.Equal(t, re.data, re.dbx.files[paths[0]], "the bytes the pull showed")
	re.dbx.mu.Unlock()
	assert.Empty(t, re.staged(), "the staged copy goes after the share")

	rows := dumpTable(t, re.backupEnv, "dropbox_shares")
	require.Len(t, rows, 1)
	assert.Equal(t, "remote", rows[0]["kind"])
	assert.Equal(t, "r1", rows[0]["remote_server"])
	assert.Equal(t, "artifact:"+re.digest, rows[0]["remote_ref"])
	a, _ := re.h.dbx.store.Audits(context.Background(), 1)
	require.Len(t, a, 1)
	assert.Equal(t, store.DropboxAudit{At: a[0].At, Kind: "share", Who: "operator", Reason: "public", RemoteServer: "r1", RemoteRef: "artifact:" + re.digest}, a[0])
	assert.Equal(t, 1, re.shareLog(), "the pull counted once; the share did not count it again")

	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"x.md","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusGone, code, "a pull is shared once: %v", out)
}

// An agent's file on the computer: the session goes as one escaped path segment and the path as a query value (MUST 5).
// Mutants: the path is put in the URL path; the session is not escaped; download=1 is left out.
func TestRemoteShareOfAnAgentsFile(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.remote.files["file:lab agent:notes/../plan.txt"] = []byte("the plan")
	code, out := re.pull(`{"step":"pull","server":"r1","kind":"file","session":"lab agent","session_id":"abc-123","path":"notes/../plan.txt"}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "plan.txt", out["name"])
	re.remote.mu.Lock()
	require.Len(t, re.remote.calls, 1, "an agent's file has no private mark to read")
	c := re.remote.calls[0]
	re.remote.mu.Unlock()
	assert.Equal(t, "/api/remote/r1/api/sessions/live/lab%20agent/file-content", c.URL.EscapedPath())
	assert.Equal(t, "notes/../plan.txt", c.URL.Query().Get("filepath"))
	assert.Equal(t, "abc-123", c.URL.Query().Get("session_id"))
	code, out = re.pull(`{"step":"share","pull":"` + out["pull"].(string) + `","name":"plan.txt","audience":"public","confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	rows := dumpTable(t, re.backupEnv, "dropbox_shares")
	require.Len(t, rows, 1)
	assert.Equal(t, "file:lab agent:notes/../plan.txt", rows[0]["remote_ref"])
}

// MUST 5. Mutants: a computer that is not the Hub's, a digest of the wrong shape, a session with a slash, a path with a newline or a mixed
// request is sent on.
func TestRemoteSharePullIsBuiltFromCheckedParts(t *testing.T) {
	re := newShareRemoteEnv(t)
	d := re.digest
	for _, body := range []string{
		`{"step":"pull","server":"r9","kind":"artifact","digest":"` + d + `"}`,
		`{"step":"pull","server":"","kind":"artifact","digest":"` + d + `"}`,
		`{"step":"pull","server":"r1","kind":"artifact","digest":"` + strings.ToUpper(d) + `"}`,
		`{"step":"pull","server":"r1","kind":"artifact","digest":"` + d[:40] + `"}`,
		`{"step":"pull","server":"r1","kind":"artifact","digest":"` + d + `","path":"x"}`,
		`{"step":"pull","server":"r1","kind":"file","session":"a/b","path":"x"}`,
		`{"step":"pull","server":"r1","kind":"file","session":"..","path":"x"}`,
		`{"step":"pull","server":"r1","kind":"file","session":"a","path":""}`,
		`{"step":"pull","server":"r1","kind":"file","session":"a","path":"x\ny"}`,
		`{"step":"pull","server":"r1","kind":"file","session":"a","session_id":"a/b","path":"x"}`,
		`{"step":"pull","server":"r1","kind":"file","session":"a","path":"x","digest":"` + d + `"}`,
		`{"step":"pull","server":"r1","kind":"folder","digest":"` + d + `"}`,
		`{"step":"pull","server":"r1","kind":"artifact","digest":"` + d + `","url":"https://example.com/"}`,
		`{"step":"pull","server":"r1","kind":"artifact","digest":"` + d + `","confirm":true}`,
		`{"step":"other"}`,
	} {
		code, out := re.pull(body)
		assert.Equal(t, http.StatusBadRequest, code, "%s: %v", body, out)
	}
	code, out := re.pull(`{"step":"pull","server":"r2","kind":"artifact","digest":"` + d + `"}`)
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "remote_offline", out["code"])
	assert.Zero(t, re.remote.callCount(), "nothing was sent")
	assert.Zero(t, re.shareLog(), "a refused request is not a pull")
}

// MUST 3. Mutants: a file the computer marks private is pulled; a mark that cannot be read counts as not private.
func TestRemoteShareRefusesAPrivateFileAndFailsClosed(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.remote.private[re.digest] = true
	code, out := re.pullArtifact()
	assert.Equal(t, http.StatusForbidden, code)
	assert.Equal(t, "private", out["code"])
	for _, c := range []struct {
		code int
		body string
	}{{http.StatusNotFound, "no route"}, {http.StatusOK, "not json"}, {http.StatusOK, `{"id":"x"}`}, {http.StatusInternalServerError, ""}} {
		re.remote.private[re.digest] = false
		re.remote.privCode, re.remote.privBody = c.code, c.body
		code, out = re.pullArtifact()
		assert.Equal(t, http.StatusForbidden, code, "%v", c)
		assert.Equal(t, "private_unknown", out["code"], "%v", c)
	}
	assert.Empty(t, re.staged())
	re.remote.mu.Lock()
	for _, c := range re.remote.calls {
		assert.True(t, strings.HasSuffix(c.URL.Path, "/private"), "the bytes were never read: %s", c.URL.Path)
	}
	re.remote.mu.Unlock()
}

// MUST 6. Mutants: Content-Length is trusted, the answer is cut instead of refused, other bytes pass, a redirect is followed.
func TestRemoteAnswersAreUntrusted(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.remote.swap = bytes.Repeat([]byte("x"), remotePullMax+1)
	re.remote.length = "10"
	code, out := re.pullArtifact()
	assert.Equal(t, http.StatusRequestEntityTooLarge, code)
	assert.Equal(t, "too_large", out["code"])
	assert.Empty(t, re.staged())

	re.remote.swap, re.remote.length = []byte("other bytes"), ""
	code, out = re.pullArtifact()
	assert.Equal(t, http.StatusBadGateway, code)
	assert.Equal(t, "changed", out["code"])
	assert.Empty(t, re.staged())

	re.remote.swap = nil
	re.remote.redirect = true
	n := re.remote.callCount()
	code, out = re.pullArtifact()
	assert.Equal(t, http.StatusForbidden, code, "the private read's redirect is not an answer: %v", out)
	assert.Equal(t, n+1, re.remote.callCount(), "no redirect is followed")
	assert.Empty(t, re.staged())
}

// MUST 2. Mutants: a cancelled, expired or start-up-left copy stays; a copy changed since the pull is shared.
func TestStagedCopiesGoOnCancelExpiryAndStartUp(t *testing.T) {
	re := newShareRemoteEnv(t)
	code, out := re.pullArtifact()
	require.Equal(t, http.StatusOK, code, "%v", out)
	code, _ = re.pull(`{"step":"cancel","pull":"` + out["pull"].(string) + `"}`)
	assert.Equal(t, http.StatusOK, code)
	assert.Empty(t, re.staged(), "cancel deletes it")
	code, _ = re.pull(`{"step":"share","pull":"` + out["pull"].(string) + `","name":"x.md","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusGone, code)

	_, out = re.pullArtifact()
	pull := out["pull"].(string)
	require.NoError(t, os.WriteFile(filepath.Join(re.stagingDir(), pull), []byte("# Lab notes\nfrom someone else!!!!!\n"), 0o600))
	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"x.md","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "changed", out["code"])
	assert.Empty(t, re.sharedPaths())
	assert.Empty(t, re.staged())

	st := re.h.staging(re.b.coralDir) // this handler's staging only: no package value changes (task #27611)
	st.mu.Lock()
	st.ttl = 20 * time.Millisecond
	st.mu.Unlock()
	_, out = re.pullArtifact()
	assert.Eventually(t, func() bool { return len(re.staged()) == 0 }, 5*time.Second, 10*time.Millisecond, "an unshared pull is deleted after its time")
	code, out = re.pull(`{"step":"share","pull":"` + out["pull"].(string) + `","name":"x.md","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusGone, code)
	assert.Equal(t, "expired", out["code"])

	require.NoError(t, os.MkdirAll(re.stagingDir(), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(re.stagingDir(), "left-by-a-crash"), []byte("x"), 0o600))
	CleanRemoteShareStaging(re.b.coralDir)
	_, err := os.Stat(re.stagingDir())
	assert.True(t, os.IsNotExist(err), "start-up empties the staging folder")
}

// MUSTs 4 and 8. Mutants: pulls are not counted; a share counts its pull twice; the share step skips confirm or the secret confirm; one pull
// waits for another instead of being refused.
func TestRemotePullsCountAndTheShareKeepsItsConfirms(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.b.secret = func([]byte) bool { return true }
	code, out := re.pullArtifact()
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, true, out["secret"])
	pull := out["pull"].(string)
	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"x.md","audience":"public"}`)
	assert.Equal(t, http.StatusBadRequest, code)
	assert.Equal(t, "confirm_required", out["code"])
	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"x.md","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "secret_confirm", out["code"])
	require.Len(t, re.staged(), 1, "a refusal before the upload keeps the copy for another press")
	code, out = re.pull(`{"step":"share","pull":"` + pull + `","server":"r1","name":"x.md","audience":"public","confirm":true,"secret_ok":true}`)
	assert.Equal(t, http.StatusBadRequest, code, "the share names the pull, not the file again: %v", out)

	// Fill the hour: this pull and 19 more made earlier; the share of the pull still goes (counted once), and a 21st pull is refused.
	now := time.Now().UTC()
	for i := 0; i < store.DropboxSharesPerHour-1; i++ {
		_, err := re.db.ExecContext(context.Background(), "INSERT INTO dropbox_share_log (at) VALUES (?)", now.Add(-time.Minute).Format(timefmt.Layout))
		require.NoError(t, err)
	}
	code, out = re.pull(`{"step":"share","pull":"` + pull + `","name":"x.md","audience":"public","confirm":true,"secret_ok":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	n := re.remote.callCount()
	code, out = re.pullArtifact()
	assert.Equal(t, http.StatusTooManyRequests, code, "%v", out)
	assert.Equal(t, n, re.remote.callCount(), "a refused pull reads nothing")

	st := re.h.staging(re.b.coralDir)
	require.True(t, st.begin())
	defer st.end()
	_, err := re.db.ExecContext(context.Background(), "DELETE FROM dropbox_share_log")
	require.NoError(t, err)
	code, out = re.pullArtifact()
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "busy", out["code"], "one pull at a time")
}

// Mutant: the route answers on a Coral with no computers (not a Hub).
func TestRemoteShareNeedsAHub(t *testing.T) {
	re := newShareRemoteEnv(t)
	re.h.SetRemotePull(nil)
	code, out := re.pullArtifact()
	assert.Equal(t, http.StatusNotFound, code)
	assert.Equal(t, "not_available", out["code"])
}

// Task #27604: the pull answers what the connected account offers, as the local share info does: its team (the team audience) and whether
// its plan can expire a link. A team share of the staged copy then works. An account Coral cannot read copies nothing.
// Mutants: the pull leaves team or can_expire out (or always true); the account check after the pull is dropped.
func TestRemotePullSaysTheAccountsTeamAndExpiry(t *testing.T) {
	re := newShareRemoteEnv(t)
	code, out := re.pullArtifact()
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "", out["team"], "no team: the dialog offers none")
	assert.Equal(t, true, out["can_expire"])
	code, _ = re.pull(`{"step":"cancel","pull":"` + out["pull"].(string) + `"}`)
	require.Equal(t, http.StatusOK, code)

	re.dbx.mu.Lock()
	re.dbx.team, re.dbx.basic = "Acme", true
	re.dbx.mu.Unlock()
	code, out = re.pullArtifact()
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Equal(t, "Acme", out["team"])
	assert.Equal(t, false, out["can_expire"], "a basic plan cannot expire a link")
	code, out = re.pull(`{"step":"share","pull":"` + out["pull"].(string) + `","name":"x.md","audience":"team","expire":true,"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	require.Len(t, re.sharedPaths(), 1)
	assert.Equal(t, "team", re.dbx.links[re.sharedPaths()[0]][0].aud)
	assert.Nil(t, out["expires_at"])

	re.dbx.mu.Lock()
	re.dbx.account = "dbid:someone-else"
	re.dbx.mu.Unlock()
	code, out = re.pullArtifact()
	assert.Equal(t, http.StatusBadGateway, code, "%v", out)
	assert.Equal(t, "dropbox", out["code"])
	assert.Empty(t, re.staged(), "nothing copied for an account Coral cannot read")
}
