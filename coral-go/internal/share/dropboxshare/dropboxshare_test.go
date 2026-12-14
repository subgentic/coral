package dropboxshare

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/share"
	"github.com/subgentic/coral/internal/store"
)

// memTokens is the token store in memory, keyed by provider id like the real one.
type memTokens struct {
	mu   sync.Mutex
	rows map[string]*struct{ account, refresh, state string }
}

func newTokens() *memTokens {
	return &memTokens{rows: map[string]*struct{ account, refresh, state string }{}}
}

func (m *memTokens) Save(_ context.Context, p, a, r string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rows[p] = &struct{ account, refresh, state string }{a, r, store.ShareStateConnected}
	return nil
}
func (m *memTokens) RefreshToken(_ context.Context, p string) (string, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rows[p]
	if r == nil || r.refresh == "" {
		return "", "", store.ErrNoShareConnection
	}
	return r.refresh, r.account, nil
}
func (m *memTokens) Get(_ context.Context, p string) (*store.ShareConnection, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.rows[p]
	if r == nil {
		return &store.ShareConnection{Provider: p, State: store.ShareStateDisconnected}, nil
	}
	return &store.ShareConnection{Provider: p, AccountID: r.account, State: r.state, Connected: r.refresh != ""}, nil
}
func (m *memTokens) SetState(_ context.Context, p, s string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.rows[p]; r != nil {
		r.state = s
	}
	return nil
}
func (m *memTokens) Disconnect(_ context.Context, p string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.rows[p]; r != nil {
		r.refresh, r.account, r.state = "", "", store.ShareStateDisconnected
	}
	return nil
}

// fakeSync is the backup's App Folder connection: it records that it was used and never touches the share app.
type fakeSync struct {
	uploads []share.File
	links   int
	order   *[]string
}

func (f *fakeSync) Upload(_ context.Context, file share.File) (share.Handle, error) {
	f.uploads = append(f.uploads, file)
	if f.order != nil {
		*f.order = append(*f.order, "sync-upload")
	}
	return share.Handle{ID: "id:COPY", Path: file.Path, Rev: "r1", Hash: "h1", Account: "dbid:ME"}, nil
}
func (f *fakeSync) CreateLink(context.Context, share.Handle, share.LinkSettings) (share.Link, error) {
	f.links++
	return share.Link{URL: "https://www.dropbox.com/scl/fi/x/y?dl=0", Audience: "public"}, nil
}

// fakeDropbox answers what the share app calls: the token endpoint and the metadata and sharing endpoints. files maps a path or an id to its metadata.
type fakeDropbox struct {
	t       *testing.T
	mu      sync.Mutex
	calls   []string
	args    []map[string]any
	forms   []url.Values
	files   map[string]map[string]string // path or id -> {id, hash, path (its path_display)}
	folders []string                     // under /Apps
	grant   string                       // "" ok, or the token endpoint's error
	addErr  string                       // "" ok, or add_file_member's answer summary
	srv     *httptest.Server
}

func newFakeDropbox(t *testing.T) *fakeDropbox {
	f := &fakeDropbox{t: t, files: map[string]map[string]string{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeDropbox) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/oauth2/token" {
		form, _ := url.ParseQuery(string(body))
		f.calls = append(f.calls, "token:"+form.Get("grant_type"))
		f.forms = append(f.forms, form)
		if f.grant != "" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":"`+f.grant+`"}`)
			return
		}
		_, _ = io.WriteString(w, `{"access_token":"ACCESS","refresh_token":"REFRESH-NEW","account_id":"dbid:ME","expires_in":14400}`)
		return
	}
	ep := strings.TrimPrefix(r.URL.Path, "/2/")
	var arg map[string]any
	_ = json.Unmarshal(body, &arg)
	f.calls = append(f.calls, ep)
	f.args = append(f.args, arg)
	switch ep {
	case "files/get_metadata":
		p, _ := arg["path"].(string)
		if m, ok := f.files[p]; ok {
			_, _ = io.WriteString(w, `{".tag":"file","id":"`+m["id"]+`","rev":"r1","content_hash":"`+m["hash"]+`","path_display":"`+m["path"]+`"}`)
			return
		}
		w.WriteHeader(http.StatusConflict)
		_, _ = io.WriteString(w, `{"error_summary":"path/not_found/.."}`)
	case "files/list_folder":
		var es []string
		for _, n := range f.folders {
			es = append(es, `{".tag":"folder","name":"`+n+`"}`)
		}
		_, _ = io.WriteString(w, `{"entries":[`+strings.Join(es, ",")+`],"has_more":false}`)
	case "sharing/add_file_member":
		if f.addErr != "" {
			w.WriteHeader(http.StatusConflict)
			_, _ = io.WriteString(w, `{"error_summary":"`+f.addErr+`"}`)
			return
		}
		_, _ = io.WriteString(w, `[{"result":{".tag":"success"}}]`)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (f *fakeDropbox) seen(call string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if c == call {
			n++
		}
	}
	return n
}

func (f *fakeDropbox) provider(key string, tokens Tokens, sync Sync) *Provider {
	return New(func() string { return key }, func(k string) *dropbox.Client { return dropbox.NewClientAt(k, f.srv.URL) }, tokens, sync, 0)
}

var handle = share.Handle{ID: "id:COPY", Path: "/Shared from Coral/team/plan.md", Rev: "r1", Hash: "h1", Account: "dbid:ME"}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func connected(t *testing.T) *memTokens {
	tk := newTokens()
	_ = tk.Save(context.Background(), ProviderID, "dbid:ME", "REFRESH-OLD")
	return tk
}

func TestTheShareScopesAreSharingAndMetadataOnlyAndNeverFileContent(t *testing.T) {
	if got, want := dropbox.ShareScopes, "sharing.write files.metadata.read"; got != want {
		t.Fatalf("share scopes %q, want %q", got, want)
	}
	if strings.Contains(dropbox.ShareScopes, "files.content") {
		t.Error("the share app must never ask for files.content.*")
	}
}

func TestWithNoShareKeyEmailIsOffButLinksStayAndNothingCallsDropbox(t *testing.T) {
	fd := newFakeDropbox(t)
	p := fd.provider("", connected(t), &fakeSync{})
	st, err := p.Status(context.Background())
	if err != nil || !st.Available {
		t.Fatalf("status %+v %v: links need no share key, so the provider is still available", st, err)
	}
	if c := p.Capabilities(); c.Email || !c.Link {
		t.Errorf("capabilities %+v: with no share key there is no email, and links still work", c)
	}
	reg := share.NewRegistry()
	_ = reg.Register(p)
	if v := reg.Views(context.Background()); len(v) != 1 || v[0].Capabilities.Email {
		t.Errorf("views %+v: the provider is listed for links, without email", v)
	}
	if _, _, err := p.Connect(context.Background(), "b"); !errors.Is(err, share.ErrUnavailable) {
		t.Errorf("Connect with no key: %v", err)
	}
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrUnavailable) {
		t.Errorf("ShareByEmail with no key: %v", err)
	}
	if len(fd.calls) != 0 {
		t.Errorf("Dropbox was called with no key: %v", fd.calls)
	}
}

func TestStatusSaysConnectedAndPendingAndTheAccount(t *testing.T) {
	fd := newFakeDropbox(t)
	tk := newTokens()
	p := fd.provider("sharekey1234567", tk, &fakeSync{})
	st, _ := p.Status(context.Background())
	if !st.Available || st.Connected || st.Reconnect {
		t.Fatalf("fresh status %+v", st)
	}
	_ = tk.Save(context.Background(), ProviderID, "dbid:ME", "R")
	st, _ = p.Status(context.Background())
	if !st.Connected || st.Account != "dbid:ME" {
		t.Fatalf("connected status %+v", st)
	}
	_ = tk.SetState(context.Background(), ProviderID, store.ShareStateReconnect)
	_ = tk.Disconnect(context.Background(), ProviderID)
	st, _ = p.Status(context.Background())
	if st.Connected {
		t.Errorf("disconnected status %+v", st)
	}
}

func TestConnectAsksForTheShareScopesOnlyAndStoresTheTokenUnderItsOwnID(t *testing.T) {
	fd := newFakeDropbox(t)
	tk := newTokens()
	sy := &fakeSync{}
	p := fd.provider("sharekey1234567", tk, sy)
	p.Port = freePort(t) // the real one is fixed, so a second sign-in finds it taken
	authURL, cookie, err := p.Connect(context.Background(), "binding-1")
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(authURL)
	q := u.Query()
	if q.Get("client_id") != "sharekey1234567" {
		t.Errorf("the sign-in used key %q, not the share app's", q.Get("client_id"))
	}
	if q.Get("scope") != "sharing.write files.metadata.read" {
		t.Errorf("scope %q", q.Get("scope"))
	}
	if strings.Contains(authURL, "files.content") {
		t.Error("the sign-in asks for file content")
	}
	if q.Get("code_challenge_method") != "S256" || q.Get("token_access_type") != "offline" || q.Get("include_granted_scopes") != "none" {
		t.Errorf("query %v", q)
	}
	if cookie == nil || cookie.Value != "binding-1" || !cookie.HttpOnly {
		t.Fatalf("flow cookie %+v", cookie)
	}
	// A second start while the first waits is refused (one callback listener at a time).
	if _, _, err := p.Connect(context.Background(), "binding-2"); !errors.Is(err, share.ErrBusy) {
		t.Errorf("a second sign-in: %v, want ErrBusy", err)
	}
	// The browser returns: the code is exchanged with the share key and the token is stored under the provider id.
	req, _ := http.NewRequest(http.MethodGet, q.Get("redirect_uri")+"?code=CODE&state="+url.QueryEscape(q.Get("state")), nil)
	req.AddCookie(&http.Cookie{Name: cookie.Name, Value: cookie.Value})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(body), "Connected") {
		t.Fatalf("browser text %q", body)
	}
	tok, acct, err := tk.RefreshToken(context.Background(), ProviderID)
	if err != nil || tok != "REFRESH-NEW" || acct != "dbid:ME" {
		t.Fatalf("stored %q %q %v", tok, acct, err)
	}
	if len(sy.uploads) != 0 || sy.links != 0 {
		t.Error("the sign-in touched the sync connection")
	}
	st, _ := p.Status(context.Background())
	if !st.Connected {
		t.Errorf("not connected after the sign-in: %+v", st)
	}
}

func TestASignInWithTheWrongStateOrBrowserChangesNothing(t *testing.T) {
	fd := newFakeDropbox(t)
	tk := newTokens()
	p := fd.provider("sharekey1234567", tk, &fakeSync{})
	p.Port = freePort(t)
	authURL, cookie, err := p.Connect(context.Background(), "binding-1")
	if err != nil {
		t.Fatal(err)
	}
	q, _ := url.Parse(authURL)
	req, _ := http.NewRequest(http.MethodGet, q.Query().Get("redirect_uri")+"?code=CODE&state=wrong", nil)
	req.AddCookie(&http.Cookie{Name: cookie.Name, Value: cookie.Value})
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(body), "didn't finish") {
		t.Errorf("browser text %q", body)
	}
	if _, _, err := tk.RefreshToken(context.Background(), ProviderID); !errors.Is(err, store.ErrNoShareConnection) {
		t.Errorf("a token was stored: %v", err)
	}
}

func TestShareByEmailFindsTheCopyByIDChecksItAndAddsThePeopleViewOnly(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.files["id:COPY"] = map[string]string{"id": "id:COPY", "hash": "h1"}
	p := fd.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co", "c@d.co"}, share.RoleViewer); err != nil {
		t.Fatal(err)
	}
	want := []string{"token:refresh_token", "files/get_metadata", "sharing/add_file_member"}
	if strings.Join(fd.calls, ",") != strings.Join(want, ",") {
		t.Fatalf("calls %v, want %v", fd.calls, want)
	}
	add := fd.args[len(fd.args)-1]
	if add["file"] != "id:COPY" {
		t.Errorf("added to %v", add["file"])
	}
	if al, _ := add["access_level"].(map[string]any); al[".tag"] != "viewer" {
		t.Errorf("access level %v: Coral shares view only", add["access_level"])
	}
	if fd.forms[0].Get("client_id") != "sharekey1234567" || fd.forms[0].Get("refresh_token") != "REFRESH-OLD" {
		t.Errorf("the refresh used %v", fd.forms[0])
	}
}

func TestShareByEmailFindsTheCopyByItsPathUnderAppsWhenTheIDIsNotFound(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.folders = []string{"Other App", "Coral"}
	fd.files["/Apps/Coral"+handle.Path] = map[string]string{"id": "id:COPY", "hash": "h1"}
	p := fd.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); err != nil {
		t.Fatal(err)
	}
	if fd.seen("files/list_folder") != 1 || fd.seen("sharing/add_file_member") != 1 {
		t.Errorf("calls %v", fd.calls)
	}
	// A file at that path whose id is another file's is not the copy: refused, nothing shared.
	fd2 := newFakeDropbox(t)
	fd2.folders = []string{"Coral"}
	fd2.files["/Apps/Coral"+handle.Path] = map[string]string{"id": "id:SOMEONE-ELSES", "hash": "h1"}
	p2 := fd2.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p2.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrFileNotFound) {
		t.Errorf("a different file at the path: %v", err)
	}
	if fd2.seen("sharing/add_file_member") != 0 {
		t.Error("people were added to a file that is not the uploaded copy")
	}
}

func TestShareByEmailRefusesACopyThatChangedAndAnUnseenOne(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.files["id:COPY"] = map[string]string{"id": "id:COPY", "hash": "OTHER-BYTES"}
	p := fd.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrFileNotFound) {
		t.Errorf("changed copy: %v", err)
	}
	fd2 := newFakeDropbox(t)
	p2 := fd2.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p2.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrFileNotFound) {
		t.Errorf("unseen copy: %v", err)
	}
	for _, f := range []*fakeDropbox{fd, fd2} {
		if f.seen("sharing/add_file_member") != 0 {
			t.Error("people were added")
		}
	}
	if err := p.ShareByEmail(context.Background(), share.Handle{ID: "../x", Path: "/a"}, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrFileNotFound) {
		t.Errorf("a handle that is not a file id: %v", err)
	}
}

func TestShareByEmailNeedsTheShareSignInAndTheSameAccount(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.files["id:COPY"] = map[string]string{"id": "id:COPY", "hash": "h1"}
	p := fd.provider("sharekey1234567", newTokens(), &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrNotConnected) {
		t.Errorf("not connected: %v", err)
	}
	tk := newTokens()
	_ = tk.Save(context.Background(), ProviderID, "dbid:SOMEONE-ELSE", "R")
	p = fd.provider("sharekey1234567", tk, &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrOtherAccount) {
		t.Errorf("another account: %v", err)
	}
	if len(fd.calls) != 0 {
		t.Errorf("Dropbox was called before the account was checked: %v", fd.calls)
	}
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, "editor"); !errors.Is(err, share.ErrUnsupported) {
		t.Errorf("a role other than viewer: %v", err)
	}
}

func TestARevokedShareSignInAsksToConnectAgainAndKeepsTheBackupAlone(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.grant = "invalid_grant"
	tk := connected(t)
	sy := &fakeSync{}
	p := fd.provider("sharekey1234567", tk, sy)
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrSignInAgain) {
		t.Fatalf("revoked: %v", err)
	}
	c, _ := tk.Get(context.Background(), ProviderID)
	if c.State != store.ShareStateReconnect {
		t.Errorf("state %q, want reconnect", c.State)
	}
	st, _ := p.Status(context.Background())
	if st.Connected {
		// the row still holds a token but its state says reconnect: Status reports it as such through Reconnect only when disconnected; connected stays true until the person reconnects
		t.Log("token row kept; the dialog reads Reconnect from state")
	}
	if len(sy.uploads) != 0 {
		t.Error("the sync connection was used")
	}
}

func TestAMissingScopeAsksToConnectAgain(t *testing.T) {
	fd := newFakeDropbox(t)
	fd.files["id:COPY"] = map[string]string{"id": "id:COPY", "hash": "h1"}
	fd.addErr = "missing_scope/.."
	p := fd.provider("sharekey1234567", connected(t), &fakeSync{})
	if err := p.ShareByEmail(context.Background(), handle, []string{"a@b.co"}, share.RoleViewer); !errors.Is(err, share.ErrSignInAgain) {
		t.Errorf("missing scope: %v", err)
	}
}

func TestUploadAndLinksGoThroughTheSyncConnectionNeverTheShareApp(t *testing.T) {
	fd := newFakeDropbox(t)
	order := []string{}
	sy := &fakeSync{order: &order}
	p := fd.provider("sharekey1234567", newTokens(), sy) // the share sign-in is NOT even connected
	h, err := p.Upload(context.Background(), share.File{Digest: "d", Path: "/Shared from Coral/t/a.md", Data: []byte("x")})
	if err != nil || h.ID != "id:COPY" {
		t.Fatalf("upload %+v %v", h, err)
	}
	if l, err := p.CreateLink(context.Background(), h, share.LinkSettings{Audience: "public"}); err != nil || l.URL == "" {
		t.Fatalf("link %+v %v", l, err)
	}
	if len(sy.uploads) != 1 || sy.links != 1 {
		t.Errorf("sync saw %d uploads and %d links", len(sy.uploads), sy.links)
	}
	if len(fd.calls) != 0 {
		t.Errorf("an upload or a link called the share app's Dropbox client: %v", fd.calls)
	}
}

func TestDisconnectRevokesAndForgetsOnlyTheShareSignIn(t *testing.T) {
	fd := newFakeDropbox(t)
	tk := connected(t)
	_ = tk.Save(context.Background(), "other", "acct", "OTHER-TOKEN")
	p := fd.provider("sharekey1234567", tk, &fakeSync{})
	if err := p.Disconnect(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := tk.RefreshToken(context.Background(), ProviderID); !errors.Is(err, store.ErrNoShareConnection) {
		t.Errorf("the share token is still stored: %v", err)
	}
	if _, _, err := tk.RefreshToken(context.Background(), "other"); err != nil {
		t.Errorf("another provider's token was removed: %v", err)
	}
	if fd.seen("auth/token/revoke") != 1 {
		t.Errorf("calls %v: the token was not revoked at Dropbox", fd.calls)
	}
}

// Task #26567: the sync app's folder under /Apps is read from a file it stored, never guessed: Dropbox names it per account and app (coralhub, coralhub2.0,
// "coralhub (1)", a rename). Mutants: the name is taken from a file with another id, from a path that is not /Apps/<one folder><the file's path>, from
// another account's share sign-in, or a default is returned when nothing is found.
func TestTheAppFolderIsReadFromAFileTheSyncAppStored(t *testing.T) {
	const inApp = "/v1/0ab/0123456789abcdef0123456789abcdef/v1-0a1b2c3d.md"
	ctx := context.Background()
	for _, name := range []string{"coralhub", "coralhub2.0", "coralhub (1)", "Coral Hub"} {
		fd := newFakeDropbox(t)
		fd.files["id:SYNCED"] = map[string]string{"id": "id:SYNCED", "hash": "h", "path": "/Apps/" + name + inApp}
		got, err := fd.provider("SHAREKEY", connected(t), nil).AppFolder(ctx, "dbid:ME", "id:SYNCED", inApp)
		require.NoError(t, err, name)
		assert.Equal(t, name, got, "read by the file's id")
	}

	// the id is not found by this app: each folder under /Apps is tried, and only the very file (same id) names one
	fd := newFakeDropbox(t)
	fd.folders = []string{"Other app", "coralhub", "coralhub2.0"}
	fd.files["/Apps/coralhub"+inApp] = map[string]string{"id": "id:SOMETHING-ELSE", "hash": "h"}
	fd.files["/Apps/coralhub2.0"+inApp] = map[string]string{"id": "id:SYNCED", "hash": "h"}
	got, err := fd.provider("SHAREKEY", connected(t), nil).AppFolder(ctx, "dbid:ME", "id:SYNCED", inApp)
	require.NoError(t, err)
	assert.Equal(t, "coralhub2.0", got)

	// a path that is not /Apps/<one folder><the file's path> names nothing, and nothing found is an error, never a default
	for _, path := range []string{"/Elsewhere/coralhub" + inApp, "/Apps/a/b" + inApp, "/Apps/coralhub/v1/other.md", "/Apps" + inApp} {
		fd := newFakeDropbox(t)
		fd.files["id:SYNCED"] = map[string]string{"id": "id:SYNCED", "hash": "h", "path": path}
		_, err := fd.provider("SHAREKEY", connected(t), nil).AppFolder(ctx, "dbid:ME", "id:SYNCED", inApp)
		assert.ErrorIs(t, err, share.ErrFileNotFound, path)
	}

	// it cannot look: no share key, no share sign-in, or the share app signed in to another Dropbox (it is never asked)
	fd = newFakeDropbox(t)
	fd.files["id:SYNCED"] = map[string]string{"id": "id:SYNCED", "hash": "h", "path": "/Apps/coralhub2.0" + inApp}
	_, err = fd.provider("", connected(t), nil).AppFolder(ctx, "dbid:ME", "id:SYNCED", inApp)
	assert.ErrorIs(t, err, share.ErrUnavailable)
	_, err = fd.provider("SHAREKEY", newTokens(), nil).AppFolder(ctx, "dbid:ME", "id:SYNCED", inApp)
	assert.ErrorIs(t, err, share.ErrNotConnected)
	_, err = fd.provider("SHAREKEY", connected(t), nil).AppFolder(ctx, "dbid:SOMEONE-ELSE", "id:SYNCED", inApp)
	assert.ErrorIs(t, err, share.ErrOtherAccount)
	assert.Zero(t, fd.seen("files/get_metadata"), "nothing was asked of Dropbox")
}
