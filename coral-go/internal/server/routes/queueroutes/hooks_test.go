package queueroutes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"

	at "github.com/subgentic/coral/internal/agenttypes"
	"github.com/subgentic/coral/internal/auth"
	"github.com/subgentic/coral/internal/board"
	"github.com/subgentic/coral/internal/clitext"
	"github.com/subgentic/coral/internal/proxy"
	"github.com/subgentic/coral/internal/secrets"
)

// The tests here run without routes, whose init gives the queue routes their hooks (queueroutes_forward.go). These are routes' own, as they answer with
// identity in log mode (the default): attributedTo takes the claim, the redactor is the Hub's, the notices are the board's. A test of enforce mode, of the
// redactor's test seam or of the Hub owner's labels stays in routes, where the real hooks are.
func init() {
	Use(Hooks{
		AttributedTo:       func(_ http.ResponseWriter, _ *http.Request, claim string) (string, bool) { return claim, true },
		RedactComment:      testRedactComment,
		FromLoopback:       testFromLoopback,
		ValidateAgentModel: testValidateAgentModel,
		Notices:            func(bs *board.Store) Notices { return testNotices{bs} },
	})
}

func testRedactComment(text string) (string, bool) {
	b, err := secrets.HubRedactor(func() bool { return true }).Text([]byte(text))
	if err != nil {
		return "", false
	}
	return string(b), true
}

func testFromLoopback(r *http.Request) bool {
	for _, h := range []string{"X-Forwarded-For", "Forwarded", "X-Real-Ip", "X-Forwarded-Host"} {
		if r.Header.Get(h) != "" {
			return false
		}
	}
	return auth.IsDirectLocalPeer(r)
}

type testNotices struct{ bs *board.Store }

func (n testNotices) NoticeText(ctx context.Context, project, text string) string {
	return board.DefuseMentions(clitext.Clean(text), n.bs.BoardMentionNames(ctx, project))
}

func (n testNotices) PostNotice(ctx context.Context, project, content string, from ...string) (*board.Message, error) {
	sender := "Coral Task Queue"
	if len(from) > 0 && from[0] != "" {
		sender = from[0]
	}
	return n.bs.PostSystemDefusedMessage(ctx, project, sender, content, nil)
}

func testValidateAgentModel(agentType, model string) error {
	provider, known := proxy.KnownModelProvider(model)
	if !known {
		return nil
	}
	var expected string
	switch agentType {
	case at.Claude:
		expected = "anthropic"
	case at.Codex:
		expected = "openai"
	case at.Agy, at.Antigravity, at.Gemini:
		expected = "google"
	default:
		return nil
	}
	if provider != expected {
		return fmt.Errorf("model %q belongs to %s provider and cannot launch with %s agent; choose a compatible model or leave custom IDs unchanged", model, provider, agentType)
	}
	return nil
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	require.NoError(t, err)
	return string(b)
}

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }

// BoardHandler stands in for routes' board handler where a test here runs one of its merge queue buttons (runStageOKButton): the runs live here (buttonBoard).
type BoardHandler = buttonBoard
