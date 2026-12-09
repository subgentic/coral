package routes

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/store"
)

// Auto-sleep never sleeps an agent the board reads as its team's Orchestrator (task #25300). Before, only the launch record can_peek counted, so an Orchestrator the
// board recognised by its title, or one whose subscription the session lookup missed, was put to sleep after the idle minutes like any worker.
func TestAutoSleepNeverSleepsAnOrchestrator(t *testing.T) {
	for name, prep := range map[string]func(t *testing.T, r *sleepRig){
		"launched as the Orchestrator (can_peek)": func(t *testing.T, r *sleepRig) {
			_, err := r.h.bs.Subscribe(r.ctx, "autosleep", "dev", "Developer", r.name, nil, "all", true)
			require.NoError(t, err)
		},
		"joined under the title, no launch record": func(t *testing.T, r *sleepRig) {
			_, err := r.h.bs.Join(r.ctx, "autosleep", "Orchestrator", "Orchestrator", r.name, nil, "all")
			require.NoError(t, err)
			_, err = r.h.bs.Unsubscribe(r.ctx, "autosleep", "dev")
			require.NoError(t, err)
			sub, err := r.h.bs.GetSubscriptionBySessionName(r.ctx, r.name)
			require.NoError(t, err)
			require.NotNil(t, sub)
			require.Zero(t, sub.CanPeek, "the setup: a join carries no launch record")
		},
		"no subscription found, named Orchestrator": func(t *testing.T, r *sleepRig) {
			_, err := r.h.bs.Unsubscribe(r.ctx, "autosleep", "dev")
			require.NoError(t, err)
			team, orch := "autosleep", "Orchestrator"
			require.NoError(t, r.ss.RegisterLiveSession(r.ctx, &store.LiveSession{SessionID: r.sid, AgentName: "dev", AgentType: "claude", DisplayName: &orch, BoardName: &team, WorkingDir: "/tmp"}))
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := newSleepRig(t)
			prep(t, r)
			ls := r.pass(t)
			assert.Equal(t, 0, ls.IsSleeping, "an Orchestrator idle for two hours stays awake")
			assert.Empty(t, r.term.killed)
		})
	}
}

func TestAutoSleepOrchestratorReadsTheBoardsRule(t *testing.T) {
	ls := &store.LiveSession{AgentName: "dev"}
	assert.False(t, autoSleepOrchestrator(ls, nil), "a worker with no subscription")
	assert.False(t, autoSleepOrchestrator(ls, &board.Subscriber{SubscriberID: "Frontend Dev", JobTitle: "Frontend Dev"}), "a worker")
	assert.True(t, autoSleepOrchestrator(ls, &board.Subscriber{SubscriberID: "Lead", JobTitle: "Lead", CanPeek: 1}), "the launch record, whatever the name")
	assert.True(t, autoSleepOrchestrator(ls, &board.Subscriber{SubscriberID: "Orchestrator", JobTitle: "Orchestrator"}), "the title")
	name := "Orchestrator"
	assert.True(t, autoSleepOrchestrator(&store.LiveSession{AgentName: "x", DisplayName: &name}, nil), "the agent's own name when no subscription is found")
}
