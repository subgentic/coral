package store

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestStoppedAt_NullOnRegister(t *testing.T) {
	db := openTestDB(t)
	ss := NewSessionStore(db)
	ctx := context.Background()

	err := ss.RegisterLiveSession(ctx, &LiveSession{
		SessionID:  "sess-1",
		AgentType:  "claude",
		AgentName:  "test-agent",
		WorkingDir: "/tmp",
	})
	require.NoError(t, err)

	ls, err := ss.GetLiveSession(ctx, "sess-1")
	require.NoError(t, err)
	assert.Nil(t, ls.StoppedAt, "stopped_at should be nil on fresh session")
}

func TestStoppedAt_SetOnUnregister(t *testing.T) {
	db := openTestDB(t)
	ss := NewSessionStore(db)
	ctx := context.Background()

	err := ss.RegisterLiveSession(ctx, &LiveSession{
		SessionID:  "sess-2",
		AgentType:  "claude",
		AgentName:  "test-agent",
		WorkingDir: "/tmp",
	})
	require.NoError(t, err)

	beforeStop := time.Now().UTC()
	err = ss.UnregisterLiveSession(ctx, "sess-2")
	require.NoError(t, err)

	// Query directly since GetLiveSession filters by status='active'
	var stoppedAt *string
	err = db.GetContext(ctx, &stoppedAt,
		"SELECT stopped_at FROM live_sessions WHERE session_id = ?", "sess-2")
	require.NoError(t, err)
	require.NotNil(t, stoppedAt, "stopped_at should be set after unregister")

	parsed, err := time.Parse(time.RFC3339Nano, *stoppedAt)
	require.NoError(t, err)
	assert.WithinDuration(t, beforeStop, parsed, 2*time.Second,
		"stopped_at should be close to current time")
}

func TestStoppedAt_SetOnReplace(t *testing.T) {
	db := openTestDB(t)
	ss := NewSessionStore(db)
	ctx := context.Background()

	// Register original session
	err := ss.RegisterLiveSession(ctx, &LiveSession{
		SessionID:  "sess-old",
		AgentType:  "claude",
		AgentName:  "test-agent",
		WorkingDir: "/tmp",
	})
	require.NoError(t, err)

	// Replace with new session
	err = ss.ReplaceLiveSession(ctx, "sess-old", &LiveSession{
		SessionID:  "sess-new",
		AgentType:  "claude",
		AgentName:  "test-agent",
		WorkingDir: "/tmp",
	})
	require.NoError(t, err)

	// Old session should have stopped_at set
	var stoppedAt *string
	err = db.GetContext(ctx, &stoppedAt,
		"SELECT stopped_at FROM live_sessions WHERE session_id = ?", "sess-old")
	require.NoError(t, err)
	require.NotNil(t, stoppedAt, "old session stopped_at should be set after replace")

	// New session should NOT have stopped_at
	var newStoppedAt *string
	err = db.GetContext(ctx, &newStoppedAt,
		"SELECT stopped_at FROM live_sessions WHERE session_id = ?", "sess-new")
	require.NoError(t, err)
	assert.Nil(t, newStoppedAt, "new session stopped_at should be nil")
}

func TestStoppedAt_ColumnMigration(t *testing.T) {
	db := openTestDB(t)
	ctx := context.Background()

	// Verify column exists by inserting with stopped_at
	_, err := db.ExecContext(ctx, `
		INSERT INTO live_sessions (session_id, agent_type, agent_name, working_dir, created_at, stopped_at)
		VALUES ('test-migration', 'claude', 'test', '/tmp', '2026-01-01T00:00:00Z', '2026-01-01T01:00:00Z')
	`)
	require.NoError(t, err)

	var stoppedAt string
	err = db.GetContext(ctx, &stoppedAt,
		"SELECT stopped_at FROM live_sessions WHERE session_id = ?", "test-migration")
	require.NoError(t, err)
	assert.Equal(t, "2026-01-01T01:00:00Z", stoppedAt)
}
