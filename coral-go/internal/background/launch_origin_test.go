package background

import (
	"context"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/store"
)

// Each automated launch records where it came from; a launch of the person's own has no origin (task #26579).
func TestLaunchesRecordTheirOrigin(t *testing.T) {
	cliStubsOnPath(t, "claude")
	ctx := context.Background()
	ss := store.NewSessionStore(setupTestDB(t))
	l := newTestLauncher(t, &spawnRecorder{}, ss, 8450)

	for _, c := range []struct {
		name, kind string
		run        int64
		ctx        context.Context
	}{
		{"job", store.OriginJob, 31, withLaunchOrigin(ctx, store.OriginJob, 31)},
		{"oneshot", store.OriginOneshot, 32, withLaunchOrigin(ctx, store.OriginOneshot, 32)},
		{"workflow", store.OriginWorkflow, 33, withLaunchOrigin(ctx, store.OriginWorkflow, 33)},
		{"own", "", 0, ctx},
	} {
		res, err := l.LaunchAgent(c.ctx, t.TempDir(), at.Claude, c.name, "", nil, c.kind != "", "p", "", "")
		require.NoError(t, err, c.name)
		origin, ref, err := ss.SessionOrigin(ctx, res.SessionID)
		require.NoError(t, err)
		assert.Equal(t, c.kind, origin, c.name)
		if c.kind != "" {
			assert.Equal(t, strconv.FormatInt(c.run, 10), ref, c.name)
		}
	}
}

// A job's kind comes from the sentinel job an API run is made on, never from a name a person chose.
func TestAJobsOriginKindIsOneshotOnlyForTheSentinel(t *testing.T) {
	assert.Equal(t, store.OriginOneshot, jobOriginKind(store.ScheduledJob{Name: "__oneshot__"}))
	assert.Equal(t, store.OriginJob, jobOriginKind(store.ScheduledJob{Name: "nightly"}))
}
