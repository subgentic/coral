package resources

import (
	"os"
	"regexp"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #25358: a queued go test with no -timeout gets the Makefile's, so internal/server/routes does not stop at Go's 10 minutes with no failing test; an explicit -timeout is kept as given.
func TestAQueuedGoTestGetsTheMakefilesTimeoutUnlessItHasItsOwn(t *testing.T) {
	cases := []struct{ in, want string }{
		{"go test ./...", "go test -timeout 60m ./..."},
		{"cd coral-go && go test ./internal/server/routes -run X | tail -5", "cd coral-go && go test -timeout 60m ./internal/server/routes -run X | tail -5"},
		{`sh -c "cd coral-go && PATH='/usr/bin' go test ./internal/board"`, `sh -c "cd coral-go && PATH='/usr/bin' go test -timeout 60m ./internal/board"`},
		{"go test ./a; go test ./b", "go test -timeout 60m ./a; go test -timeout 60m ./b"},
		{"go test -timeout 30m ./...", "go test -timeout 30m ./..."},
		{"go test ./... -timeout=5m", "go test ./... -timeout=5m"},
		{"go test ./a && go test -timeout 5m ./b", "go test -timeout 60m ./a && go test -timeout 5m ./b"},
		{"echo go test ./...", "echo go test ./..."},
		{"npm run test:cloud", "npm run test:cloud"},
		{"go build ./...", "go build ./..."},
	}
	for _, c := range cases {
		got, added := WithGoTestTimeout(c.in)
		assert.Equal(t, c.want, got, c.in)
		assert.Equal(t, c.want != c.in, added, c.in)
	}
}

func TestTheQueuedTimeoutIsTheMakefilesTestTimeout(t *testing.T) {
	data, err := os.ReadFile("../../Makefile")
	require.NoError(t, err)
	m := regexp.MustCompile(`(?m)^TEST_TIMEOUT \?= (\S+)$`).FindSubmatch(data)
	require.NotNil(t, m, "the Makefile names TEST_TIMEOUT")
	assert.Equal(t, string(m[1]), GoTestTimeout, "one value: change both")
}

// Task #25358, QA's MUST: the hook's own auto-claim runs the agent's command here, so Claude's updatedInput carries the timeout too; a CLI that cannot rewrite gets the command unchanged.
func TestAGoTestOnAFreeLocalSlotIsRewrittenWithTheTimeoutAndAnExplicitOneIsLeftAlone(t *testing.T) {
	g := newHookRig(t)
	refuse, run := g.h.BeforeRun(t.Context(), "s-a", "s-a", "call-1", "cd coral-go && go test -count=1 ./...")
	assert.Empty(t, refuse)
	assert.Contains(t, run, "cd coral-go && go test -timeout 60m -count=1 ./...", "the timeout goes into the agent's own line, whatever else is on it")
	assert.NotContains(t, run, "echo", "no added sub-command: an allowlist agent (Bash(go test:*)) is not newly prompted for it (#25400)")
	assert.NotContains(t, run, ">&2")
	assert.Equal(t, "cd coral-go && go test -timeout 60m -count=1 ./...", run, "the agent's own line with only the timeout added")
	assert.Equal(t, []string{"Agent A"}, g.holders(), "the slot is held as for any run here")
	g.h.After("s-a", "call-1")

	refuse, run = g.h.BeforeRun(t.Context(), "s-a", "s-a", "call-2", "go test -timeout 5m ./...")
	assert.Empty(t, refuse)
	assert.Empty(t, run, "an explicit -timeout is kept: nothing is rewritten")
	g.h.After("s-a", "call-2")

	refuse, run = g.h.BeforeRun(t.Context(), "s-a", "s-a", "call-3", "go test ./...")
	assert.Empty(t, refuse)
	assert.Contains(t, run, "go test -timeout 60m ./...")
	g.h.After("s-a", "call-3")
}

func TestACliThatCannotRewriteRunsTheCommandAsGiven(t *testing.T) {
	g := newHookRig(t)
	assert.Equal(t, "", g.h.Before(t.Context(), "s-a", "s-a", "call-1", "go test ./..."))
	assert.Equal(t, []string{"Agent A"}, g.holders())
}
