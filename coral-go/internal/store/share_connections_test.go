package store

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25474: the share providers' sign-ins. One row per provider id; the token is sealed (AAD provider + account), separate from the Dropbox backup's own
// sign-in and from every other provider's, moves with a key rotation, and is discarded by a re-key.

func shareStore(t *testing.T) (*ShareConnectionStore, *DropboxStore, *RemoteServerStore, *DB) {
	t.Helper()
	db := openTestDB(t)
	rs := NewRemoteServerStore(db, t.TempDir())
	return NewShareConnectionStore(db, rs), NewDropboxStore(db, rs), rs, db
}

func TestAShareTokenIsKeptPerProviderAndSeparateFromTheBackupSignIn(t *testing.T) {
	ss, ds, _, db := shareStore(t)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:SYNC", "sync-refresh-token-0123456789", "fp"))
	require.NoError(t, ss.Save(ctx, "dropbox", "dbid:SHARE", fakeRefresh))
	require.NoError(t, ss.Save(ctx, "other", "acct-9", "other-refresh-0123456789"))

	tok, acct, err := ss.RefreshToken(ctx, "dropbox")
	require.NoError(t, err)
	assert.Equal(t, fakeRefresh, tok)
	assert.Equal(t, "dbid:SHARE", acct)
	otherTok, _, err := ss.RefreshToken(ctx, "other")
	require.NoError(t, err)
	assert.Equal(t, "other-refresh-0123456789", otherTok, "each provider has its own token")
	syncTok, err := ds.RefreshToken(ctx)
	require.NoError(t, err)
	assert.Equal(t, "sync-refresh-token-0123456789", syncTok, "the backup's sign-in is untouched by a share sign-in")

	var raw string
	require.NoError(t, db.GetContext(ctx, &raw, "SELECT refresh_token FROM share_connections WHERE provider_id = 'dropbox'"))
	assert.NotContains(t, raw, fakeRefresh, "sealed, never plain")
}

func TestAShareDisconnectForgetsOnlyThatProvider(t *testing.T) {
	ss, ds, _, _ := shareStore(t)
	ctx := context.Background()
	require.NoError(t, ds.Save(ctx, "dbid:SYNC", "sync-refresh-token-0123456789", "fp"))
	require.NoError(t, ss.Save(ctx, "dropbox", "dbid:SHARE", fakeRefresh))
	require.NoError(t, ss.Save(ctx, "other", "acct-9", "other-refresh-0123456789"))
	require.NoError(t, ss.Disconnect(ctx, "dropbox"))
	_, _, err := ss.RefreshToken(ctx, "dropbox")
	assert.ErrorIs(t, err, ErrNoShareConnection)
	c, err := ss.Get(ctx, "dropbox")
	require.NoError(t, err)
	assert.False(t, c.Connected)
	assert.Equal(t, ShareStateDisconnected, c.State)
	_, _, err = ss.RefreshToken(ctx, "other")
	assert.NoError(t, err, "another provider keeps its sign-in")
	_, err = ds.RefreshToken(ctx)
	assert.NoError(t, err, "disconnecting a share provider never disconnects the backup")
	c, err = ss.Get(ctx, "never-seen")
	require.NoError(t, err)
	assert.False(t, c.Connected, "no row is not connected")
}

func TestAShareTokenCannotBeMovedToAnotherProviderOrAccount(t *testing.T) {
	ss, _, _, db := shareStore(t)
	ctx := context.Background()
	require.NoError(t, ss.Save(ctx, "dropbox", "dbid:SHARE", fakeRefresh))
	var env string
	require.NoError(t, db.GetContext(ctx, &env, "SELECT refresh_token FROM share_connections WHERE provider_id = 'dropbox'"))
	_, err := db.ExecContext(ctx, "INSERT INTO share_connections (provider_id, account_id, refresh_token, state) VALUES ('other', 'dbid:SHARE', ?, 'connected')", env)
	require.NoError(t, err)
	_, _, err = ss.RefreshToken(ctx, "other")
	assert.Error(t, err, "the token is bound to its provider id: copied into another row it does not open")
	_, err = db.ExecContext(ctx, "UPDATE share_connections SET account_id = 'dbid:OTHER' WHERE provider_id = 'dropbox'")
	require.NoError(t, err)
	_, _, err = ss.RefreshToken(ctx, "dropbox")
	assert.Error(t, err, "and to its account")
}

func TestAKeyRotationKeepsEveryShareTokenReadable(t *testing.T) {
	ss, _, rs, _ := shareStore(t)
	ctx := context.Background()
	require.NoError(t, ss.Save(ctx, "dropbox", "dbid:SHARE", fakeRefresh))
	require.NoError(t, ss.Save(ctx, "other", "acct:9:x", "other-refresh-0123456789"))
	require.NoError(t, rs.RotateMasterKey(ctx))
	tok, _, err := ss.RefreshToken(ctx, "dropbox")
	require.NoError(t, err, "the share token moves to the new key with the others")
	assert.Equal(t, fakeRefresh, tok)
	tok, acct, err := ss.RefreshToken(ctx, "other")
	require.NoError(t, err)
	assert.Equal(t, "other-refresh-0123456789", tok)
	assert.Equal(t, "acct:9:x", acct, "an account id with colons rotates too")
}

func TestARekeyDiscardsEveryShareToken(t *testing.T) {
	rs, db, dir, _ := newRemoteStore(t)
	ss := NewShareConnectionStore(db, rs)
	ctx := context.Background()
	require.NoError(t, ss.Save(ctx, "dropbox", "dbid:SHARE", fakeRefresh))
	refuseTheKey(t, rs, dir)
	require.NoError(t, rs.Rekey(ctx))
	_, _, err := ss.RefreshToken(ctx, "dropbox")
	assert.ErrorIs(t, err, ErrNoShareConnection)
	c, err := ss.Get(ctx, "dropbox")
	require.NoError(t, err)
	assert.Equal(t, ShareStateReconnect, c.State, "the dialog asks to connect again")
}

func TestShareStatesAreChecked(t *testing.T) {
	ss, _, _, _ := shareStore(t)
	ctx := context.Background()
	assert.Error(t, ss.SetState(ctx, "dropbox", "banana"))
	assert.Error(t, ss.Save(ctx, "", "a", "t"))
	assert.Error(t, ss.Save(ctx, "dropbox", "", "t"))
	assert.Error(t, ss.Save(ctx, "dropbox", "a", ""))
}
