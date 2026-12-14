package routes

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// #26461: all three CLI identities share this captured command-menu grammar.
// Mutations are fixture-derived negative cases, not additional live captures.
func TestArrowApprovalClassificationPerAgent(t *testing.T) {
	captured := agyMenu(t, "perm142_open.txt")
	for _, agent := range []string{"agy", "antigravity", "gemini"} {
		t.Run(agent, func(t *testing.T) {
			s, ok := parseAgentScreen(agent, captured)
			require.True(t, ok)
			assert.False(t, s.OnlyReject)
			assert.False(t, s.Multi)
			assert.False(t, s.Unreadable)
			assert.Equal(t, "Requesting permission for:\nprintf x; exit 1", strings.TrimSpace(s.Target))
			require.Len(t, s.Options, 4)
			assert.Equal(t, 1, s.Options[0].N)
			assert.Equal(t, "allow_once", s.Options[0].Kind)
			assert.Equal(t, "allow_always", s.Options[1].Kind)
			assert.Equal(t, "allow_always", s.Options[2].Kind)
			assert.Equal(t, "reject", s.Options[3].Kind)

			for _, tc := range []struct {
				name, text    string
				multi, reject bool
			}{
				{name: "always only", text: strings.Replace(captured, "1. Yes, run command", "1. Yes, always allow", 1)},
				{name: "allow all", text: strings.Replace(captured, "1. Yes, run command", "1. Yes, allow all commands", 1)},
				{name: "multi", text: strings.NewReplacer("1. Yes, run command", "1. [ ] Yes, run command", "2. Yes,", "2. [ ] Yes,", "3. Yes,", "3. [ ] Yes,", "4. No,", "4. [ ] No,").Replace(captured), multi: true},
				{name: "reject only", text: strings.Replace(captured, "   printf x; exit 1\n", "   printf x;\u202e exit 1\n", 1), reject: true},
			} {
				t.Run(tc.name, func(t *testing.T) {
					parsed, ok := parseAgentScreen(agent, tc.text)
					require.True(t, ok, "keep a parsed refusal/menu for the full card")
					if tc.multi {
						require.True(t, parsed.Multi)
					}
					if tc.reject {
						require.True(t, parsed.OnlyReject)
					}
					hasOnce := false
					for _, o := range parsed.Options {
						hasOnce = hasOnce || (o.Kind == "allow_once" && o.N > 0)
					}
					// The row checks these safety flags as well as classification.
					// markApprovalKinds retains kinds on multi/reject-only screens;
					// those kinds alone do not authorize a row (#26461 amendment).
					qualifies := !parsed.Multi && !parsed.OnlyReject && !parsed.Unreadable && strings.TrimSpace(parsed.Target) != "" && hasOnce
					assert.False(t, qualifies, "the flags and kind together must block an approval row")
					if !tc.multi && !tc.reject {
						assert.False(t, hasOnce, "standing/all choices never become one-time approvals")
					}
				})
			}
		})
	}
}
