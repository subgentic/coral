package queueroutes

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/pkg/resourcequeue"
	"github.com/subgentic/coral/pkg/tunnel"
)

// Task #29235: a claim --wait says which process waits (wait_pid). The server believes it only from this computer, as it does a run's process, and a wait whose process is gone is never granted the slot.
func TestAClaimsWaitingProcessIsKeptFromThisComputerOnlyAndAKilledWaitIsNotGranted(t *testing.T) {
	now := time.Date(2026, 12, 24, 18, 0, 0, 0, time.UTC)
	alive := map[int]bool{7001: true, 7002: true, 7003: true}
	g := newResRigWith(t, func(o *resources.Options) {
		o.Now = func() time.Time { return now }
		o.PidAlive = func(pid int) bool { return alive[pid] }
	})
	for _, a := range []string{"Dev A", "Dev B", "Dev C", "Dev D"} {
		_, err := g.bs.Subscribe(context.Background(), "alpha", a, "Developer", "sess-"+a, nil, "")
		require.NoError(t, err)
	}
	require.NoError(t, g.mgr.Queue().Define(resourcequeue.Resource{Key: "box", Slots: 1, MaxLease: 10 * time.Minute}))

	post := func(agent string, pid int, viaTunnel bool) int {
		var buf bytes.Buffer
		require.NoError(t, json.NewEncoder(&buf).Encode(map[string]any{"subscriber_id": agent, "wait_pid": pid}))
		req := httptest.NewRequest("POST", "/api/resources/box/claim", &buf)
		req.RemoteAddr = "127.0.0.1:5000"
		req.Header.Set("Content-Type", "application/json")
		if viaTunnel {
			req.Header.Set(tunnel.ViaHeader, "hub")
		}
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: agent, Session: "sess-" + agent})
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		return rec.Code
	}
	pidOf := func(agent string) (int, bool) {
		st, err := g.mgr.Queue().Status("box")
		require.NoError(t, err)
		for _, e := range append(st.Holders, st.Queue...) {
			if e.Agent == agent {
				return e.WaitPID, true
			}
		}
		return 0, false
	}

	require.Equal(t, http.StatusOK, post("Dev A", 7001, false))
	pid, ok := pidOf("Dev A")
	require.True(t, ok)
	assert.Zero(t, pid, "granted at once: the hold does not stand on the claim command")

	require.Equal(t, http.StatusAccepted, post("Dev B", 7002, false))
	pid, _ = pidOf("Dev B")
	assert.Equal(t, 7002, pid, "a waiting claim from this computer keeps its process")

	require.Equal(t, http.StatusAccepted, post("Dev C", 7003, true))
	pid, _ = pidOf("Dev C")
	assert.Zero(t, pid, "through the tunnel the number is another computer's: not kept")

	require.Equal(t, http.StatusAccepted, post("Dev D", 7003, false))

	delete(alive, 7002) // Dev B's waiting command is killed
	require.NoError(t, g.mgr.Queue().Release("box", "Dev A"))
	st, err := g.mgr.Queue().Status("box")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	assert.Equal(t, "Dev C", st.Holders[0].Agent, "the killed wait ahead is passed over")
}
