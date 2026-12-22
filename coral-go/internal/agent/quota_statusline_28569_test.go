package agent

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// Task #28569: Coral's quota statusLine is added only when the person has none of their own; theirs is never replaced.
func TestTheQuotaStatusLineIsAddedOnlyWhenThePersonHasNone(t *testing.T) {
	home := t.TempDir()
	setTestHome(t, home)
	merged := buildMergedSettings(nil)
	sl, ok := merged["statusLine"].(map[string]interface{})
	require.True(t, ok, "no statusLine of the person's: Coral's is added")
	require.Equal(t, "command", sl["type"])
	require.Contains(t, sl["command"], "coral-hook-agentic-state")
	require.True(t, strings.HasSuffix(strings.Trim(sl["command"].(string), `"`), "--quota-statusline") || strings.Contains(sl["command"].(string), "--quota-statusline"))
}

func TestThePersonsOwnStatusLineIsNeverReplaced(t *testing.T) {
	home := t.TempDir()
	setTestHome(t, home)
	mine := map[string]interface{}{"type": "command", "command": "my-status-line"}
	writeSettingsFile(t, filepath.Join(home, ".claude"), "settings.json", map[string]interface{}{"statusLine": mine})
	merged := buildMergedSettings(nil)
	require.Equal(t, mine, merged["statusLine"], "their statusLine is passed as it is, with no capture")
}
