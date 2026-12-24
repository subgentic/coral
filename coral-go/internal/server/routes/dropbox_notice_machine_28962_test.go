package routes

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/store"
)

// Task #28962: on Windows this computer's id is read by starting reg.exe, and the listing pass read it every five minutes for the copy check before it asked whether Dropbox was
// connected at all, so a Coral that never connected Dropbox started reg.exe every five minutes. The pass reads the id only while an account is connected.

// countMachineID counts the reads of this computer's id from here on.
func countMachineID(e *dropboxEnv) *atomic.Int32 {
	var n atomic.Int32
	read := e.h.dbx.machineID
	e.h.dbx.machineID = func() (string, error) {
		n.Add(1)
		return read()
	}
	return &n
}

// Mutant: the copy check before "connected" in Notice (the order before the fix), or in Retain.
func TestNoticeReadsTheMachineIDOnlyWhileConnected(t *testing.T) {
	ctx := context.Background()

	// A Coral that never connected Dropbox.
	e := newDropboxEnv(t)
	b := e.h.NewDropboxBackup(store.NewDropboxOutbox(e.db))
	b.power = func() (bool, bool) { return false, false }
	require.NotNil(t, b.edits, "the listing pass is on")
	never := countMachineID(e)
	b.Notice(ctx)
	require.NoError(t, e.h.dbx.store.SetRetention(ctx, 30))
	b.Retain(ctx)
	assert.Zero(t, never.Load(), "never connected: this computer's id is not read")
	assert.Empty(t, e.dbx.order, "and Dropbox is asked nothing")

	// Connected: the copy check runs, so the id is read, and the pass lists.
	be := newBackupEnv(t)
	reads := countMachineID(be.dropboxEnv)
	asked := len(be.calls())
	be.notice()
	assert.Positive(t, reads.Load(), "connected: the copy check reads the id")
	assert.Greater(t, len(be.calls()), asked, "and the pass asks Dropbox for the listing")

	// Disconnected again: no more reads.
	require.Equal(t, http.StatusOK, be.call(http.MethodPost, "/api/dropbox/disconnect", true, nil).Code)
	reads.Store(0)
	be.notice()
	be.b.Retain(ctx)
	assert.Zero(t, reads.Load(), "disconnected: this computer's id is not read")
}

// Mutant: the copy check dropped from Notice with the reorder. A connected data folder that is a copy of another computer's (its machine id is not the one the fingerprint was
// made with) still asks Dropbox nothing: no token refresh, no listing.
func TestNoticeAsksDropboxNothingFromACopy(t *testing.T) {
	be := newBackupEnv(t)
	reads := countMachineID(be.dropboxEnv)
	be.setMachine("machine-2")
	asked := len(be.calls())
	be.notice()
	assert.Positive(t, reads.Load(), "the copy check ran")
	assert.Equal(t, asked, len(be.calls()), "a copy asks Dropbox nothing: %v", be.calls()[asked:])
	assert.Equal(t, true, be.status()["looks_like_copy"], "and the dashboard is told it looks like a copy")
}
