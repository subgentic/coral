package store

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/secretbox"
)

// #14609, Dropbox stage 3a: this database's Dropbox sign-in. The refresh token is sealed by the master key and bound to the account id; the server id
// belongs to the database (made once, kept through a disconnect); the machine fingerprint is a keyed pseudonym of the machine and the data folder.

func dropboxStore(t *testing.T) (*DropboxStore, *RemoteServerStore, *DB) {
	t.Helper()
	db := openTestDB(t)
	rs := NewRemoteServerStore(db, t.TempDir())
	return NewDropboxStore(db, rs), rs, db
}

const fakeRefresh = "dbx-refresh-0123456789abcdefghijklmnopqrstuvwxyz"

func TestDropboxServerIDIsMadeOnceAndBelongsToTheDatabase(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	a, err := ds.ServerID(ctx)
	require.NoError(t, err)
	assert.Regexp(t, `^[0-9a-f]{32}$`, a)
	b, err := ds.ServerID(ctx)
	require.NoError(t, err)
	assert.Equal(t, a, b, "made once")
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	require.NoError(t, ds.Disconnect(ctx))
	c, err := ds.ServerID(ctx)
	require.NoError(t, err)
	assert.Equal(t, a, c, "a disconnect keeps the server id: it belongs to the database")
}

func TestDropboxRefreshTokenIsSealedAndBoundToTheAccount(t *testing.T) {
	ds, _, db := dropboxStore(t)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	var raw string
	require.NoError(t, db.GetContext(ctx, &raw, "SELECT refresh_token FROM dropbox_connection WHERE id = 1"))
	assert.True(t, strings.HasPrefix(raw, "v1:"), "a secretbox envelope")
	assert.NotContains(t, raw, fakeRefresh, "never plaintext")
	tok, err := ds.RefreshToken(ctx)
	require.NoError(t, err)
	assert.Equal(t, fakeRefresh, tok)

	_, err = db.ExecContext(ctx, "UPDATE dropbox_connection SET account_id = 'dbid:BBB' WHERE id = 1")
	require.NoError(t, err)
	_, err = ds.RefreshToken(ctx)
	assert.Error(t, err, "the token is bound to its account: a changed account id cannot open it")
}

func TestDropboxGetNeverCarriesTheToken(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	c, err := ds.Get(ctx)
	require.NoError(t, err)
	assert.False(t, c.Connected)
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	c, err = ds.Get(ctx)
	require.NoError(t, err)
	assert.True(t, c.Connected)
	assert.Equal(t, "dbid:AAA", c.AccountID)
	assert.NotContains(t, strings.ToLower(strings.Join([]string{c.AccountID, c.State, c.ConnectedAt, c.ServerID}, " ")), "refresh")
}

func TestDropboxDisconnectForgetsTheTokenAndTheAccount(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	require.NoError(t, ds.Disconnect(ctx))
	_, err := ds.RefreshToken(ctx)
	assert.ErrorIs(t, err, ErrNoDropboxConnection)
	c, err := ds.Get(ctx)
	require.NoError(t, err)
	assert.False(t, c.Connected)
	assert.Equal(t, "dbid:AAA", c.LastAccountID, "the last account is kept, so a reconnect to another account is a confirmed switch")
}

func TestARekeyDiscardsTheDropboxTokenAndKeepsTheServerID(t *testing.T) {
	rs, db, dir, _ := newRemoteStore(t)
	ds := NewDropboxStore(db, rs)
	ctx := context.Background()
	id, err := ds.ServerID(ctx)
	require.NoError(t, err)
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	refuseTheKey(t, rs, dir) // a re-key is allowed
	require.NoError(t, rs.Rekey(ctx))
	_, err = ds.RefreshToken(ctx)
	assert.ErrorIs(t, err, ErrNoDropboxConnection, "a re-key discards every sealed secret, the Dropbox token too")
	after, err := ds.ServerID(ctx)
	require.NoError(t, err)
	assert.Equal(t, id, after)
	c, err := ds.Get(ctx)
	require.NoError(t, err)
	assert.Equal(t, DropboxStateReconnect, c.State, "the settings page asks to connect again")
	days, _, err := ds.Retention(ctx)
	require.NoError(t, err)
	assert.Zero(t, days)
}

// Stage 4b (#14703): a re-key turns retention off with the token (it is set before the re-key in this test).
func TestARekeyTurnsRetentionOff(t *testing.T) {
	rs, db, dir, _ := newRemoteStore(t)
	ds := NewDropboxStore(db, rs)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	require.NoError(t, ds.SetRetention(ctx, 9))
	refuseTheKey(t, rs, dir) // a re-key is allowed
	require.NoError(t, rs.Rekey(ctx))
	days, _, err := ds.Retention(ctx)
	require.NoError(t, err)
	assert.Zero(t, days)
}

// Stage 4b (#14703): the audit keeps the newest 500 rows and accepts only its two kinds; the setting is 0 to 3650.
func TestTheDropboxAuditIsBoundedAndTheSettingChecked(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	for i := 0; i < 510; i++ {
		require.NoError(t, ds.AddAudit(ctx, DropboxAudit{Kind: DropboxAuditPass, Count: i}))
	}
	all, err := ds.Audits(ctx, 1000)
	require.NoError(t, err)
	assert.Len(t, all, 500)
	assert.Equal(t, 509, all[0].Count, "newest first")
	assert.Equal(t, 10, all[499].Count, "the oldest ten dropped")
	assert.Error(t, ds.AddAudit(ctx, DropboxAudit{Kind: "name"}))
	assert.Error(t, ds.SetRetention(ctx, -1))
	assert.Error(t, ds.SetRetention(ctx, 3651))
	require.NoError(t, ds.SetRetention(ctx, 3650))
}

func TestAKeyRotationKeepsTheDropboxTokenReadableAndTheFingerprintTrue(t *testing.T) {
	ds, rs, _ := dropboxStore(t)
	ctx := context.Background()
	fp, err := ds.Fingerprint(ctx, "machine-1", "/data")
	require.NoError(t, err)
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, fp))
	ok, err := ds.FingerprintMatches(ctx, "machine-1", "/data")
	require.NoError(t, err)
	require.True(t, ok)
	require.NoError(t, rs.RotateMasterKey(ctx))
	tok, err := ds.RefreshToken(ctx)
	require.NoError(t, err, "the Dropbox token moves to the new key with the others")
	assert.Equal(t, fakeRefresh, tok)
	ok, err = ds.FingerprintMatches(ctx, "machine-1", "/data")
	require.NoError(t, err)
	assert.True(t, ok, "a rotation recomputes the fingerprint, so this computer is not mistaken for a copy")
}

func TestTheFingerprintTellsAnotherMachineOrDataFolder(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	fp, err := ds.Fingerprint(ctx, "machine-1", "/data")
	require.NoError(t, err)
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, fp))
	assert.NotContains(t, fp, "machine-1", "a keyed pseudonym, never the machine id itself")
	var salt string
	require.NoError(t, ds.db.GetContext(ctx, &salt, "SELECT fp_salt FROM dropbox_connection WHERE id = 1"))
	assert.Regexp(t, `^[0-9a-f]{64}$`, salt, "32 random bytes")
	for _, c := range []struct{ machine, dir string }{{"machine-2", "/data"}, {"machine-1", "/other"}} {
		ok, err := ds.FingerprintMatches(ctx, c.machine, c.dir)
		require.NoError(t, err)
		assert.False(t, ok, "%s %s is a copy", c.machine, c.dir)
	}
	require.NoError(t, ds.TakeOver(ctx, "machine-2", "/data"))
	ok, err := ds.FingerprintMatches(ctx, "machine-2", "/data")
	require.NoError(t, err)
	assert.True(t, ok, "Take over records this computer")
}

func TestSetStateAcceptsOnlyTheKnownStates(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	_, err := ds.ServerID(ctx)
	require.NoError(t, err)
	for _, st := range []string{DropboxStateDisconnected, DropboxStateConnected, DropboxStateReconnect} {
		assert.NoError(t, ds.SetState(ctx, st), st)
	}
	for _, st := range []string{"", "Connected", "paused", "connected; DROP TABLE x"} {
		assert.Error(t, ds.SetState(ctx, st), st)
	}
	c, err := ds.Get(ctx)
	require.NoError(t, err)
	assert.Equal(t, DropboxStateReconnect, c.State, "a refused state changes nothing")
}

func TestADisconnectLeavesNoAccountAndNoSealedToken(t *testing.T) {
	ds, _, db := dropboxStore(t)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	require.NoError(t, ds.Disconnect(ctx))
	c, err := ds.Get(ctx)
	require.NoError(t, err)
	assert.Empty(t, c.AccountID)
	var raw sql.NullString
	require.NoError(t, db.GetContext(ctx, &raw, "SELECT refresh_token FROM dropbox_connection WHERE id = 1"))
	assert.False(t, raw.Valid, "the sealed token column is NULL, not just unreadable")
}

func TestTheBackupFiltersDefaultToEverything(t *testing.T) {
	ds, _, _ := dropboxStore(t)
	ctx := context.Background()
	types, days, err := ds.Filters(ctx)
	require.NoError(t, err)
	assert.Empty(t, types, "every type")
	assert.Zero(t, days, "every age")
	require.NoError(t, ds.SetFilters(ctx, []string{"md", "png"}, 3))
	types, days, err = ds.Filters(ctx)
	require.NoError(t, err)
	assert.Equal(t, []string{"md", "png"}, types)
	assert.Equal(t, 3, days)
}

// refuseTheKey makes Coral refuse the master key on every system (#14940): a malformed key file
// is refused (secretbox.ErrKeyInvalid) on Unix and Windows alike, where a mode other accounts can
// read is a Unix-only refusal (Windows checks the access list, which a chmod does not change). It
// checks the refusal, so a test using it cannot pass on a re-key that never ran.
func refuseTheKey(t *testing.T, rs *RemoteServerStore, dir string) {
	t.Helper()
	require.NoError(t, os.WriteFile(secretbox.KeyFilePath(dir), []byte("not a key\n"), 0o600))
	st, err := rs.KeyState(context.Background())
	require.NoError(t, err)
	require.Equal(t, "refused", st.State, st.Message)
}

// Task #26567: the sync app's folder under /Apps is stored only for the account connected now and forgotten by anything that may change it (a new
// sign-in, which may be another account or another app key; a disconnect; a re-key). Mutants: a learn for an account that is no longer connected is kept;
// a new sign-in keeps the old folder.
func TestTheAppFolderBelongsToTheSignInItWasLearnedFor(t *testing.T) {
	rs, db, dir, _ := newRemoteStore(t)
	ds := NewDropboxStore(db, rs)
	ctx := context.Background()
	f, err := ds.AppFolder(ctx)
	require.NoError(t, err)
	assert.Empty(t, f, "nothing learned on a new database")

	require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
	require.NoError(t, ds.SetAppFolder(ctx, "dbid:OTHER", "coralhub"))
	f, _ = ds.AppFolder(ctx)
	assert.Empty(t, f, "a folder learned for an account that is not connected is not kept")
	require.NoError(t, ds.SetAppFolder(ctx, "dbid:AAA", "coralhub (1)"))
	f, _ = ds.AppFolder(ctx)
	assert.Equal(t, "coralhub (1)", f)
	assert.Error(t, ds.SetAppFolder(ctx, "dbid:AAA", ""))

	for name, forget := range map[string]func(){
		"a new sign-in": func() { require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp")) },
		"a disconnect":  func() { require.NoError(t, ds.Disconnect(ctx)) },
		"a re-key":      func() { refuseTheKey(t, rs, dir); require.NoError(t, rs.Rekey(ctx)) },
	} {
		require.NoError(t, ds.Save(ctx, "dbid:AAA", fakeRefresh, "fp"))
		require.NoError(t, ds.SetAppFolder(ctx, "dbid:AAA", "coralhub2.0"))
		forget()
		f, err := ds.AppFolder(ctx)
		require.NoError(t, err)
		assert.Empty(t, f, name+" forgets the folder: it is learned again")
	}
}

// Task #26567: one stored file of the account, by id and path, for the folder to be learned from; none for another account or a file not stored.
func TestAStoredFileIsOneTheAccountHoldsNow(t *testing.T) {
	db := openTestDB(t)
	o := NewDropboxOutbox(db)
	ctx := context.Background()
	_, _, err := o.AStoredFile(ctx, "dbid:AAA")
	assert.ErrorIs(t, err, sql.ErrNoRows)
	add := func(path, digest, acct, fileID string, done bool) {
		_, err := o.Enqueue(ctx, outboxRow(path, digest, "2026-11-08T10:00:00Z"))
		require.NoError(t, err)
		r, err := o.ByPath(ctx, path)
		require.NoError(t, err)
		if done {
			require.NoError(t, o.MarkDoneBy(ctx, r.ID, acct, 10, fileID, "rev1", "h"))
		}
	}
	add("/v1/012/doc/v1-aaaaaaaa.md", "d1", "dbid:AAA", "id:ONE", true)
	add("/v1/012/doc/v2-bbbbbbbb.md", "d2", "dbid:OTHER", "id:OTHERS", true) // another account's
	add("/v1/012/doc/v3-cccccccc.md", "d3", "", "", false)                   // queued: not there yet
	id, path, err := o.AStoredFile(ctx, "dbid:AAA")
	require.NoError(t, err)
	assert.Equal(t, []string{"id:ONE", "/v1/012/doc/v1-aaaaaaaa.md"}, []string{id, path})
	_, _, err = o.AStoredFile(ctx, "dbid:NONE")
	assert.ErrorIs(t, err, sql.ErrNoRows)
}
