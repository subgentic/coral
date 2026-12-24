package resources

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/pkg/resourcequeue"
)

// Design-14170 ("Making it generic"): a developer who never edits Coral defines their own machine, its
// ssh host, its commands and its refusals. Every name below (box9, cargo, gradle, buildbox) is made up
// and appears nowhere in Coral: the whole path works from configuration alone.

func genericRig(t *testing.T) (*Manager, *Hook) {
	t.Helper()
	now := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	m, err := Open(Options{Now: func() time.Time { return now }, AgeStep: -1})
	require.NoError(t, err)
	t.Cleanup(m.Close)
	require.NoError(t, m.Queue().Define(resourcequeue.Resource{
		Key: "build-box", Slots: 1, MaxLease: 30 * time.Minute, Machine: "box9", Host: "buildbox", Label: "The build server",
		Where: resourcequeue.WhereHere, Match: []string{"cargo test", "gradle test"}, Refuse: []string{"/var/prod", "port 9000"},
		Description: "a Linux build server",
	}))
	h := NewHook(m, HookOptions{
		Now: func() time.Time { return now },
		Agent: func(_ context.Context, s string) (string, bool) {
			return map[string]string{"s-a": "Agent A", "s-b": "Agent B"}[s], s == "s-a" || s == "s-b"
		},
	})
	return m, h
}

func TestADevelopersOwnCommandsClaimTheirOwnResourceWithNoCoralName(t *testing.T) {
	m, h := genericRig(t)
	assert.Empty(t, h.Before(t.Context(), "s-a", "s-a", "c1", "cd app && cargo test --workspace"), "a cargo test claims build-box")
	st, err := m.Queue().Status("build-box")
	require.NoError(t, err)
	require.Len(t, st.Holders, 1)
	assert.Equal(t, "Agent A", st.Holders[0].Agent)

	msg := h.Before(t.Context(), "s-b", "s-b", "c2", "gradle test")
	assert.Contains(t, msg, "in line", "the second agent waits for the one slot")
	assert.NotContains(t, msg, "mac", "no Coral machine name in what an agent is told")

	assert.Empty(t, h.Before(t.Context(), "s-b", "s-b", "c3", "echo cargo test"), "text that only names a command claims nothing")
	h.After("s-a", "c1")
	st, _ = m.Queue().Status("build-box")
	require.Len(t, st.Holders, 1)
	assert.Equal(t, "Agent B", st.Holders[0].Agent, "the slot passes on when the call ends")
}

func TestAResourcesHostLabelAndRefuseAreItsOwn(t *testing.T) {
	m, _ := genericRig(t)
	st, err := m.Queue().Status("build-box")
	require.NoError(t, err)
	r := st.Resource
	assert.Equal(t, "buildbox", r.SSHHost())
	assert.Equal(t, "The build server", r.DisplayName())
	piece, refused := r.RefusedBy("curl localhost port 9000")
	assert.True(t, refused)
	assert.Equal(t, "port 9000", piece)
	_, refused = r.RefusedBy("cargo test")
	assert.False(t, refused)

	// the machine and the host are sampled by the host, so two resources on one host are one sample
	samples := HostSamples(m.Queue().All(), func(machine, where string) *Stats {
		assert.Equal(t, "buildbox", machine, "the sample is asked of the host, not the machine id")
		return &Stats{}
	})
	require.Len(t, samples, 1)
}

func TestAResourceWithNoHostIsReachedByItsMachineAsBefore(t *testing.T) {
	r := resourcequeue.Resource{Key: "old", Machine: "box1"}
	assert.Equal(t, "box1", r.SSHHost())
	assert.Equal(t, "box1", r.DisplayName())
	_, refused := r.RefusedBy("anything")
	assert.False(t, refused, "nothing is refused by default")
}

// Design-14170 area 2: a team's own launcher word is a wrapper too, so a line through it is not matched (and not sent away) in the agent's place; the built-in words keep working and a bad word is dropped.
func TestExtraWrapperWordsAreAddedToTheBuiltInOnesAndBadOnesDropped(t *testing.T) {
	defer SetExtraWrappers(nil)
	SetExtraWrappers(nil)
	if hasWrapper("devbox cargo test") {
		t.Fatal("devbox is not a wrapper until the team says so")
	}
	kept := SetExtraWrappers([]string{"devbox", " bazel-run ", "has space", "a;b", "", "devbox"})
	if len(kept) != 2 || kept[0] != "devbox" || kept[1] != "bazel-run" {
		t.Fatalf("kept %v", kept)
	}
	if !hasWrapper("devbox cargo test") || !hasWrapper("cd x && bazel-run //app") {
		t.Fatal("added words count as wrappers")
	}
	if !hasWrapper("sudo cargo test") {
		t.Fatal("the built-in words still count")
	}
	SetExtraWrappers(nil)
	if hasWrapper("devbox cargo test") {
		t.Fatal("cleared")
	}
}
