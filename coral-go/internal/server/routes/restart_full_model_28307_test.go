package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/subgentic/coral/internal/naming"
	"github.com/subgentic/coral/internal/store"
)

// Task #28307: a restart onto Sonnet started claude with "--session-id  --settings  --model sonnet" and the agent died at start. A Restart that names a model
// alias starts on the full model ID, with a real session id and settings file on the typed line.
func TestARestartOntoAModelAliasStartsOnTheFullIDWithARealSessionIDAndSettings(t *testing.T) {
	for alias, full := range map[string]string{"sonnet": "claude-sonnet-5-5", "opus[1m]": "claude-opus-5-5[1m]", "claude-haiku-5-5": "claude-haiku-5-5"} {
		t.Run(alias, func(t *testing.T) {
			r := newOrchRig(t)
			r.usualBoard()
			old := r.sid["Dev2"]
			b, _ := json.Marshal(map[string]any{"session_id": old, "agent_type": "claude", "model": alias})
			code, out := r.do("POST", "/api/sessions/live/"+url.PathEscape(naming.SessionName("claude", old))+"/restart", string(b), operatorClient, "")
			require.Equal(t, http.StatusOK, code, "%v", out)

			id, settings := restartCommandTyped(t, r, old)
			assert.NotEqual(t, old, id, "a new session id")
			assert.NotEmpty(t, settings, "a settings file")
			r.term.mu.Lock()
			var line string
			for _, c := range r.term.sentOrder {
				if startedClaude.MatchString(c) {
					line = c
				}
			}
			r.term.mu.Unlock()
			assert.Contains(t, line, "--model "+shellQuoteForTest(full))
			ls := r.liveRow("Dev2")
			assert.Equal(t, full, *ls.Model, "the full ID is stored, so later restarts and wakes keep it")
		})
	}
}

// liveRow is the live row of a member's current session (its seat follows a restart).
func (r *orchRig) liveRow(member string) *store.LiveSession {
	r.t.Helper()
	sub, err := r.h.bs.GetProjectSubscription(context.Background(), orchBoard, member)
	require.NoError(r.t, err)
	for id := range r.liveSessionIDs() {
		if strings.Contains(sub.SessionName, id) {
			ls, err := r.ss.GetLiveSession(context.Background(), id)
			require.NoError(r.t, err)
			return ls
		}
	}
	r.t.Fatalf("no live row for %s", member)
	return nil
}

// shellQuoteForTest is how the launch line writes a model value: a bracket is quoted.
func shellQuoteForTest(v string) string {
	for _, c := range v {
		if c == '[' || c == ']' {
			return "'" + v + "'"
		}
	}
	return v
}
