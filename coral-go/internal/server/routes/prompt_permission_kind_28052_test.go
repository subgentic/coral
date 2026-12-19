package routes

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Task #28052 (agy beta walk #28041 finding 3): a trust or approval dialog read from the screen is marked an approval, so the card is headed Permission needed before the row's waiting flag comes and
// after it goes; an agent's own numbered question is left without a kind.
func TestParseAgentScreen_PermissionKind_28052(t *testing.T) {
	read := func(name string) string {
		b, err := os.ReadFile("testdata/" + name)
		require.NoError(t, err)
		return string(b)
	}
	trust, ok := parseAgentScreen("agy", read("pty_render/agy_idle_120x40.expected.txt"))
	require.True(t, ok, "agy's folder-trust prompt parses")
	assert.Equal(t, "Do you trust the contents of this project?", trust.Question)
	assert.Equal(t, promptKindApproval, trust.Kind, "agy's folder trust is a permission")

	run, ok := parseAgentScreen("agy", read("agy_menus/perm142_open.txt"))
	require.True(t, ok, "agy's command approval parses")
	assert.Equal(t, promptKindApproval, run.Kind, "a recognised command approval is a permission")

	q, ok := parseAgentScreen("agy", "Which file should I open first?\n> 1. index.html\n  2. app.js\n\n  ↑/↓ Navigate · enter Confirm\n")
	require.True(t, ok, "an agent's own numbered question parses")
	assert.Equal(t, "", q.Kind, "an agent's own question is not marked a permission")
}
