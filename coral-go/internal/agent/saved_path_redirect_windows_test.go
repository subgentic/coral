//go:build windows

package agent

import (
	"os"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The real check, no stub (task #24693): USERPROFILE moved off the account's profile folder is a redirected profile; the profile left as it is, is not.
func TestProfileIsRedirectedWhenUserprofileMoves(t *testing.T) {
	require.False(t, profileIsRedirected(), "the process's own profile is not redirected")
	prev := os.Getenv("USERPROFILE")
	t.Cleanup(func() { os.Setenv("USERPROFILE", prev) })
	require.NoError(t, os.Setenv("USERPROFILE", t.TempDir()))
	assert.True(t, profileIsRedirected())
}
