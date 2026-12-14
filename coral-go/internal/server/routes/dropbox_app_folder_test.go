package routes

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/share"
)

// folderIs is a stand-in for the share app's lookup of the sync app's folder under /Apps (task #26567): it answers name, or err.
func folderIs(name string, err ...error) func(context.Context, string, string, string) (string, error) {
	return func(context.Context, string, string, string) (string, error) {
		if len(err) > 0 {
			return "", err[0]
		}
		return name, nil
	}
}

// Task #26567 (the Operator: "Open in Dropbox is pointing to Apps/coralhub instead of Apps/coralhub2.0 on one of my computers"): every link to a synced
// file is built from the folder Dropbox gave the app in this account, learned from a stored file (its id and path), stored with the connection and read
// from there after; never the name "coralhub". Mutants: the name is hard-coded; the lookup is not given a stored file of the connected account; the folder is
// not escaped; it is looked up again at each link; a folder that cannot be learned gives a guessed path instead of the Apps folder.
func TestTheDropboxLinkIsInTheFolderDropboxNamedForTheApp(t *testing.T) {
	ctx := context.Background()
	for _, name := range []string{"coralhub", "coralhub2.0", "coralhub (1)"} {
		be, ds := newRemovalEnv(t, 2)
		c, err := be.b.d.store.Get(ctx)
		require.NoError(t, err)
		var mu sync.Mutex
		var asked []string
		be.b.findAppFolder = func(_ context.Context, account, fileID, inAppPath string) (string, error) {
			mu.Lock()
			defer mu.Unlock()
			asked = append(asked, account)
			row, err := be.b.outbox.ByPath(ctx, inAppPath)
			require.NoError(t, err, "the lookup is given a file the backup stored")
			done, err := be.b.outbox.Done(ctx, inAppPath)
			require.NoError(t, err)
			assert.Equal(t, done.FileID, fileID, "with Dropbox's own id for it")
			assert.Equal(t, c.AccountID, row.AccountID)
			return name, nil
		}
		urls := dropboxURLs(ctx, be.b.coralDir, ds)
		require.Len(t, urls, 2)
		for _, u := range urls {
			assert.True(t, strings.HasPrefix(u, "https://www.dropbox.com/home/Apps/"+url.PathEscape(name)+"/v1/"), u)
			p, err := url.Parse(u)
			require.NoError(t, err)
			assert.True(t, strings.HasPrefix(p.Path, "/home/Apps/"+name+"/v1/"), "the folder is one path segment: %s", p.Path)
		}
		f, err := be.b.d.store.AppFolder(ctx)
		require.NoError(t, err)
		assert.Equal(t, name, f, "stored with the connection")
		dropboxURLs(ctx, be.b.coralDir, ds)
		assert.Equal(t, []string{c.AccountID}, asked, "learned once, for the connected account; read from the store after")
	}
}

// Task #26567: where the folder cannot be learned (no share sign-in to the same account, no share app in this build), every link is the Apps folder,
// which always exists, and it is learned at the next link once it can be. A lookup that asked Dropbox and failed is not repeated at each link.
func TestWhenTheAppFolderCannotBeLearnedTheLinkIsTheAppsFolder(t *testing.T) {
	ctx := context.Background()
	be, ds := newRemovalEnv(t, 2)
	for _, why := range []error{share.ErrNotConnected, share.ErrUnavailable, share.ErrOtherAccount} {
		be.b.findAppFolder = folderIs("", why)
		urls := dropboxURLs(ctx, be.b.coralDir, ds)
		require.Len(t, urls, 2)
		for _, u := range urls {
			assert.Equal(t, "https://www.dropbox.com/home/Apps", u, why.Error())
		}
	}
	be.b.findAppFolder = nil // no share provider registered: the same
	be.b.shares = share.NewRegistry()
	for _, u := range dropboxURLs(ctx, be.b.coralDir, ds) {
		assert.Equal(t, dropboxAppsURL, u)
	}

	// Dropbox was asked and could not say (the file was not found, the network failed): the Apps folder, and not asked again at the next link
	calls := 0
	be.b.findAppFolder = func(context.Context, string, string, string) (string, error) {
		calls++
		return "", errors.New("dropbox did not answer")
	}
	dropboxURLs(ctx, be.b.coralDir, ds)
	dropboxURLs(ctx, be.b.coralDir, ds)
	assert.Equal(t, 1, calls, "one failed lookup, not one per link")

	// once the share app can look (a new sign-in, after the wait), the folder is learned
	be.b.folderTried = be.b.folderTried.Add(-appFolderRetry)
	be.b.findAppFolder = folderIs("coralhub2.0")
	for _, u := range dropboxURLs(ctx, be.b.coralDir, ds) {
		assert.True(t, strings.HasPrefix(u, "https://www.dropbox.com/home/Apps/coralhub2.0/v1/"), u)
	}
}

// Task #26567, the upgrade: a connection made before this change (no folder stored) gets the right link at its first link, with no new sign-in, through
// the Dropbox share provider registered with the backup. A new sign-in forgets the folder; it is learned again.
func TestAConnectionMadeBeforeLearnsItsAppFolderWithNoReconnect(t *testing.T) {
	ctx := context.Background()
	be, ds := newRemovalEnv(t, 1)
	f, _ := be.b.d.store.AppFolder(ctx)
	require.Empty(t, f, "as an older Coral left it")
	be.b.shares = share.NewRegistry()
	sp := &folderProvider{name: "coralhub (1)"}
	require.NoError(t, be.b.shares.Register(sp))
	u := dropboxURLs(ctx, be.b.coralDir, ds)[ds[0]]
	assert.True(t, strings.HasPrefix(u, "https://www.dropbox.com/home/Apps/coralhub%20%281%29/v1/"), u)
	assert.Equal(t, 1, sp.calls)

	require.Contains(t, be.signIn(""), "Connected") // a new sign-in (it may be another app key, so another folder)
	f, _ = be.b.d.store.AppFolder(ctx)
	assert.Empty(t, f)
	sp.name = "coralhub2.0"
	u = dropboxURLs(ctx, be.b.coralDir, ds)[ds[0]]
	assert.True(t, strings.HasPrefix(u, "https://www.dropbox.com/home/Apps/coralhub2.0/v1/"), u)
}

// folderProvider is a share provider that can read the app's folder, as the Dropbox one does (internal/share/dropboxshare tests it against a fake Dropbox).
type folderProvider struct {
	share.Provider
	name  string
	calls int
}

func (p *folderProvider) ID() string { return defaultShareProvider }

func (p *folderProvider) AppFolder(context.Context, string, string, string) (string, error) {
	p.calls++
	return p.name, nil
}
