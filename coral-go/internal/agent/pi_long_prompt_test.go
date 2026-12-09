package agent

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Pi gets its system prompt as the path of a file it reads, not as text: Windows limits a command line to 32,767 characters and pi did not start once the prompts passed it (#656).
func TestPiSystemPromptIsPassedAsAFile(t *testing.T) {
	long := strings.Repeat(`Say "done" — then stop. `, 2000) // over 40,000 characters, with quotes and a dash outside ASCII
	proto := filepath.Join(t.TempDir(), "PROTOCOL.md")
	require.NoError(t, os.WriteFile(proto, []byte(long), 0o600))
	cmd, err := (&PiAgent{}).LaunchCommand(LaunchParams{SessionID: "11111111-2222-3333-4444-555555555555", CoralDir: t.TempDir(), ProtocolPath: proto})
	require.NoError(t, err)
	assert.Less(t, len(cmd), 32767)
	assert.NotContains(t, cmd, "then stop")

	m := regexp.MustCompile(`--append-system-prompt'? +'?([^' ]*coral_pi_sys_[^' ]*\.md)`).FindStringSubmatch(cmd)
	require.NotNil(t, m, "the option is followed by the file's path: %s", cmd)
	got, err := os.ReadFile(m[1])
	require.NoError(t, err)
	t.Cleanup(func() { os.Remove(m[1]) })
	assert.Contains(t, string(got), long, "the file holds the text as it is: no shell reads it, so nothing is escaped")
}
