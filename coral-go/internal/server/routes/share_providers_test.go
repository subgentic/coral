package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/dropbox"
	"github.com/subgentic/coral/internal/share"
	"github.com/subgentic/coral/internal/store"
)

// Task #25474: Dropbox refuses sharing/add_file_member for an App Folder app, so people are added through a SECOND Dropbox app (the share provider's own
// sign-in) while the copy is uploaded, and links are made, by the backup's own connection. Each test names the mutant it fails against.

// providerCall sends a share-provider route as the Operator's dashboard, through a chi router with the real patterns.
func (be *backupEnv) providerCall(method, path, body string) (*httptest.ResponseRecorder, map[string]any) {
	be.t.Helper()
	r := chi.NewRouter()
	r.Get("/api/share/providers", be.h.ShareProviders)
	r.Post("/api/share/providers/{id}/connect", be.h.ShareProviderConnect)
	r.Post("/api/share/providers/{id}/disconnect", be.h.ShareProviderDisconnect)
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	dashboardRequest(req)
	req.Host = be.host
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	return rec, m
}

func (be *backupEnv) bearersOf(path string) []string {
	be.dbx.mu.Lock()
	defer be.dbx.mu.Unlock()
	return append([]string(nil), be.dbx.bearers[path]...)
}

func (be *backupEnv) calls() []string {
	be.dbx.mu.Lock()
	defer be.dbx.mu.Unlock()
	return append([]string(nil), be.dbx.order...)
}

func callIndex(calls []string, path string) int {
	for i, c := range calls {
		if c == path {
			return i
		}
	}
	return -1
}

// Mutant: the list carries a token, or lists the provider as a Dropbox-only field; a provider with no share key offers email.
func TestTheProviderListSaysWhatEachProviderCanDoAndNeverCarriesAToken(t *testing.T) {
	be := newBackupEnv(t)
	rec, out := be.providerCall(http.MethodGet, "/api/share/providers", "")
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	list, _ := out["providers"].([]any)
	require.Len(t, list, 1)
	p := list[0].(map[string]any)
	assert.Equal(t, "dropbox", p["id"])
	assert.Equal(t, "Dropbox", p["label"])
	assert.Equal(t, true, p["connected"], "the share sign-in the test stored")
	assert.Equal(t, true, p["available"])
	caps, _ := p["capabilities"].(map[string]any)
	assert.Equal(t, true, caps["email"])
	assert.Equal(t, true, caps["link"])
	assert.NotContains(t, rec.Body.String(), "share-refresh", "never a token")
	assert.NotContains(t, rec.Body.String(), "refresh_token")

	be.h.shareKeyFunc = func() string { return "" } // no share key built in
	_, out = be.providerCall(http.MethodGet, "/api/share/providers", "")
	list, _ = out["providers"].([]any)
	require.Len(t, list, 1, "links still work with no share key, so the provider is still listed")
	caps, _ = list[0].(map[string]any)["capabilities"].(map[string]any)
	assert.Equal(t, false, caps["email"], "but not email")
	assert.Equal(t, true, caps["link"])
}

// Mutant: the route runs for an agent, the Hub or a plain script, or names a provider that is not there.
func TestTheProviderRoutesAreTheDashboardsAndRefuseAnUnknownProvider(t *testing.T) {
	be := newBackupEnv(t)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/share/providers"}, {http.MethodPost, "/api/share/providers/dropbox/connect"}, {http.MethodPost, "/api/share/providers/dropbox/disconnect"},
	} {
		r := chi.NewRouter()
		r.Get("/api/share/providers", be.h.ShareProviders)
		r.Post("/api/share/providers/{id}/connect", be.h.ShareProviderConnect)
		r.Post("/api/share/providers/{id}/disconnect", be.h.ShareProviderDisconnect)
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(`{}`))
		req.Header.Set("Content-Type", "application/json")
		req.Host = be.host // no dashboard marks: a plain local request
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		assert.NotEqual(t, http.StatusOK, rec.Code, "%s %s answered a caller that is not the dashboard", tc.method, tc.path)
	}
	for _, id := range []string{"nope", "Dropbox", "..", "a b"} {
		rec, _ := be.providerCall(http.MethodPost, "/api/share/providers/"+url.PathEscape(id)+"/connect", `{}`)
		assert.Equal(t, http.StatusNotFound, rec.Code, id)
	}
}

// Mutant: people are added through the backup's own token (the one Dropbox refuses for an App Folder app), or the copy is made with the share app's.
func TestPeopleAreAddedThroughTheShareSignInAndTheCopyIsMadeThroughTheBackups(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	add := be.bearersOf("/2/sharing/add_file_member")
	require.Len(t, add, 1)
	assert.Equal(t, "Bearer share-access", add[0], "people were added with the share app's token")
	for _, p := range []string{"/2/files/copy_v2", "/2/files/upload_session/start"} {
		for _, b := range be.bearersOf(p) {
			assert.NotEqual(t, "Bearer share-access", b, "%s used the share app's token: the backup's connection makes the copy", p)
		}
	}
	assert.NotEmpty(t, be.bearersOf("/2/files/copy_v2"), "the copy was made")
	meta := be.bearersOf("/2/files/get_metadata")
	assert.Contains(t, meta, "Bearer share-access", "the share app found the copy before it added anyone")
}

// Mutant: the share needs background sync on. The Operator's rule (task #25474): sharing works with auto-sync off; the Share press uploads a fresh copy, then invites.
func TestAShareByEmailWithAutoSyncOffUploadsFirstThenInvites(t *testing.T) {
	be := newBackupEnv(t)
	d := be.put("release-plan.md", "text/markdown", "# Release plan\n") // never backed up: no pass runs, nothing is in Dropbox yet
	require.NoError(t, be.h.dbx.store.SetAutoSync(context.Background(), false))
	on, _, err := be.h.dbx.store.AutoSync(context.Background())
	require.NoError(t, err)
	require.False(t, on)
	be.dbx.mu.Lock()
	before := len(be.dbx.order)
	be.dbx.mu.Unlock()
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	paths := be.sharedPaths()
	require.Len(t, paths, 1, "the press made the copy")
	assert.Equal(t, []string{"ana@example.com"}, be.dbx.members["id:"+paths[0]])
	calls := be.calls()[before:]
	up, finish, add := callIndex(calls, "/2/files/upload_session/start"), callIndex(calls, "/2/files/upload_session/finish_batch_v2"), callIndex(calls, "/2/sharing/add_file_member")
	require.True(t, up >= 0 && finish > up && add > finish, "uploaded first, then invited: %v", calls)
	assert.Zero(t, be.dbx.copies, "there was no backup copy to copy from: it was uploaded")
}

// Mutant: the Connect box is skipped and the copy is uploaded before the sign-in is known to be missing.
func TestPeopleWithNoShareSignInIsRefusedBeforeAnythingIsUploaded(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	require.NoError(t, be.h.shareTokens.Disconnect(context.Background(), "dropbox"))
	be.dbx.mu.Lock()
	before := len(be.dbx.order)
	be.dbx.mu.Unlock()
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "provider_not_connected", out["code"])
	assert.Equal(t, "dropbox", out["provider"])
	assert.Empty(t, be.sharedPaths(), "nothing was uploaded")
	assert.Empty(t, be.calls()[before:], "Dropbox was not called at all")
	n, _ := be.b.outbox.SharedCount(context.Background())
	assert.Zero(t, n)
}

// Mutant: a build with no share key still tries email, or hides link sharing too.
func TestWithNoShareKeyPeopleIsRefusedAndLinksStillWork(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	be.h.shareKeyFunc = func() string { return "" }
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	assert.Equal(t, http.StatusConflict, code)
	assert.Equal(t, "provider_unavailable", out["code"])
	assert.Empty(t, be.sharedPaths())
	code, out = be.share(d, `{"name":"x.md","audience":"public","expire":true,"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.True(t, dropbox.ValidLink(out["link"].(string)))
}

// Mutant: a link is made through the share app, which has no sharing of the backup's files, or needs the share sign-in.
func TestALinkNeedsNoShareSignInAndIsMadeThroughTheBackup(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	require.NoError(t, be.h.shareTokens.Disconnect(context.Background(), "dropbox"))
	code, out := be.share(d, `{"name":"x.md","audience":"public","expire":true,"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	for _, b := range be.bearersOf("/2/sharing/create_shared_link_with_settings") {
		assert.NotEqual(t, "Bearer share-access", b, "the link was made with the backup's token")
	}
	assert.NotContains(t, be.bearersOf("/2/files/get_metadata"), "Bearer share-access", "the share app was not asked about a link")
}

// Mutant: a refused share app sign-in leaves the copy in Dropbox, or says nothing about connecting again.
func TestARevokedShareSignInUndoesTheCopyAndAsksToConnectAgain(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	be.dbx.shareRefreshDead = true
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "provider_not_connected", out["code"])
	assert.Equal(t, true, out["reconnect"])
	assert.Empty(t, be.sharedPaths(), "the copy was deleted, nothing was left shared")
	assert.Empty(t, be.dbx.members)
	c, err := be.h.shareTokens.Get(context.Background(), "dropbox")
	require.NoError(t, err)
	assert.Equal(t, store.ShareStateReconnect, c.State, "the dialog offers Connect again")
	ok, _ := be.h.dbx.store.Get(context.Background())
	assert.True(t, ok.Connected, "the backup's own sign-in is untouched")
}

// Mutant: the share app is signed in to a different Dropbox account and people are added anyway (or the copy stays).
func TestAShareSignInToAnotherAccountIsRefusedAndUndone(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	require.NoError(t, be.h.shareTokens.Save(context.Background(), "dropbox", "dbid:SOMEONE-ELSE", "share-refresh-9"))
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	assert.Equal(t, http.StatusConflict, code, "%v", out)
	assert.Equal(t, "share_other_account", out["code"])
	assert.Empty(t, be.sharedPaths())
	assert.Empty(t, be.bearersOf("/2/sharing/add_file_member"), "nobody was added")
}

// Mutant: a share naming a provider that is not registered is treated as Dropbox.
func TestAShareNamingAnUnknownProviderIsRefused(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	for _, body := range []string{
		`{"name":"x.md","provider":"gdrive","audience":"public","confirm":true}`,
		`{"name":"x.md","provider":"../x","audience":"people","emails":["a@b.co"],"confirm":true}`,
	} {
		code, out := be.share(d, body)
		assert.Equal(t, http.StatusBadRequest, code, "%s %v", body, out)
		assert.Equal(t, "provider", out["code"])
	}
	assert.Empty(t, be.sharedPaths())
	code, out := be.share(d, `{"name":"x.md","provider":"dropbox","audience":"public","confirm":true}`)
	assert.Equal(t, http.StatusOK, code, "naming the provider that is there works: %v", out)
}

// Mutant: Connect asks for more than sharing and metadata, uses the backup's app key, or stores the token as the backup's.
func TestConnectUsesTheShareKeyAndScopesAndStoresUnderTheProviderNotTheBackup(t *testing.T) {
	be := newBackupEnv(t)
	require.NoError(t, be.h.shareTokens.Disconnect(context.Background(), "dropbox"))
	backupBefore, err := be.h.dbx.store.RefreshToken(context.Background())
	require.NoError(t, err)

	rec, out := be.providerCall(http.MethodPost, "/api/share/providers/dropbox/connect", `{}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	authorize, _ := out["authorize_url"].(string)
	u, err := url.Parse(authorize)
	require.NoError(t, err)
	q := u.Query()
	assert.Equal(t, shareTestKey, q.Get("client_id"), "the share app's key, not the backup's")
	assert.Equal(t, dropbox.ShareScopes, q.Get("scope"))
	assert.NotContains(t, authorize, "files.content")
	assert.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
	var cookie string
	for _, c := range rec.Result().Cookies() {
		if c.Name == dropbox.FlowCookie {
			cookie = c.Value
			assert.True(t, c.HttpOnly)
		}
	}
	require.NotEmpty(t, cookie, "the sign-in is bound to this browser")
	_, listed := be.providerCall(http.MethodGet, "/api/share/providers", "")
	assert.Equal(t, true, listed["providers"].([]any)[0].(map[string]any)["pending"], "the dialog can see the sign-in waiting")

	req, _ := http.NewRequest(http.MethodGet, q.Get("redirect_uri")+"?code=the-code&state="+url.QueryEscape(q.Get("state")), nil)
	req.AddCookie(&http.Cookie{Name: dropbox.FlowCookie, Value: cookie})
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	assert.Contains(t, string(body), "Connected")

	tok, acct, err := be.h.shareTokens.RefreshToken(context.Background(), "dropbox")
	require.NoError(t, err)
	assert.True(t, strings.HasPrefix(tok, "share-refresh-"), tok)
	assert.Equal(t, be.dbx.account, acct)
	backupAfter, err := be.h.dbx.store.RefreshToken(context.Background())
	require.NoError(t, err)
	assert.Equal(t, backupBefore, backupAfter, "the backup's own token did not change")
	_, listed = be.providerCall(http.MethodGet, "/api/share/providers", "")
	assert.Equal(t, true, listed["providers"].([]any)[0].(map[string]any)["connected"])

	// Disconnect removes the share sign-in only.
	rec, out = be.providerCall(http.MethodPost, "/api/share/providers/dropbox/disconnect", `{}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, false, out["connected"])
	_, _, err = be.h.shareTokens.RefreshToken(context.Background(), "dropbox")
	assert.ErrorIs(t, err, store.ErrNoShareConnection)
	still, err := be.h.dbx.store.RefreshToken(context.Background())
	require.NoError(t, err)
	assert.Equal(t, backupBefore, still, "disconnecting sharing never disconnects the backup")
	assert.NotEmpty(t, be.bearersOf("/2/auth/token/revoke"), "the share token was revoked at Dropbox")
}

// Mutant: Connect works on a dashboard that is not 127.0.0.1 (the flow cookie would never come back) or with no key built in.
func TestConnectNeedsTheLoopbackDashboardAndAShareKey(t *testing.T) {
	be := newBackupEnv(t)
	be.host = "192.168.1.5:8420"
	rec, out := be.providerCall(http.MethodPost, "/api/share/providers/dropbox/connect", `{}`)
	assert.Equal(t, http.StatusConflict, rec.Code)
	assert.Equal(t, "open_on_127", out["code"])
	be.host = "127.0.0.1:8420"
	be.h.shareKeyFunc = func() string { return "" }
	rec, out = be.providerCall(http.MethodPost, "/api/share/providers/dropbox/connect", `{}`)
	assert.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	assert.Equal(t, "not_available", out["code"])
}

// The provider layer is generic: a second provider registered beside Dropbox is listed with its own id, its own connection and its own capabilities.
type mockProvider struct{ id, label string }

func (m mockProvider) ID() string                       { return m.id }
func (m mockProvider) Label() string                    { return m.label }
func (m mockProvider) Capabilities() share.Capabilities { return share.Capabilities{Email: true} }
func (m mockProvider) Status(context.Context) (share.Status, error) {
	return share.Status{Available: true}, nil
}
func (m mockProvider) Disconnect(context.Context) error { return nil }
func (m mockProvider) Upload(context.Context, share.File) (share.Handle, error) {
	return share.Handle{}, nil
}
func (m mockProvider) ShareByEmail(context.Context, share.Handle, []string, share.Role) error {
	return nil
}
func (m mockProvider) CreateLink(context.Context, share.Handle, share.LinkSettings) (share.Link, error) {
	return share.Link{}, share.ErrUnsupported
}
func (m mockProvider) Connect(context.Context, string) (string, *http.Cookie, error) {
	return "https://accounts.example.test/auth?x=1", nil, nil
}

// Mutant: the list or the routes are Dropbox-only, so a second provider cannot be listed or connected.
func TestASecondProviderIsListedAndConnectedThroughTheSameRoutes(t *testing.T) {
	be := newBackupEnv(t)
	require.NoError(t, be.h.shares.Register(mockProvider{id: "gdrive", label: "Google Drive"}))
	_, out := be.providerCall(http.MethodGet, "/api/share/providers", "")
	list := out["providers"].([]any)
	require.Len(t, list, 2)
	assert.Equal(t, "dropbox", list[0].(map[string]any)["id"])
	assert.Equal(t, "gdrive", list[1].(map[string]any)["id"])
	assert.Equal(t, "Google Drive", list[1].(map[string]any)["label"])
	rec, out := be.providerCall(http.MethodPost, "/api/share/providers/gdrive/connect", `{}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, "https://accounts.example.test/auth?x=1", out["authorize_url"])
}

// Mutant: Stop sharing unshares only through the backup's connection, which Dropbox refuses for an App Folder app, so the people stay on a copy that is not deleted.
func TestStopSharingTakesThePeopleOffThroughTheShareSignIn(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	code, out := be.share(d, `{"name":"x.md","audience":"people","emails":["ana@example.com"],"confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := fmt.Sprint(out["id"])
	code, out = be.shareCall(http.MethodPost, "/api/dropbox/share/stop/"+id, `{}`, callerDashCookie)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.Contains(t, be.bearersOf("/2/sharing/unshare_file"), "Bearer share-access", "the people came off through the share app")
}

func TestStopSharingWithNoShareSignInStillStopsThroughTheBackup(t *testing.T) {
	be, d := newDropboxShareEnv(t)
	code, out := be.share(d, `{"name":"x.md","audience":"public","confirm":true}`)
	require.Equal(t, http.StatusOK, code, "%v", out)
	id := fmt.Sprint(out["id"])
	require.NoError(t, be.h.shareTokens.Disconnect(context.Background(), "dropbox"))
	code, out = be.shareCall(http.MethodPost, "/api/dropbox/share/stop/"+id, `{}`, callerDashCookie)
	require.Equal(t, http.StatusOK, code, "%v", out)
	assert.NotContains(t, be.bearersOf("/2/sharing/unshare_file"), "Bearer share-access", "no share sign-in: nothing goes through it")
	assert.Empty(t, be.sharedPaths(), "the copy is gone")
}
