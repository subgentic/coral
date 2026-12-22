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

// QA2 round 1: a statusLine in the launch folder's project or local settings is the person's too, and the --settings flag outranks both files, so Coral's capture is left out.
func TestAProjectOrLocalStatusLineKeepsTheCaptureOff(t *testing.T) {
	home := t.TempDir()
	setTestHome(t, home)
	for _, name := range []string{"settings.json", "settings.local.json"} {
		proj := t.TempDir()
		merged := buildMergedSettings(nil)
		dropQuotaStatusLineForProject(merged, proj)
		_, has := merged["statusLine"]
		require.True(t, has, "no project statusLine: Coral's stays")
		writeSettingsFile(t, filepath.Join(proj, ".claude"), name, map[string]interface{}{"statusLine": map[string]interface{}{"type": "command", "command": "mine"}})
		merged = buildMergedSettings(nil)
		dropQuotaStatusLineForProject(merged, proj)
		_, has = merged["statusLine"]
		require.False(t, has, name+": the person's own is left to Claude Code, not replaced")
	}
	// Their global statusLine is never touched by the drop.
	mine := map[string]interface{}{"type": "command", "command": "my-status-line"}
	writeSettingsFile(t, filepath.Join(home, ".claude"), "settings.json", map[string]interface{}{"statusLine": mine})
	merged := buildMergedSettings(nil)
	dropQuotaStatusLineForProject(merged, t.TempDir())
	require.Equal(t, mine, merged["statusLine"])
}
