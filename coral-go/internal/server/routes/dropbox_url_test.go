package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #26181: the link of an artifact's synced copy in the Operator's Dropbox, for an agent to send beside the coral:// link. Mutants: the link names
// an item_data sidecar or a file that is not there (removed, retained out); it outlives a Disconnect; a row that is no stored artifact gets one.

var dropboxFileURLRe = `^https://www\.dropbox\.com/home/Apps/coralhub/v1/[0-9a-f]{3}/[0-9a-f]{32}/v1-[0-9a-f]{8}\.md$`

const coralhubPrefix = "https://www.dropbox.com/home/Apps/coralhub"

func TestTheDropboxLinkIsTheSyncedVersionFileAndGoesWithIt(t *testing.T) {
	be, ds := newRemovalEnv(t, 3)
	be.b.findAppFolder = folderIs("coralhub") // the name Dropbox gave the app's folder in this account (task #26567)
	ctx := context.Background()
	dir := be.b.coralDir
	urls := dropboxURLs(ctx, dir, append(append([]string(nil), ds...), "not-a-digest", "0000000000000000000000000000000000000000000000000000000000000000"))
	require.Len(t, urls, 3, "each synced artifact, nothing else: %v", urls)
	for _, d := range ds {
		assert.Regexp(t, dropboxFileURLRe, urls[d])
		row, err := be.b.outbox.ByPath(ctx, urls[d][len(coralhubPrefix):])
		require.NoError(t, err, "the link is the ledger's own path")
		assert.Equal(t, store.DropboxKindVersion, row.Kind)
		assert.Equal(t, d, row.Digest)
	}

	// the list rows: a stored artifact gets its link, a row that is none keeps null
	h := &BoardHandler{coralDir: dir}
	rows := []teamArtifact{{ID: ds[0], managed: ds[0]}, {ID: "https://example.com/result"}}
	req, _ := http.NewRequest(http.MethodGet, "/api/board/t/artifacts", nil)
	h.attachDropboxURLs(req, rows)
	require.NotNil(t, rows[0].DropboxURL)
	assert.Equal(t, urls[ds[0]], *rows[0].DropboxURL)
	raw, err := json.Marshal(rows[1])
	require.NoError(t, err)
	assert.Contains(t, string(raw), `"dropbox_url":null`)

	// removed from Dropbox by the Operator, and taken out by retention: no link
	code, _ := be.removeCall("remove", ds[0], `{"confirm": true}`, true)
	require.Equal(t, http.StatusOK, code)
	lr, err := be.b.outbox.ByPath(ctx, urls[ds[1]][len(coralhubPrefix):])
	require.NoError(t, err)
	require.NoError(t, be.b.outbox.MarkRetention(ctx, lr.ID, store.DropboxOutboxRetainedOut))
	after := dropboxURLs(ctx, dir, ds)
	assert.Equal(t, map[string]string{ds[2]: urls[ds[2]]}, after)

	// Disconnect: no link at all, though the ledger is kept
	be.body = `{}`
	rec := be.call(http.MethodPost, "/api/dropbox/disconnect", true, nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Empty(t, dropboxURLs(ctx, dir, ds), "Dropbox is off: null everywhere")
	req2, _ := http.NewRequest(http.MethodGet, "/", nil)
	assert.Nil(t, dropboxURLOf(req2, dir, ds[2]))
}

func TestNoDropboxLinkWithoutTheBackup(t *testing.T) {
	assert.Empty(t, dropboxURLs(context.Background(), t.TempDir(), []string{"0000000000000000000000000000000000000000000000000000000000000000"}), "no Dropbox set up for this data folder")
}
