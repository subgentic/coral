package store

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #14655, Dropbox stage 4: the outbox of files to back up.

func outboxRow(path, digest, at string) DropboxOutboxRow {
	return DropboxOutboxRow{Kind: DropboxKindVersion, Digest: digest, DocID: "0123456789abcdef0123456789abcdef", Version: 1, Path: path, ArtifactAt: at}
}

func TestTheOutboxHoldsOneRowPerPath(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	added, err := ob.Enqueue(ctx, outboxRow("/v1/012/doc/v1-aaaaaaaa.md", "d1", "2026-11-08T10:00:00Z"))
	require.NoError(t, err)
	assert.True(t, added)
	added, err = ob.Enqueue(ctx, outboxRow("/v1/012/doc/v1-aaaaaaaa.md", "d1", "2026-11-08T10:00:00Z"))
	require.NoError(t, err)
	assert.False(t, added, "queued once")
	c, err := ob.Counts(ctx)
	require.NoError(t, err)
	assert.Equal(t, 1, c.Pending)
}

func TestTheNewestArtifactsComeFirstAndARetryWaitsItsTurn(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	for _, r := range []DropboxOutboxRow{outboxRow("/a", "d1", "2026-11-01T00:00:00Z"), outboxRow("/b", "d2", "2026-11-08T00:00:00Z"), outboxRow("/c", "d3", "2026-11-05T00:00:00Z")} {
		_, err := ob.Enqueue(ctx, r)
		require.NoError(t, err)
	}
	now := time.Date(2026, 11, 8, 12, 0, 0, 0, time.UTC)
	rows, err := ob.Next(ctx, now, 10)
	require.NoError(t, err)
	require.Len(t, rows, 3)
	assert.Equal(t, []string{"/b", "/c", "/a"}, []string{rows[0].Path, rows[1].Path, rows[2].Path}, "newest first")

	require.NoError(t, ob.MarkRetry(ctx, rows[0].ID, now.Add(time.Hour)))
	rows, err = ob.Next(ctx, now, 10)
	require.NoError(t, err)
	assert.Len(t, rows, 2, "a row waiting for its retry time is not handed out")
	rows, err = ob.Next(ctx, now.Add(2*time.Hour), 10)
	require.NoError(t, err)
	assert.Len(t, rows, 3)
	assert.Equal(t, 1, rows[0].Attempts)
}

func TestDoneConflictAndSkippedRowsAreNotHandedOutAgain(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	for _, p := range []string{"/done", "/conflict", "/skipped", "/queued"} {
		_, err := ob.Enqueue(ctx, outboxRow(p, "d-"+p, "2026-11-08T00:00:00Z"))
		require.NoError(t, err)
	}
	now := time.Now()
	rows, err := ob.Next(ctx, now, 10)
	require.NoError(t, err)
	id := map[string]int64{}
	for _, r := range rows {
		id[r.Path] = r.ID
	}
	require.NoError(t, ob.MarkDone(ctx, id["/done"], "id:abc", "015f", "hash1"))
	require.NoError(t, ob.MarkParked(ctx, id["/conflict"], DropboxOutboxConflict))
	require.NoError(t, ob.MarkParked(ctx, id["/skipped"], DropboxOutboxSkipped))
	rows, err = ob.Next(ctx, now, 10)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, "/queued", rows[0].Path)
	c, err := ob.Counts(ctx)
	require.NoError(t, err)
	assert.Equal(t, DropboxOutboxCounts{Pending: 1, BackedUp: 1, Conflict: 1, Skipped: 1}, DropboxOutboxCounts{Pending: c.Pending, BackedUp: c.BackedUp, Conflict: c.Conflict, Skipped: c.Skipped})
	assert.NotEmpty(t, c.LastSync)
	done, err := ob.Done(ctx, "/done")
	require.NoError(t, err)
	assert.Equal(t, "id:abc", done.FileID)
	assert.Equal(t, "015f", done.Rev)
	assert.Equal(t, "hash1", done.ContentHash)
}

func TestADeleteCancelsQueuedRowsButKeepsWhatIsBackedUp(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	for _, r := range []DropboxOutboxRow{outboxRow("/x/v1", "gone", "2026-11-08T00:00:00Z"), outboxRow("/x/v1.item_data", "gone", "2026-11-08T00:00:00Z"), outboxRow("/y/v1", "kept", "2026-11-08T00:00:00Z"), outboxRow("/z/v1", "gone-done", "2026-11-08T00:00:00Z")} {
		_, err := ob.Enqueue(ctx, r)
		require.NoError(t, err)
	}
	rows, err := ob.Next(ctx, time.Now(), 10)
	require.NoError(t, err)
	for _, r := range rows {
		if r.Path == "/z/v1" {
			require.NoError(t, ob.MarkDone(ctx, r.ID, "id:z", "1", "h"))
		}
	}
	n, err := ob.CancelDigest(ctx, "gone")
	require.NoError(t, err)
	assert.Equal(t, 2, n, "both queued files of the deleted artifact")
	n, err = ob.CancelDigest(ctx, "gone-done")
	require.NoError(t, err)
	assert.Equal(t, 0, n, "a copy already in Dropbox stays until stage 6's explicit removal")
	rows, err = ob.Next(ctx, time.Now(), 10)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.Equal(t, "/y/v1", rows[0].Path)
}

// #14703, Dropbox stage 4b: retention's ledger read takes only done rows of the account, under /v1/, with a stored rev, older than the cut.
// Mutants: each filter of the query dropped in turn.
func TestRetentionsLedgerReadIsNarrow(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	old := ts(time.Now().Add(-10 * 24 * time.Hour))
	young := ts(time.Now())
	mk := func(path, at, account, rev string, done bool) {
		ok, err := ob.Enqueue(ctx, outboxRow(path, "d-"+path, at))
		require.NoError(t, err)
		require.True(t, ok)
		if done {
			var id int64
			require.NoError(t, db.GetContext(ctx, &id, "SELECT id FROM dropbox_outbox WHERE path = ?", path))
			require.NoError(t, ob.MarkDoneBy(ctx, id, account, 3, "id:"+path, rev, "h"))
		}
	}
	mk("/v1/aaa/due", old, "dbid:A", "r1", true)
	mk("/elsewhere/old", old, "dbid:A", "r1", true)
	mk("/v1/aaa/other-account", old, "dbid:B", "r1", true)
	mk("/v1/aaa/no-rev", old, "dbid:A", "", true)
	mk("/v1/aaa/young", young, "dbid:A", "r1", true)
	mk("/v1/aaa/queued", old, "dbid:A", "r1", false)
	rows, err := ob.DueForRetention(ctx, "dbid:A", time.Now().Add(-7*24*time.Hour), 100)
	require.NoError(t, err)
	var paths []string
	for _, r := range rows {
		paths = append(paths, r.Path)
	}
	assert.Equal(t, []string{"/v1/aaa/due"}, paths)
	n, err := ob.LedgerSize(ctx, "dbid:A")
	require.NoError(t, err)
	assert.Equal(t, 4, n, "the account's done rows")

	// A row in a running job is never put in a second one, and only a done or deleting row takes a retention outcome.
	require.NoError(t, ob.MarkDeleting(ctx, []int64{rows[0].ID}, "job-1"))
	require.NoError(t, ob.MarkDeleting(ctx, []int64{rows[0].ID}, "job-2"))
	jobs, err := ob.Deleting(ctx, "dbid:A")
	require.NoError(t, err)
	require.Len(t, jobs["job-1"], 1)
	assert.Empty(t, jobs["job-2"])
	require.NoError(t, ob.MarkRetention(ctx, rows[0].ID, DropboxOutboxRetainedOut))
	assert.Error(t, ob.MarkRetention(ctx, rows[0].ID, DropboxOutboxQueued))
	c, err := ob.Counts(ctx)
	require.NoError(t, err)
	assert.Equal(t, 1, c.RetainedOut)
}

// #14714, Dropbox stage 5a: the listing's ledger lookups. Mutants: Requeue moves a row that is not done; SeeRev changes a row in another state.
func TestTheListingsLedgerLookups(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	id := map[string]int64{}
	for _, p := range []string{"/v1/a/done", "/v1/a/deleting", "/v1/a/retained", "/v1/a/queued"} {
		ok, err := ob.Enqueue(ctx, outboxRow(p, "d-"+p, ts(time.Now())))
		require.NoError(t, err)
		require.True(t, ok)
		var n int64
		require.NoError(t, db.GetContext(ctx, &n, "SELECT id FROM dropbox_outbox WHERE path = ?", p))
		id[p] = n
	}
	for _, p := range []string{"/v1/a/done", "/v1/a/deleting", "/v1/a/retained"} {
		require.NoError(t, ob.MarkDoneBy(ctx, id[p], "dbid:A", 3, "id", "r1", "h1"))
	}
	require.NoError(t, ob.MarkDeleting(ctx, []int64{id["/v1/a/deleting"]}, "job"))
	require.NoError(t, ob.MarkRetention(ctx, id["/v1/a/retained"], DropboxOutboxRetainedOut))

	r, err := ob.ByPath(ctx, "/v1/a/done")
	require.NoError(t, err)
	assert.Equal(t, PathRow{ID: id["/v1/a/done"], Kind: DropboxKindVersion, Digest: "d-/v1/a/done", DocID: "0123456789abcdef0123456789abcdef", Version: 1, Path: "/v1/a/done", State: DropboxOutboxDoneS, AccountID: "dbid:A", Rev: "r1", ContentHash: "h1"}, r)
	_, err = ob.ByPath(ctx, "/v1/a/none")
	assert.Error(t, err)

	require.NoError(t, ob.SeeRev(ctx, id["/v1/a/done"], "r2"))
	r, _ = ob.ByPath(ctx, "/v1/a/done")
	assert.Equal(t, "r2", r.Rev, "a touch: the new rev is recorded")
	require.NoError(t, ob.SeeRev(ctx, id["/v1/a/retained"], "r9"))
	r, _ = ob.ByPath(ctx, "/v1/a/retained")
	assert.Equal(t, "r1", r.Rev, "not for a row retention removed")

	for p, want := range map[string]bool{"/v1/a/done": true, "/v1/a/deleting": false, "/v1/a/retained": false, "/v1/a/queued": false} {
		ok, err := ob.Requeue(ctx, id[p])
		require.NoError(t, err)
		assert.Equal(t, want, ok, p)
	}
	r, _ = ob.ByPath(ctx, "/v1/a/done")
	assert.Equal(t, DropboxOutboxQueued, r.State)
	assert.Empty(t, r.Rev, "sent again as a new file")
}

// Task #26181: the path of each artifact's newest version file the account has in Dropbox now; nothing for a file that is not there.
func TestStoredPathsAreTheAccountsFilesInDropboxNow(t *testing.T) {
	db := openTestDB(t)
	ob := NewDropboxOutbox(db)
	ctx := context.Background()
	add := func(r DropboxOutboxRow) int64 {
		_, err := ob.Enqueue(ctx, r)
		require.NoError(t, err)
		p, err := ob.ByPath(ctx, r.Path)
		require.NoError(t, err)
		return p.ID
	}
	done := func(id int64, acct string) { require.NoError(t, ob.MarkDoneBy(ctx, id, acct, 10, "id:x", "rev1", "h")) }
	v1 := add(outboxRow("/v1/012/doc/v1-aaaaaaaa.md", "d1", "2026-11-08T10:00:00Z"))
	done(v1, "acct")
	side := DropboxOutboxRow{Kind: DropboxKindItemData, Digest: "d1", DocID: "0123456789abcdef0123456789abcdef", Version: 1, Path: "/v1/012/doc/v1-aaaaaaaa.item_data.json", ArtifactAt: "2026-11-08T10:00:00Z"}
	done(add(side), "acct")                                                                   // a sidecar never stands for the file
	add(outboxRow("/v1/012/doc/v2-bbbbbbbb.md", "d2", "2026-11-08T11:00:00Z"))                // queued: not there yet
	done(add(outboxRow("/v1/012/doc/v3-cccccccc.md", "d3", "2026-11-08T12:00:00Z")), "other") // another account's
	removed := add(outboxRow("/v1/012/doc/v4-dddddddd.md", "d4", "2026-11-08T13:00:00Z"))
	done(removed, "acct")
	require.NoError(t, ob.MarkRemoved(ctx, removed))
	retained := add(outboxRow("/v1/012/doc/v5-eeeeeeee.md", "d5", "2026-11-08T14:00:00Z"))
	done(retained, "acct")
	require.NoError(t, ob.MarkRetention(ctx, retained, DropboxOutboxRetainedOut))
	edited := add(outboxRow("/v1/012/doc/v6-ffffffff.md", "d6", "2026-11-08T15:00:00Z"))
	done(edited, "acct")
	require.NoError(t, ob.MarkRetention(ctx, edited, DropboxOutboxEdited))
	got, err := ob.StoredPaths(ctx, "acct", []string{"d1", "d2", "d3", "d4", "d5", "d6", "d7"})
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"d1": "/v1/012/doc/v1-aaaaaaaa.md", "d6": "/v1/012/doc/v6-ffffffff.md"}, got)
	none, err := ob.StoredPaths(ctx, "", []string{"d1"})
	require.NoError(t, err)
	assert.Empty(t, none, "no account connected: nothing")
}
