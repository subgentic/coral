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

	"github.com/subgentic/coral/internal/proctree"
	"github.com/subgentic/coral/internal/resources"
	"github.com/subgentic/coral/internal/server/routes/routekit"
	"github.com/subgentic/coral/internal/server/routes/routekit/routekittest"
	"github.com/subgentic/coral/internal/store"
	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Task #28361 (root cause 2): POST /api/resources/{name}/claim with a non-empty run_id
// (heavy run / claim --run) must NOT call Hook.BindHand, which otherwise attaches a duplicate
// handBind that can renew or hold the slot independently of the run's own RunID/RunPID lifecycle.
func TestClaimWithRunIDSkipsBindHand(t *testing.T) {
	now := time.Date(2026, 12, 20, 17, 0, 0, 0, time.UTC)
	alive := map[int]bool{4242: true}
	g := newResRigWith(t, func(o *resources.Options) {
		o.Now = func() time.Time { return now }
		o.PidAlive = func(pid int) bool { return alive[pid] }
	})
	_, err := g.bs.Subscribe(context.Background(), "alpha", "Dev A", "Developer", "claude-sid-a", nil, "")
	require.NoError(t, err)

	procs := []proctree.Proc{
		{PID: 999, PPID: 1, Command: "claude"},
		{PID: 4321, PPID: 999, Command: "sh -c coral-board heavy run"},
		{PID: 4400, PPID: 4321, Command: "sleep 999"},
	}
	hook := resources.NewHook(g.mgr, resources.HookOptions{
		Now:   func() time.Time { return now },
		Procs: func() ([]proctree.Proc, bool) { return procs, true },
		Agent: func(_ context.Context, s string) (string, bool) {
			if s == "claude-sid-a" {
				return "Dev A", true
			}
			return "", false
		},
	})
	toolCallsLookups := 0
	g.h.Hook = hook
	g.h.ToolCalls = func(sid string) []string {
		toolCallsLookups++
		return []string{"call-" + sid}
	}
	g.h.AgentPID = func(string) int { return 999 }

	require.NoError(t, g.mgr.Queue().Define(resourcequeue.Resource{
		Key: "epoch-go", Slots: 1, Machine: "epoch", Where: resourcequeue.WhereRemote,
		Facts: map[string]string{resourcequeue.RunnerFact: "yes"}, MaxLease: 10 * time.Minute,
	}))
	require.NoError(t, g.mgr.Queue().Define(resourcequeue.Resource{
		Key: "go-pool", Members: []string{"epoch-go"}, Match: []string{"go test ./..."},
	}))

	postClaim := func(payload map[string]any) int {
		var buf bytes.Buffer
		require.NoError(t, json.NewEncoder(&buf).Encode(payload))
		req := httptest.NewRequest("POST", "/api/resources/go-pool/claim", &buf)
		req.RemoteAddr = "127.0.0.1:5000"
		req.Header.Set("Content-Type", "application/json")
		req = routekittest.WithActor(req, routekit.Actor{Kind: routekit.ActorToken, Name: "Dev A", Session: "claude-sid-a"})
		req = req.WithContext(context.WithValue(req.Context(), routekit.VerifiedSessionKey{}, &store.SessionTokenOwner{SessionID: "sid-a", SessionName: "claude-sid-a"}))
		rec := httptest.NewRecorder()
		g.r.ServeHTTP(rec, req)
		return rec.Code
	}

	// Step 1: Hook.BeforeRun auto-claims go-pool and rewrites to heavy run.
	refuse, run := hook.BeforeRun(context.Background(), "sid-a", "claude-sid-a", "call-sid-a", "go test ./...")
	require.Empty(t, refuse)
	require.Contains(t, run, "coral-board heavy run")

	// Step 2: heavy run joins with run_id + run_pid + parent_pid.
	assert.Equal(t, http.StatusOK, postClaim(map[string]any{
		"subscriber_id": "Dev A",
		"note":          "heavy run",
		"run_id":        "run-1",
		"run_pid":       4242,
		"parent_pid":    4321,
	}))
	assert.Zero(t, toolCallsLookups, "ClaimRun with non-empty run_id must skip BindHand")

	// Confirm a plain claim (run_id == "") STILL binds via BindHand.
	require.NoError(t, g.mgr.Queue().ReleaseRun("go-pool", "Dev A", "run-1"))
	assert.Equal(t, http.StatusOK, postClaim(map[string]any{
		"subscriber_id": "Dev A",
		"note":          "manual claim",
		"parent_pid":    4321,
	}))
	assert.Equal(t, 1, toolCallsLookups, "plain Claim without run_id still attaches BindHand")
}
