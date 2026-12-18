package queueroutes

import (
	"encoding/json"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"testing"
)

func TestRunPatternMustBeAConfiguredName(t *testing.T) {
	for _, tc := range []struct{ pattern, want string }{{"go test ./...", "go test ./..."}, {"go test ./... --token SECRET", ""}} {
		t.Run(tc.want, func(t *testing.T) {
			g := newResRig(t)
			g.subscribe("alpha", "Dev", "Developer", false)
			code, _ := g.do("operator", "PUT", "/api/resources/mac-heavy", map[string]any{"slots": 1, "match": []string{"go test ./..."}})
			require.Equal(t, 200, code)
			code, _ = g.do("token:Dev", "POST", "/api/resources/mac-heavy/claim", map[string]any{"subscriber_id": "Dev", "run_id": "one", "pattern": tc.pattern})
			require.Equal(t, 200, code)
			state := g.mgr.Queue().Snapshot()
			require.Len(t, state.Entries, 1)
			assert.Equal(t, tc.want, state.Entries[0].Pattern)
			encoded, err := json.Marshal(state)
			require.NoError(t, err)
			assert.NotContains(t, string(encoded), "SECRET")
		})
	}
}
